// Task kernel: what the configure skill needs to know before it asks the
// user anything.
import { lstat, open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { localMarkdownPathProblem, normalizeLocalMarkdownPath, readProjectConfig } from './config.ts'
import { hostCopies, installedPlugins, readAll } from './skills.ts'
import type { ProjectConfig, TaskSourceConfig } from './config.ts'

const ISSUE_TRACKER_DOC = 'docs/agents/issue-tracker.md'
const DEFAULT_LOCAL_MARKDOWN_PATH = '.scratch'

const CODE_FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const PLACEHOLDER_SEGMENT = /^(?:<[^/>]+>|\{[^/}]+\}|\[[^/\]]+\]|\*)$/
const HAS_PLACEHOLDER = /<[^/>]+>|\{[^/}]+\}|\[[^/\]]+\]|\*/

type CodeFence = { char: string; length: number; lang: string }

const updateCodeFence = (
  line: string,
  fence: CodeFence | undefined,
): { nextFence: CodeFence | undefined; isFenceLine: boolean } => {
  const marker = CODE_FENCE.exec(line)
  if (fence !== undefined) {
    if (
      marker !== null &&
      marker[1]![0] === fence.char &&
      marker[1]!.length >= fence.length &&
      marker[2]!.trim() === ''
    ) {
      return { nextFence: undefined, isFenceLine: true }
    }
    return { nextFence: fence, isFenceLine: false }
  }
  if (marker !== null && !(marker[1]![0] === '`' && marker[2]!.includes('`'))) {
    const lang = marker[2]!.trim().split(/\s+/)[0] ?? ''
    return { nextFence: { char: marker[1]![0]!, length: marker[1]!.length, lang }, isFenceLine: true }
  }
  return { nextFence: undefined, isFenceLine: false }
}

const ifExists = async <T>(read: () => Promise<T>): Promise<T | undefined> => {
  try {
    return await read()
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      return undefined
    }
    throw error
  }
}

export type DirectoryState = 'ready' | 'missing' | 'broken-symlink' | 'not-directory' | 'unreadable' | 'failed'

const mapDirectoryError = (error: any, viaSymlink: boolean): DirectoryState => {
  const code = error?.code
  if (code === 'ELOOP' || (viaSymlink && code === 'ENOENT')) {
    return 'broken-symlink'
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return 'unreadable'
  }
  if (code === 'ENOTDIR') {
    return 'not-directory'
  }
  return 'failed'
}

// Checks whether a validated relative local-markdown directory under
// `workspace` is ready, not created yet (`missing`), or unusable, without
// throwing on filesystem problems.
const inspectDirectoryState = async (workspace: string, taskPath: string): Promise<DirectoryState> => {
  const segments = taskPath.split('/')
  let current = workspace
  for (const segment of segments) {
    current = join(current, segment)
    let lstats
    try {
      lstats = await lstat(current)
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return 'missing'
      }
      return mapDirectoryError(error, false)
    }
    if (lstats.isSymbolicLink()) {
      let targetStats
      try {
        targetStats = await stat(current)
      } catch (error: any) {
        return mapDirectoryError(error, true)
      }
      if (!targetStats.isDirectory()) {
        return 'not-directory'
      }
    } else if (!lstats.isDirectory()) {
      return 'not-directory'
    }
  }

  let realRoot: string
  try {
    realRoot = await realpath(current)
  } catch (error: any) {
    return mapDirectoryError(error, true)
  }

  try {
    await readdir(realRoot)
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return 'missing'
    }
    return mapDirectoryError(error, false)
  }

  return 'ready'
}

export type LocalMarkdownCandidate = {
  path: string
  evidence: string
  directoryState: DirectoryState
}

export type LocalMarkdownInvalidPath = {
  path: string
  evidence: string
  reason: string
}

type ExistingTaskSourceSummary =
  | { type: 'github-issues' }
  | { type: 'local-markdown'; path: string; directoryState: DirectoryState }

type DocTaskSourceSummary =
  | { type: 'github-issues' }
  | {
      type: 'local-markdown'
      path: string
      pathSource: 'default' | 'doc'
      pathEvidence?: string
      directoryState: DirectoryState
    }

export type TaskSourceConflict =
  | {
      kind: 'multiple-doc-paths'
      candidates: LocalMarkdownCandidate[]
      invalidPaths?: LocalMarkdownInvalidPath[]
      existing?: ExistingTaskSourceSummary
    }
  | {
      kind: 'invalid-doc-path'
      invalidPaths: LocalMarkdownInvalidPath[]
      defaultPath: string
      defaultDirectoryState: DirectoryState
      existing?: ExistingTaskSourceSummary
    }
  | {
      kind: 'existing-config'
      doc: DocTaskSourceSummary
      existing: ExistingTaskSourceSummary
    }

// The tracker named by the Matt issue tracker doc, as its heading writes it
// (`# Issue tracker: GitHub` or `# Issue tracker: Local Markdown`), and the
// Task Source it maps to. `tracker` is null when the doc exists but its heading
// names none; `type` is null when there is no Task Source to prefill. For Local
// Markdown, `path` is `.scratch` by default or the doc's unique valid custom
// relative directory (with `pathEvidence`), or null when the doc names multiple
// or invalid paths (detailed in `conflict`). `conflict` is also present when
// the doc prefill disagrees with the existing project config.
type TaskSourcePrefill =
  | {
      doc: string
      tracker: string | null
      type: null
    }
  | {
      doc: string
      tracker: string
      type: 'github-issues'
      conflict?: Extract<TaskSourceConflict, { kind: 'existing-config' }>
    }
  | {
      doc: string
      tracker: string
      type: 'local-markdown'
      path: string
      pathSource: 'default' | 'doc'
      pathEvidence?: string
      directoryState: DirectoryState
      conflict?: Extract<TaskSourceConflict, { kind: 'existing-config' }>
    }
  | {
      doc: string
      tracker: string
      type: 'local-markdown'
      path: null
      pathSource: null
      conflict: Extract<TaskSourceConflict, { kind: 'multiple-doc-paths' | 'invalid-doc-path' }>
    }

