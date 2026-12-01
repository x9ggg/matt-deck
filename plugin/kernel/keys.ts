// Task Key utilities shared by the task kernel, local state and Deck service
// (GLOSSARY.md: Task Key; ADR-0007).
//
// GitHub Issues uses canonical decimal strings ("12", displayed as "#12").
// Local Markdown uses scoped keys ("<feature>/spec", "<feature>/map",
// "<feature>/<NN>", "issues/<NN>"), where <NN> is zero-padded to at least two
// digits ("01", "10", "100"). The two key spaces are disjoint.

export type TaskKey = string

// Canonical GitHub Issues Task Key: a positive decimal integer with no leading
// zeros ("1", "12").
const CANONICAL_INT_KEY = /^[1-9]\d*$/

// Normalized local Markdown ticket number: two-digit zero-padded ("00"–"99")
// or multi-digit without leading zero ("100"+).
const NORMALIZED_SCOPED_NUMBER = /^(?:0\d|[1-9]\d+)$/

// Control characters and path separators forbidden inside a scoped key's scope
// segment.
const INVALID_SCOPE_CHARS = /[\\/\x00-\x1f\x7f]/

export const isPositiveInt = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 1

// The positive integer a canonical GitHub Issues Task Key names, or null for a
// non-numeric Task Key.
export const numericTaskKey = (key: TaskKey): number | null => {
  if (!CANONICAL_INT_KEY.test(key)) return null
  const parsed = Number(key)
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : null
}

// Whether `value` is a canonical Task Key string: either a canonical positive
// integer ("12") or a scoped local key ("<scope>/spec", "<scope>/map",
// "<scope>/<NN>"). Display strings ("#12"), unnormalized numbers ("01", "0"),
// and file paths (".scratch/auth/issues/01-login.md") are rejected.
export const isCanonicalTaskKey = (value: unknown): value is TaskKey => {
  if (typeof value !== 'string' || value === '') return false
  if (numericTaskKey(value) !== null) return true
  const slash = value.indexOf('/')
  if (slash <= 0 || value.indexOf('/', slash + 1) !== -1) return false
  const scope = value.slice(0, slash)
  const item = value.slice(slash + 1)
  if (
    scope.trim() !== scope ||
    scope === '.' ||
    scope === '..' ||
    scope.startsWith('#') ||
    INVALID_SCOPE_CHARS.test(scope)
  ) {
    return false
  }
  return item === 'spec' || item === 'map' || NORMALIZED_SCOPED_NUMBER.test(item)
}

// Accepts either a positive integer (GitHub compatibility) or a canonical Task
// Key string, returning its canonical string Task Key; undefined otherwise.
export const parseTaskKeyInput = (value: unknown): TaskKey | undefined => {
  if (isPositiveInt(value)) return String(value)
  return isCanonicalTaskKey(value) ? value : undefined
}

// How a Task Key is displayed to the person: "#12" for GitHub Issues, or the
// scoped Task Key itself ("auth/01", "auth/spec") for local Markdown.
export const displayTaskKey = (key: TaskKey): string =>
  numericTaskKey(key) !== null ? `#${key}` : key

// The positive integers of those keys that are numeric, in order: used for the
// backward-compatible GitHub integer fields alongside canonical string key
// arrays.
export const numericKeysOf = (keys: readonly TaskKey[]): number[] => {
  const result: number[] = []
  for (const key of keys) {
    const number = numericTaskKey(key)
    if (number !== null) result.push(number)
  }
  return result
}

const SCOPED_ITEM_RANK: Record<string, number> = { spec: 0, map: 1 }

const scopedParts = (key: TaskKey): [string, string] | null => {
  const slash = key.indexOf('/')
  if (slash <= 0 || key.indexOf('/', slash + 1) !== -1) return null
  return [key.slice(0, slash), key.slice(slash + 1)]
}

// Stable total order for Task Keys: numeric keys by value (2 before 10),
// then scoped keys by scope, container (spec, map), natural number (02 before
// 10 before 100) and other item names, then fallback strings by code point.
export const compareTaskKeys = (a: TaskKey, b: TaskKey): number => {
  if (a === b) return 0
  const numA = numericTaskKey(a)
  const numB = numericTaskKey(b)
  if (numA !== null || numB !== null) {
    if (numA !== null && numB !== null) return numA - numB
    return numA !== null ? -1 : 1
  }
  const scopeA = scopedParts(a)
  const scopeB = scopedParts(b)
  if (scopeA !== null || scopeB !== null) {
    if (scopeA !== null && scopeB !== null) {
      if (scopeA[0] !== scopeB[0]) return scopeA[0] < scopeB[0] ? -1 : 1
      const itemA = scopeA[1]
      const itemB = scopeB[1]
      const rankA = SCOPED_ITEM_RANK[itemA]
      const rankB = SCOPED_ITEM_RANK[itemB]
      if (rankA !== undefined && rankB !== undefined) return rankA - rankB
      if (rankA !== undefined) return -1
      if (rankB !== undefined) return 1
      const nA = /^\d+$/.test(itemA) ? Number(itemA) : null
      const nB = /^\d+$/.test(itemB) ? Number(itemB) : null
      if (nA !== null || nB !== null) {
        if (nA !== null && nB !== null && nA !== nB) return nA - nB
        if (nA !== null && nB !== null) return itemA < itemB ? -1 : 1
        return nA !== null ? -1 : 1
      }
      return itemA < itemB ? -1 : 1
    }
    return scopeA !== null ? -1 : 1
  }
  return a < b ? -1 : 1
}
