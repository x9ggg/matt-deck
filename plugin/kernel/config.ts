// Task kernel: reading and writing the project config. Host-agnostic: it knows a
// workspace directory and nothing about who asks.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'

export type TaskSourceConfig = { type: 'github-issues' } | { type: 'local-markdown'; path: string }

export type ProjectConfig = {
  taskSource: TaskSourceConfig
  skillSource: { type: 'directory'; path: string } | { type: 'plugin'; name: string }
}

export type ProjectConfigResult =
  | { configured: false; workspace: string }
  | { configured: true; workspace: string; config: ProjectConfig }

const CONFIG_PATH = '.matt-deck/config.json'

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const WINDOWS_DRIVE = /^[A-Za-z]:/

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value !== ''

// Why a local-markdown Task Source path is invalid, or undefined when valid
// (ADR-0007): must be a relative POSIX path inside the Workspace, rejecting
// empty/whitespace strings, control characters, backslashes, Windows drive
// prefixes, absolute paths, home shorthands (`~`), empty segments, and `.` or
// `..` segments.
export const localMarkdownPathProblem = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value === '' || value.trim() === '') {
    return 'taskSource.path must be a non-empty relative path under the workspace'
  }
  if (value.trim() !== value) {
    return 'taskSource.path must not have leading or trailing whitespace'
  }
  if (CONTROL_CHARS.test(value)) {
    return 'taskSource.path must not contain control characters'
  }
  if (value.includes('\\') || WINDOWS_DRIVE.test(value)) {
    return 'taskSource.path must be a POSIX relative path without backslashes or drive prefixes'
  }
  if (isAbsolute(value) || value.startsWith('/')) {
    return 'taskSource.path must be a relative path under the workspace, not an absolute path'
  }
  if (value.startsWith('~')) {
    return 'taskSource.path must be a relative path under the workspace, not a home-relative ("~") path'
  }
  const stripped = value.replace(/\/+$/, '')
  const segments = stripped.split('/')
  if (segments.some(segment => segment === '')) {
    return 'taskSource.path must not contain empty path segments ("//")'
  }
  if (segments.some(segment => segment === '.' || segment === '..')) {
    return 'taskSource.path must be a relative path under the workspace without "." or ".." segments'
  }

  return undefined
}

// Validates and normalizes a local-markdown Task Source path (ADR-0007).
export const normalizeLocalMarkdownPath = (value: unknown): string | undefined => {
  if (localMarkdownPathProblem(value) !== undefined) {
    return undefined
  }

  return (value as string).replace(/\/+$/, '')
}

// Why the config is malformed, or undefined when it is well formed.
const problemOf = (value: unknown): string | undefined => {
  if (!isObject(value)) {
    return 'it must be a JSON object'
  }
  const { taskSource, skillSource } = value
  if (!isObject(taskSource)) {
    return 'taskSource must be { "type": "github-issues" } or { "type": "local-markdown", "path": "<relative path>" }'
  }
  if (taskSource.type === 'local-markdown') {
    const pathProblem = localMarkdownPathProblem(taskSource.path)
    if (pathProblem !== undefined) {
      return pathProblem
    }
  } else if (taskSource.type !== 'github-issues') {
    return 'taskSource.type must be "github-issues" or "local-markdown"'
  }
  if (isObject(skillSource) && skillSource.type === 'directory' && isNonEmptyString(skillSource.path)) {
    return undefined
  }
  if (isObject(skillSource) && skillSource.type === 'plugin' && isNonEmptyString(skillSource.name)) {
    return undefined
  }

  return 'skillSource must be { "type": "directory", "path": "..." } or { "type": "plugin", "name": "..." }'
}

const canonicalConfigOf = (value: ProjectConfig): ProjectConfig => ({
  taskSource:
    value.taskSource.type === 'local-markdown'
      ? { type: 'local-markdown', path: normalizeLocalMarkdownPath(value.taskSource.path)! }
      : { type: 'github-issues' },
  skillSource:
    value.skillSource.type === 'directory'
      ? { type: 'directory', path: value.skillSource.path }
      : { type: 'plugin', name: value.skillSource.name },
})

// Throws when the config exists but is malformed.
export const readProjectConfig = async (workspace: string): Promise<ProjectConfigResult> => {
  let text: string
  try {
    text = await readFile(join(workspace, CONFIG_PATH), 'utf8')
  } catch (error: any) {
    if (error.code === 'ENOENT') {
      return { configured: false, workspace }
    }
    throw error
  }

  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error: any) {
    throw new Error(`${CONFIG_PATH} is not valid JSON: ${error.message}`)
  }
  const problem = problemOf(value)
  if (problem !== undefined) {
    throw new Error(`${CONFIG_PATH} is malformed: ${problem}`)
  }

  return { configured: true, workspace, config: canonicalConfigOf(value as ProjectConfig) }
}

// Writes the project config, making the workspace a Configured Project: of
// each source only its type, and its path or name, so nothing a survey added
// to a source (one machine's judgement at one moment) goes with the
// repository. Throws when the config is malformed, or when one exists and
// `replace` is not set: an existing config is never overwritten silently.
export const writeProjectConfig = async (workspace: string, value: unknown, replace: boolean) => {
  const problem = problemOf(value)
  if (problem !== undefined) {
    throw new Error(`Not written, the config is malformed: ${problem}`)
  }
  const config = canonicalConfigOf(value as ProjectConfig)
  const path = join(workspace, CONFIG_PATH)
  await mkdir(dirname(path), { recursive: true })
  try {
    await writeFile(path, `${JSON.stringify(config, null, 2)}\n`, { flag: replace ? 'w' : 'wx' })
  } catch (error: any) {
    if (error.code === 'EEXIST') {
      throw new Error(`Not written, ${CONFIG_PATH} already exists: pass replace to overwrite it`)
    }
    throw error
  }

  return config
}
