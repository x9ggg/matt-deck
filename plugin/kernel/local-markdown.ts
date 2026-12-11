// Task kernel: the local Markdown Task Source adapter (ADR-0007).
// Reads Matt skills local Markdown layouts (`<root>/<feature>/spec.md`,
// `map.md`, `issues/<NN>-<slug>.md`, plus Deck's `<root>/issues/<NN>-<slug>.md`)
// in a single-pass sectioned parser, resolves dual-container attribution and
// Blocking Edges with visible diagnostics, and never writes back to task files.
import type { Dirent } from 'node:fs'
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { join, posix } from 'node:path'

import { compareTaskKeys, displayTaskKey, isCanonicalTaskKey } from './keys.ts'
import type { TaskKey } from './keys.ts'
import { TaskSourceError } from './tasks.ts'
import type { SourceRead, SourceTask, SourceTaskDetail, TaskDiagnostic, TaskKind, TaskSource } from './tasks.ts'

const TRIAGE_LABELS_DOC = join('docs', 'agents', 'triage-labels.md')
export const CANONICAL_TRIAGE_ROLES = ['needs-triage', 'needs-info', 'ready-for-agent', 'ready-for-human', 'wontfix'] as const
export const WAITING_TRIAGE_ROLES = ['needs-triage', 'needs-info'] as const
export type TriageRole = (typeof CANONICAL_TRIAGE_ROLES)[number]
export type WaitingTriageRole = (typeof WAITING_TRIAGE_ROLES)[number]

const TICKET_FILENAME = /^(\d+)(?:-(.+))?\.md$/i
const CHECKLIST_ITEM = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/
const CODE_FENCE = /^\s*(`{3,}|~{3,})(.*)$/
const ATX_HEADING = /^\s*(#{1,6})\s+(.*)$/

type CodeFence = { char: string; length: number }

// CommonMark §4.5: a backtick fence opening line must not contain backticks in
// its info string (otherwise it is an inline multi-backtick code span such as
// ```` ```status``` must not close this task ````).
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
    return { nextFence: { char: marker[1]![0]!, length: marker[1]!.length }, isFenceLine: true }
  }
  return { nextFence: undefined, isFenceLine: false }
}

// Explicit closed words on top-level `Status:`, with optional parenthetical
// note (ASCII or full-width). Checked boxes or `## Answer` never close a Task.
const CLOSED_STATUS = /^(done|closed|resolved|wontfix)(?:\s*(?:\([^)]*\)|（[^）]*）))?$/i
const CLAIMED_STATUS = /^claimed(?:\s*(?:\([^)]*\)|（[^）]*）))?$/i

// Phrases meaning "no blockers" or "no parent".
const NONE_PHRASE = /^(?:none(?:\s*(?:\([^)]*\)|（[^）]*）))?|n\/a|-|—|无)$/i

const ISO_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:?\d{2})?)?$/i

const compareStrings = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

const stripOuterBackticks = (value: string) =>
  value.length >= 2 && value.startsWith('`') && value.endsWith('`') && !value.slice(1, -1).includes('`')
    ? value.slice(1, -1).trim()
    : value

const normalizeTicketNumber = (digits: string): string | null => {
  if (!/^\d+$/.test(digits)) return null
  const value = Number(digits)
  if (!Number.isSafeInteger(value) || value < 0) return null
  return String(value).padStart(2, '0')
}

// Strict ISO-8601 / RFC-3339 timestamp parser that rejects invalid calendar
// dates (like 2026-02-30) and normalizes valid timestamps to canonical UTC ISO
// strings so chronological comparisons work across timezone offsets.
const parseTimestamp = (raw: string | undefined): string | null => {
  if (raw === undefined) return null
  const trimmed = stripOuterBackticks(raw.trim())
  const match = ISO_TIMESTAMP.exec(trimmed)
  if (match === null) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = match[4] === undefined ? 0 : Number(match[4])
  const minute = match[5] === undefined ? 0 : Number(match[5])
  const second = match[6] === undefined ? 0 : Number(match[6])
  const ms = match[7] === undefined ? 0 : Number(match[7].slice(0, 3).padEnd(3, '0'))
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    return null
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day))
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    return null
  }
  let tz = match[8] ?? 'Z'
  if (tz.toUpperCase() === 'Z') {
    tz = 'Z'
  } else {
    const sign = tz[0]!
    const digits = tz.slice(1).replace(':', '')
    const tzHours = Number(digits.slice(0, 2))
    const tzMinutes = Number(digits.slice(2, 4))
    if (tzHours > 23 || tzMinutes > 59) return null
    tz = `${sign}${digits.slice(0, 2)}:${digits.slice(2, 4)}`
  }
  const iso =
    `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` +
    `T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:${String(second).padStart(2, '0')}` +
    `.${String(ms).padStart(3, '0')}${tz}`
  const parsed = new Date(iso)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

type RootResolution =
  | { status: 'missing' }
  | { status: 'ready'; realRoot: string; identity: string; entries: Dirent[] }

const mapRootError = (error: any, relPath: string, viaSymlink: boolean): TaskSourceError => {
  const code = error?.code
  if (code === 'ELOOP' || (viaSymlink && code === 'ENOENT')) {
    return new TaskSourceError('broken-symlink', `Local Markdown task directory ${relPath} is a broken symbolic link`)
  }
  if (code === 'EACCES' || code === 'EPERM') {
    return new TaskSourceError('unreadable', `Local Markdown task directory ${relPath} cannot be read: permission denied`)
  }
  if (code === 'ENOTDIR') {
    return new TaskSourceError('not-directory', `Local Markdown task path ${relPath} is not a directory`)
  }
  return new TaskSourceError('failed', `Cannot read local Markdown task directory ${relPath}: ${error?.message ?? String(error)}`)
}

// Resolves the configured task root under `workspace`, distinguishing:
// - ENOENT (root not created yet): `{ status: 'missing' }`
// - broken symlink / ELOOP: TaskSourceError('broken-symlink')
// - permission denied: TaskSourceError('unreadable')
// - non-directory / ENOTDIR: TaskSourceError('not-directory')
// The configured root itself may be a valid symlink to a directory.
const resolveTaskRoot = async (workspace: string, taskPath: string): Promise<RootResolution> => {
  const segments = taskPath.split('/')
  let current = workspace
  let rel = ''
  for (const segment of segments) {
    current = join(current, segment)
    rel = rel === '' ? segment : `${rel}/${segment}`
    let lstats
    try {
      lstats = await lstat(current)
    } catch (error: any) {
      if (error?.code === 'ENOENT') {
        return { status: 'missing' }
      }
      throw mapRootError(error, rel, false)
    }
    if (lstats.isSymbolicLink()) {
      let targetStats
      try {
        targetStats = await stat(current)
      } catch (error: any) {
        throw mapRootError(error, rel, true)
      }
      if (!targetStats.isDirectory()) {
        throw new TaskSourceError('not-directory', `Local Markdown task path ${rel} is not a directory`)
      }
    } else if (!lstats.isDirectory()) {
      throw new TaskSourceError('not-directory', `Local Markdown task path ${rel} is not a directory`)
    }
  }

  let realRoot: string
  try {
    realRoot = await realpath(current)
  } catch (error: any) {
    throw mapRootError(error, taskPath, true)
  }

  let entries: Dirent[]
  try {
    entries = await readdir(realRoot, { withFileTypes: true })
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return { status: 'missing' }
    }
    throw mapRootError(error, taskPath, false)
  }

  return { status: 'ready', realRoot, identity: `local:${realRoot}`, entries }
}

