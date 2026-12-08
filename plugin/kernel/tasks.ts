// Task kernel: the Tasks of a project, read from its Task Source and put in
// the four groups. Host-agnostic: it knows a workspace directory and nothing
// about who asks.
import { execFile } from 'node:child_process'

import { readProjectConfig } from './config.ts'
import type { ProjectConfig } from './config.ts'
import { compareTaskKeys, displayTaskKey, numericKeysOf, numericTaskKey } from './keys.ts'
import type { TaskKey } from './keys.ts'
import { localMarkdown, localMarkdownSelection } from './local-markdown.ts'
import type { NameSession, Occupant } from './occupancy.ts'

export type { TaskKey } from './keys.ts'

// Explicit Task kind: a regular Task, a Spec container, or a Map container.
export type TaskKind = 'task' | 'spec' | 'map'

// Where a Task lives in its Task Source: a web URL for GitHub Issues, or a
// Workspace-relative path for local Markdown.
export type TaskLocation =
  | { kind: 'url'; url: string }
  | { kind: 'workspace-path'; path: string }

// A non-fatal diagnostic emitted by a Task Source while reading Tasks.
export type TaskDiagnostic = {
  code: string
  message: string
  task?: TaskKey
  paths?: string[]
}

// A Task as the Task Source holds it, before it is grouped: its stable Task
// Key, display text, explicit kind, typed location, and its `parent` and
// `blockedBy` already read from whichever way the source writes them. Only a
// Map View reads its `updatedAt` and `body`.
export type SourceTask = {
  key: TaskKey
  display: string
  number: number | null
  kind: TaskKind
  location: TaskLocation
  title: string
  isOpen: boolean
  closedAt: string | null
  updatedAt: string
  body: string
  labels: string[]
  parent: TaskKey | null
  blockedBy: TaskKey[]
  // True when the source parsed an unresolved, ambiguous, self-referencing, or
  // colliding blocker so the open Task must stay blocked even with no valid
  // blocker Task Key.
  hasInvalidBlocker?: boolean
  // True when a scope diagnostic (ambiguous dual-container attribution or
  // duplicate-number collision) must suppress Pending Closeout on a Spec.
  suppressPendingCloseout?: boolean
  diagnostics?: TaskDiagnostic[]
}

// One Task as the Task Source holds it, with what only its detail shows, and
// the identity of the Task Source holding it.
export type SourceTaskDetail = {
  identity: string
  key: TaskKey
  display: string
  number: number | null
  kind: TaskKind
  location: TaskLocation
  title: string
  isOpen: boolean
  closedAt: string | null
  updatedAt: string
  labels: string[]
  assignees: string[]
  url: string | null
  body: string
  // Optional pre-sectioned description and acceptance criteria provided by a
  // source whose single-pass parser already isolated metadata and comments.
  parsed?: Pick<TaskDetail, 'description' | 'acceptance'>
  diagnostics?: TaskDiagnostic[]
}

// What a Task Source holds: its identity, which names it the same from every
// Workspace sharing the same Task Source entity (or null when a configured
// local Task Source root directory does not exist yet), all its Tasks, open
// and closed, optional project-configured triage waiting labels, and any
// non-fatal source diagnostics.
export type SourceRead = {
  identity: string | null
  tasks: SourceTask[]
  waitingLabels?: string[]
  diagnostics?: TaskDiagnostic[]
}

// Every Task Source answers with all its Tasks, or with one of them; or
// throws a TaskSourceError.
export type TaskSource = {
  read: () => Promise<SourceRead>
  readOne: (key: TaskKey) => Promise<SourceTaskDetail>
}

export type TaskSourceFailure =
  | 'gh-missing'
  | 'unauthenticated'
  | 'offline'
  | 'no-repository'
  | 'broken-symlink'
  | 'unreadable'
  | 'not-directory'
  | 'failed'

export class TaskSourceError extends Error {
  kind: TaskSourceFailure
  constructor(kind: TaskSourceFailure, message: string) {
    super(message)
    this.kind = kind
  }
}

export type Group = 'ready' | 'inProgress' | 'blocked' | 'done'

// A Task as the kernel lists it. `key` is its stable Task Key and `display`
// how it is shown (`#12` for GitHub, `auth/01` for local Markdown); `number`,
// `parent`, `blockers` and `blockedBy` keep the GitHub integer fields for
// backward compatibility while `parentKey`, `blockerKeys` and `blockedByKeys`
// carry canonical Task Keys across every Task Source. `occupant` is the
// Session whose Occupancy holds it, or null, `occupantHost` and
// `occupantShort` its host and its id cut short, as the Deck service names
// them; `isOrphaned` says that Session has ended while the Task is open.
// `hasEvidence` says a report gave Acceptance Evidence for it, open or closed.
export type Task = {
  key: TaskKey
  display: string
  number: number | null
  kind: TaskKind
  location: TaskLocation
  title: string
  isOpen: boolean
  labels: string[]
  parent: number | null
  parentKey: TaskKey | null
  blockers: number[]
  blockerKeys: TaskKey[]
  blockedBy: number[]
  blockedByKeys: TaskKey[]
  closedAt: string | null
  occupant: string | null
  occupantHost: string | null
  occupantShort: string | null
  isOrphaned: boolean
  hasEvidence: boolean
  // Executable: a Task, not a Spec or Map, ready or in progress, held by
  // any Session or none.
  isExecutable: boolean
  diagnostics?: TaskDiagnostic[]
}

// A Spec or a Map: an explicit Spec or Map (even with no Child Tasks yet), or
// any Task that has Child Tasks. `group` is where it would stand as a Task;
// `progress` counts its Child Tasks.
export type Container = Task & {
  kind: 'spec' | 'map'
  // Only an open Spec with at least one Child Task whose Child Tasks are all
  // closed (0/0 never triggers Pending Closeout). This says nothing about
  // acceptance and never changes its Task Status.
  isPendingCloseout: boolean
  group: Group
  children: number[]
  childKeys: TaskKey[]
  progress: { closed: number; inProgress: number; total: number }
  // The closeout check the Panes prefill, Pending Closeout; else null.
  closeoutPrompt: string | null
}

