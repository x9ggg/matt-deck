// Task kernel: what the agent reports as it finishes executing a Task, kept
// in the local state (ADR-0005) by the identity of the Task Source, so every
// Workspace of a project reads it. Deck keeps and shows a report; it judges
// no Acceptance Evidence, closes no Task and leaves the Occupancy as it is.
// Host-agnostic: it knows a home directory, a Task Source's identity and
// Sessions by their ids.
import { numericTaskKey } from './keys.ts'
import type { TaskKey } from './keys.ts'
import type { NameSession } from './occupancy.ts'
import { hasStateTable, openState, readState } from './state.ts'

// One Acceptance Evidence: what shows an acceptance criterion is met, and
// where it comes from (a test command and its output, a commit, a PR).
export type Evidence = { text: string; source: string }

// One report of a Task: the Session that reported it, when, its result and
// its Acceptance Evidence.
export type Report = { session: string; reportedAt: number; result: string; evidence: Evidence[] }

// Keeps a report of the Task `task`, beside those reported before.
export const saveReport = (home: string, source: string, task: TaskKey, report: Report) => {
  const num = numericTaskKey(task)
  const table = num !== null ? 'reports' : 'task_reports'
  const keyValue = num !== null ? num : task
  const db = openState(home)
  try {
    db.prepare(`INSERT INTO ${table} VALUES (?, ?, ?, ?, ?, ?)`).run(
      source,
      keyValue,
      report.session,
      report.reportedAt,
      report.result,
      JSON.stringify(report.evidence),
    )
  } finally {
    db.close()
  }
}

// Every report of the Task `task`, the first first, its Session named by
// `nameSession` from the host its heartbeat recorded.
export const readReports = (home: string, source: string, task: TaskKey, nameSession: NameSession) => {
  const db = readState(home)
  if (db === undefined) return []
  const num = numericTaskKey(task)
  const table = num !== null ? 'reports' : 'task_reports'
  const keyValue = num !== null ? num : task
  try {
    if (!hasStateTable(db, table)) return []
    const hosts = hasStateTable(db, 'session_hosts') ? 'session_hosts' : '(SELECT NULL AS session, NULL AS host)'
    return db
      .prepare(
        `SELECT session, host, reported_at, result, evidence FROM ${table} LEFT JOIN ${hosts} USING (session) WHERE source = ? AND task = ? ORDER BY ${table}.rowid`,
      )
      .all(source, keyValue)
      .map(row => {
        const named = nameSession(row.session as string, row.host as string | null)
        return {
          session: row.session as string,
          sessionHost: named.host,
          sessionShort: named.short,
          reportedAt: row.reported_at as number,
          result: row.result as string,
          evidence: JSON.parse(row.evidence as string),
        }
      })
  } finally {
    db.close()
  }
}

// The Tasks of the Task Source some report gave Acceptance Evidence for.
export const evidencedTasks = (home: string, source: string) => {
  const db = readState(home)
  if (db === undefined) return new Set<TaskKey>()
  try {
    const evidenced = new Set<TaskKey>()
    if (hasStateTable(db, 'reports')) {
      for (const row of db.prepare("SELECT DISTINCT task FROM reports WHERE source = ? AND evidence <> '[]'").all(source)) {
        evidenced.add(String(row.task as number))
      }
    }
    if (hasStateTable(db, 'task_reports')) {
      for (const row of db.prepare("SELECT DISTINCT task FROM task_reports WHERE source = ? AND evidence <> '[]'").all(source)) {
        evidenced.add(row.task as string)
      }
    }

    return evidenced
  } finally {
    db.close()
  }
}