// Binding and expected identity for `createSourceCache`: tracks both the
// configured relative path and the current resolved realpath (or missing/error
// state) so repointing a root symlink or creating/breaking the root immediately
// changes the binding and flags mid-flight moves.
export const localMarkdownSelection = async (
  workspace: string,
  taskPath: string,
): Promise<{ binding: string; expectedIdentity?: string | null }> => {
  try {
    const resolved = await resolveTaskRoot(workspace, taskPath)
    return resolved.status === 'missing'
      ? { binding: `local-markdown:${taskPath}:missing`, expectedIdentity: null }
      : { binding: `local-markdown:${taskPath}:${resolved.realRoot}`, expectedIdentity: resolved.identity }
  } catch (error) {
    if (error instanceof TaskSourceError) {
      return { binding: `local-markdown:${taskPath}:error:${error.kind}` }
    }
    throw error
  }
}

type TriageMapping = {
  waitingLabels: string[]
  allLabelsLower: Set<string>
}

const cleanCell = (cell: string) =>
  stripOuterBackticks(
    cell
      .trim()
      .replace(/^\*\*|\*\*$/g, '')
      .replace(/^\*|\*$/g, '')
      .trim(),
  )

// Reads `docs/agents/triage-labels.md` when present, falling back to the
// canonical five-role Matt skills labels for any unmapped role.
const readTriageMapping = async (workspace: string): Promise<TriageMapping> => {
  const roleMap = new Map<TriageRole, string>(CANONICAL_TRIAGE_ROLES.map(role => [role, role]))
  let text: string | undefined
  try {
    text = await readFile(join(workspace, TRIAGE_LABELS_DOC), 'utf8')
  } catch {
    text = undefined
  }
  if (text !== undefined) {
    const tableMapped = new Set<TriageRole>()
    let fence: CodeFence | undefined
    for (const line of text.split(/\r?\n/)) {
      const wasInFence = fence !== undefined
      const transition = updateCodeFence(line, fence)
      fence = transition.nextFence
      if (wasInFence || transition.isFenceLine) {
        continue
      }
      const trimmed = line.trim()
      if (trimmed.includes('|')) {
        const rawCells = trimmed.replace(/^\|/, '').replace(/\|$/, '').split('|')
        if (rawCells.length >= 2) {
          const left = cleanCell(rawCells[0]!).toLowerCase()
          const right = cleanCell(rawCells[1]!)
          if (
            (CANONICAL_TRIAGE_ROLES as readonly string[]).includes(left) &&
            right !== '' &&
            !/^:?-{2,}:?$/.test(right) &&
            !NONE_PHRASE.test(right)
          ) {
            const role = left as TriageRole
            roleMap.set(role, right)
            tableMapped.add(role)
          }
        }
        continue
      }
      const fallback = trimmed.match(/^(?:[-*+]\s+)?`?([a-z-]+)`?\s*(?::|->|→)\s*`?([^`\s][^`]*)`?$/i)
      if (fallback !== null) {
        const left = fallback[1]!.toLowerCase()
        const right = cleanCell(fallback[2]!)
        if (
          (CANONICAL_TRIAGE_ROLES as readonly string[]).includes(left) &&
          !tableMapped.has(left as TriageRole) &&
          right !== '' &&
          !NONE_PHRASE.test(right)
        ) {
          roleMap.set(left as TriageRole, right)
        }
      }
    }
  }

  const waitingLabels = [...new Set([roleMap.get('needs-triage')!, roleMap.get('needs-info')!])]
  const allLabelsLower = new Set([...roleMap.values()].map(label => label.toLowerCase()))

  return { waitingLabels, allLabelsLower }
}

const unquoteYamlScalar = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.length >= 2) {
    if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/\\(["\\])/g, '$1')
    }
    if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
      return trimmed.slice(1, -1).replaceAll("''", "'")
    }
  }
  return trimmed
}

const parseYamlFlowList = (raw: string): string[] => {
  const inner = raw.slice(1, -1).trim()
  if (inner === '') return []
  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | undefined
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]!
    if (quote !== undefined) {
      if (quote === '"' && ch === '\\' && i + 1 < inner.length) {
        current += inner[i + 1]!
        i++
      } else if (quote === "'" && ch === "'" && inner[i + 1] === "'") {
        current += "'"
        i++
      } else if (ch === quote) {
        quote = undefined
      } else {
        current += ch
      }
    } else if (ch === '"' || ch === "'") {
      quote = ch
    } else if (ch === ',') {
      const value = current.trim()
      if (value !== '' && !/^(?:~|null)$/i.test(value)) items.push(value)
      current = ''
    } else {
      current += ch
    }
  }
  const tail = current.trim()
  if (tail !== '' && !/^(?:~|null)$/i.test(tail)) items.push(tail)
  return items
}

type FrontmatterFields = Record<string, string | string[]>

const parseFrontmatter = (lines: string[]): { fields: FrontmatterFields; startIndex: number } => {
  if (lines.length === 0 || !/^---\s*$/.test(lines[0]!)) {
    return { fields: {}, startIndex: 0 }
  }
  let closeIndex = -1
  for (let i = 1; i < lines.length; i++) {
    if (/^(?:---|\.\.\.)\s*$/.test(lines[i]!)) {
      closeIndex = i
      break
    }
  }
  if (closeIndex === -1) {
    return { fields: {}, startIndex: 0 }
  }

  const fields: FrontmatterFields = {}
  let listKey: string | undefined
  for (let i = 1; i < closeIndex; i++) {
    const line = lines[i]!
    if (line.trim() === '' || /^\s*#/.test(line)) continue
    if (listKey !== undefined && /^\s*-\s+/.test(line)) {
      const item = unquoteYamlScalar(line.replace(/^\s*-\s+/, ''))
      if (item !== '' && !/^(?:~|null)$/i.test(item)) {
        const existing = fields[listKey]
        if (Array.isArray(existing)) existing.push(item)
        else fields[listKey] = [item]
      }
      continue
    }
    const match = line.match(/^([A-Za-z][A-Za-z0-9 _-]*):(.*)$/)
    if (match === null) {
      listKey = undefined
      continue
    }
    const key = match[1]!.trim().toLowerCase().replace(/[\s-]+/g, '_')
    const rawValue = match[2]!.trim()
    if (rawValue === '') {
      listKey = key
      fields[key] = []
    } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
      listKey = undefined
      fields[key] = parseYamlFlowList(rawValue)
    } else {
      listKey = undefined
      const value = unquoteYamlScalar(rawValue)
      if (!/^(?:~|null)$/i.test(value)) {
        fields[key] = value
      }
    }
  }

  return { fields, startIndex: closeIndex + 1 }
}