export type TaskList = {
  ok: true
  // When the Task Source was read, in milliseconds since the epoch.
  fetchedAt: number
  // Every Spec and Map, open and closed, in no group.
  containers: Container[]
  groups: Record<Group, Task[]>
  // Exact count of closed Tasks before any truncation of `groups.done`.
  doneTotal: number
  diagnostics?: TaskDiagnostic[]
}

export type TaskListFailure = { ok: false; failure: { kind: TaskSourceFailure; message: string } }

// Default labels that keep an open Task out of "ready": it waits on a person.
const WAITING_LABELS = ['needs-triage', 'needs-info']

const groupOf = (task: Task, waitingLabels: ReadonlySet<string>, hasInvalidBlocker: boolean): Group => {
  if (!task.isOpen) {
    return 'done'
  }
  // Execution Status comes from Occupancy alone: an occupied Task is in
  // progress, blocked or not. A Task waiting on triage or holding an invalid
  // blocker diagnostic is no more startable than a blocked one.
  if (task.occupant !== null) {
    return 'inProgress'
  }
  if (
    task.blockerKeys.length > 0 ||
    hasInvalidBlocker ||
    task.labels.some(label => waitingLabels.has(label.toLowerCase()))
  ) {
    return 'blocked'
  }

  return 'ready'
}

// The Tasks of a read of the Task Source, read at `fetchedAt`, grouped with
// the Occupancies of its open Tasks, `occupants`, by Task Key, their Sessions
// named by `nameSession`, and the Tasks a report gave Acceptance Evidence for,
// `evidenced`.
export const listTasks = (
  source: SourceRead,
  fetchedAt: number,
  occupants: ReadonlyMap<TaskKey, Occupant>,
  evidenced: ReadonlySet<TaskKey>,
  nameSession: NameSession,
): TaskList => {
  const waitingLabels = new Set((source.waitingLabels ?? WAITING_LABELS).map(label => label.toLowerCase()))
  const read = [...source.tasks].sort((a, b) => compareTaskKeys(a.key, b.key))
  const isOpen = new Map(read.map(task => [task.key, task.isOpen]))
  const invalidBlockerKeys = new Set<TaskKey>()
  const suppressedCloseoutKeys = new Set<TaskKey>()
  const tasks = read.map(({ blockedBy, updatedAt, body, hasInvalidBlocker, suppressPendingCloseout, diagnostics, ...task }) => {
    if (hasInvalidBlocker === true) invalidBlockerKeys.add(task.key)
    if (suppressPendingCloseout === true) suppressedCloseoutKeys.add(task.key)
    const occupancy = task.isOpen ? occupants.get(task.key) : undefined
    const named = occupancy === undefined ? undefined : nameSession(occupancy.session, occupancy.host)
    // A parent the source does not hold makes no Spec.
    const parentKey = task.parent !== null && isOpen.has(task.parent) ? task.parent : null
    // A closed Task is blocked by nothing. A blocker the source does not hold
    // (a pull request, another repository's issue) cannot be checked, so it
    // does not block.
    const blockedByKeys = [...new Set(blockedBy.filter(key => isOpen.has(key)))].sort(compareTaskKeys)
    const blockerKeys = task.isOpen ? blockedByKeys.filter(key => isOpen.get(key) === true) : []

    const built: Task = {
      key: task.key,
      display: task.display,
      number: task.number,
      kind: task.kind,
      location: task.location,
      title: task.title,
      isOpen: task.isOpen,
      labels: task.labels,
      parent: parentKey === null ? null : numericTaskKey(parentKey),
      parentKey,
      blockers: numericKeysOf(blockerKeys),
      blockerKeys,
      blockedBy: numericKeysOf(blockedByKeys),
      blockedByKeys,
      closedAt: task.closedAt,
      occupant: occupancy?.session ?? null,
      occupantHost: named?.host ?? null,
      occupantShort: named?.short ?? null,
      isOrphaned: occupancy?.isOrphaned === true,
      hasEvidence: evidenced.has(task.key),
      isExecutable: false,
      ...(diagnostics !== undefined && diagnostics.length > 0 ? { diagnostics } : {}),
    }

    return built
  })

  const groupFor = (task: Task) => groupOf(task, waitingLabels, invalidBlockerKeys.has(task.key))
  const containers: Container[] = []
  const groups: Record<Group, Task[]> = { ready: [], inProgress: [], blocked: [], done: [] }
  for (const task of tasks) {
    const children = tasks.filter(child => child.parentKey === task.key)
    const isContainer = task.kind === 'map' || task.kind === 'spec' || children.length > 0
    if (isContainer) {
      const progress = {
        closed: children.filter(child => !child.isOpen).length,
        inProgress: children.filter(child => groupFor(child) === 'inProgress').length,
        total: children.length,
      }
      const kind: 'spec' | 'map' = task.kind === 'map' ? 'map' : 'spec'
      const isPendingCloseout =
        kind === 'spec' &&
        task.isOpen &&
        !suppressedCloseoutKeys.has(task.key) &&
        progress.total > 0 &&
        progress.closed === progress.total
      const childKeys = children.map(child => child.key)
      containers.push({
        ...task,
        // A Spec or Map is never executed itself.
        isExecutable: false,
        kind,
        isPendingCloseout,
        group: groupFor(task),
        children: numericKeysOf(childKeys),
        childKeys,
        progress,
        closeoutPrompt: isPendingCloseout
          ? closeoutPrompt({ display: task.display, location: task.location, progress })
          : null,
      })
    } else {
      const group = groupFor(task)
      groups[group].push({ ...task, kind: 'task', isExecutable: group === 'ready' || group === 'inProgress' })
    }
  }
  groups.done.sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '') || compareTaskKeys(a.key, b.key))

  return {
    ok: true,
    fetchedAt,
    containers,
    groups,
    doneTotal: groups.done.length,
    ...(source.diagnostics !== undefined && source.diagnostics.length > 0 ? { diagnostics: source.diagnostics } : {}),
  }
}

