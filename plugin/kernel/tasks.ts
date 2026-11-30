// Task kernel: the Tasks of a project, read from its Task Source and put in
// the four groups. Host-agnostic: it knows a workspace directory and nothing
// about who asks.
import { execFile } from 'node:child_process'

import type { NameSession, Occupant } from './occupancy.ts'

// A Task as the Task Source holds it, before it is grouped: whether it is a
// Map, its `parent` and `blockedBy` already read from whichever way the
// source writes them. Only a Map View reads its `updatedAt` and `body`.
export type SourceTask = {
  number: number
  title: string
  isOpen: boolean
  closedAt: string | null
  updatedAt: string
  body: string
  labels: string[]
  isMap: boolean
  parent: number | null
  blockedBy: number[]
}

// One Task as the Task Source holds it, with what only its detail shows, and
// the identity of the Task Source holding it.
export type SourceTaskDetail = {
  identity: string
  number: number
  title: string
  isOpen: boolean
  closedAt: string | null
  updatedAt: string
  labels: string[]
  assignees: string[]
  url: string
  body: string
}

// What a Task Source holds: its identity, which names it the same from every
// Workspace of the project (a GitHub repository's owner and name), and all
// its Tasks, open and closed.
export type SourceRead = { identity: string; tasks: SourceTask[] }

// Every Task Source answers with all its Tasks, or with one of them; or
// throws a TaskSourceError.
export type TaskSource = {
  read: () => Promise<SourceRead>
  readOne: (number: number) => Promise<SourceTaskDetail>
}

export type TaskSourceFailure = 'gh-missing' | 'unauthenticated' | 'offline' | 'no-repository' | 'failed'

export class TaskSourceError extends Error {
  kind: TaskSourceFailure
  constructor(kind: TaskSourceFailure, message: string) {
    super(message)
    this.kind = kind
  }
}

export type Group = 'ready' | 'inProgress' | 'blocked' | 'done'

// A Task as the kernel lists it. `parent` is its Spec or Map, `blockers` the
// open Tasks blocking an open one, `blockedBy` every Task it declares a
// Blocking Edge to, closed ones too, by number. `occupant` is the Session
// whose Occupancy holds it, or null, `occupantHost` and `occupantShort` its
// host and its id cut short, as the Deck service names them; `isOrphaned`
// says that Session has ended while the Task is open. `hasEvidence` says a
// report gave Acceptance Evidence for it, open or closed.
export type Task = {
  number: number
  title: string
  isOpen: boolean
  labels: string[]
  parent: number | null
  blockers: number[]
  blockedBy: number[]
  closedAt: string | null
  occupant: string | null
  occupantHost: string | null
  occupantShort: string | null
  isOrphaned: boolean
  hasEvidence: boolean
  // Executable: a Task, not a Spec or Map, ready or in progress, held by
  // any Session or none.
  isExecutable: boolean
}

// A Spec or a Map: a Task with Child Tasks, or a Map with none yet. `group`
// is where it would stand as a Task; `progress` counts its Child Tasks.
export type Container = Task & {
  kind: 'spec' | 'map'
  // Only an open Spec whose Child Tasks are all closed. This says nothing
  // about acceptance and never changes its Task Status.
  isPendingCloseout: boolean
  group: Group
  children: number[]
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
}

export type TaskListFailure = { ok: false; failure: { kind: TaskSourceFailure; message: string } }

// Labels that keep an open Task out of "ready": it waits on a person.
const WAITING_LABELS = ['needs-triage', 'needs-info']

const groupOf = (task: Task): Group => {
  if (!task.isOpen) {
    return 'done'
  }
  // Execution Status comes from Occupancy alone: an occupied Task is in
  // progress, blocked or not. A Task waiting on triage is no more startable
  // than a blocked one, so it stands with them.
  if (task.occupant !== null) {
    return 'inProgress'
  }
  if (task.blockers.length > 0 || task.labels.some(label => WAITING_LABELS.includes(label))) {
    return 'blocked'
  }

  return 'ready'
}