const frontmatterScalar = (fields: FrontmatterFields, keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = fields[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

const frontmatterList = (fields: FrontmatterFields, keys: string[]): string[] => {
  const result: string[] = []
  for (const key of keys) {
    const value = fields[key]
    if (Array.isArray(value)) result.push(...value.map(item => item.trim()).filter(Boolean))
    else if (typeof value === 'string' && value.trim() !== '') result.push(value.trim())
  }
  return result
}

// Splits a comma/semicolon-separated reference list while preserving commas
// inside parentheses `(...)` / `（...）` or brackets `[...]`.
const splitListRespectingDelimiters = (text: string): string[] => {
  const parts: string[] = []
  let current = ''
  let parenDepth = 0
  let bracketDepth = 0
  for (const ch of text) {
    if (ch === '(' || ch === '（') {
      parenDepth++
      current += ch
    } else if ((ch === ')' || ch === '）') && parenDepth > 0) {
      parenDepth--
      current += ch
    } else if (ch === '[') {
      bracketDepth++
      current += ch
    } else if (ch === ']' && bracketDepth > 0) {
      bracketDepth--
      current += ch
    } else if (parenDepth === 0 && bracketDepth === 0 && (ch === ',' || ch === '、' || ch === ';')) {
      const trimmed = current.trim()
      if (trimmed !== '') parts.push(trimmed)
      current = ''
    } else {
      current += ch
    }
  }
  const tail = current.trim()
  if (tail !== '') parts.push(tail)
  return parts
}

type TopMetaKey =
  | 'status'
  | 'type'
  | 'labels'
  | 'blockedBy'
  | 'parent'
  | 'assignees'
  | 'updatedAt'
  | 'closedAt'

const TOP_META_KEY_MAP: Record<string, TopMetaKey> = {
  status: 'status',
  type: 'type',
  label: 'labels',
  labels: 'labels',
  triage: 'labels',
  'blocked by': 'blockedBy',
  blocked_by: 'blockedBy',
  'blocked-by': 'blockedBy',
  parent: 'parent',
  'part of': 'parent',
  part_of: 'parent',
  'part-of': 'parent',
  assignee: 'assignees',
  assignees: 'assignees',
  updated: 'updatedAt',
  'updated at': 'updatedAt',
  updated_at: 'updatedAt',
  'updated-at': 'updatedAt',
  closed: 'closedAt',
  'closed at': 'closedAt',
  closed_at: 'closedAt',
  'closed-at': 'closedAt',
}

type TopLineMatch =
  | { kind: 'known'; key: TopMetaKey; value: string }
  | { kind: 'other-header' }
  | { kind: 'none' }

// A no-colon `Part of <ref>` reference token: a Markdown link, a backticked
// token, or a single path/key/container token (optionally with a parenthetical
// note), never multi-word prose like "Part of the auth redesign...".
const isNoColonParentRef = (value: string): boolean => {
  const trimmed = value.trim()
  if (trimmed === '') return false
  const withoutNote = stripTrailingNote(trimmed)
  if (/^\[[^\]]+\]\(\s*(?:<[^<>]+>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)$/.test(withoutNote)) {
    return true
  }
  if (/^`[^`\s][^`]*`$/.test(withoutNote)) {
    return true
  }
  if (/\s/.test(withoutNote)) {
    return false
  }
  return (
    withoutNote.includes('/') ||
    /\.md$/i.test(withoutNote) ||
    /^(?:spec|map|none|n\/a)$/i.test(withoutNote)
  )
}

const matchTopMetadataLine = (line: string): TopLineMatch => {
  const trimmed = line.trim()
  const hasBullet = /^(?:[-*])\s+/.test(trimmed) && !CHECKLIST_ITEM.test(trimmed)
  // Strip optional leading bullet (`- ` or `* `), never checklists.
  const withoutBullet = hasBullet ? trimmed.replace(/^(?:[-*])\s+/, '') : trimmed

  // Support `Part of <ref>` without a colon at top of file only when `<ref>`
  // is a reference token, never prose starting with "Part of ...".
  const partOfNoColon = withoutBullet.match(/^(?:\*\*)?part\s+of(?:\*\*)?\s+([^:\s].*)$/i)
  if (partOfNoColon !== null && isNoColonParentRef(partOfNoColon[1]!)) {
    return { kind: 'known', key: 'parent', value: partOfNoColon[1]!.trim() }
  }

  // `**Key:** value`, `**Key**: value`, or `Key: value`.
  const boldColonInside = withoutBullet.match(/^\*\*([A-Za-z][A-Za-z0-9 _-]{0,24}):\*\*\s*(.*)$/)
  const boldColonOutside = boldColonInside === null ? withoutBullet.match(/^\*\*([A-Za-z][A-Za-z0-9 _-]{0,24})\*\*:\s*(.*)$/) : null
  const plain = boldColonInside === null && boldColonOutside === null ? withoutBullet.match(/^([A-Za-z][A-Za-z0-9 _-]{0,24}):(?:\s+(.*)|\s*)$/) : null
  const match = boldColonInside ?? boldColonOutside ?? plain
  if (match === null) {
    return { kind: 'none' }
  }
  const rawKey = match[1]!.trim().toLowerCase().replace(/\s+/g, ' ')
  const value = (match[2] ?? '').trim()
  const known = TOP_META_KEY_MAP[rawKey]
  if (known !== undefined) {
    return { kind: 'known', key: known, value }
  }
  // Keep `inTopMetadata` open across other single-field header lines (like
  // `**Priority:** P1` or `Created: 2026-12-01`), requiring a non-empty value
  // and rejecting bullet-prefixed prose or intro lines like `For example:`.
  if (!hasBullet && value !== '' && (boldColonInside !== null || boldColonOutside !== null || rawKey.split(' ').length <= 2)) {
    return { kind: 'other-header' }
  }
  return { kind: 'none' }
}

const classifyHeading = (
  headingText: string,
): 'answer' | 'comments' | 'parent' | 'blockedBy' | 'acceptance' | 'impl' | 'body' => {
  const clean = headingText
    .replace(/^\*+\s*|\s*\*+$/g, '')
    .trim()
  if (/^answers?(?:\s*[:：\-–—(（].*)?$/i.test(clean)) return 'answer'
  if (/^comments?(?:\s*[:：\-–—(（].*)?$/i.test(clean)) return 'comments'
  if (/^parent(?:\s*[:：\-–—(（].*)?$/i.test(clean)) return 'parent'
  if (/^blocked[\s_-]+by(?:\s*[:：\-–—(（].*)?$/i.test(clean)) return 'blockedBy'
  if (/^acceptance(?:\s+criteria)?(?:\s*[:：\-–—(（].*)?$/i.test(clean)) return 'acceptance'
  if (/^(?:what to build|user stor(?:y|ies)|implementation|deliverables?|scope)\b/i.test(clean)) return 'impl'
  return 'body'
}

type ParsedMarkdown = {
  title: string
  isOpen: boolean
  isClaimed: boolean
  hasWayfinderType: boolean
  hasAnswerSection: boolean
  hasImplStructure: boolean
  labels: string[]
  assignees: string[]
  explicitUpdatedAt: string | null
  explicitClosedAt: string | null
  parentRaw: string[]
  blockedByRaw: string[]
  description: string
  acceptance: { text: string; isChecked: boolean }[]
}

const parseLocalMarkdownFile = (text: string, fallbackTitle: string): ParsedMarkdown => {
  const cleanText = text.startsWith('\uFEFF') ? text.slice(1) : text
  const lines = cleanText.split(/\r?\n/)
  const { fields: fm, startIndex } = parseFrontmatter(lines)

  let titleFromH1: string | undefined
  let inTopMetadata = true
  let activeTopListField: 'labels' | 'blockedBy' | 'parent' | 'assignees' | undefined
  let section: 'body' | 'parent' | 'blockedBy' | 'acceptance' | 'answer' | 'comments' = 'body'
  let sectionLevel: number | undefined
  let fence: CodeFence | undefined

  const descriptionLines: string[] = []
  const acceptance: { text: string; isChecked: boolean }[] = []
  let hasAcceptanceHeading = false
  let hasImplHeading = false
  let hasAnswerSection = false

  let topStatus: string | undefined
  let topType: string | undefined
  let topUpdatedAt: string | undefined
  let topClosedAt: string | undefined
  const topLabels: string[] = []
  const topAssignees: string[] = []
  const topParent: string[] = []
  const topBlockedBy: string[] = []
  const sectionParent: string[] = []
  const sectionBlockedBy: string[] = []

  const pushLabels = (target: string[], raw: string) => {
    for (const item of splitListRespectingDelimiters(raw)) {
      const cleaned = stripOuterBackticks(item)
      if (cleaned !== '' && !NONE_PHRASE.test(cleaned)) {
        target.push(cleaned)
      }
    }
  }

  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i]!
    const wasInFence = fence !== undefined
    const transition = updateCodeFence(line, fence)
    fence = transition.nextFence
    if (wasInFence || transition.isFenceLine) {
      if (!wasInFence) {
        inTopMetadata = false
        activeTopListField = undefined
      }
      if (section === 'body') descriptionLines.push(line)
      continue
    }

    // Blockquotes never contribute metadata, headings, blockers, or checklists.
    if (/^\s*>/.test(line)) {
      inTopMetadata = false
      activeTopListField = undefined
      if (section === 'body') descriptionLines.push(line)
      continue
    }

    const heading = ATX_HEADING.exec(line)
    if (heading !== null) {
      const level = heading[1]!.length
      const rawHeading = heading[2]!.replace(/\s+#+\s*$/, '').trim()

      if (sectionLevel !== undefined && (section === 'answer' || section === 'comments' || section === 'acceptance')) {
        if (level > sectionLevel) {
          continue
        }
        sectionLevel = undefined
      }

      if (level === 1 && titleFromH1 === undefined && inTopMetadata) {
        titleFromH1 = rawHeading
        activeTopListField = undefined
        continue
      }

      inTopMetadata = false
      activeTopListField = undefined
      const kind = classifyHeading(rawHeading)
      if (kind === 'answer') {
        section = 'answer'
        sectionLevel = level
        hasAnswerSection = true
      } else if (kind === 'comments') {
        section = 'comments'
        sectionLevel = level
      } else if (kind === 'parent') {
        section = 'parent'
      } else if (kind === 'blockedBy') {
        section = 'blockedBy'
      } else if (kind === 'acceptance') {
        section = 'acceptance'
        sectionLevel = level
        hasAcceptanceHeading = true
      } else {
        section = 'body'
        if (kind === 'impl') hasImplHeading = true
        descriptionLines.push(line)
      }
      continue
    }

    // `## Answer` and `## Comments` are completely isolated from metadata,
    // description, blockers, and acceptance criteria.
    if (section === 'answer' || section === 'comments') {
      continue
    }

    if (inTopMetadata) {
      if (line.trim() === '') {
        activeTopListField = undefined
        if (descriptionLines.length > 0) {
          inTopMetadata = false
          descriptionLines.push(line)
        }
        continue
      }
      const topChecklist = CHECKLIST_ITEM.exec(line)
      if (topChecklist !== null) {
        inTopMetadata = false
        activeTopListField = undefined
        acceptance.push({ text: topChecklist[2]!.trim(), isChecked: topChecklist[1] !== ' ' })
        continue
      }
      const matched = matchTopMetadataLine(line)
      if (matched.kind === 'known') {
        activeTopListField = undefined
        const { key, value } = matched
        if (key === 'status') {
          topStatus ??= value
        } else if (key === 'type') {
          topType ??= value
        } else if (key === 'updatedAt') {
          topUpdatedAt ??= value
        } else if (key === 'closedAt') {
          topClosedAt ??= value
        } else if (key === 'labels') {
          if (value !== '') pushLabels(topLabels, value)
          else activeTopListField = 'labels'
        } else if (key === 'assignees') {
          if (value !== '') pushLabels(topAssignees, value)
          else activeTopListField = 'assignees'
        } else if (key === 'parent') {
          if (value !== '') topParent.push(value)
          else activeTopListField = 'parent'
        } else if (key === 'blockedBy') {
          if (value !== '') topBlockedBy.push(value)
          else activeTopListField = 'blockedBy'
        }
        continue
      }
      if (activeTopListField !== undefined && /^\s*[-*+]\s+(.+)$/.test(line)) {
        const bulletValue = line.replace(/^\s*[-*+]\s+/, '').trim()
        if (activeTopListField === 'labels') pushLabels(topLabels, bulletValue)
        else if (activeTopListField === 'assignees') pushLabels(topAssignees, bulletValue)
        else if (activeTopListField === 'parent') topParent.push(bulletValue)
        else if (activeTopListField === 'blockedBy') topBlockedBy.push(bulletValue)
        continue
      }
      if (matched.kind === 'other-header') {
        activeTopListField = undefined
        descriptionLines.push(line)
        continue
      }
      inTopMetadata = false
      activeTopListField = undefined
    }

    if (section === 'parent') {
      const trimmed = line.trim()
      if (trimmed !== '') sectionParent.push(trimmed)
      continue
    }
    if (section === 'blockedBy') {
      const trimmed = line.trim()
      if (trimmed !== '') sectionBlockedBy.push(trimmed)
      continue
    }

    const checklist = CHECKLIST_ITEM.exec(line)
    if (checklist !== null) {
      acceptance.push({ text: checklist[2]!.trim(), isChecked: checklist[1] !== ' ' })
      continue
    }

    if (section === 'acceptance') {
      continue
    }

    descriptionLines.push(line)
  }

  const fmTitle = frontmatterScalar(fm, ['title'])
  const title = fmTitle || titleFromH1 || fallbackTitle

  const stripEmphasis = (value: string) => {
    const unbackticked = stripOuterBackticks(value.trim())
    if (unbackticked.length >= 4 && unbackticked.startsWith('**') && unbackticked.endsWith('**')) {
      return unbackticked.slice(2, -2).trim()
    }
    return unbackticked
  }

  const rawStatus = stripEmphasis(frontmatterScalar(fm, ['status']) ?? topStatus ?? '')
  const isOpen = rawStatus === '' ? true : !CLOSED_STATUS.test(rawStatus)
  const isClaimed = isOpen && CLAIMED_STATUS.test(rawStatus)

  const rawType = stripEmphasis(frontmatterScalar(fm, ['type']) ?? topType ?? '')
  const normalizedType = NONE_PHRASE.test(rawType) ? '' : rawType.toLowerCase()
  const typeLabel =
    normalizedType === ''
      ? undefined
      : normalizedType.startsWith('wayfinder:')
        ? normalizedType
        : `wayfinder:${normalizedType}`

  const rawFmLabels: string[] = []
  for (const item of frontmatterList(fm, ['labels', 'label', 'triage'])) {
    pushLabels(rawFmLabels, item)
  }
  const labels: string[] = []
  const seenLabels = new Set<string>()
  const addLabel = (label: string) => {
    const trimmed = label.trim()
    if (trimmed === '' || seenLabels.has(trimmed)) return
    seenLabels.add(trimmed)
    labels.push(trimmed)
  }
  for (const label of rawFmLabels) addLabel(label)
  for (const label of topLabels) addLabel(label)
  if (typeLabel !== undefined) addLabel(typeLabel)
  if (isClaimed) addLabel('claimed')

  const hasWayfinderType =
    typeLabel !== undefined || labels.some(label => label.toLowerCase().startsWith('wayfinder:'))

  const assignees: string[] = []
  const seenAssignees = new Set<string>()
  const rawFmAssignees: string[] = []
  for (const item of frontmatterList(fm, ['assignees', 'assignee'])) {
    pushLabels(rawFmAssignees, item)
  }
  for (const raw of [...rawFmAssignees, ...topAssignees]) {
    const cleaned = raw.replace(/^@/, '').trim()
    if (cleaned !== '' && !seenAssignees.has(cleaned)) {
      seenAssignees.add(cleaned)
      assignees.push(cleaned)
    }
  }

  const explicitUpdatedAt = parseTimestamp(
    frontmatterScalar(fm, ['updated_at', 'updatedat', 'updated']) ?? topUpdatedAt,
  )
  const explicitClosedAt = !isOpen
    ? parseTimestamp(frontmatterScalar(fm, ['closed_at', 'closedat', 'closed']) ?? topClosedAt)
    : null

  const fmParent = frontmatterList(fm, ['parent', 'part_of'])
  const parentRaw = fmParent.length > 0 ? fmParent : topParent.length > 0 ? topParent : sectionParent

  const fmBlockedBy = frontmatterList(fm, ['blocked_by', 'blockedby'])
  const blockedByRaw = [...fmBlockedBy, ...topBlockedBy, ...sectionBlockedBy]

  const description = descriptionLines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return {
    title,
    isOpen,
    isClaimed,
    hasWayfinderType,
    hasAnswerSection,
    hasImplStructure: hasAcceptanceHeading || acceptance.length > 0 || hasImplHeading,
    labels,
    assignees,
    explicitUpdatedAt,
    explicitClosedAt,
    parentRaw,
    blockedByRaw,
    description,
    acceptance,
  }
}

type ScannedEntry = {
  key: TaskKey
  scope: string
  kind: TaskKind
  filename: string
  stem: string
  relPath: string
  mtimeIso: string
  parsed: ParsedMarkdown
  parent: TaskKey | null
  blockedBy: TaskKey[]
  hasInvalidBlocker: boolean
  suppressPendingCloseout: boolean
  diagnostics: TaskDiagnostic[]
}

const unwrapMarkdownLink = (raw: string): string => {
  const match = raw.match(/^\[([^\]]*)\]\(\s*(?:<([^<>]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)$/)
  if (match === null) return raw
  return (match[2] ?? match[3] ?? match[1] ?? '').trim()
}

const stripTrailingNote = (raw: string): string => raw.replace(/\s*(?:\([^)]*\)|（[^）]*）)\s*$/, '').trim()

const normalizeTitleForMatch = (title: string): string => title.trim().replace(/\s+/g, ' ').toLowerCase()

const stripTitleNumberPrefix = (title: string): string =>
  normalizeTitleForMatch(title.replace(/^#?\d+\s*[:：\-–—]\s*/, ''))

const extractRawReferenceItems = (rawLines: string[]): string[] => {
  const items: string[] = []
  for (const line of rawLines) {
    const stripped = line.trim().replace(/^(?:[-*+]|\d+\.)\s+/, '').trim()
    if (stripped === '' || NONE_PHRASE.test(stripped)) continue
    for (const part of splitListRespectingDelimiters(stripped)) {
      const cleaned = stripOuterBackticks(part.trim())
      if (cleaned !== '' && !NONE_PHRASE.test(cleaned)) {
        items.push(cleaned)
      }
    }
  }
  return items
}

type ResolutionContext = {
  taskPath: string
  byKey: Map<TaskKey, ScannedEntry>
  byPath: Map<string, ScannedEntry>
  byScope: Map<string, ScannedEntry[]>
  collidedKeys: Map<TaskKey, string[]>
  collidedPaths: Map<string, TaskKey>
}

type RefOutcome =
  | { kind: 'resolved'; key: TaskKey }
  | { kind: 'self' }
  | { kind: 'colliding'; key: TaskKey; paths: string[] }
  | { kind: 'ambiguous'; candidates: ScannedEntry[] }
  | { kind: 'missing' }

const resolveReference = (entry: ScannedEntry, rawRef: string, ctx: ResolutionContext, allowTitleFallback: boolean): RefOutcome => {
  const unwrapped = stripOuterBackticks(unwrapMarkdownLink(stripOuterBackticks(rawRef.trim())))
  if (unwrapped === '') return { kind: 'missing' }

  const core = stripOuterBackticks(unwrapMarkdownLink(stripOuterBackticks(stripTrailingNote(unwrapped))))
  const checkKey = (candidate: TaskKey): RefOutcome => {
    if (candidate === entry.key) return { kind: 'self' }
    const collided = ctx.collidedKeys.get(candidate)
    if (collided !== undefined) return { kind: 'colliding', key: candidate, paths: collided }
    if (ctx.byKey.has(candidate)) return { kind: 'resolved', key: candidate }
    return { kind: 'missing' }
  }

  // 1. Cross-scope or explicit Task Key (`scope/spec`, `scope/map`, `scope/01`, `scope/1`, `issues/01`).
  const slashIndex = core.indexOf('/')
  if (slashIndex > 0 && core.indexOf('/', slashIndex + 1) === -1 && !core.endsWith('.md')) {
    const refScope = core.slice(0, slashIndex).trim()
    const refItemRaw = core.slice(slashIndex + 1).trim()
    if (refScope !== '.' && refScope !== '..' && !refScope.includes('\\')) {
      const loweredItem = refItemRaw.toLowerCase()
      if (loweredItem === 'spec' || loweredItem === 'map') {
        const key = `${refScope}/${loweredItem}`
        if (isCanonicalTaskKey(key)) return checkKey(key)
      } else if (/^\d+$/.test(refItemRaw)) {
        const norm = normalizeTicketNumber(refItemRaw)
        if (norm !== null) {
          const key = `${refScope}/${norm}`
          if (isCanonicalTaskKey(key)) return checkKey(key)
        }
      }
    }
  }

  // 2. Normalized relative path (explicit `./` or `../`, `.md` file, or path containing `/`).
  if (core.startsWith('./') || core.startsWith('../') || core.includes('/') || /\.md$/i.test(core)) {
    const entryDir = posix.dirname(entry.relPath)
    const candidates: string[] = []
    if (core.startsWith('./') || core.startsWith('../')) {
      candidates.push(posix.normalize(posix.join(entryDir, core)))
      candidates.push(posix.normalize(core))
    } else {
      candidates.push(posix.normalize(core))
      candidates.push(posix.normalize(posix.join(ctx.taskPath, core)))
      candidates.push(posix.normalize(posix.join(entryDir, core)))
      if (entry.scope !== 'issues') {
        candidates.push(posix.normalize(posix.join(ctx.taskPath, entry.scope, core)))
      }
    }
    for (const candidatePath of candidates) {
      const collidedKey = ctx.collidedPaths.get(candidatePath)
      if (collidedKey !== undefined) {
        return { kind: 'colliding', key: collidedKey, paths: ctx.collidedKeys.get(collidedKey)! }
      }
      const hit = ctx.byPath.get(candidatePath)
      if (hit !== undefined) {
        return hit.key === entry.key ? { kind: 'self' } : { kind: 'resolved', key: hit.key }
      }
    }
    if (core.startsWith('./') || core.startsWith('../') || /\.md$/i.test(core)) {
      return { kind: 'missing' }
    }
  }

  // 3. Same-scope ticket filename stem (e.g. `01-login` for `01-login.md`).
  const scopeEntries = ctx.byScope.get(entry.scope) ?? []
  const stemMatch = scopeEntries.find(other => other.kind === 'task' && other.stem.toLowerCase() === core.toLowerCase())
  if (stemMatch !== undefined) {
    return stemMatch.key === entry.key ? { kind: 'self' } : { kind: 'resolved', key: stemMatch.key }
  }

  // 4. Same-scope number (`01`, `1`, `#01`, `01 (Title)`, `01: Title`, `01 - Title`).
  const numWithNote = unwrapped.match(/^#?(\d+)(?:\s*(?:\([^)]*\)|（[^）]*）))?$/)
  const numWithSep = numWithNote === null ? unwrapped.match(/^#?(\d+)\s*(?:[:：]|\s[-–—]\s)\s*.+$/) : null
  const numDigits = numWithNote?.[1] ?? numWithSep?.[1]
  if (numDigits !== undefined) {
    const norm = normalizeTicketNumber(numDigits)
    if (norm !== null) {
      return checkKey(`${entry.scope}/${norm}`)
    }
  }

  // 5. Same-scope container shorthand (`spec` or `map`).
  if (entry.scope !== 'issues' && (core.toLowerCase() === 'spec' || core.toLowerCase() === 'map')) {
    return checkKey(`${entry.scope}/${core.toLowerCase()}`)
  }

  // 6. Unique-title fallback within the same scope.
  if (allowTitleFallback) {
    const target = normalizeTitleForMatch(unwrapped)
    let matches = scopeEntries.filter(other => normalizeTitleForMatch(other.parsed.title) === target)
    if (matches.length === 0) {
      matches = scopeEntries.filter(other => stripTitleNumberPrefix(other.parsed.title) === target)
    }
    if (matches.length === 1) {
      const hit = matches[0]!
      return hit.key === entry.key ? { kind: 'self' } : { kind: 'resolved', key: hit.key }
    }
    if (matches.length > 1) {
      return { kind: 'ambiguous', candidates: matches }
    }
  }

  return { kind: 'missing' }
}

const dedupeDiagnostics = (diagnostics: TaskDiagnostic[]): TaskDiagnostic[] => {
  const seen = new Set<string>()
  const unique: TaskDiagnostic[] = []
  for (const diag of diagnostics) {
    const id = JSON.stringify([diag.code, diag.task ?? '', diag.paths ?? [], diag.message])
    if (!seen.has(id)) {
      seen.add(id)
      unique.push(diag)
    }
  }
  return unique.sort(
    (a, b) =>
      compareStrings(a.code, b.code) ||
      compareTaskKeys(a.task ?? '', b.task ?? '') ||
      compareStrings(a.message, b.message),
  )
}

type LocalScan = {
  identity: string | null
  waitingLabels: string[]
  entries: ScannedEntry[]
  byKey: Map<TaskKey, ScannedEntry>
  collidedKeys: Map<TaskKey, string[]>
  diagnostics: TaskDiagnostic[]
}

const fallbackTitleOf = (kind: TaskKind, scope: string, slug: string, normNum?: string) => {
  if (kind === 'spec') return `${scope} spec`
  if (kind === 'map') return `${scope} map`
  return slug !== '' ? slug.replace(/-/g, ' ') : (normNum ?? scope)
}

const scanLocalMarkdown = async (workspace: string, taskPath: string): Promise<LocalScan> => {
  const triage = await readTriageMapping(workspace)
  const root = await resolveTaskRoot(workspace, taskPath)
  if (root.status === 'missing') {
    return {
      identity: null,
      waitingLabels: triage.waitingLabels,
      entries: [],
      byKey: new Map(),
      collidedKeys: new Map(),
      diagnostics: [],
    }
  }

  const sourceDiagnostics: TaskDiagnostic[] = []
  type FileCandidate = {
    key: TaskKey
    scope: string
    kind: TaskKind
    filename: string
    stem: string
    slug: string
    normNum?: string
    relPath: string
    fullPath: string
  }

  const containerCandidates: FileCandidate[] = []
  const ticketBuckets = new Map<TaskKey, FileCandidate[]>()

  const scanIssuesDir = async (dirFull: string, dirRel: string, scope: string) => {
    let entries: Dirent[]
    try {
      entries = await readdir(dirFull, { withFileTypes: true })
    } catch (error: any) {
      if (error?.code === 'ENOENT') return
      sourceDiagnostics.push({
        code: 'unreadable-entry',
        message: `Cannot read ${dirRel}: ${error?.message ?? String(error)}`,
        paths: [dirRel],
      })
      return
    }
    entries.sort((a, b) => compareStrings(a.name, b.name))
    for (const entry of entries) {
      const childRel = `${dirRel}/${entry.name}`
      if (entry.isSymbolicLink()) {
        sourceDiagnostics.push({
          code: 'symlink-skipped',
          message: `Skipped symbolic link ${childRel}`,
          paths: [childRel],
        })
        continue
      }
      if (!entry.isFile()) continue
      const match = TICKET_FILENAME.exec(entry.name)
      if (match === null) continue
      const normNum = normalizeTicketNumber(match[1]!)
      if (normNum === null) continue
      const key = `${scope}/${normNum}`
      if (!isCanonicalTaskKey(key)) continue
      const candidate: FileCandidate = {
        key,
        scope,
        kind: 'task',
        filename: entry.name,
        stem: entry.name.replace(/\.md$/i, ''),
        slug: match[2] ?? '',
        normNum,
        relPath: childRel,
        fullPath: join(dirFull, entry.name),
      }
      const bucket = ticketBuckets.get(key)
      if (bucket === undefined) ticketBuckets.set(key, [candidate])
      else bucket.push(candidate)
    }
  }

  const rootEntries = [...root.entries].sort((a, b) => compareStrings(a.name, b.name))
  for (const entry of rootEntries) {
    const entryRel = `${taskPath}/${entry.name}`
    const entryFull = join(root.realRoot, entry.name)
    if (entry.isSymbolicLink()) {
      sourceDiagnostics.push({
        code: 'symlink-skipped',
        message: `Skipped symbolic link ${entryRel}`,
        paths: [entryRel],
      })
      continue
    }
    if (!entry.isDirectory()) continue

    if (entry.name === 'issues') {
      await scanIssuesDir(entryFull, entryRel, 'issues')
      continue
    }

    const feature = entry.name
    let featureEntries: Dirent[]
    try {
      featureEntries = await readdir(entryFull, { withFileTypes: true })
    } catch (error: any) {
      if (error?.code === 'ENOENT') continue
      sourceDiagnostics.push({
        code: 'unreadable-entry',
        message: `Cannot read ${entryRel}: ${error?.message ?? String(error)}`,
        paths: [entryRel],
      })
      continue
    }

    const validScope = isCanonicalTaskKey(`${feature}/spec`)
    const hasConventionalSlot = featureEntries.some(
      child => child.name === 'spec.md' || child.name === 'map.md' || child.name === 'issues',
    )
    if (!validScope) {
      if (hasConventionalSlot) {
        sourceDiagnostics.push({
          code: 'invalid-scope',
          message: `Skipped directory with invalid Task Key scope: ${entryRel}`,
          paths: [entryRel],
        })
      }
      continue
    }

    featureEntries.sort((a, b) => compareStrings(a.name, b.name))
    for (const child of featureEntries) {
      if (child.name !== 'spec.md' && child.name !== 'map.md' && child.name !== 'issues') continue
      const childRel = `${entryRel}/${child.name}`
      const childFull = join(entryFull, child.name)
      if (child.isSymbolicLink()) {
        sourceDiagnostics.push({
          code: 'symlink-skipped',
          message: `Skipped symbolic link ${childRel}`,
          paths: [childRel],
        })
        continue
      }
      if (child.name === 'issues') {
        if (child.isDirectory()) {
          await scanIssuesDir(childFull, childRel, feature)
        }
        continue
      }
      if (child.isFile()) {
        const kind: 'spec' | 'map' = child.name === 'spec.md' ? 'spec' : 'map'
        containerCandidates.push({
          key: `${feature}/${kind}`,
          scope: feature,
          kind,
          filename: child.name,
          stem: kind,
          slug: '',
          relPath: childRel,
          fullPath: childFull,
        })
      }
    }
  }

  // Detect same-scope duplicate-number collisions and exclude colliding keys
  // from execution while recording concrete diagnostics and paths.
  const collidedKeys = new Map<TaskKey, string[]>()
  const collidedPaths = new Map<string, TaskKey>()
  const scopeCollisionDiags = new Map<string, TaskDiagnostic[]>()
  const ticketCandidates: FileCandidate[] = []

  for (const [key, bucket] of [...ticketBuckets.entries()].sort(([a], [b]) => compareTaskKeys(a, b))) {
    if (bucket.length > 1) {
      bucket.sort((a, b) => compareStrings(a.relPath, b.relPath))
      const paths = bucket.map(item => item.relPath)
      const scope = bucket[0]!.scope
      collidedKeys.set(key, paths)
      for (const path of paths) collidedPaths.set(path, key)
      const diag: TaskDiagnostic = {
        code: 'duplicate-task-number',
        task: key,
        paths,
        message: `Duplicate task number for ${key}: ${paths.join(', ')}`,
      }
      sourceDiagnostics.push(diag)
      const list = scopeCollisionDiags.get(scope)
      if (list === undefined) scopeCollisionDiags.set(scope, [diag])
      else list.push(diag)
    } else {
      ticketCandidates.push(bucket[0]!)
    }
  }

  // Read and parse all non-colliding files.
  const entries: ScannedEntry[] = []
  for (const candidate of [...containerCandidates, ...ticketCandidates]) {
    let fileStats
    let text: string
    try {
      fileStats = await lstat(candidate.fullPath)
      if (!fileStats.isFile()) continue
      text = await readFile(candidate.fullPath, 'utf8')
    } catch (error: any) {
      if (error?.code === 'ENOENT') continue
      sourceDiagnostics.push({
        code: 'unreadable-entry',
        message: `Cannot read ${candidate.relPath}: ${error?.message ?? String(error)}`,
        paths: [candidate.relPath],
      })
      continue
    }
    const parsed = parseLocalMarkdownFile(
      text,
      fallbackTitleOf(candidate.kind, candidate.scope, candidate.slug, candidate.normNum),
    )
    entries.push({
      key: candidate.key,
      scope: candidate.scope,
      kind: candidate.kind,
      filename: candidate.filename,
      stem: candidate.stem,
      relPath: candidate.relPath,
      mtimeIso: fileStats.mtime.toISOString(),
      parsed,
      parent: null,
      blockedBy: [],
      hasInvalidBlocker: false,
      suppressPendingCloseout: false,
      diagnostics: [],
    })
  }

  entries.sort((a, b) => compareTaskKeys(a.key, b.key))

  const byKey = new Map<TaskKey, ScannedEntry>(entries.map(entry => [entry.key, entry]))
  const byPath = new Map<string, ScannedEntry>(entries.map(entry => [entry.relPath, entry]))
  const byScope = new Map<string, ScannedEntry[]>()
  for (const entry of entries) {
    const list = byScope.get(entry.scope)
    if (list === undefined) byScope.set(entry.scope, [entry])
    else list.push(entry)
  }

  const ctx: ResolutionContext = { taskPath, byKey, byPath, byScope, collidedKeys, collidedPaths }

  // Propagate same-scope collisions to containers and suppress Spec Pending Closeout.
  for (const [scope, diags] of scopeCollisionDiags) {
    const spec = byKey.get(`${scope}/spec`)
    const map = byKey.get(`${scope}/map`)
    if (spec !== undefined) {
      spec.suppressPendingCloseout = true
      spec.diagnostics.push(...diags)
    }
    if (map !== undefined) {
      map.diagnostics.push(...diags)
    }
  }

  // Pass A: Parent attribution (including dual `spec.md` + `map.md` rules).
  for (const entry of entries) {
    const scopeSpec = entry.scope === 'issues' ? undefined : byKey.get(`${entry.scope}/spec`)
    const scopeMap = entry.scope === 'issues' ? undefined : byKey.get(`${entry.scope}/map`)
    const explicitParentRaw = entry.parsed.parentRaw
    const hasExplicitDeclaration = explicitParentRaw.length > 0
    const parentItems = extractRawReferenceItems(explicitParentRaw)

    const markAmbiguousParent = (message: string, paths: string[] = [entry.relPath]) => {
      const diag: TaskDiagnostic = { code: 'ambiguous-parent', task: entry.key, paths, message }
      entry.diagnostics.push(diag)
      sourceDiagnostics.push(diag)
      if (scopeSpec !== undefined && entry.kind === 'task') {
        scopeSpec.suppressPendingCloseout = true
        scopeSpec.diagnostics.push(diag)
      }
    }

    if (hasExplicitDeclaration) {
      if (parentItems.length === 0) {
        // Explicit `Parent: None` -> standalone.
        entry.parent = null
      } else if (parentItems.length > 1) {
        markAmbiguousParent(`Ambiguous Parent declaration on ${entry.key}: ${parentItems.join(', ')}`)
      } else {
        const outcome = resolveReference(entry, parentItems[0]!, ctx, false)
        if (outcome.kind === 'resolved') {
          entry.parent = outcome.key
        } else if (outcome.kind === 'self') {
          markAmbiguousParent(`Invalid Parent on ${entry.key}: task cannot be its own parent`)
        } else if (outcome.kind === 'colliding') {
          markAmbiguousParent(
            `Ambiguous Parent "${parentItems[0]}" on ${entry.key}: collides on ${outcome.key}`,
            [entry.relPath, ...outcome.paths],
          )
        } else {
          markAmbiguousParent(`Unresolved Parent "${parentItems[0]}" on ${entry.key}`)
        }
      }
      continue
    }

    if (entry.kind !== 'task' || entry.scope === 'issues') {
      entry.parent = null
      continue
    }

    if (scopeSpec !== undefined && scopeMap !== undefined) {
      // Dual-container directory: explicit Parent -> wayfinder Type -> ordinary implementation ticket -> ambiguous.
      const hasTriageLabel = entry.parsed.labels.some(label => triage.allLabelsLower.has(label.toLowerCase()))
      const hasWayfinderOnlySignal = !entry.parsed.hasWayfinderType && (entry.parsed.hasAnswerSection || entry.parsed.isClaimed)
      const isOrdinaryImpl = !hasWayfinderOnlySignal && (entry.parsed.hasImplStructure || hasTriageLabel)
      if (entry.parsed.hasWayfinderType) {
        entry.parent = scopeMap.key
      } else if (isOrdinaryImpl) {
        entry.parent = scopeSpec.key
      } else {
        markAmbiguousParent(
          `Cannot determine whether ${entry.key} belongs to ${scopeSpec.key} or ${scopeMap.key}; declare Parent or Type`,
          [entry.relPath, scopeSpec.relPath, scopeMap.relPath],
        )
      }
    } else if (scopeSpec !== undefined) {
      entry.parent = scopeSpec.key
    } else if (scopeMap !== undefined) {
      entry.parent = scopeMap.key
    } else {
      entry.parent = null
    }
  }

  // Pass B: `Blocked by` resolution and invalid-blocker diagnostics.
  for (const entry of entries) {
    const rawRefs = extractRawReferenceItems(entry.parsed.blockedByRaw)
    const resolvedBlockers = new Set<TaskKey>()

    for (const rawRef of rawRefs) {
      const outcome = resolveReference(entry, rawRef, ctx, true)
      if (outcome.kind === 'resolved') {
        resolvedBlockers.add(outcome.key)
      } else if (outcome.kind === 'self') {
        entry.hasInvalidBlocker = true
        const diag: TaskDiagnostic = {
          code: 'self-blocker',
          task: entry.key,
          paths: [entry.relPath],
          message: `Invalid Blocked by "${rawRef}" on ${entry.key}: task cannot block itself`,
        }
        entry.diagnostics.push(diag)
        sourceDiagnostics.push(diag)
      } else if (outcome.kind === 'colliding') {
        entry.hasInvalidBlocker = true
        const diag: TaskDiagnostic = {
          code: 'colliding-blocker',
          task: entry.key,
          paths: [entry.relPath, ...outcome.paths],
          message: `Invalid Blocked by "${rawRef}" on ${entry.key}: ${outcome.key} has duplicate task files`,
        }
        entry.diagnostics.push(diag)
        sourceDiagnostics.push(diag)
      } else if (outcome.kind === 'ambiguous') {
        entry.hasInvalidBlocker = true
        const candidateKeys = outcome.candidates.map(item => item.key).sort(compareTaskKeys)
        const candidatePaths = outcome.candidates.map(item => item.relPath).sort(compareStrings)
        const diag: TaskDiagnostic = {
          code: 'ambiguous-blocker',
          task: entry.key,
          paths: [entry.relPath, ...candidatePaths],
          message: `Ambiguous Blocked by "${rawRef}" on ${entry.key}: matches ${candidateKeys.join(', ')}`,
        }
        entry.diagnostics.push(diag)
        sourceDiagnostics.push(diag)
      } else {
        entry.hasInvalidBlocker = true
        const diag: TaskDiagnostic = {
          code: 'missing-blocker',
          task: entry.key,
          paths: [entry.relPath],
          message: `Unresolved Blocked by "${rawRef}" on ${entry.key}: no matching Task found`,
        }
        entry.diagnostics.push(diag)
        sourceDiagnostics.push(diag)
      }
    }

    entry.blockedBy = [...resolvedBlockers].sort(compareTaskKeys)
    entry.diagnostics = dedupeDiagnostics(entry.diagnostics)
  }

  return {
    identity: root.identity,
    waitingLabels: triage.waitingLabels,
    entries,
    byKey,
    collidedKeys,
    diagnostics: dedupeDiagnostics(sourceDiagnostics),
  }
}

export const localMarkdown = (workspace: string, taskPath: string): TaskSource => ({
  read: async (): Promise<SourceRead> => {
    const scanned = await scanLocalMarkdown(workspace, taskPath)
    const tasks: SourceTask[] = scanned.entries.map(entry => ({
      key: entry.key,
      display: displayTaskKey(entry.key),
      number: null,
      kind: entry.kind,
      location: { kind: 'workspace-path', path: entry.relPath },
      title: entry.parsed.title,
      isOpen: entry.parsed.isOpen,
      closedAt: entry.parsed.explicitClosedAt,
      updatedAt: entry.parsed.explicitUpdatedAt ?? entry.mtimeIso,
      body: entry.parsed.description,
      labels: entry.parsed.labels,
      parent: entry.parent,
      blockedBy: entry.blockedBy,
      ...(entry.hasInvalidBlocker ? { hasInvalidBlocker: true } : {}),
      ...(entry.suppressPendingCloseout ? { suppressPendingCloseout: true } : {}),
      ...(entry.diagnostics.length > 0 ? { diagnostics: entry.diagnostics } : {}),
    }))

    return {
      identity: scanned.identity,
      waitingLabels: scanned.waitingLabels,
      tasks,
      ...(scanned.diagnostics.length > 0 ? { diagnostics: scanned.diagnostics } : {}),
    }
  },
  readOne: async (key: TaskKey): Promise<SourceTaskDetail> => {
    const scanned = await scanLocalMarkdown(workspace, taskPath)
    if (scanned.identity === null) {
      throw new TaskSourceError('failed', `Local Markdown task directory ${taskPath} does not exist yet`)
    }
    const collided = scanned.collidedKeys.get(key)
    if (collided !== undefined) {
      throw new TaskSourceError('failed', `Duplicate task number for ${key}: ${collided.join(', ')}`)
    }
    const entry = scanned.byKey.get(key)
    if (entry === undefined) {
      throw new TaskSourceError('failed', `Local Markdown Task Source has no Task ${key}`)
    }

    return {
      identity: scanned.identity,
      key: entry.key,
      display: displayTaskKey(entry.key),
      number: null,
      kind: entry.kind,
      location: { kind: 'workspace-path', path: entry.relPath },
      title: entry.parsed.title,
      isOpen: entry.parsed.isOpen,
      closedAt: entry.parsed.explicitClosedAt,
      updatedAt: entry.parsed.explicitUpdatedAt ?? entry.mtimeIso,
      labels: entry.parsed.labels,
      assignees: entry.parsed.assignees,
      url: null,
      body: entry.parsed.description,
      parsed: { description: entry.parsed.description, acceptance: entry.parsed.acceptance },
      ...(entry.diagnostics.length > 0 ? { diagnostics: entry.diagnostics } : {}),
    }
  },
})