// The closeout check of a Pending Closeout Spec, which both hosts' Panes
// prefill: a check for the person to decide on, never a request to close the
// Spec. Adapted from the reference project's specComplete template, pinned
// by Spec #1 at 5d90182 (config/prompts/map-advancement.yaml).
const closeoutPrompt = ({
  display,
  location,
  progress,
}: {
  display: string
  location: TaskLocation
  progress: Container['progress']
}) =>
  `请对当前项目的 Spec ${display} 做收尾核对` +
  `${location.kind === 'workspace-path' ? `（路径：${location.path}）` : ''}。Pane 显示 Child Task 已全部关闭` +
  `（${progress.closed}/${progress.total}），这只是触发条件，不是完成或验收通过的证据。\n\n` +
  '先重新读取 Spec 及其全部 Child Task 的正文、评论和当前状态。对照 Spec 的每条用户故事与验收条件，' +
  '逐条核对 Child Task 的交付、最终代码、测试或运行结果，并列出可复核的 Acceptance Evidence 及出处；' +
  '不要只依赖关闭状态或任务自述。说明改动所在的分支、提交或工作区及仓库检查结果，' +
  '区分已验证、未验证和不满足的条目。以“不做”或“重复”关闭的 Child Task，说明原承诺如何满足以及是否有用户确认。\n\n' +
  '在本 Session 中说明核对结论、剩余缺口、对应的 Spec 条目和建议下一步。' +
  '本次只核对并报告，不关闭 Spec，也不自动重开或修改任何 Task；是否关闭 Spec 由用户决定。'

// A Task as its detail shows it: the body split into the description and the
// acceptance criteria, which are the body's checklist items.
export type TaskDetail = Omit<SourceTaskDetail, 'identity' | 'body' | 'parsed'> & {
  description: string
  acceptance: { text: string; isChecked: boolean }[]
}

const CHECKLIST_ITEM = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/

// A heading prefix (`#`–`######`, white space, and optional `*` emphasis with
// its white space), matched once left to right so no two runs of white space
// can share a space.
const HEADING_PREFIX = /^#{1,6}\s+(?:\*+\s*)?/

// Sections of a body the detail draws in its own places: what the Task
// belongs to, what blocks it, its acceptance criteria.
const DRAWN_ELSEWHERE = /^(?:parent|blocked by|acceptance criteria)\b/i

// The Task `key`, with the identity of the Task Source holding it.
export const readTask = async (source: TaskSource, key: TaskKey): Promise<{ identity: string; task: TaskDetail }> => {
  const { identity, body, parsed, diagnostics, ...task } = await source.readOne(key)

  return {
    identity,
    task: {
      ...task,
      ...(parsed ?? describe(body)),
      ...(diagnostics !== undefined && diagnostics.length > 0 ? { diagnostics } : {}),
    },
  }
}

// A body split into its description and its acceptance criteria.
export const describe = (body: string): Pick<TaskDetail, 'description' | 'acceptance'> => {
  const { lines, acceptance } = describedLines(body)
  const description = lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { description, acceptance }
}

// The lines of a body its description is made of, as they stand, each with
// the white space it starts with; and its acceptance criteria.
export const describedLines = (body: string) => {
  const acceptance: TaskDetail['acceptance'] = []
  const kept: string[] = []
  let isDropping = false
  // Whether every line kept so far is blank or only white space: the top of
  // the body.
  let isAtTop = true
  // The fence that opened the code block a line is in.
  let fence: string | undefined
  for (const line of body.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})(.*)$/)
    // A code block is taken as it stands: a heading or a checklist item in
    // it is neither.
    const isCode = fence !== undefined || marker !== null
    if (fence === undefined) {
      fence = marker?.[1]
    } else if (marker !== null && marker[1]!.startsWith(fence) && marker[2]!.trim() === '') {
      fence = undefined
    }
    if (!isCode) {
      const trimmed = line.trimStart()
      const prefix = trimmed.match(HEADING_PREFIX)
      if (prefix !== null) {
        isDropping = DRAWN_ELSEWHERE.test(trimmed.slice(prefix[0].length))
      }
      const item = line.match(CHECKLIST_ITEM)
      if (item !== null) {
        acceptance.push({ text: item[2]!.trim(), isChecked: item[1] !== ' ' })
        continue
      }
      // `Part of #n` and `Blocked by:` say what the Task belongs to and what
      // blocks it only at the top of the body, where the issue tracker doc
      // puts them.
      if (isAtTop && /^\s*(part of #\d+|blocked by:)/i.test(line)) {
        continue
      }
    }
    if (isDropping) {
      continue
    }
    kept.push(line)
    isAtTop &&= line.trim() === ''
  }

  return { lines: kept, acceptance }
}

// The issues of the workspace's GitHub repository, read with the `gh` command
// line in the workspace, as `docs/agents/issue-tracker.md` has it.
const QUERY = `query($owner: String!, $name: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    nameWithOwner
    issues(first: 100, after: $endCursor, states: [OPEN, CLOSED]) {
      nodes {
        number title state closedAt updatedAt url body
        labels(first: 50) { nodes { name } }
        parent { number repository { nameWithOwner } }
        blockedBy(first: 50) { nodes { number repository { nameWithOwner } } }
      }
      pageInfo { hasNextPage endCursor }
    }
  }
}`

// An issue a sub-issue parent or a native dependency points at, which may be
// in another repository.
type IssueRef = { number: number; repository: { nameWithOwner: string } }

type IssueNode = {
  number: number
  title: string
  state: 'OPEN' | 'CLOSED'
  closedAt: string | null
  updatedAt: string
  url?: string
  body: string
  labels: { nodes: { name: string }[] }
  parent: IssueRef | null
  blockedBy: { nodes: IssueRef[] }
}