type RawCandidateKind =
  | 'explicit'
  | 'layout-placeholder'
  | 'layout-standalone'
  | 'layout-issues-dir'
  | 'layout-concrete-container'
  | 'layout-concrete-issues'
  | 'tree'

type RawCandidate = {
  raw: string
  evidence: string
  kind: RawCandidateKind
}

const trimUnquotedPath = (token: string) => {
  let result = token.replace(/^[("'[\u2018\u201c（【]+/, '')
  result = result.replace(/[,;:!?"'\]）)】，。\u2019\u201d]+$/, '')
  // Strip trailing sentence periods while preserving `.`, `..`, and `.../..`.
  while (result.endsWith('.') && result !== '.' && result !== '..' && !result.endsWith('/..')) {
    result = result.slice(0, -1)
  }
  return result
}

const WINDOWS_DRIVE_PREFIX = /^[A-Za-z]:[\\/]/
const SHELL_COMMAND_PREFIX =
  /^(?:mkdir|git|cd|ls|cp|mv|rm|touch|cat|echo|find|rg|grep|sed|awk|head|tail|code|open|vim|nvim|nano|gh|node|npm|npx|pnpm|yarn|python|python3|sh|bash|zsh)\s+/i
const TICKET_FIELD_PREFIX =
  /^(?:status|type|parent|blocked\s+by|labels?|priority|assignee|assignees|updated|closed|created)\s*:/i
const CLI_FLAG_TOKEN = /\s--?[A-Za-z0-9]/
const TREE_FENCE_LANG = /^(?:|text|txt|plain|plaintext|tree)$/i
const FOLLOWING_DIR_WORD = /^\s*(?:directory|folder|dir|目录)/i
const CONTRAST_STOP = /\b(?:instead\s+of|rather\s+than|not\s+(?:in|under|at))\b|(?:而非|而不是)/i

// True when `token` contains markdown heading syntax, field colons, shell
// commands/operators, or CLI flags that cannot be a task root path.
const isDisallowedPathSyntax = (token: string): boolean => {
  if (token === '' || token.startsWith('#') || token.startsWith('-')) {
    return true
  }
  const withoutDrive = WINDOWS_DRIVE_PREFIX.test(token) ? token.slice(2) : token
  if (/[:;|&=$?!*<>{}]/.test(withoutDrive)) {
    return true
  }
  if (SHELL_COMMAND_PREFIX.test(token) || CLI_FLAG_TOKEN.test(token)) {
    return true
  }
  return false
}

// True when `token` carries an explicit filesystem path cue (`/`, `\`, leading
// `.`, leading `~`, or Windows drive prefix) rather than a bare prose word.
const hasDirectoryPathCue = (token: string): boolean =>
  token.includes('/') ||
  token.includes('\\') ||
  token.startsWith('.') ||
  token.startsWith('~') ||
  WINDOWS_DRIVE_PREFIX.test(token)

// If `token` matches a Matt skills Local Markdown layout path (e.g.
// `<root>/<feature>/spec.md`, `<root>/<feature>/map.md`,
// `<root>/<feature>/issues/<NN>-<slug>.md`, or `<root>/issues/<NN>-<slug>.md`),
// returns the `<root>` prefix and classification; otherwise undefined.
const parseLayoutToken = (
  token: string,
): { root: string; kind: Exclude<RawCandidateKind, 'explicit' | 'tree'> } | undefined => {
  if (token === '' || URL_SCHEME.test(token)) {
    return undefined
  }
  const hasLeadingSlash = token.startsWith('/')
  const stripped = token.replace(/\/+$/, '')
  if (stripped === '') {
    return undefined
  }
  const segments = stripped.split('/')

  const acceptRoot = (
    prefix: string,
    kind: Exclude<RawCandidateKind, 'explicit' | 'tree'>,
  ): { root: string; kind: Exclude<RawCandidateKind, 'explicit' | 'tree'> } | undefined => {
    if (prefix === '' && !hasLeadingSlash) {
      return undefined
    }
    const root = prefix === '' ? '/' : prefix
    if (isDisallowedPathSyntax(root)) {
      return undefined
    }
    return { root, kind }
  }

  // `<root>/<placeholder>/spec.md`, `<root>/<placeholder>/map.md`,
  // `<root>/<placeholder>/issues[/...]`
  for (let i = 1; i < segments.length - 1; i++) {
    const seg = segments[i]!
    const next = segments[i + 1]!.toLowerCase()
    const isLayoutTail =
      (next === 'spec.md' || next === 'map.md') && i + 1 === segments.length - 1
        ? true
        : next === 'issues'
    if (isLayoutTail && PLACEHOLDER_SEGMENT.test(seg)) {
      return acceptRoot(segments.slice(0, i).join('/'), 'layout-placeholder')
    }
  }

  // `<root>/<feature>/(spec.md|map.md)` with concrete feature folder name.
  const last = segments.at(-1)!.toLowerCase()
  if ((last === 'spec.md' || last === 'map.md') && segments.length >= 3) {
    const feature = segments.at(-2)!
    if (feature !== '' && !PLACEHOLDER_SEGMENT.test(feature)) {
      return acceptRoot(segments.slice(0, -2).join('/'), 'layout-concrete-container')
    }
  }

  // `<root>/issues[/<ticket>]`
  const issuesIndex = segments.findIndex((seg, index) => index >= 1 && seg.toLowerCase() === 'issues')
  if (issuesIndex >= 1) {
    const afterIssues = segments.slice(issuesIndex + 1)
    const isIssuesTail =
      afterIssues.length === 0 ||
      (afterIssues.length === 1 &&
        (HAS_PLACEHOLDER.test(afterIssues[0]!) ||
          /^\d+(?:-[^/]+)?\.md$/i.test(afterIssues[0]!) ||
          /\.md$/i.test(afterIssues[0]!)))
    if (isIssuesTail) {
      const kind =
        afterIssues.length === 0
          ? 'layout-issues-dir'
          : HAS_PLACEHOLDER.test(afterIssues[0]!)
            ? 'layout-standalone'
            : 'layout-concrete-issues'
      return acceptRoot(segments.slice(0, issuesIndex).join('/'), kind)
    }
  }

  return undefined
}

const KEY_VALUE_DECLARATION =
  /^\s*(?:[-*+]\s+)?(?:\*\*|__)?(?:(?:(?:task|tasks|issue|issues|local\s+markdown|markdown|local)\s+(?:directory|dir|root|path|folder))|(?:(?:root|base|storage)\s+(?:directory|dir|path|folder))|directory|(?:(?:任务|工单|本地)?(?:根)?(?:目录|路径)))(?:\*\*|__)?\s*[:：]\s*(?:\*\*|__)?\s*(.+?)\s*$/i

const EN_STORAGE_PASSIVE =
  /\b(?:issues?|tickets?|specs?|maps?|tasks?|local\s+markdown(?:\s+files)?)\b[^]{0,120}?\b(?:live|stored|kept|tracked|located|reside|placed|saved)\b/gi
const EN_STORAGE_ACTIVE =
  /\b(?:stores?|keeps?|tracks?|places?|puts?)\s+(?:all\s+|its\s+|our\s+|the\s+|local\s+|markdown\s+)*(?:issues?|tickets?|specs?|maps?|tasks?)\b/gi
const EN_PREPOSITION = /\b(?:under|in|at)\s+(?:the\s+)?/gi
const ZH_STORAGE = /(?:任务|工单|规格|本地\s*Markdown)[^]{0,120}?(?:存放在|保存在|放在|位于|记录在)\s*/gi

const PROSE_CONNECTOR =
  /^(?:\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|(?:\/|、|，|和|或)\s*)(?:(?:under|in|at)\s+)?(?:the\s+)?)/i

// Splits a line into clauses at sentence/semicolon boundaries outside
// backticks so dots inside paths like `.scratch` never split a clause.
const splitClauses = (line: string): string[] => {
  const clauses: string[] = []
  let start = 0
  let inBackticks = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '`') {
      inBackticks = !inBackticks
      continue
    }
    if (inBackticks) {
      continue
    }
    const isSentenceDot = ch === '.' && (i + 1 === line.length || /\s/.test(line[i + 1]!))
    if (isSentenceDot || ch === ';' || ch === '。' || ch === '；') {
      clauses.push(line.slice(start, i))
      start = i + 1
    }
  }
  if (start < line.length) {
    clauses.push(line.slice(start))
  }
  return clauses
}

const extractPathListAt = (text: string, start: number, allowBareBacktick: boolean): string[] => {
  const found: string[] = []
  let pos = start
  while (pos < text.length) {
    while (pos < text.length && /\s/.test(text[pos]!)) {
      pos++
    }
    if (pos >= text.length) {
      break
    }

    let token: string | undefined
    if (text[pos] === '`') {
      const close = text.indexOf('`', pos + 1)
      if (close === -1) {
        break
      }
      const inside = text.slice(pos + 1, close).trim()
      const after = text.slice(close + 1)
      if (inside === '' || URL_SCHEME.test(inside)) {
        break
      }
      if (parseLayoutToken(inside) !== undefined) {
        token = inside
      } else if (
        !isDisallowedPathSyntax(inside) &&
        !/\.md$/i.test(inside) &&
        (allowBareBacktick || hasDirectoryPathCue(inside) || FOLLOWING_DIR_WORD.test(after))
      ) {
        token = inside
      } else {
        break
      }
      pos = close + 1
    } else {
      const rawMatch = /^[^\s`"'),;。，）]+/.exec(text.slice(pos))
      if (rawMatch === null) {
        break
      }
      const candidate = trimUnquotedPath(rawMatch[0])
      const after = text.slice(pos + rawMatch[0].length)
      if (candidate === '' || URL_SCHEME.test(candidate)) {
        break
      }
      if (parseLayoutToken(candidate) !== undefined) {
        token = candidate
      } else if (!isDisallowedPathSyntax(candidate) && !/\.md$/i.test(candidate)) {
        const startsLikePath =
          candidate.startsWith('.') ||
          candidate.startsWith('~') ||
          candidate.startsWith('/') ||
          WINDOWS_DRIVE_PREFIX.test(candidate)
        const endsWithSlash = candidate.endsWith('/') || candidate.endsWith('\\')
        const hasSlashWithDirWord = (candidate.includes('/') || candidate.includes('\\')) && FOLLOWING_DIR_WORD.test(after)
        if (startsLikePath || endsWithSlash || hasSlashWithDirWord) {
          token = candidate
        } else {
          break
        }
      } else {
        break
      }
      pos += rawMatch[0].length
    }

    found.push(token)
    const connector = PROSE_CONNECTOR.exec(text.slice(pos))
    if (connector === null) {
      break
    }
    pos += connector[0].length
  }

  return found
}

const pushExplicitToken = (candidates: RawCandidate[], token: string, evidence: string) => {
  if (token === '' || URL_SCHEME.test(token)) {
    return
  }
  const layout = parseLayoutToken(token)
  if (layout !== undefined) {
    if (!HAS_PLACEHOLDER.test(layout.root)) {
      candidates.push({
        raw: layout.root,
        evidence,
        kind: layout.kind === 'layout-issues-dir' ? 'explicit' : layout.kind,
      })
    }
    return
  }
  if (HAS_PLACEHOLDER.test(token) || /\.md$/i.test(token) || isDisallowedPathSyntax(token)) {
    return
  }
  candidates.push({ raw: token, evidence, kind: 'explicit' })
}

const extractExplicitFromLine = (line: string, candidates: RawCandidate[]) => {
  const evidence = line.trim()

  const kv = KEY_VALUE_DECLARATION.exec(line)
  if (kv !== null) {
    const rest = kv[1]!.trim()
    if (rest.startsWith('`')) {
      for (const token of extractPathListAt(rest, 0, true)) {
        pushExplicitToken(candidates, token, evidence)
      }
      return
    }
    // Accept a single unquoted path token with an explicit path cue (such as
    // `/`, `\`, leading `.`, leading `~`, or Windows drive prefix), rejecting
    // descriptive prose words like `Directory: per-feature`.
    const single = /^([^\s`"'(,;)（。，]+)(?:\s*(?:\([^)]*\)|（[^）]*）))?[.,;。，]*$/.exec(rest)
    if (single !== null) {
      const token = trimUnquotedPath(single[1]!)
      if (token !== '' && hasDirectoryPathCue(token) && !isDisallowedPathSyntax(token)) {
        pushExplicitToken(candidates, token, evidence)
      }
    }
    return
  }

  const truncateAtContrast = (text: string) => {
    const contrast = CONTRAST_STOP.exec(text)
    return contrast === null ? text : text.slice(0, contrast.index)
  }

  for (const clause of splitClauses(line)) {
    for (const verbPattern of [EN_STORAGE_PASSIVE, EN_STORAGE_ACTIVE]) {
      verbPattern.lastIndex = 0
      const verbEnds: number[] = []
      let match: RegExpExecArray | null
      while ((match = verbPattern.exec(clause)) !== null) {
        verbEnds.push(match.index + match[0].length)
      }
      for (let i = 0; i < verbEnds.length; i++) {
        const segmentEnd = i + 1 < verbEnds.length ? verbEnds[i + 1]! : clause.length
        const tail = truncateAtContrast(clause.slice(verbEnds[i]!, segmentEnd))
        EN_PREPOSITION.lastIndex = 0
        let prep: RegExpExecArray | null
        while ((prep = EN_PREPOSITION.exec(tail)) !== null) {
          const tokens = extractPathListAt(tail, prep.index + prep[0].length, false)
          if (tokens.length > 0) {
            for (const token of tokens) {
              pushExplicitToken(candidates, token, evidence)
            }
            break
          }
        }
      }
    }

    ZH_STORAGE.lastIndex = 0
    let zhMatch: RegExpExecArray | null
    while ((zhMatch = ZH_STORAGE.exec(clause)) !== null) {
      const zhTail = truncateAtContrast(clause.slice(zhMatch.index + zhMatch[0].length))
      const tokens = extractPathListAt(zhTail, 0, false)
      for (const token of tokens) {
        pushExplicitToken(candidates, token, evidence)
      }
    }
  }
}

const extractLayoutFromLine = (line: string, candidates: RawCandidate[]) => {
  const evidence = line.trim()
  const seenInLine = new Set<string>()
  const inspect = (rawToken: string) => {
    const token = rawToken.trim()
    if (token === '' || seenInLine.has(token)) {
      return
    }
    seenInLine.add(token)
    const parsed = parseLayoutToken(token)
    if (parsed !== undefined && !HAS_PLACEHOLDER.test(parsed.root)) {
      candidates.push({ raw: parsed.root, evidence, kind: parsed.kind })
    }
  }

  // Inspect backticked spans carefully: skip ticket metadata/heading snippets,
  // tokenize shell command spans so command prefixes do not pollute `<root>`,
  // and keep pure path spans whole so directories with spaces stay intact.
  const outsideBackticks = line.replace(/`([^`\n]+)`/g, (_match, rawInside: string) => {
    const inside = rawInside.trim()
    if (inside === '' || inside.startsWith('#') || TICKET_FIELD_PREFIX.test(inside)) {
      return ' '
    }
    const looksLikeCommand =
      SHELL_COMMAND_PREFIX.test(inside) || CLI_FLAG_TOKEN.test(inside) || /[|&;=]/.test(inside)
    if (looksLikeCommand) {
      for (const piece of inside.split(/[\s()"'[\]]+/)) {
        const trimmed = trimUnquotedPath(piece)
        if (trimmed !== '') {
          inspect(trimmed)
        }
      }
      return ' '
    }
    const withoutDrive = WINDOWS_DRIVE_PREFIX.test(inside) ? inside.slice(2) : inside
    if (!withoutDrive.includes(':')) {
      inspect(inside)
    }
    return ' '
  })
  for (const piece of outsideBackticks.split(/[\s()"'[\]]+/)) {
    const trimmed = trimUnquotedPath(piece)
    if (trimmed !== '') {
      inspect(trimmed)
    }
  }
}

const TREE_ROOT_LINE = /^([^\s`"'#│├└|+][^`"'#\s]*)\/\s*$/
const TREE_LAYOUT_CHILD = /^\s*(?:[│├└─|+\-`\s]+)?(?:spec\.md|map\.md|issues\/?)(?:\s|$)/i

const extractLocalMarkdownPaths = (
  text: string,
): { valid: { path: string; evidence: string }[]; invalid: LocalMarkdownInvalidPath[] } => {
  const rawCandidates: RawCandidate[] = []
  const lines = text.split(/\r?\n/)
  let fence: CodeFence | undefined
  let treeRoot: { raw: string; evidence: string; confirmed: boolean } | undefined

  const flushTreeRoot = () => {
    if (treeRoot !== undefined && treeRoot.confirmed && !HAS_PLACEHOLDER.test(treeRoot.raw)) {
      rawCandidates.push({ raw: treeRoot.raw, evidence: treeRoot.evidence, kind: 'tree' })
    }
    treeRoot = undefined
  }

  for (const line of lines) {
    const { nextFence, isFenceLine } = updateCodeFence(line, fence)
    if (isFenceLine) {
      flushTreeRoot()
      fence = nextFence
      continue
    }

    if (fence === undefined) {
      extractExplicitFromLine(line, rawCandidates)
      extractLayoutFromLine(line, rawCandidates)
    } else if (TREE_FENCE_LANG.test(fence.lang)) {
      // Inside plain/text/tree fenced blocks only, recognize indented layout
      // directory trees; never scan markdown/shell/code examples for paths.
      const rootMatch = TREE_ROOT_LINE.exec(line)
      if (rootMatch !== null) {
        flushTreeRoot()
        const raw = rootMatch[1]!
        if (!URL_SCHEME.test(raw) && !isDisallowedPathSyntax(raw)) {
          treeRoot = { raw: `${raw}/`, evidence: line.trim(), confirmed: false }
        }
      } else if (treeRoot !== undefined) {
        if (line.trim() === '') {
          flushTreeRoot()
        } else if (!/^\s|[│├└|+`]/.test(line)) {
          flushTreeRoot()
        } else if (TREE_LAYOUT_CHILD.test(line)) {
          treeRoot.confirmed = true
        }
      }
    }
  }
  flushTreeRoot()

  const validMap = new Map<string, string>()
  const invalidMap = new Map<string, LocalMarkdownInvalidPath>()

  const recordPath = (raw: string, evidence: string) => {
    const normalized = normalizeLocalMarkdownPath(raw)
    if (normalized !== undefined) {
      if (!validMap.has(normalized)) {
        validMap.set(normalized, evidence)
      }
    } else {
      const invalidKey = raw === '/' ? '/' : raw.replace(/\/+$/, '') || raw
      if (!invalidMap.has(invalidKey)) {
        invalidMap.set(invalidKey, {
          path: raw,
          evidence,
          reason: localMarkdownPathProblem(raw) ?? 'invalid local Markdown path',
        })
      }
    }
  }

  const deferredStandalone: RawCandidate[] = []
  const deferredIssuesDirs: RawCandidate[] = []
  for (const candidate of rawCandidates) {
    if (
      candidate.kind === 'explicit' ||
      candidate.kind === 'layout-placeholder' ||
      candidate.kind === 'layout-concrete-container' ||
      candidate.kind === 'tree'
    ) {
      recordPath(candidate.raw, candidate.evidence)
    } else if (candidate.kind === 'layout-standalone') {
      deferredStandalone.push(candidate)
    } else if (candidate.kind === 'layout-issues-dir') {
      deferredIssuesDirs.push(candidate)
    }
    // Concrete issue file examples (`auth/issues/01-login.md`) are never
    // promoted to task roots because feature-relative examples cannot be
    // distinguished from custom root directories.
  }

  // Resolve `<prefix>/issues/<NN>-<slug>.md` entries after strong roots are
  // known so a feature example like `.scratch/auth/issues/<NN>-<slug>.md` is
  // recognized as a child of `.scratch` rather than a conflicting root.
  const isChildOfKnownRoot = (normalized: string) => {
    for (const root of validMap.keys()) {
      if (normalized === root) {
        return true
      }
      if (normalized.startsWith(`${root}/`) && !normalized.slice(root.length + 1).includes('/')) {
        return true
      }
    }
    return false
  }

  for (const candidate of deferredStandalone) {
    const normalized = normalizeLocalMarkdownPath(candidate.raw)
    if (normalized === undefined) {
      recordPath(candidate.raw, candidate.evidence)
      continue
    }
    if (isChildOfKnownRoot(normalized)) {
      continue
    }
    recordPath(candidate.raw, candidate.evidence)
  }

  // Bare `<prefix>/issues/` references without a placeholder ticket filename
  // establish a root only when no stronger root was declared in the doc.
  if (validMap.size === 0 && invalidMap.size === 0) {
    for (const candidate of deferredIssuesDirs) {
      recordPath(candidate.raw, candidate.evidence)
    }
  }

  return {
    valid: [...validMap.entries()].map(([path, evidence]) => ({ path, evidence })),
    invalid: [...invalidMap.values()],
  }
}

const readTrackerHeading = (text: string): string | null => {
  let fence: CodeFence | undefined
  for (const line of text.split(/\r?\n/)) {
    const { nextFence, isFenceLine } = updateCodeFence(line, fence)
    if (isFenceLine) {
      fence = nextFence
      continue
    }
    if (fence !== undefined) {
      continue
    }
    const match = /^#\s*Issue tracker:\s*(.+?)\s*$/.exec(line)
    if (match !== null) {
      return match[1]!
    }
  }
  return null
}

const readTaskSourcePrefill = async (
  workspace: string,
  existingTaskSource: TaskSourceConfig | undefined,
  directoryStateOf: (taskPath: string) => Promise<DirectoryState>,
): Promise<TaskSourcePrefill | null> => {
  const text = await ifExists(() => readFile(join(workspace, ISSUE_TRACKER_DOC), 'utf8'))
  if (text === undefined) {
    return null
  }
  const tracker = readTrackerHeading(text)
  if (tracker === null) {
    return { doc: ISSUE_TRACKER_DOC, tracker: null, type: null }
  }

  const existingSummary = async (): Promise<ExistingTaskSourceSummary | undefined> => {
    if (existingTaskSource === undefined) {
      return undefined
    }
    if (existingTaskSource.type === 'github-issues') {
      return { type: 'github-issues' }
    }
    return {
      type: 'local-markdown',
      path: existingTaskSource.path,
      directoryState: await directoryStateOf(existingTaskSource.path),
    }
  }

  if (tracker === 'GitHub') {
    const existing = await existingSummary()
    if (existing !== undefined && existing.type !== 'github-issues') {
      return {
        doc: ISSUE_TRACKER_DOC,
        tracker,
        type: 'github-issues',
        conflict: {
          kind: 'existing-config',
          doc: { type: 'github-issues' },
          existing,
        },
      }
    }
    return { doc: ISSUE_TRACKER_DOC, tracker, type: 'github-issues' }
  }

  if (/^local\s+markdown$/i.test(tracker)) {
    const { valid, invalid } = extractLocalMarkdownPaths(text)
    const existing = await existingSummary()

    if (valid.length === 0 && invalid.length > 0) {
      return {
        doc: ISSUE_TRACKER_DOC,
        tracker,
        type: 'local-markdown',
        path: null,
        pathSource: null,
        conflict: {
          kind: 'invalid-doc-path',
          invalidPaths: invalid,
          defaultPath: DEFAULT_LOCAL_MARKDOWN_PATH,
          defaultDirectoryState: await directoryStateOf(DEFAULT_LOCAL_MARKDOWN_PATH),
          ...(existing !== undefined ? { existing } : {}),
        },
      }
    }

    if (valid.length >= 2 || (valid.length >= 1 && invalid.length > 0)) {
      const candidates: LocalMarkdownCandidate[] = await Promise.all(
        valid.map(async each => ({
          path: each.path,
          evidence: each.evidence,
          directoryState: await directoryStateOf(each.path),
        })),
      )
      return {
        doc: ISSUE_TRACKER_DOC,
        tracker,
        type: 'local-markdown',
        path: null,
        pathSource: null,
        conflict: {
          kind: 'multiple-doc-paths',
          candidates,
          ...(invalid.length > 0 ? { invalidPaths: invalid } : {}),
          ...(existing !== undefined ? { existing } : {}),
        },
      }
    }

    const path = valid.length === 1 ? valid[0]!.path : DEFAULT_LOCAL_MARKDOWN_PATH
    const pathSource: 'default' | 'doc' = valid.length === 1 ? 'doc' : 'default'
    const pathEvidence = valid.length === 1 ? valid[0]!.evidence : undefined
    const directoryState = await directoryStateOf(path)
    const hasExistingConflict =
      existing !== undefined && (existing.type !== 'local-markdown' || existing.path !== path)

    return {
      doc: ISSUE_TRACKER_DOC,
      tracker,
      type: 'local-markdown',
      path,
      pathSource,
      ...(pathEvidence !== undefined ? { pathEvidence } : {}),
      directoryState,
      ...(hasExistingConflict && existing !== undefined
        ? {
            conflict: {
              kind: 'existing-config' as const,
              doc: {
                type: 'local-markdown' as const,
                path,
                pathSource,
                ...(pathEvidence !== undefined ? { pathEvidence } : {}),
                directoryState,
              },
              existing,
            },
          }
        : {}),
    }
  }

  return { doc: ISSUE_TRACKER_DOC, tracker, type: null }
}

// A config file that exists counts as configured even when it is malformed:
// the skill shows it and asks before replacing it.
type ExistingConfig =
  | { configured: false }
  | { configured: true; config: ProjectConfig }
  | { configured: true; problem: string }

const readExistingConfig = async (workspace: string): Promise<ExistingConfig> => {
  try {
    const result = await readProjectConfig(workspace)

    return result.configured ? { configured: true, config: result.config } : { configured: false }
  } catch (error: any) {
    return { configured: true, problem: error.message }
  }
}

// A copy of Matt skills is a place holding the `ask-matt` skill, which the
// Deck needs for every Recommendation (ADR-0003).
const MARKER = 'ask-matt'

// The skill the Pane calls to execute a Task.
const IMPLEMENT = 'implement'

// The user-level skill directories, in the order they are offered.
const SKILL_DIRECTORIES = ['~/.claude/skills', '~/.agents/skills']

type SkillSource = ProjectConfig['skillSource']

type HostCalls = { hostCallsAskMatt: boolean; hostCallsImplement: boolean }

// Whether the host, calling ask-matt and implement by their names from its
// own skill directories, calls this Skill Source's, judged as deck_skills
// judges it; a Skill Source deck_skills cannot list calls neither. Also the
// files of its ask-matts and of its implements, known by the names their
// files give, each set with links resolved, once each and sorted.
const hostCallsOf = async (
  source: SkillSource,
  workspace: string,
  home: string,
  copyOf: Awaited<ReturnType<typeof hostCopies>>,
): Promise<HostCalls & { files: string }> => {
  let skills: { name: string; file: string }[] = []
  try {
    // Only the files are read here, not how the skills are called.
    skills = await readAll(source, workspace, home, () => '')
  } catch {}
  const calls = async (name: string) => {
    for (const skill of skills.filter(skill => skill.name === name)) {
      if ((await copyOf(skill.file, name)) === 'same') {
        return true
      }
    }
    return false
  }
  const filesOf = async (name: string) =>
    [...new Set(await Promise.all(skills.filter(skill => skill.name === name).map(skill => realpath(skill.file))))].sort()

  return {
    hostCallsAskMatt: await calls(MARKER),
    hostCallsImplement: await calls(IMPLEMENT),
    files: JSON.stringify([await filesOf(MARKER), await filesOf(IMPLEMENT)]),
  }
}

// Resolves `path` when it is a readable regular file, following links. Checking
// `stat` before opening keeps a FIFO or device from blocking the survey.
const readableFile = async (path: string): Promise<string | undefined> => {
  try {
    const resolved = await realpath(path)
    if (!(await stat(resolved)).isFile()) {
      return undefined
    }
    const handle = await open(resolved, 'r')
    await handle.close()

    return resolved
  } catch {
    return undefined
  }
}

// Every copy of Matt skills found on this machine, each once: a directory
// linking its skills from another one is the same copy, named where it was
// found first. `hostDirectories` are where the host finds skills itself,
// offered after the user-level ones, written as a Skill Source's path is:
// `~/...` under the home, or relative to the Workspace. Each candidate must
// hold a readable regular `ask-matt/SKILL.md`; for a plugin, only its first
// install record in scope — the one `locate` in skills.ts reads — is checked,
// so each plugin name is listed at most once and never falls through to later
// records. With `markHostCalls`, a copy is the same only when its ask-matt
// files and its implement files, known by the names their files give, are too,
// as sets with links resolved; each copy also says whether the host, calling
// ask-matt and implement by their names from those directories, calls this
// copy's. The copies whose both it calls come first, then those whose ask-matt
// it calls, each in the order found.
const findSkillSources = async (
  workspace: string,
  home: string,
  hostDirectories: string[],
  markHostCalls: boolean,
): Promise<(SkillSource & Partial<HostCalls>)[]> => {
  const found: { source: SkillSource; marker: string }[] = []

  for (const dir of [...SKILL_DIRECTORIES, ...hostDirectories]) {
    const root = dir.startsWith('~/') ? join(home, dir.slice(2)) : join(workspace, dir)
    // A skill directory whose ask-matt file cannot be resolved or is not a
    // readable regular file, for whatever reason, is no copy; the others still
    // are.
    const marker = await readableFile(join(root, MARKER, 'SKILL.md'))
    if (marker !== undefined) {
      found.push({ source: { type: 'directory', path: dir }, marker })
    }
  }

  const seenPlugins = new Set<string>()
  for (const { name, scope, projectPath, installPath } of await installedPlugins(home)) {
    if (scope !== 'user' && projectPath !== workspace) {
      continue
    }
    // Only the first record in scope for a plugin name — the one locate in
    // skills.ts reads — counts; if it cannot be read or holds no readable
    // regular ask-matt file, the plugin is omitted without falling through.
    if (seenPlugins.has(name)) {
      continue
    }
    seenPlugins.add(name)
    try {
      const files = await readdir(join(installPath, 'skills'), { recursive: true })
      const file = files.find(file => file === `${MARKER}/SKILL.md` || file.endsWith(`/${MARKER}/SKILL.md`))
      if (file !== undefined) {
        const marker = await readableFile(join(installPath, 'skills', file))
        if (marker !== undefined) {
          found.push({ source: { type: 'plugin', name }, marker })
        }
      }
    } catch {}
  }

  if (!markHostCalls) {
    return found.filter(({ marker }, index) => found.findIndex(other => other.marker === marker) === index).map(({ source }) => source)
  }
  const copyOf = await hostCopies(hostDirectories, workspace, home)
  const marked: { source: SkillSource & HostCalls; marker: string; files: string }[] = []
  for (const { source, marker } of found) {
    const { files, ...calls } = await hostCallsOf(source, workspace, home, copyOf)
    if (!marked.some(other => other.marker === marker && other.files === files)) {
      marked.push({ source: { ...source, ...calls }, marker, files })
    }
  }
  const rank = (each: HostCalls) => (each.hostCallsAskMatt && each.hostCallsImplement ? 0 : each.hostCallsAskMatt ? 1 : 2)

  return marked.map(({ source }) => source).sort((a, b) => rank(a) - rank(b))
}

export type SkillSourceChoice = SkillSource & {
  isExisting: boolean
  isRecommended: boolean
} & Partial<HostCalls>

export type TaskSourceDecision =
  | {
      kind: 'auto-adopt'
      doc: string
      value: TaskSourceConfig
      pathSource?: 'default' | 'doc'
      pathEvidence?: string
      directoryState?: DirectoryState
    }
  | {
      kind: 'stop-unsupported'
      doc: string
      tracker: string
    }
  | {
      kind: 'ask-conflict'
      doc: string
      conflict: TaskSourceConflict
      recommended: TaskSourceConfig
    }
  | {
      kind: 'ask-unusable-directory'
      doc: string
      value: { type: 'local-markdown'; path: string }
      pathSource: 'default' | 'doc'
      pathEvidence?: string
      directoryState: Exclude<DirectoryState, 'ready' | 'missing'>
    }
  | {
      kind: 'ask-rerun'
      doc: string
      recommended: TaskSourceConfig
      pathSource?: 'default' | 'doc'
      pathEvidence?: string
      directoryState?: DirectoryState
    }
  | {
      kind: 'ask-choose-type'
      doc: string | null
      recommendedType: 'github-issues' | 'local-markdown'
      recommendedLocalPath: string
      recommendedLocalDirectoryState: DirectoryState
    }

const sameSkillSource = (a: SkillSource, b: SkillSource): boolean =>
  a.type === 'directory' && b.type === 'directory'
    ? a.path === b.path
    : a.type === 'plugin' && b.type === 'plugin'
      ? a.name === b.name
      : false

// Deterministic Skill Source candidate ranking across first-time setup and
// re-runs on Claude Code and Codex. Index 0 is always the recommended choice.
export const rankSkillSourceChoices = (
  existing: ExistingConfig & Partial<HostCalls>,
  skillSources: (SkillSource & Partial<HostCalls>)[],
  markHostCalls: boolean,
): SkillSourceChoice[] => {
  let ordered: (SkillSource & { isExisting: boolean } & Partial<HostCalls>)[]
  if (!('config' in existing)) {
    ordered = skillSources.map(source => ({ ...source, isExisting: false }))
  } else {
    const existingSource = existing.config.skillSource
    const existingCalls: Partial<HostCalls> = markHostCalls
      ? {
          hostCallsAskMatt: existing.hostCallsAskMatt === true,
          hostCallsImplement: existing.hostCallsImplement === true,
        }
      : {}
    const existingEntry = { ...existingSource, ...existingCalls, isExisting: true }
    const existingFirst =
      !markHostCalls ||
      (existing.hostCallsAskMatt === true && existing.hostCallsImplement === true) ||
      !(
        skillSources.some(s => s.hostCallsAskMatt === true && s.hostCallsImplement === true) ||
        (existing.hostCallsAskMatt !== true && skillSources.some(s => s.hostCallsAskMatt === true))
      )

    if (existingFirst) {
      ordered = [
        existingEntry,
        ...skillSources.filter(s => !sameSkillSource(s, existingSource)).map(s => ({ ...s, isExisting: false })),
      ]
    } else if (skillSources.some(s => sameSkillSource(s, existingSource))) {
      ordered = skillSources.map(s =>
        sameSkillSource(s, existingSource) ? { ...s, ...existingCalls, isExisting: true } : { ...s, isExisting: false },
      )
    } else {
      ordered = [...skillSources.map(s => ({ ...s, isExisting: false })), existingEntry]
    }
  }

  return ordered.map((choice, index) => ({ ...choice, isRecommended: index === 0 }))
}

// Deterministic Task Source resolution across prefill, conflicts, directory
// health, unsupported trackers, and re-runs.
export const resolveTaskSourceDecision = (
  existing: ExistingConfig,
  taskSource: TaskSourcePrefill | null,
  localMarkdown: {
    defaultPath: string
    defaultDirectoryState: DirectoryState
    existingPath?: string
    existingDirectoryState?: DirectoryState
  },
): TaskSourceDecision => {
  if (taskSource !== null && 'conflict' in taskSource && taskSource.conflict !== undefined) {
    const { conflict } = taskSource
    let recommended: TaskSourceConfig
    if (conflict.kind === 'multiple-doc-paths') {
      const matchedExistingPath =
        conflict.existing?.type === 'local-markdown' &&
        conflict.candidates.some(c => c.path === (conflict.existing as { type: 'local-markdown'; path: string }).path)
          ? (conflict.existing as { type: 'local-markdown'; path: string }).path
          : undefined
      const chosenPath =
        matchedExistingPath ??
        (conflict.candidates.find(c => c.directoryState === 'ready') ?? conflict.candidates[0]!).path
      recommended = { type: 'local-markdown', path: chosenPath }
    } else if (conflict.kind === 'invalid-doc-path') {
      recommended =
        conflict.existing !== undefined
          ? conflict.existing.type === 'github-issues'
            ? { type: 'github-issues' }
            : { type: 'local-markdown', path: conflict.existing.path }
          : { type: 'local-markdown', path: conflict.defaultPath }
    } else {
      recommended =
        conflict.existing.type === 'github-issues'
          ? { type: 'github-issues' }
          : { type: 'local-markdown', path: conflict.existing.path }
    }
    return { kind: 'ask-conflict', doc: taskSource.doc, conflict, recommended }
  }

  if (taskSource !== null && taskSource.type === 'github-issues') {
    return existing.configured
      ? { kind: 'ask-rerun', doc: taskSource.doc, recommended: { type: 'github-issues' } }
      : { kind: 'auto-adopt', doc: taskSource.doc, value: { type: 'github-issues' } }
  }

  if (taskSource !== null && taskSource.type === 'local-markdown' && taskSource.path !== null) {
    const value = { type: 'local-markdown' as const, path: taskSource.path }
    const meta = {
      doc: taskSource.doc,
      pathSource: taskSource.pathSource,
      ...(taskSource.pathEvidence !== undefined ? { pathEvidence: taskSource.pathEvidence } : {}),
    }
    if (taskSource.directoryState !== 'ready' && taskSource.directoryState !== 'missing') {
      return {
        kind: 'ask-unusable-directory',
        ...meta,
        directoryState: taskSource.directoryState,
        value,
      }
    }
    return existing.configured
      ? { kind: 'ask-rerun', ...meta, directoryState: taskSource.directoryState, recommended: value }
      : { kind: 'auto-adopt', ...meta, directoryState: taskSource.directoryState, value }
  }

  if (taskSource !== null && taskSource.tracker !== null && taskSource.type === null) {
    return { kind: 'stop-unsupported', doc: taskSource.doc, tracker: taskSource.tracker }
  }

  const recommendedType: 'github-issues' | 'local-markdown' =
    'config' in existing
      ? existing.config.taskSource.type
      : localMarkdown.defaultDirectoryState === 'ready'
        ? 'local-markdown'
        : 'github-issues'

  return {
    kind: 'ask-choose-type',
    doc: taskSource?.doc ?? null,
    recommendedType,
    recommendedLocalPath: localMarkdown.existingPath ?? localMarkdown.defaultPath,
    recommendedLocalDirectoryState: localMarkdown.existingDirectoryState ?? localMarkdown.defaultDirectoryState,
  }
}

// With `markHostCalls`, an existing config also says whether the host calls
// its Skill Source's ask-matt and its implement, judged as deck_skills judges
// it: the copy may be offered under another name, or not found at all.
export const surveySetup = async (workspace: string, home: string, hostDirectories: string[], markHostCalls: boolean) => {
  let existing: ExistingConfig & Partial<HostCalls> = await readExistingConfig(workspace)
  if (markHostCalls && 'config' in existing) {
    const { files, ...calls } = await hostCallsOf(existing.config.skillSource, workspace, home, await hostCopies(hostDirectories, workspace, home))
    existing = { ...existing, ...calls }
  }

  const directoryStates = new Map<string, Promise<DirectoryState>>()
  const directoryStateOf = (taskPath: string): Promise<DirectoryState> => {
    let pending = directoryStates.get(taskPath)
    if (pending === undefined) {
      pending = inspectDirectoryState(workspace, taskPath)
      directoryStates.set(taskPath, pending)
    }
    return pending
  }

  const existingTaskSource = 'config' in existing ? existing.config.taskSource : undefined
  const defaultDirectoryState = await directoryStateOf(DEFAULT_LOCAL_MARKDOWN_PATH)
  const localMarkdown =
    existingTaskSource?.type === 'local-markdown'
      ? {
          defaultPath: DEFAULT_LOCAL_MARKDOWN_PATH,
          defaultDirectoryState,
          existingPath: existingTaskSource.path,
          existingDirectoryState: await directoryStateOf(existingTaskSource.path),
        }
      : {
          defaultPath: DEFAULT_LOCAL_MARKDOWN_PATH,
          defaultDirectoryState,
        }

  const taskSource = await readTaskSourcePrefill(workspace, existingTaskSource, directoryStateOf)
  const skillSources = await findSkillSources(workspace, home, hostDirectories, markHostCalls)

  return {
    existing,
    taskSource,
    taskSourceDecision: resolveTaskSourceDecision(existing, taskSource, localMarkdown),
    localMarkdown,
    skillSources,
    skillSourceChoices: rankSkillSourceChoices(existing, skillSources, markHostCalls),
  }
}
