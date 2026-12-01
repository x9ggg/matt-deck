// Task kernel: the local state (ADR-0005), one SQLite file under the user's
// home shared by every Deck service of this machine: the one the agent calls
// and the one the Pane reads may be different processes.
import { mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const statePath = (home: string) => join(home, '.matt-deck', 'deck.sqlite')

// How long a read or write waits for another Deck service's write to end:
// Codex starts one for each Session. Kept shorter than the `timeout: 10` Deck
// writes into its hook.
const STATE_TIMEOUT_MS = 2_000
const SQLITE_BUSY = 5
const PAUSE = new Int32Array(new SharedArrayBuffer(4))

export const hasStateTable = (db: DatabaseSync, table: string) =>
  db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) !== undefined

// A read-only handle must neither create state nor run schema migrations.
export const readState = (home: string) =>
  statSync(statePath(home), { throwIfNoEntry: false }) === undefined
    ? undefined
    : new DatabaseSync(statePath(home), { readOnly: true, timeout: STATE_TIMEOUT_MS })

// Switching a new or rollback-journal database to WAL takes an exclusive lock
// that SQLite refuses immediately with SQLITE_BUSY when two processes race on
// it; retry within the state timeout until WAL is active.
const enableWal = (db: DatabaseSync) => {
  const deadline = performance.now() + STATE_TIMEOUT_MS
  while (true) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      return
    } catch (error: any) {
      if (typeof error?.errcode !== 'number' || (error.errcode & 0xff) !== SQLITE_BUSY || performance.now() >= deadline) {
        throw error
      }
      Atomics.wait(PAUSE, 0, 0, 10)
    }
  }
}

// Opens the local state under `home`, with every table it holds. The caller
// closes it. WAL mode lets readers and writers across Deck services run without
// blocking each other.
export const openState = (home: string) => {
  mkdirSync(join(home, '.matt-deck'), { recursive: true })
  const db = new DatabaseSync(statePath(home), { timeout: STATE_TIMEOUT_MS })
  try {
    enableWal(db)
    db.exec(
      'CREATE TABLE IF NOT EXISTS recommendations (request_id TEXT PRIMARY KEY, recommendation TEXT NOT NULL, reported_at INTEGER NOT NULL)',
    )
    // A Task is held by one Occupancy at most: its Task Source's identity and
    // its number are the key. Kept as INTEGER for GitHub Issues so older and
    // newer Deck services share Occupancies seamlessly (ADR-0007).
    db.exec(
      'CREATE TABLE IF NOT EXISTS occupancies (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, occupied_at INTEGER NOT NULL, PRIMARY KEY (source, task))',
    )
    // Additive text-key Occupancy table for non-numeric Task Keys (ADR-0007).
    db.exec(
      'CREATE TABLE IF NOT EXISTS task_occupancies (source TEXT NOT NULL, task TEXT NOT NULL, session TEXT NOT NULL, occupied_at INTEGER NOT NULL, PRIMARY KEY (source, task))',
    )
    // Each Session's last heartbeat, and whether it has ended since: what
    // tells an Occupancy held from one that is Orphaned. A Deck service from
    // before hosts were writes its three columns by position, so it stays as
    // it is.
    db.exec(
      'CREATE TABLE IF NOT EXISTS sessions (session TEXT PRIMARY KEY, beat_at INTEGER NOT NULL, is_ended INTEGER NOT NULL)',
    )
    // The host each Session runs in, as its heartbeat recorded it. A Session
    // with no row here was recorded before hosts were, or never beat.
    db.exec('CREATE TABLE IF NOT EXISTS session_hosts (session TEXT PRIMARY KEY, host TEXT NOT NULL)')
    // Every report of a GitHub Issues Task, one row each, its Acceptance
    // Evidence as JSON. Kept as INTEGER for backward compatibility (ADR-0007).
    db.exec(
      'CREATE TABLE IF NOT EXISTS reports (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, reported_at INTEGER NOT NULL, result TEXT NOT NULL, evidence TEXT NOT NULL)',
    )
    // Additive text-key report table for non-numeric Task Keys (ADR-0007).
    db.exec(
      'CREATE TABLE IF NOT EXISTS task_reports (source TEXT NOT NULL, task TEXT NOT NULL, session TEXT NOT NULL, reported_at INTEGER NOT NULL, result TEXT NOT NULL, evidence TEXT NOT NULL)',
    )
    // When a Deck service last received a call from Deck's hook, in one row:
    // the hook runs only once the person trusted it.
    db.exec('CREATE TABLE IF NOT EXISTS hook_calls (id INTEGER PRIMARY KEY CHECK (id = 0), received_at INTEGER NOT NULL)')

    return db
  } catch (error) {
    db.close()
    throw error
  }
}
