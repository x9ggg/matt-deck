// Task kernel: Occupancy, kept in the local state (ADR-0005) by the identity
// of the Task Source, so every Workspace of a project shares it, and the
// heartbeats of the Sessions holding it.
// Host-agnostic: it knows a home directory, a Task Source's identity and
// Sessions by their ids.
import { statSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { compareTaskKeys, displayTaskKey, isCanonicalTaskKey, numericTaskKey } from './keys.ts'
import type { TaskKey } from './keys.ts'
import { hasStateTable, openState, readState, statePath } from './state.ts'
import type { SourceRead, SourceTask } from './tasks.ts'

// How the Deck service names a Session in its answers: its host and its id
// cut short, from the host its heartbeat recorded, null where none did.
export type NameSession = (session: string, host: string | null) => { host: string; short: string }

// An Occupancy as the local state holds it: the Session holding it, the host
// that Session's heartbeat recorded, if any, and whether it is Orphaned.
export type Occupant = { session: string; host: string | null; isOrphaned: boolean }

// How old a Session's last heartbeat may be before its Occupancies are
// Orphaned: a Session that vanished without ending shows within minutes.
// The Sessions beat a few times as often.
const ORPHANED_AFTER_MS = 180_000

const occupantsIn = (db: DatabaseSync, source: string, now: number) => {
  // Older state may predate heartbeats, hosts, or text-key tables. A missing
  // Session has never beat.
  const sessions = hasStateTable(db, 'sessions')
    ? 'sessions'
    : '(SELECT NULL AS session, NULL AS beat_at, NULL AS is_ended)'
  const hosts = hasStateTable(db, 'session_hosts') ? 'session_hosts' : '(SELECT NULL AS session, NULL AS host)'
  const toOccupant = (row: Record<string, unknown>): Occupant => ({
    session: row.session as string,
    host: row.host as string | null,
    isOrphaned: row.beat_at === null || row.is_ended === 1 || now - (row.beat_at as number) > ORPHANED_AFTER_MS,
  })
  const entries: [TaskKey, Occupant][] = []
  if (hasStateTable(db, 'occupancies')) {
    const rows = db
      .prepare(
        `SELECT task, occupancies.session AS session, beat_at, is_ended, host FROM occupancies LEFT JOIN ${sessions} USING (session) LEFT JOIN ${hosts} USING (session) WHERE source = ? ORDER BY task`,
      )
      .all(source)
    for (const row of rows) {
      entries.push([String(row.task as number), toOccupant(row)])
    }
  }
  if (hasStateTable(db, 'task_occupancies')) {
    const rows = db
      .prepare(
        `SELECT task, task_occupancies.session AS session, beat_at, is_ended, host FROM task_occupancies LEFT JOIN ${sessions} USING (session) LEFT JOIN ${hosts} USING (session) WHERE source = ? ORDER BY task`,
      )
      .all(source)
    for (const row of rows) {
      entries.push([row.task as string, toOccupant(row)])
    }
  }
  entries.sort(([a], [b]) => compareTaskKeys(a, b))

  return new Map<TaskKey, Occupant>(entries)
}

// Read without releasing closed Tasks or creating a state file.
export const readOccupancies = (home: string, source: string, now: number) => {
  const db = readState(home)
  if (db === undefined) return new Map<TaskKey, Occupant>()
  try {
    return occupantsIn(db, source, now)
  } finally {
    db.close()
  }
}

export type SourceKind = 'github-issues' | 'local-markdown'

export type ParsedTaskReference =
  | { kind: 'key'; task: TaskKey; repository?: string }
  | { kind: 'path'; path: string }
  | { kind: 'bare-number'; raw: string }

export type ResolvedTaskReference =
  | { ok: true; task: SourceTask }
  | { ok: false; kind: 'no-reference' | 'not-open'; task?: TaskKey; message: string }

// Formats a Workspace-relative path for the first line of an Execute Prompt so
// both Claude Code and Codex submit hooks parse it back verbatim: paths with
// white space, quotes, backslashes, or full-width punctuation are double-quoted.
export const formatExecutePath = (path: string): string =>
  /[\s"'\\。，；：！？]/.test(path) ? `"${path.replace(/([\\"])/g, '\\$1')}"` : path

// Punctuation that may follow a Task reference without being part of it;
// the full-width kind is never part of a link either, so it ends one even
// where text follows it with no space.
const AFTER_REFERENCE = new Set('.,;:!?。，；：！？')
const FULL_WIDTH = /[。，；：！？]/
// A Task by its number, `#12` or `12`: the word ends there, or with
// punctuation alone, or full-width punctuation follows it whatever comes
// after; `12.5`, `12:30` or `#12.md` is no reference. An issue of
// github.com by its link,
// `https://github.com/owner/name/issues/12`, with a `/`, a query or a
// fragment after it if any. Each is read in a time that grows with its
// length alone: no part of it can match in more than one way.
const BY_NUMBER = /^#?(\d+)(?:[.,;:!?]*$|[。，；：！？])/
const BY_LINK = /^https:\/\/github\.com\/([^/\s?#]+\/[^/\s?#]+)\/issues\/(\d+)\/?(?:[?#]\S*)?$/
const BARE_NUMBER_EXACT = /^#?\d+$/
const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const WINDOWS_DRIVE = /^[A-Za-z]:/
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i

// Extracts the first argument token of a local Markdown implement call,
// supporting single- and double-quoted paths with spaces while running in
// linear time.
const extractLocalToken = (text: string): { token: string; word: string; wasQuoted: boolean } | undefined => {
  const first = text.trimStart()
  if (first === '') return undefined
  const open = first[0]!
  if (open === '"' || open === "'") {
    let value = ''
    let close = -1
    for (let i = 1; i < first.length; i++) {
      const ch = first[i]!
      if (ch === '\n' || ch === '\r') return undefined
      if (open === '"' && ch === '\\' && i + 1 < first.length && (first[i + 1] === '"' || first[i + 1] === '\\')) {
        value += first[i + 1]!
        i++
        continue
      }
      if (ch === open) {
        close = i
        break
      }
      value += ch
    }
    if (close === -1 || value === '') return undefined
    const next = first[close + 1]
    if (next !== undefined && !/\s/.test(next) && !AFTER_REFERENCE.has(next)) {
      return undefined
    }
    return { token: value, word: first.slice(0, close + 1), wasQuoted: true }
  }
  const word = first.slice(0, first.search(/\s|$/))
  if (word === '') return undefined
  const cut = word.search(FULL_WIDTH)
  let end = cut === -1 ? word.length : cut
  while (end > 0 && AFTER_REFERENCE.has(word[end - 1]!)) end--
  const token = word.slice(0, end)
  return token === '' ? undefined : { token, word, wasQuoted: false }
}

const looksLikeLocalPath = (token: string, taskPath?: string): boolean => {
  if (URL_SCHEME.test(token)) return false
  if (token.startsWith('./') || /\.md$/i.test(token)) return true
  const firstSlash = token.indexOf('/')
  if (firstSlash !== -1 && token.indexOf('/', firstSlash + 1) !== -1) return true
  return taskPath !== undefined && token.startsWith(`${taskPath}/`)
}

const normalizeWorkspaceRelativePath = (raw: string): string | undefined => {
  if (raw === '' || raw.trim() !== raw || raw.endsWith('/')) return undefined
  if (CONTROL_CHARS.test(raw) || raw.startsWith('\\') || WINDOWS_DRIVE.test(raw)) return undefined
  if (raw.startsWith('/') || raw.startsWith('~')) return undefined
  const segments = raw.split('/').filter(segment => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.some(segment => segment === '..')) return undefined
  return segments.join('/')
}

// Unified Task reference parser shared by Claude Code (`deck_occupy`) and Codex
// (`deck_prompt_submitted`). On GitHub Issues it reads `#12`, `12`, or a
// github.com issue link. On local Markdown it reads only full canonical scoped
// Task Keys (e.g. `auth/01`, `issues/01`) or Workspace-relative paths (quoted
// or with `./` prefix), explicitly rejecting bare numbers (`01`, `#01`).
export const parseTaskReference = (
  text: string,
  sourceKind: SourceKind = 'github-issues',
  taskPath?: string,
): ParsedTaskReference | undefined => {
  if (sourceKind === 'github-issues') {
    const first = text.trimStart()
    const word = first.slice(0, first.search(/\s|$/))
    const byNumber = BY_NUMBER.exec(word)
    if (byNumber !== null) return { kind: 'key', task: String(Number(byNumber[1])) }
    const cut = word.search(FULL_WIDTH)
    let end = cut === -1 ? word.length : cut
    while (end > 0 && AFTER_REFERENCE.has(word[end - 1]!)) end--
    const byLink = BY_LINK.exec(word.slice(0, end))
    return byLink === null ? undefined : { kind: 'key', task: String(Number(byLink[2])), repository: byLink[1] }
  }

  const extracted = extractLocalToken(text)
  if (extracted === undefined) return undefined
  const { token, word, wasQuoted } = extracted
  if ((!wasQuoted && BY_NUMBER.test(word)) || (wasQuoted && BARE_NUMBER_EXACT.test(token))) {
    return { kind: 'bare-number', raw: token }
  }
  if (isCanonicalTaskKey(token) && numericTaskKey(token) === null) {
    return { kind: 'key', task: token }
  }
  if (looksLikeLocalPath(token, taskPath)) {
    const normalized = normalizeWorkspaceRelativePath(token)
    return normalized === undefined ? undefined : { kind: 'path', path: normalized }
  }
  return undefined
}

export const bareNumberMessage = (raw: string) =>
  `Bare task number ${JSON.stringify(raw)} is not supported for local Markdown; use an indexed Workspace-relative path or full Task Key`

// Resolves a parsed Task reference against a read of the Task Source.
// On local Markdown, path references match ONLY exact indexed Workspace-relative
// paths: stale or renamed paths fail with refresh guidance and never silently
// rebind to another Task.
export const resolveTaskReference = (parsed: ParsedTaskReference, source: SourceRead): ResolvedTaskReference => {
  if (parsed.kind === 'bare-number') {
    return { ok: false, kind: 'no-reference', message: bareNumberMessage(parsed.raw) }
  }
  if (parsed.kind === 'path') {
    const collision = source.diagnostics?.find(
      diag => diag.code === 'duplicate-task-number' && diag.paths?.includes(parsed.path),
    )
    if (collision !== undefined) {
      return {
        ok: false,
        kind: 'not-open',
        ...(collision.task === undefined ? {} : { task: collision.task }),
        message: collision.message,
      }
    }
    const found = source.tasks.find(
      each => each.location.kind === 'workspace-path' && each.location.path === parsed.path,
    )
    if (source.identity === null || found === undefined) {
      return {
        ok: false,
        kind: 'not-open',
        message: `Path ${JSON.stringify(parsed.path)} does not match any indexed Task; refresh the Task list and try again`,
      }
    }
    if (!found.isOpen) {
      return { ok: false, kind: 'not-open', task: found.key, message: `${found.display} is closed` }
    }
    return { ok: true, task: found }
  }

  const label = displayTaskKey(parsed.task)
  // GitHub takes a repository's owner and name in any case.
  if (
    source.identity !== null &&
    parsed.repository !== undefined &&
    parsed.repository.toLowerCase() !== source.identity.toLowerCase()
  ) {
    return {
      ok: false,
      kind: 'not-open',
      task: parsed.task,
      message: `${label} of ${parsed.repository} is not a Task of the Task Source, ${source.identity}`,
    }
  }
  const found = source.tasks.find(each => each.key === parsed.task)
  if (source.identity === null || found === undefined || !found.isOpen) {
    const collision = source.diagnostics?.find(
      diag => diag.code === 'duplicate-task-number' && diag.task === parsed.task,
    )
    const message =
      collision !== undefined
        ? collision.message
        : found === undefined
          ? `the Task Source has no Task ${label}`
          : `${label} is closed`
    return { ok: false, kind: 'not-open', task: parsed.task, message }
  }
  return { ok: true, task: found }
}

// The Task references a prompt runs `call`, the host's call of implement, on:
// each line that begins with the call and a Task reference after it. Any line
// counts: the host appends a prompt filled in to the draft before it.
export const implementedTasks = (
  prompt: string,
  call: string,
  sourceKind: SourceKind = 'github-issues',
  taskPath?: string,
): ParsedTaskReference[] =>
  prompt.split(/\r?\n/).flatMap(line => {
    const rest = line.startsWith(call) ? line.slice(call.length) : ''
    const parsed = /^\s/.test(rest) ? parseTaskReference(rest, sourceKind, taskPath) : undefined
    return parsed === undefined || parsed.kind === 'bare-number' ? [] : [parsed]
  })

// Records a heartbeat of `session` at `now`, in the host `host`: the Session
// runs, and its Occupancies are held, an ended one's again too.
export const beat = (home: string, session: string, now: number, host: string) => {
  const db = openState(home)
  try {
    db.prepare('INSERT OR REPLACE INTO sessions VALUES (?, ?, 0)').run(session, now)
    db.prepare('INSERT OR REPLACE INTO session_hosts VALUES (?, ?)').run(session, host)
  } finally {
    db.close()
  }
}

// Records that `session` has ended: its Occupancies of open Tasks are
// Orphaned from now.
export const endSession = (home: string, session: string, now: number) => {
  const db = openState(home)
  try {
    db.prepare(
      'INSERT INTO sessions VALUES (?, ?, 1) ON CONFLICT (session) DO UPDATE SET is_ended = 1',
    ).run(session, now)
  } finally {
    db.close()
  }
}

// Records `session`'s Occupancy of the Task `task`, unless another Session
// holds one; the Occupancy `takeOverFrom` holds, the Session the person
// confirmed taking the Task over from, moves to `session`. One that passed
// to a third Session since stays with it. Answers the Session that holds
// the Task now, and whether that Occupancy is Orphaned at `now`.
export const occupy = (
  home: string,
  source: string,
  task: TaskKey,
  session: string,
  now: number,
  takeOverFrom: string | undefined,
) => {
  const num = numericTaskKey(task)
  const table = num !== null ? 'occupancies' : 'task_occupancies'
  const keyValue = num !== null ? num : task
  const db = openState(home)
  try {
    if (takeOverFrom !== undefined) {
      db.prepare(`UPDATE ${table} SET session = ?, occupied_at = ? WHERE source = ? AND task = ? AND session = ?`).run(
        session,
        now,
        source,
        keyValue,
        takeOverFrom,
      )
    }
    db.prepare(`INSERT OR IGNORE INTO ${table} VALUES (?, ?, ?, ?)`).run(source, keyValue, session, now)

    return occupantsIn(db, source, now).get(task)!
  } finally {
    db.close()
  }
}

// Releases the Occupancy `session` holds of the Task `task`; answers whether
// it held one. One that passed to another Session since stays with it.
export const release = (home: string, source: string, task: TaskKey, session: string) => {
  if (statSync(statePath(home), { throwIfNoEntry: false }) === undefined) {
    return false
  }
  const num = numericTaskKey(task)
  const table = num !== null ? 'occupancies' : 'task_occupancies'
  const keyValue = num !== null ? num : task
  const db = openState(home)
  try {
    return (
      db.prepare(`DELETE FROM ${table} WHERE source = ? AND task = ? AND session = ?`).run(source, keyValue, session)
        .changes > 0
    )
  } finally {
    db.close()
  }
}

// The Occupancies of the Task Source's open Tasks, `open`, by Task Key, as a
// read begun at `readAt` found them, each Orphaned at `now` when its Session
// has ended, has not beaten for too long, or never beat. Without
// `releaseOnly`, those of every Task outside `open` are released (closed or
// no longer in the source); with `releaseOnly`, only Tasks explicitly read as
// closed are released so temporarily absent local files keep their Occupancy.
// One recorded after the read began stays: it was recorded on a later read,
// which found its Task open.
export const settleOccupancies = (
  home: string,
  source: string,
  open: readonly TaskKey[],
  readAt: number,
  now: number,
  releaseOnly?: ReadonlySet<TaskKey>,
) => {
  const db = openState(home)
  try {
    const openSet = new Set(open)
    const held = occupantsIn(db, source, now)
    const releaseInt = db.prepare('DELETE FROM occupancies WHERE source = ? AND task = ? AND occupied_at <= ?')
    const releaseText = db.prepare('DELETE FROM task_occupancies WHERE source = ? AND task = ? AND occupied_at <= ?')
    for (const task of [...held.keys()]) {
      const shouldRelease = releaseOnly === undefined ? !openSet.has(task) : releaseOnly.has(task)
      if (shouldRelease) {
        held.delete(task)
        const num = numericTaskKey(task)
        if (num !== null) {
          releaseInt.run(source, num, readAt)
        } else {
          releaseText.run(source, task, readAt)
        }
      }
    }

    return held
  } finally {
    db.close()
  }
}