const gh = (workspace: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile('gh', args, { cwd: workspace, maxBuffer: 256 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error === null) {
        resolve(stdout)
        return
      }
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        reject(new TaskSourceError('gh-missing', 'gh is not installed or not on PATH'))
        return
      }
      const message = stderr.trim() || error.message
      // gh exits with 4 when it needs a login.
      if (error.code === 4 || /gh auth login|not logged in/i.test(message)) {
        reject(new TaskSourceError('unauthenticated', message))
      } else if (/error connecting|dial tcp|no such host|network is unreachable|timeout|could not resolve host/i.test(message)) {
        // "Could not resolve host", not "Could not resolve to an issue": that
        // is a Task that is not there.
        reject(new TaskSourceError('offline', message))
      } else if (/could not determine|no git remotes|not a git repository|none of the git remotes/i.test(message)) {
        reject(new TaskSourceError('no-repository', message))
      } else {
        reject(new TaskSourceError('failed', message))
      }
    })
  })

// The text a body gives under `name`: the section a heading of that name
// opens, up to the next heading, or the rest of a line that starts with it.
const declared = (body: string, name: string): string | undefined => {
  const lines = body.split(/\r?\n/)
  const at = lines.findIndex(line => new RegExp(`^\\s*(#{1,6}\\s*)?\\**${name}\\b`, 'i').test(line))
  if (at === -1) {
    return undefined
  }
  const line = lines[at]!
  if (!/^\s*#/.test(line)) {
    return line.slice(line.search(new RegExp(name, 'i')) + name.length)
  }
  const end = lines.findIndex((other, index) => index > at && /^\s*#{1,6}\s/.test(other))

  return lines.slice(at + 1, end === -1 ? undefined : end).join('\n')
}

// The issues a text points at: `#12`, `owner/repo#12`, or a link ending in
// `/issues/12` or `owner/repo/issues/12`. One that names a repository other
// than `identity` is null: it is not this repository's issue of the same
// number. A Markdown link `[text](link)` on one line whose link is to an issue
// is that one reference, whatever its text says; any other link leaves its
// text's. Its parentheses hold, apart from spaces and tabs, a link and perhaps
// a title after it, `(link "title")`; the link may be in angle brackets,
// `(<a b>)`, or empty. Parentheses that hold anything else are text, and so are the
// brackets before them. Its text may hold brackets nested once, `[#12
// [draft]]`, and escaped ones, `\[` and `\]`, which neither open nor close a
// pair. As GitHub renders it, its text holds no link: in `[see
// [#12](link)](other)` only `[#12](link)` is one, and the rest is text, `other`
// a bare link. An image `![…](…)` in its text is not a link; after an escaped
// `\!` it is one.
//
// It reads as a regular expression would, left to right. A run of the
// characters a repository's name holds, or a link's text or link, is measured
// once and not again from each place inside it. The text of a link to no
// issue is read again for its references, a character a few times at most
// since brackets nest only once, so the time grows with the text's length and
// not with its square.
const references = (text: string, identity: string): (number | null)[] => {
  const reference = (repository: string | undefined, number: string) =>
    repository === undefined || repository.toLowerCase() === identity.toLowerCase() ? Number(number) : null
  const n = text.length
  const isName = (c: string) => /[\w.-]/.test(c)
  // From each place, read right to left: where its run of name characters
  // ends; where the elements of a link's text, and of brackets nested in it,
  // starting there end, and whether a link is among them.
  const nameEnd = new Int32Array(n + 2).fill(n)
  const textEnd = new Int32Array(n + 2).fill(n)
  const nestedEnd = new Int32Array(n + 2).fill(n)
  const holdsLink = new Uint8Array(n + 2)
  // And, for what a link's parentheses hold: where its run of spaces and
  // tabs ends; where its run of characters but those, `)` and a line break
  // ends; the first `<`, `>` or line break; the first `"` or line break; the
  // first `'` or line break; the first `(`, `)` or line break.
  const spaceEnd = new Int32Array(n + 2).fill(n)
  const wordEnd = new Int32Array(n + 2).fill(n)
  const angleAt = new Int32Array(n + 2).fill(n)
  const doubleAt = new Int32Array(n + 2).fill(n)
  const singleAt = new Int32Array(n + 2).fill(n)
  const parenthesisAt = new Int32Array(n + 2).fill(n)
  for (let i = n - 1; i >= 0; i--) {
    const c = text[i]!
    spaceEnd[i] = c === ' ' || c === '\t' ? spaceEnd[i + 1]! : i
    wordEnd[i] = c === ' ' || c === '\t' || c === ')' || c === '\n' ? i : wordEnd[i + 1]!
    angleAt[i] = c === '<' || c === '>' || c === '\n' ? i : angleAt[i + 1]!
    doubleAt[i] = c === '"' || c === '\n' ? i : doubleAt[i + 1]!
    singleAt[i] = c === "'" || c === '\n' ? i : singleAt[i + 1]!
    parenthesisAt[i] = c === '(' || c === ')' || c === '\n' ? i : parenthesisAt[i + 1]!
  }
  // The link a link's parentheses hold, if they open just before `at`:
  // spaces, a link, then perhaps spaces and a title, then spaces and `)`. The
  // link is a run of characters but spaces, or one in `<…>`; the title one in
  // `"…"`, `'…'` or `(…)`, the last holding no parenthesis. Where the link
  // starts and ends, and where `)` is.
  const linkAt = (at: number) => {
    const start = spaceEnd[at]!
    const end = text[start] !== '<' ? wordEnd[start]! : text[angleAt[start + 1]!] === '>' ? angleAt[start + 1]! + 1 : -1
    if (end === -1) return undefined
    let close = spaceEnd[end]!
    const opens = text[close]
    if (close > end && (opens === '"' || opens === "'" || opens === '(')) {
      const titleEnd = (opens === '"' ? doubleAt : opens === "'" ? singleAt : parenthesisAt)[close + 1]!
      close = text[titleEnd] === (opens === '(' ? ')' : opens) ? spaceEnd[titleEnd + 1]! : n
    }
    return text[close] === ')' ? { start, end, close } : undefined
  }
  // Whether a character is escaped: read left to right, a backslash and the
  // character after it are an escape, so in `\\!` the `!` is not escaped.
  const isEscaped = new Uint8Array(n + 1)
  for (let i = 1; i <= n; i++) isEscaped[i] = text[i - 1] === '\\' && !isEscaped[i - 1] ? 1 : 0
  // The elements of a link's text are read after the tables above, for a
  // `[` asks whether the brackets it opens are a link's.
  for (let i = n - 1; i >= 0; i--) {
    const c = text[i]!
    nameEnd[i] = isName(c) ? nameEnd[i + 1]! : i
    if (c === '\\') {
      // An escape: a backslash and any character but a line break.
      const isEscape = i + 1 < n && !/[\n\r\u2028\u2029]/.test(text[i + 1]!)
      textEnd[i] = isEscape ? textEnd[i + 2]! : i
      nestedEnd[i] = isEscape ? nestedEnd[i + 2]! : i
      holdsLink[i] = isEscape ? holdsLink[i + 2]! : 0
    } else if (c === '[') {
      const close = nestedEnd[i + 1]!
      const isPair = text[close] === ']'
      textEnd[i] = isPair ? textEnd[close + 1]! : i
      nestedEnd[i] = i
      const isImage = text[i - 1] === '!' && !isEscaped[i - 1]
      const isLink = isPair && !isImage && text[close + 1] === '(' && linkAt(close + 2) !== undefined
      holdsLink[i] = isPair && (isLink || holdsLink[close + 1]!) ? 1 : 0
    } else if (c === ']' || c === '\n') {
      textEnd[i] = i
      nestedEnd[i] = i
    } else {
      textEnd[i] = textEnd[i + 1]!
      nestedEnd[i] = nestedEnd[i + 1]!
      holdsLink[i] = holdsLink[i + 1]!
    }
  }
  // An issue reference starting at `at`: `/issues/12` or `#12` after an
  // optional `owner/repo`, tried in that order; only `/issues/12` in a link.
  const issueAt = (at: number, isLink: boolean) => {
    const slash = nameEnd[at]!
    const repositoryEnd = slash > at && text[slash] === '/' && nameEnd[slash + 1]! > slash + 1 ? nameEnd[slash + 1]! : undefined
    for (const marker of isLink ? ['/issues/'] : ['/issues/', '#']) {
      for (const start of repositoryEnd === undefined ? [at] : [repositoryEnd, at]) {
        if (!text.startsWith(marker, start)) continue
        const digits = start + marker.length
        let end = digits
        while (end < n && text[end]! >= '0' && text[end]! <= '9') end++
        if (end > digits) {
          return { repository: start === at ? undefined : text.slice(at, start), number: text.slice(digits, end), end }
        }
      }
    }
    return undefined
  }

  const found: (number | null)[] = []
  let at = 0
  while (at < n) {
    if (text[at] === '[') {
      const textClose = textEnd[at + 1]!
      const parentheses = text[textClose] === ']' && text[textClose + 1] === '(' ? linkAt(textClose + 2) : undefined
      if (parentheses !== undefined && !holdsLink[at + 1]) {
        let link: ReturnType<typeof issueAt>
        for (let from = parentheses.start; from < parentheses.end && link === undefined; from++) link = issueAt(from, true)
        if (link !== undefined) found.push(reference(link.repository, link.number))
        // One at a time: a text's references may be more than a call takes
        // as arguments.
        else for (const inText of references(text.slice(at + 1, textClose), identity)) found.push(inText)
        at = parentheses.close + 1
        continue
      }
    }
    const issue = issueAt(at, false)
    if (issue !== undefined) {
      found.push(reference(issue.repository, issue.number))
      at = issue.end
      continue
    }
    at++
  }

  return found
}

type GraphqlPage = {
  data?: {
    repository?: {
      nameWithOwner?: unknown
      issues?: { nodes?: unknown } | null
    } | null
  } | null
  errors?: unknown
}

const graphqlErrors = (payload: unknown): string[] => {
  if (typeof payload !== 'object' || payload === null || !Array.isArray((payload as GraphqlPage).errors)) {
    return []
  }

  return ((payload as GraphqlPage).errors as unknown[])
    .map(error =>
      typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string'
        ? (error as { message: string }).message.trim()
        : '',
    )
    .filter(message => message !== '')
}

const parseIssueRef = (value: unknown, kind: string, graphqlError: string | undefined): IssueRef => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TaskSourceError(
      'failed',
      graphqlError ?? `gh returned a GraphQL response with a malformed ${kind} reference`,
    )
  }
  const ref = value as { number?: unknown; repository?: unknown }
  const repo =
    typeof ref.repository === 'object' && ref.repository !== null && !Array.isArray(ref.repository)
      ? (ref.repository as { nameWithOwner?: unknown }).nameWithOwner
      : undefined
  if (
    typeof ref.number !== 'number' ||
    !Number.isInteger(ref.number) ||
    ref.number < 1 ||
    typeof repo !== 'string' ||
    repo === ''
  ) {
    throw new TaskSourceError(
      'failed',
      graphqlError ?? `gh returned a GraphQL response with a malformed ${kind} reference`,
    )
  }

  return { number: ref.number, repository: { nameWithOwner: repo } }
}