// The Tasks of a read of the Task Source, read at `fetchedAt`, grouped with
// the Occupancies of its open Tasks, `occupants`, by Task number, their
// Sessions named by `nameSession`, and the Tasks a report gave Acceptance
// Evidence for, `evidenced`.
export const listTasks = (
  source: SourceRead,
  fetchedAt: number,
  occupants: ReadonlyMap<number, Occupant>,
  evidenced: ReadonlySet<number>,
  nameSession: NameSession,
): TaskList => {
  const read = [...source.tasks].sort((a, b) => a.number - b.number)
  const isOpen = new Map(read.map(task => [task.number, task.isOpen]))
  const tasks = read.map(({ blockedBy, isMap, updatedAt, body, ...task }) => {
    const occupancy = task.isOpen ? occupants.get(task.number) : undefined
    const named = occupancy === undefined ? undefined : nameSession(occupancy.session, occupancy.host)

    return {
      isMap,
      task: {
        ...task,
        // A parent the source does not hold makes no Spec.
        parent: task.parent !== null && isOpen.has(task.parent) ? task.parent : null,
        // A closed Task is blocked by nothing. A blocker the source does not
        // hold (a pull request, another repository's issue) cannot be checked,
        // so it does not block.
        blockers: task.isOpen ? blockedBy.filter(number => isOpen.get(number) === true).sort((a, b) => a - b) : [],
        blockedBy: blockedBy.filter(number => isOpen.has(number)).sort((a, b) => a - b),
        occupant: occupancy?.session ?? null,
        occupantHost: named?.host ?? null,
        occupantShort: named?.short ?? null,
        isOrphaned: occupancy?.isOrphaned === true,
        hasEvidence: evidenced.has(task.number),
        isExecutable: false,
      } as Task,
    }
  })

  const containers: Container[] = []
  const groups: Record<Group, Task[]> = { ready: [], inProgress: [], blocked: [], done: [] }
  for (const { isMap, task } of tasks) {
    const children = tasks.filter(child => child.task.parent === task.number).map(child => child.task)
    if (isMap || children.length > 0) {
      const progress = {
        closed: children.filter(child => !child.isOpen).length,
        inProgress: children.filter(child => groupOf(child) === 'inProgress').length,
        total: children.length,
      }
      const kind = isMap ? 'map' : 'spec'
      const isPendingCloseout = kind === 'spec' && task.isOpen && progress.closed === progress.total
      containers.push({
        ...task,
        // A Spec or Map is never executed itself.
        isExecutable: false,
        kind,
        isPendingCloseout,
        group: groupOf(task),
        children: children.map(child => child.number),
        progress,
        closeoutPrompt: isPendingCloseout ? closeoutPrompt({ number: task.number, progress }) : null,
      })
    } else {
      const group = groupOf(task)
      groups[group].push({ ...task, isExecutable: group === 'ready' || group === 'inProgress' })
    }
  }
  groups.done.sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? ''))

  return { ok: true, fetchedAt, containers, groups }
}

// The closeout check of a Pending Closeout Spec, which both hosts' Panes
// prefill: a check for the person to decide on, never a request to close the
// Spec. Adapted from the reference project's specComplete template, pinned
// by Spec #1 at 5d90182 (config/prompts/map-advancement.yaml).
const closeoutPrompt = ({ number, progress }: { number: number; progress: Container['progress'] }) =>
  `请对当前项目的 Spec #${number} 做收尾核对。Pane 显示 Child Task 已全部关闭` +
  `（${progress.closed}/${progress.total}），这只是触发条件，不是完成或验收通过的证据。\n\n` +
  '先重新读取 Spec 及其全部 Child Task 的正文、评论和当前状态。对照 Spec 的每条用户故事与验收条件，' +
  '逐条核对 Child Task 的交付、最终代码、测试或运行结果，并列出可复核的 Acceptance Evidence 及出处；' +
  '不要只依赖关闭状态或任务自述。说明改动所在的分支、提交或工作区及仓库检查结果，' +
  '区分已验证、未验证和不满足的条目。以“不做”或“重复”关闭的 Child Task，说明原承诺如何满足以及是否有用户确认。\n\n' +
  '在本 Session 中说明核对结论、剩余缺口、对应的 Spec 条目和建议下一步。' +
  '本次只核对并报告，不关闭 Spec，也不自动重开或修改任何 Task；是否关闭 Spec 由用户决定。'

// A Task as its detail shows it: the body split into the description and the
// acceptance criteria, which are the body's checklist items.
export type TaskDetail = Omit<SourceTaskDetail, 'identity' | 'body'> & {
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

// The Task `number`, with the identity of the Task Source holding it.
export const readTask = async (source: TaskSource, number: number): Promise<{ identity: string; task: TaskDetail }> => {
  const { identity, body, ...task } = await source.readOne(number)

  return { identity, task: { ...task, ...describe(body) } }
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
        number title state closedAt updatedAt body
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

  return {
    identity: segments.join('/'),
    number: issue.number,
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
  readOne: async number => {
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
    const tasks = nodes.map(node => {
        // A parent or blocker in another repository is not this
        // repository's issue of the same number; it is taken as if GitHub
        // had not given it.
        const parent = node.parent?.repository.nameWithOwner === identity ? node.parent.number : undefined
        const blockers = node.blockedBy.nodes
          .filter(blocker => blocker.repository.nameWithOwner === identity)
          .map(blocker => blocker.number)

        return {
          number: node.number,
          title: node.title,
          isOpen: node.state === 'OPEN',
          closedAt: node.closedAt,
          updatedAt: node.updatedAt,
          body: node.body,
          labels: node.labels.nodes.map(label => label.name),
          isMap: node.labels.nodes.some(label => label.name === 'wayfinder:map'),
          // A sub-issue first, then the body's `Parent` section, then a `Part
          // of #n` line at its top.
          parent:
            parent ??
            // The section's first reference is its parent; one in another
            // repository gives none, and the `Part of` line is read next.
            references(declared(node.body, 'Parent') ?? '', identity)[0] ??
            references(node.body.trimStart().match(/^Part of #\d+/i)?.[0] ?? '', identity)[0] ??
            null,
          // GitHub's own dependencies first; without any in this repository,
          // the body's, leaving out those in another repository.
          blockedBy:
            blockers.length > 0
              ? blockers
              : references(declared(node.body, 'Blocked by') ?? '', identity).filter(number => number !== null),
        }
      })

    return { identity, tasks }
  },
})