const parseIssueNode = (value: unknown, graphqlError: string | undefined): IssueNode => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TaskSourceError('failed', graphqlError ?? 'gh returned a GraphQL response with a malformed issue')
  }
  const node = value as Record<string, unknown>
  const rawLabels =
    typeof node.labels === 'object' && node.labels !== null && !Array.isArray(node.labels)
      ? (node.labels as { nodes?: unknown }).nodes
      : undefined
  const rawBlockedBy =
    typeof node.blockedBy === 'object' && node.blockedBy !== null && !Array.isArray(node.blockedBy)
      ? (node.blockedBy as { nodes?: unknown }).nodes
      : undefined
  if (
    typeof node.number !== 'number' ||
    !Number.isInteger(node.number) ||
    node.number < 1 ||
    typeof node.title !== 'string' ||
    (node.state !== 'OPEN' && node.state !== 'CLOSED') ||
    (node.closedAt !== null && typeof node.closedAt !== 'string') ||
    typeof node.updatedAt !== 'string' ||
    typeof node.body !== 'string' ||
    !Array.isArray(rawLabels) ||
    !Array.isArray(rawBlockedBy)
  ) {
    throw new TaskSourceError(
      'failed',
      graphqlError ?? 'gh returned a GraphQL response with an issue missing required fields',
    )
  }
  let url: string | undefined
  if (node.url !== undefined) {
    if (typeof node.url !== 'string') {
      throw new TaskSourceError('failed', graphqlError ?? 'gh returned a GraphQL response with an invalid issue URL')
    }
    let parsedUrl: URL
    try {
      parsedUrl = new URL(node.url)
    } catch (error: any) {
      throw new TaskSourceError('failed', graphqlError ?? `gh returned a GraphQL response with an invalid issue URL: ${error.message}`)
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new TaskSourceError('failed', graphqlError ?? `gh returned a GraphQL issue URL with an unsupported scheme: ${node.url}`)
    }
    url = node.url
  }
  const labels: { name: string }[] = []
  for (const label of rawLabels) {
    if (typeof label !== 'object' || label === null || typeof (label as { name?: unknown }).name !== 'string') {
      throw new TaskSourceError('failed', graphqlError ?? 'gh returned a GraphQL response with a malformed label')
    }
    labels.push({ name: (label as { name: string }).name })
  }
  const parent = node.parent === null ? null : parseIssueRef(node.parent, 'parent', graphqlError)
  const blockedBy = rawBlockedBy.map(blocker => parseIssueRef(blocker, 'blockedBy', graphqlError))

  return {
    number: node.number,
    title: node.title,
    state: node.state,
    closedAt: node.closedAt,
    updatedAt: node.updatedAt,
    ...(url === undefined ? {} : { url }),
    body: node.body,
    labels: { nodes: labels },
    parent,
    blockedBy: { nodes: blockedBy },
  }
}

const parseGraphqlPages = (stdout: string): { identity: string; nodes: IssueNode[] } => {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch (error: any) {
    throw new TaskSourceError('failed', `gh returned invalid JSON: ${error.message}`)
  }
  if (!Array.isArray(parsed)) {
    const messages = graphqlErrors(parsed)
    throw new TaskSourceError(
      'failed',
      messages.length > 0
        ? `GitHub GraphQL error: ${messages.join('; ')}`
        : 'gh returned an unexpected GraphQL response: expected a list of pages',
    )
  }
  if (parsed.length === 0) {
    throw new TaskSourceError('failed', 'gh returned an empty GraphQL response')
  }
  const messages = parsed.flatMap(graphqlErrors)
  const graphqlError = messages.length > 0 ? `GitHub GraphQL error: ${messages.join('; ')}` : undefined
  const nodes: IssueNode[] = []
  let identity: string | undefined
  for (const page of parsed) {
    const data = typeof page === 'object' && page !== null ? (page as GraphqlPage).data : undefined
    const repository = typeof data === 'object' && data !== null ? data.repository : undefined
    const nameWithOwner =
      typeof repository === 'object' && repository !== null && typeof repository.nameWithOwner === 'string'
        ? repository.nameWithOwner
        : undefined
    const pageNodes =
      typeof repository === 'object' &&
      repository !== null &&
      typeof repository.issues === 'object' &&
      repository.issues !== null &&
      Array.isArray(repository.issues.nodes)
        ? repository.issues.nodes
        : undefined
    if (nameWithOwner === undefined || nameWithOwner === '' || pageNodes === undefined) {
      throw new TaskSourceError('failed', graphqlError ?? 'gh returned a GraphQL response without repository issues')
    }
    identity ??= nameWithOwner
    for (const node of pageNodes) {
      nodes.push(parseIssueNode(node, graphqlError))
    }
  }

  return { identity: identity!, nodes }
}

const parseViewedIssue = (stdout: string): SourceTaskDetail => {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout)
  } catch (error: any) {
    throw new TaskSourceError('failed', `gh returned invalid JSON: ${error.message}`)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new TaskSourceError('failed', 'gh returned an unexpected issue response: expected an issue object')
  }
  const issue = parsed as Record<string, unknown>
  if (
    typeof issue.number !== 'number' ||
    !Number.isInteger(issue.number) ||
    issue.number < 1 ||
    typeof issue.title !== 'string' ||
    (issue.state !== 'OPEN' && issue.state !== 'CLOSED') ||
    (issue.closedAt !== null && typeof issue.closedAt !== 'string') ||
    typeof issue.updatedAt !== 'string' ||
    typeof issue.body !== 'string' ||
    !Array.isArray(issue.labels) ||
    !Array.isArray(issue.assignees)
  ) {
    throw new TaskSourceError('failed', 'gh returned an issue response missing required fields')
  }
  if (typeof issue.url !== 'string') {
    throw new TaskSourceError('failed', 'gh returned an issue without a valid URL')
  }
  let parsedUrl: URL
  try {
    parsedUrl = new URL(issue.url)
  } catch (error: any) {
    throw new TaskSourceError('failed', `gh returned an issue with an invalid URL: ${error.message}`)
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new TaskSourceError('failed', `gh returned an issue URL with an unsupported scheme: ${issue.url}`)
  }
  // The repository's owner and name, as the issue's link names them.
  const segments = parsedUrl.pathname.split('/').slice(1, 3)
  if (segments.length < 2 || segments[0] === '' || segments[1] === '') {
    throw new TaskSourceError('failed', `gh returned an issue URL without a repository path: ${issue.url}`)
  }
  const labels: string[] = []
  for (const label of issue.labels) {
    if (typeof label !== 'object' || label === null || typeof (label as { name?: unknown }).name !== 'string') {
      throw new TaskSourceError('failed', 'gh returned an issue response with a malformed label')
    }
    labels.push((label as { name: string }).name)
  }
  const assignees: string[] = []
  for (const assignee of issue.assignees) {
    if (
      typeof assignee !== 'object' ||
      assignee === null ||
      typeof (assignee as { login?: unknown }).login !== 'string'
    ) {
      throw new TaskSourceError('failed', 'gh returned an issue response with a malformed assignee')
    }
    assignees.push((assignee as { login: string }).login)
  }

  const key = String(issue.number)

  return {
    identity: segments.join('/'),
    key,
    display: displayTaskKey(key),
    number: issue.number,
    kind: labels.includes('wayfinder:map') ? 'map' : 'task',
    location: { kind: 'url', url: issue.url },
    title: issue.title,
    isOpen: issue.state === 'OPEN',
    closedAt: issue.closedAt,
    updatedAt: issue.updatedAt,
    labels,
    assignees,
    url: issue.url,
    body: issue.body,
  }
}

export const githubIssues = (workspace: string): TaskSource => ({
  readOne: async key => {
    const number = numericTaskKey(key)
    if (number === null) {
      throw new TaskSourceError('failed', `GitHub Issues has no Task ${key}`)
    }
    const stdout = await gh(workspace, [
      'issue',
      'view',
      String(number),
      '--json',
      'number,title,state,closedAt,updatedAt,url,body,labels,assignees',
    ])

    return parseViewedIssue(stdout)
  },
  read: async () => {
    const stdout = await gh(workspace, [
      'api',
      'graphql',
      '--paginate',
      '--slurp',
      '-F',
      'owner={owner}',
      '-F',
      'name={repo}',
      '-f',
      `query=${QUERY}`,
    ])
    const { identity, nodes } = parseGraphqlPages(stdout)
    const tasks: SourceTask[] = nodes.map(node => {
      // A parent or blocker in another repository is not this repository's
      // issue of the same number; it is taken as if GitHub had not given it.
      const parentNumber =
        (node.parent?.repository.nameWithOwner === identity ? node.parent.number : undefined) ??
        // The section's first reference is its parent; one in another
        // repository gives none, and the `Part of` line is read next.
        references(declared(node.body, 'Parent') ?? '', identity)[0] ??
        references(node.body.trimStart().match(/^Part of #\d+/i)?.[0] ?? '', identity)[0] ??
        null
      const nativeBlockers = node.blockedBy.nodes
        .filter(blocker => blocker.repository.nameWithOwner === identity)
        .map(blocker => blocker.number)
      // GitHub's own dependencies first; without any in this repository,
      // the body's, leaving out those in another repository.
      const blockerNumbers =
        nativeBlockers.length > 0
          ? nativeBlockers
          : references(declared(node.body, 'Blocked by') ?? '', identity).filter(
              (number): number is number => number !== null,
            )
      const labels = node.labels.nodes.map(label => label.name)
      const key = String(node.number)

      return {
        key,
        display: displayTaskKey(key),
        number: node.number,
        kind: labels.includes('wayfinder:map') ? 'map' : 'task',
        location: { kind: 'url', url: node.url ?? `https://github.com/${identity}/issues/${node.number}` },
        title: node.title,
        isOpen: node.state === 'OPEN',
        closedAt: node.closedAt,
        updatedAt: node.updatedAt,
        body: node.body,
        labels,
        // A sub-issue first, then the body's `Parent` section, then a `Part
        // of #n` line at its top.
        parent: parentNumber === null ? null : String(parentNumber),
        blockedBy: blockerNumbers.map(String),
      }
    })

    return { identity, tasks }
  },
})

// A Task Source resolved from the project's config, bound to its source target
// (`binding`) so caches, in-flight reads and report attribution stay scoped to
// the active Task Source configuration.
export type SelectedTaskSource = {
  sourceKind: ProjectConfig['taskSource']['type']
  taskPath?: string
  binding: string
  expectedIdentity?: string | null
  source: TaskSource
  settleMode: 'missing-or-closed' | 'closed-only'
}

// Unified config-driven Task Source selector shared by the Deck service and
// read-only inspect (ADR-0007).
export const selectTaskSource = async (
  workspace: string,
  taskSource: ProjectConfig['taskSource'],
): Promise<SelectedTaskSource> => {
  switch (taskSource.type) {
    case 'github-issues':
      return {
        sourceKind: 'github-issues',
        binding: 'github-issues',
        source: githubIssues(workspace),
        settleMode: 'missing-or-closed',
      }
    case 'local-markdown': {
      const { binding, expectedIdentity } = await localMarkdownSelection(workspace, taskSource.path)
      return {
        sourceKind: 'local-markdown',
        taskPath: taskSource.path,
        binding,
        ...(expectedIdentity === undefined ? {} : { expectedIdentity }),
        source: localMarkdown(workspace, taskSource.path),
        settleMode: 'closed-only',
      }
    }
  }
}

// Resolves the Task Source of a Configured Project at `workspace`, throwing
// when the workspace is not configured or its config is malformed.
export const resolveTaskSource = async (workspace: string): Promise<SelectedTaskSource> => {
  const project = await readProjectConfig(workspace)
  if (!project.configured) {
    throw new Error('This workspace is not a Configured Project: .matt-deck/config.json does not exist')
  }

  return selectTaskSource(workspace, project.config.taskSource)
}

export type CachedRead = {
  sourceKind: ProjectConfig['taskSource']['type']
  taskPath?: string
  binding: string
  source: SourceRead
  settleMode: SelectedTaskSource['settleMode']
  fetchedAt: number
  endedAt: number
}

// Whether a completed `SourceRead` matches the selected Task Source target:
// GitHub Issues learns its repository identity from the read itself, whereas
// local Markdown requires an explicit expected identity (ready realpath or
// missing null) so error bindings never match a successful read and ABA
// symlink flips never pass as unchanged.
export const sourceMatchesSelected = (
  selected: Pick<SelectedTaskSource, 'sourceKind' | 'expectedIdentity'>,
  source: Pick<SourceRead, 'identity'>,
): boolean =>
  selected.sourceKind === 'github-issues' ||
  (selected.expectedIdentity !== undefined && source.identity === selected.expectedIdentity)

// Source-bound read cache and report identity tracker: caches a Task Source
// read for `ttlMs` from the time it ended, coalesces concurrent non-refresh
// reads only within the same source binding, and prevents late responses from
// a superseded read or old source binding from poisoning the cache or
// attributing a report to the wrong source.
export const createSourceCache = (resolve: () => Promise<SelectedTaskSource>, ttlMs: number) => {
  type InternalRead = { generation: number; cached: CachedRead }
  let cachedRead: CachedRead | undefined
  let readGeneration = 0
  let settledGeneration = 0
  let inFlight: { generation: number; binding: string; read: Promise<InternalRead> } | undefined
  let knownIdentity: { binding: string; identity: string } | undefined

  const invalidate = () => {
    readGeneration++
    settledGeneration = readGeneration
    cachedRead = undefined
    inFlight = undefined
    knownIdentity = undefined
  }

  const resolveCurrent = async () => {
    try {
      return await resolve()
    } catch (error) {
      invalidate()
      throw error
    }
  }

  const readInternal = async (refresh: boolean, preResolved?: SelectedTaskSource): Promise<InternalRead> => {
    const selected = preResolved ?? (await resolveCurrent())
    const now = Date.now()
    if (cachedRead !== undefined && cachedRead.binding !== selected.binding) {
      cachedRead = undefined
    }
    if (knownIdentity !== undefined && knownIdentity.binding !== selected.binding) {
      knownIdentity = undefined
    }
    if (!refresh) {
      if (inFlight !== undefined && inFlight.binding === selected.binding) {
        return inFlight.read
      }
      if (cachedRead !== undefined && cachedRead.binding === selected.binding && now - cachedRead.endedAt < ttlMs) {
        return { generation: settledGeneration, cached: cachedRead }
      }
    }
    const generation = ++readGeneration
    const promise: Promise<InternalRead> = (async () => {
      try {
        const source = await selected.source.read()
        const cached: CachedRead = {
          sourceKind: selected.sourceKind,
          ...(selected.taskPath === undefined ? {} : { taskPath: selected.taskPath }),
          binding: selected.binding,
          source,
          settleMode: selected.settleMode,
          fetchedAt: now,
          endedAt: Date.now(),
        }
        const current = await resolve().catch(() => undefined)
        if (
          generation > settledGeneration &&
          current?.binding === selected.binding &&
          sourceMatchesSelected(selected, source)
        ) {
          cachedRead = cached
          settledGeneration = generation
          knownIdentity =
            source.identity === null ? undefined : { binding: selected.binding, identity: source.identity }
        }

        return { generation, cached }
      } catch (error) {
        const current = await resolve().catch(() => undefined)
        if (generation > settledGeneration && current?.binding === selected.binding) {
          cachedRead = undefined
          settledGeneration = generation
        }
        throw error
      } finally {
        if (inFlight?.generation === generation) {
          inFlight = undefined
        }
      }
    })()
    inFlight = { generation, binding: selected.binding, read: promise }

    return promise
  }

  const read = async (refresh: boolean): Promise<CachedRead> => (await readInternal(refresh)).cached

  const readVerifiedForReport = async (refresh: boolean, selected: SelectedTaskSource): Promise<SourceRead> => {
    const loaded = await readInternal(refresh, selected)
    const after = await resolveCurrent()
    if (after.binding !== selected.binding || !sourceMatchesSelected(selected, loaded.cached.source)) {
      throw new TaskSourceError('failed', 'Task Source changed while resolving source identity')
    }
    if (loaded.generation < settledGeneration) {
      if (
        !(
          knownIdentity !== undefined &&
          knownIdentity.binding === after.binding &&
          knownIdentity.identity === loaded.cached.source.identity
        )
      ) {
        throw new TaskSourceError('failed', 'Task Source changed while resolving source identity')
      }
    }

    return loaded.cached.source
  }

  // Resolves and validates the Task Source's identity for keeping a report of
  // `task`. Refuses cross-source key mismatches (e.g. a late GitHub numeric
  // report arriving after switching to local Markdown or vice versa). On GitHub
  // Issues it reuses the last observed identity for the same binding so reports
  // survive temporary offline periods; on local Markdown it verifies against a
  // fresh read that the binding did not move mid-flight and that `task` exists
  // without a duplicate-number collision in the current root.
  const identityForReport = async (task: TaskKey): Promise<string | null> => {
    const selected = await resolveCurrent()
    const isNumeric = numericTaskKey(task) !== null
    if (selected.sourceKind === 'github-issues' && !isNumeric) {
      throw new TaskSourceError('failed', `GitHub Issues has no Task ${task}`)
    }
    if (selected.sourceKind === 'local-markdown' && isNumeric) {
      throw new TaskSourceError('failed', `Local Markdown Task Source has no Task ${displayTaskKey(task)}`)
    }
    if (selected.sourceKind === 'github-issues') {
      if (knownIdentity !== undefined && knownIdentity.binding === selected.binding) {
        return knownIdentity.identity
      }
      if (knownIdentity !== undefined && knownIdentity.binding !== selected.binding) {
        knownIdentity = undefined
      }

      return (await readVerifiedForReport(cachedRead?.source.identity === null, selected)).identity
    }

    const source = await readVerifiedForReport(true, selected)
    if (source.identity === null) {
      return null
    }
    const collision = source.diagnostics?.find(diag => diag.code === 'duplicate-task-number' && diag.task === task)
    if (collision !== undefined) {
      throw new TaskSourceError('failed', collision.message)
    }
    if (!source.tasks.some(each => each.key === task)) {
      throw new TaskSourceError('failed', `Local Markdown Task Source has no Task ${task}`)
    }

    return source.identity
  }

  return { read, identityForReport, invalidate }
}
