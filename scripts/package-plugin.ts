// Build and verify the zero-dependency GitHub Release plugin archive
// (`matt-deck-plugin-v<version>.tar.gz` + `SHA256SUMS`) per ADR-0008.
// Uses only Node built-in modules to build deterministic POSIX ustar `.tar.gz`
// archives (and system `tar` for extraction/listing audits) so it runs directly
// on Node 22/24/26 with no third-party dependencies or build step.
import { isUtf8 } from 'node:buffer'
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(import.meta.dirname, '..')
const DEFAULT_PLUGIN_DIR = join(REPO_ROOT, 'plugin')
const DEFAULT_PRIVATE_PATHS_FILE = join(REPO_ROOT, '.githooks', 'private-paths')

export const ARCHIVE_ROOT_DIR = 'matt-deck-plugin'
export const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/

export const REQUIRED_ENTRYPOINTS = [
  'package.json',
  '.claude-plugin/plugin.json',
  'server/main.ts',
  'cli/codex.ts',
  'cli/main.ts',
  'cli/end-session.ts',
  'codex/pane.html',
  'skills/configure/SKILL.md',
] as const

const SERVER_INFO_VERSION_SOURCE = String.raw`\bserverInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*(['"])([^'"]+)\1[^{}]*\}`
const APP_INFO_VERSION_SOURCE = String.raw`\bappInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*(['"])([^'"]+)\1[^{}]*\}`

const TAR_ENV: NodeJS.ProcessEnv = { ...process.env, COPYFILE_DISABLE: '1', TZ: 'UTC' }

const USAGE = `Usage: node scripts/package-plugin.ts --out <dir> [--tag v<version>] [--verify]

Build a zero-dependency GitHub Release archive (matt-deck-plugin-v<version>.tar.gz)
and SHA256SUMS from plugin/, checking three-way version consistency and source hygiene.
Options:
  --out <dir>       Output directory for the archive and SHA256SUMS (required)
  --tag v<version>  Require plugin version to match the given Git release tag
  --verify          Extract the archive into a temp dir and run bare-copy checks
  --help, -h        Show this help message
Exit codes: 0 success, 1 validation/build/verify failure, 2 invalid arguments.
`

const compareCodePoint = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)

const isTestFileName = (name: string): boolean => /\.(?:test|spec)\.[^./]+$/i.test(name)

const isTestDirName = (name: string): boolean => name === 'tests' || name === '__tests__'

const CLAUDE_GENERATED_TYPES_DIR = '.claude-plugin/types'

const isClaudeGeneratedTypesPath = (relPath: string): boolean =>
  relPath === CLAUDE_GENERATED_TYPES_DIR || relPath.startsWith(`${CLAUDE_GENERATED_TYPES_DIR}/`)

const isForbiddenSegment = (segment: string): boolean =>
  segment === 'node_modules' || segment === '.git' || segment === '.DS_Store' || segment.startsWith('._')

export const archiveFileName = (version: string): string => `${ARCHIVE_ROOT_DIR}-v${version}.tar.gz`

export type PluginVersions = {
  pluginJson: string
  serverMain: string
  codexPane: string
}

const extractSingleVersion = (text: string, patternSource: string, label: string): string => {
  const matches = Array.from(text.matchAll(new RegExp(patternSource, 'g')))
  if (matches.length === 0) {
    throw new Error(`Could not find ${label}`)
  }
  if (matches.length > 1) {
    throw new Error(`Found multiple ${label} declarations (${matches.length})`)
  }
  const version = matches[0]?.[2]
  if (!version) {
    throw new Error(`Empty ${label}`)
  }
  return version
}

export const readPluginVersions = async (pluginDir: string): Promise<PluginVersions> => {
  const [pluginJsonRaw, serverMainText, codexPaneText] = await Promise.all([
    readFile(join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8'),
    readFile(join(pluginDir, 'server', 'main.ts'), 'utf8'),
    readFile(join(pluginDir, 'codex', 'pane.html'), 'utf8'),
  ])

  let parsed: unknown
  try {
    parsed = JSON.parse(pluginJsonRaw)
  } catch (error) {
    throw new Error(
      `Invalid JSON in .claude-plugin/plugin.json: ${error instanceof Error ? error.message : String(error)}`,
    )
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('.claude-plugin/plugin.json must be a JSON object')
  }
  const manifest = parsed as Record<string, unknown>
  if (manifest.name !== 'matt-deck') {
    throw new Error(`.claude-plugin/plugin.json name must be "matt-deck", got ${JSON.stringify(manifest.name)}`)
  }
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    throw new Error('.claude-plugin/plugin.json must declare a non-empty string version')
  }

  return {
    pluginJson: manifest.version,
    serverMain: extractSingleVersion(serverMainText, SERVER_INFO_VERSION_SOURCE, 'serverInfo.version in server/main.ts'),
    codexPane: extractSingleVersion(codexPaneText, APP_INFO_VERSION_SOURCE, 'appInfo.version in codex/pane.html'),
  }
}

export const assertConsistentVersions = (versions: PluginVersions, tag?: string): string => {
  const { pluginJson, serverMain, codexPane } = versions
  if (pluginJson !== serverMain || pluginJson !== codexPane) {
    throw new Error(
      `Version mismatch across plugin files: .claude-plugin/plugin.json=${pluginJson}, server/main.ts=${serverMain}, codex/pane.html=${codexPane}`,
    )
  }
  if (!SEMVER_PATTERN.test(pluginJson)) {
    throw new Error(`Invalid SemVer version in plugin files: "${pluginJson}"`)
  }
  if (tag !== undefined) {
    const expectedTag = `v${pluginJson}`
    if (tag !== expectedTag) {
      throw new Error(`Release tag "${tag}" does not match plugin version "${expectedTag}"`)
    }
  }
  return pluginJson
}

export const verifyPluginVersion = async (pluginDir: string, tag?: string): Promise<string> => {
  const versions = await readPluginVersions(pluginDir)
  return assertConsistentVersions(versions, tag)
}

export const loadPrivatePathPatterns = async (filePath = DEFAULT_PRIVATE_PATHS_FILE): Promise<RegExp[]> => {
  const raw = await readFile(filePath, 'utf8')
  const patterns = raw
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'))
    .map(line => new RegExp(line))
  if (patterns.length === 0) {
    throw new Error(`No private-path patterns found in ${filePath}`)
  }
  return patterns
}

const assertNoPrivatePaths = (relPath: string, content: Buffer, patterns: readonly RegExp[]): void => {
  if (!isUtf8(content) || content.includes(0)) {
    return
  }
  const lines = content.toString('utf8').split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!
    for (const pattern of patterns) {
      if (pattern.test(line)) {
        throw new Error(`Private path pattern /${pattern.source}/ matched in ${relPath}:${index + 1}`)
      }
    }
  }
}

const assertZeroDependencies = (relPath: string, content: Buffer): void => {
  if (relPath !== 'package.json') {
    return
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(content.toString('utf8'))
  } catch (error) {
    throw new Error(`Invalid JSON in plugin/package.json: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('plugin/package.json must be a JSON object')
  }
  const pkg = parsed as Record<string, unknown>
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
    const value = pkg[field]
    if (value !== undefined && (typeof value !== 'object' || value === null || Object.keys(value).length > 0)) {
      throw new Error(`plugin/package.json must not declare ${field}`)
    }
  }
}

const assertValidDirectory = async (dirPath: string, label: string): Promise<void> => {
  const resolved = resolve(dirPath)
  const dirStat = await lstat(resolved)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    throw new Error(`${label} must be a real directory (not a symlink): ${dirPath}`)
  }
}

const assertSafeEntryStat = (
  entryStat: { isSymbolicLink: () => boolean; isFile: () => boolean; isDirectory: () => boolean; nlink: number },
  relPath: string,
  context: string,
): void => {
  if (entryStat.isSymbolicLink()) {
    throw new Error(`Forbidden symlink in ${context}: ${relPath}`)
  }
  if (!entryStat.isFile() && !entryStat.isDirectory()) {
    throw new Error(`Forbidden non-regular file in ${context}: ${relPath}`)
  }
  if (entryStat.isFile() && entryStat.nlink > 1) {
    throw new Error(`Forbidden hardlink in ${context} (nlink=${entryStat.nlink}): ${relPath}`)
  }
}

export type StagedFile = {
  relPath: string
  content: Buffer
  mode: number
}

export const collectPluginFiles = async (
  pluginDir: string,
  privatePathPatterns: readonly RegExp[],
): Promise<StagedFile[]> => {
  const resolvedRoot = resolve(pluginDir)
  await assertValidDirectory(resolvedRoot, 'Plugin source directory')

  const files: StagedFile[] = []

  const walk = async (currentDir: string, relDir: string): Promise<void> => {
    const names = (await readdir(currentDir)).sort(compareCodePoint)
    for (const name of names) {
      const fullPath = join(currentDir, name)
      const relPath = relDir === '' ? name : `${relDir}/${name}`
      const entryStat = await lstat(fullPath)

      assertSafeEntryStat(entryStat, relPath, 'plugin source')
      if (isForbiddenSegment(name)) {
        throw new Error(`Forbidden entry in plugin source: ${relPath}`)
      }

      if (entryStat.isDirectory()) {
        // Test directories and Claude Code's generated `.claude-plugin/types/` directory
        // (created by `claude plugin test plugin`) are excluded from the runtime release archive.
        if (isTestDirName(name) || relPath === CLAUDE_GENERATED_TYPES_DIR) {
          continue
        }
        await walk(fullPath, relPath)
        continue
      }

      // Mod/plugin test files (such as hooks/register.test.tsx for `claude plugin test plugin`)
      // live in plugin/ in git but are excluded from the runtime release archive.
      if (isTestFileName(name)) {
        continue
      }

      const content = await readFile(fullPath)
      assertZeroDependencies(relPath, content)
      assertNoPrivatePaths(relPath, content, privatePathPatterns)
      const mode = (entryStat.mode & 0o100) !== 0 ? 0o755 : 0o644
      files.push({ relPath, content, mode })
    }
  }

  await walk(resolvedRoot, '')
  files.sort((a, b) => compareCodePoint(a.relPath, b.relPath))

  const present = new Set(files.map(file => file.relPath))
  const missing = REQUIRED_ENTRYPOINTS.filter(entrypoint => !present.has(entrypoint))
  if (missing.length > 0) {
    throw new Error(`Missing required plugin entrypoint(s): ${missing.join(', ')}`)
  }

  return files
}

export const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

export const formatSha256Sums = (digest: string, archiveName: string): string => {
  if (!/^[0-9a-f]{64}$/.test(digest)) {
    throw new Error(`Invalid SHA-256 hex digest: ${digest}`)
  }
  if (archiveName.length === 0 || /[\s/\\]/.test(archiveName)) {
    throw new Error(`Invalid archive filename: ${archiveName}`)
  }
  return `${digest}  ${archiveName}\n`
}

export const parseSha256Sums = (content: string, expectedArchiveName: string): string => {
  const trimmed = content.endsWith('\n') ? content.slice(0, -1) : content
  if (trimmed.length === 0 || trimmed.includes('\n') || trimmed.includes('\r')) {
    throw new Error('SHA256SUMS must contain exactly one checksum line')
  }
  const match = /^([0-9a-f]{64})  ([^\s/]+)$/.exec(trimmed)
  if (match === null) {
    throw new Error(`Invalid SHA256SUMS format: ${trimmed}`)
  }
  const digest = match[1]!
  const filename = match[2]!
  if (filename !== expectedArchiveName) {
    throw new Error(`SHA256SUMS targets "${filename}", expected "${expectedArchiveName}"`)
  }
  return digest
}

const TAR_BLOCK_SIZE = 512
const MAX_USTAR_SIZE = 0o77777777777
const MAX_USTAR_NAME_BYTES = 100
const MAX_USTAR_PREFIX_BYTES = 155

const splitUstarPath = (entryPath: string): { name: string; prefix: string } => {
  if (Buffer.byteLength(entryPath, 'utf8') <= MAX_USTAR_NAME_BYTES) {
    return { name: entryPath, prefix: '' }
  }
  const searchEnd = entryPath.endsWith('/') ? entryPath.length - 2 : entryPath.length - 1
  for (let slash = entryPath.lastIndexOf('/', searchEnd); slash > 0; slash = entryPath.lastIndexOf('/', slash - 1)) {
    const prefix = entryPath.slice(0, slash)
    const name = entryPath.slice(slash + 1)
    if (
      name.length > 0 &&
      Buffer.byteLength(name, 'utf8') <= MAX_USTAR_NAME_BYTES &&
      Buffer.byteLength(prefix, 'utf8') <= MAX_USTAR_PREFIX_BYTES
    ) {
      return { name, prefix }
    }
  }
  throw new Error(`Archive entry path exceeds POSIX ustar name/prefix limits: ${entryPath}`)
}

const buildUstarHeader = (entryPath: string, typeflag: '0' | '5', mode: number, size: number): Buffer => {
  if (size < 0 || size > MAX_USTAR_SIZE) {
    throw new Error(`Archive entry size out of POSIX ustar range (${size}): ${entryPath}`)
  }
  const { name, prefix } = splitUstarPath(entryPath)
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0)

  Buffer.from(name, 'utf8').copy(header, 0)
  header.write(`${(mode & 0o7777).toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
  header.write('0000000\0', 108, 8, 'ascii')
  header.write('0000000\0', 116, 8, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
  header.write('00000000000\0', 136, 12, 'ascii')
  header.fill(0x20, 148, 156)
  header.write(typeflag, 156, 1, 'ascii')
  header.write('ustar\0', 257, 6, 'ascii')
  header.write('00', 263, 2, 'ascii')
  header.write('root\0', 265, 32, 'ascii')
  header.write('root\0', 297, 32, 'ascii')
  header.write('0000000\0', 329, 8, 'ascii')
  header.write('0000000\0', 337, 8, 'ascii')
  if (prefix.length > 0) {
    Buffer.from(prefix, 'utf8').copy(header, 345)
  }

  let checksum = 0
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i]!
  }
  header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
  return header
}

export const buildDeterministicTarGz = (files: readonly StagedFile[]): Buffer => {
  const sortedFiles = [...files].sort((a, b) => compareCodePoint(a.relPath, b.relPath))
  const dirSet = new Set<string>([''])
  for (const file of sortedFiles) {
    const parts = file.relPath.split('/')
    for (let depth = 1; depth < parts.length; depth += 1) {
      dirSet.add(parts.slice(0, depth).join('/'))
    }
  }
  const sortedDirs = Array.from(dirSet).sort(compareCodePoint)

  const chunks: Buffer[] = []
  for (const relDir of sortedDirs) {
    const entryPath = relDir === '' ? `${ARCHIVE_ROOT_DIR}/` : `${ARCHIVE_ROOT_DIR}/${relDir}/`
    chunks.push(buildUstarHeader(entryPath, '5', 0o755, 0))
  }
  for (const file of sortedFiles) {
    const entryPath = `${ARCHIVE_ROOT_DIR}/${file.relPath}`
    chunks.push(buildUstarHeader(entryPath, '0', file.mode, file.content.length))
    if (file.content.length > 0) {
      chunks.push(file.content)
      const remainder = file.content.length % TAR_BLOCK_SIZE
      if (remainder !== 0) {
        chunks.push(Buffer.alloc(TAR_BLOCK_SIZE - remainder, 0))
      }
    }
  }
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0))

  const compressed = gzipSync(Buffer.concat(chunks), { level: 9 })
  if (compressed.length < 10 || compressed[0] !== 0x1f || compressed[1] !== 0x8b || (compressed[3]! & 0x02) !== 0) {
    throw new Error('Unexpected gzip header produced by zlib.gzipSync')
  }
  // Zero RFC 1952 MTIME bytes (4..7) and fix OS byte (9) to Unix (3) for byte-for-byte determinism.
  compressed[4] = 0
  compressed[5] = 0
  compressed[6] = 0
  compressed[7] = 0
  compressed[9] = 3
  return compressed
}

const splitOutputLines = (stdout: string): string[] =>
  stdout
    .split('\n')
    .map(line => (line.endsWith('\r') ? line.slice(0, -1) : line))
    .filter(line => line.length > 0)

export const listArchiveEntries = async (archivePath: string): Promise<string[]> => {
  const { stdout } = await execFileAsync('tar', ['-tzf', archivePath], {
    env: TAR_ENV,
    maxBuffer: 10 * 1024 * 1024,
  })
  return splitOutputLines(stdout)
}

export const listArchiveVerbose = async (archivePath: string): Promise<string[]> => {
  const { stdout } = await execFileAsync('tar', ['-tvzf', archivePath], {
    env: TAR_ENV,
    maxBuffer: 10 * 1024 * 1024,
  })
  return splitOutputLines(stdout)
}

export const auditTarVerboseListing = (lines: readonly string[]): void => {
  if (lines.length === 0) {
    throw new Error('Archive verbose listing is empty')
  }
  for (const line of lines) {
    const modeChar = line[0]
    if (modeChar !== '-' && modeChar !== 'd') {
      throw new Error(`Forbidden non-regular tar entry (${modeChar ?? ''}): ${line}`)
    }
  }
}

const auditArchiveEntry = (entry: string): string | undefined => {
  if (entry.length === 0 || entry.includes('\0') || entry.includes('\\')) {
    throw new Error(`Invalid archive entry path: ${JSON.stringify(entry)}`)
  }
  if (entry.startsWith('/')) {
    throw new Error(`Forbidden absolute path in archive: ${entry}`)
  }
  if (entry === '.' || entry === './' || entry.startsWith('./')) {
    throw new Error(`Forbidden leading dot path in archive: ${entry}`)
  }
  const isDirEntry = entry.endsWith('/')
  const normalized = isDirEntry ? entry.slice(0, -1) : entry
  if (normalized.length === 0 || normalized.endsWith('/')) {
    throw new Error(`Forbidden empty path segment in archive: ${entry}`)
  }
  const segments = normalized.split('/')
  if (segments.some(seg => seg.length === 0)) {
    throw new Error(`Forbidden empty path segment in archive: ${entry}`)
  }
  if (segments.some(seg => seg === '.' || seg === '..')) {
    throw new Error(`Forbidden path traversal in archive: ${entry}`)
  }
  if (segments[0] !== ARCHIVE_ROOT_DIR) {
    throw new Error(`Archive entry must live under ${ARCHIVE_ROOT_DIR}/: ${entry}`)
  }

  const inner = segments.slice(1)
  for (const seg of inner) {
    if (isForbiddenSegment(seg) || isTestDirName(seg)) {
      throw new Error(`Forbidden path segment "${seg}" in archive: ${entry}`)
    }
  }
  const innerRelPath = inner.join('/')
  if (isClaudeGeneratedTypesPath(innerRelPath)) {
    throw new Error(`Forbidden generated types entry in archive: ${entry}`)
  }
  if (isDirEntry || inner.length === 0) {
    return undefined
  }
  const fileName = inner[inner.length - 1]!
  if (isTestFileName(fileName)) {
    throw new Error(`Forbidden test file in archive: ${entry}`)
  }
  return innerRelPath
}

export const auditArchiveEntries = (entries: readonly string[]): string[] => {
  if (entries.length === 0) {
    throw new Error('Archive contains no entries')
  }
  const files: string[] = []
  const seenFiles = new Set<string>()

  for (const entry of entries) {
    const relPath = auditArchiveEntry(entry)
    if (relPath === undefined) {
      continue
    }
    if (seenFiles.has(relPath)) {
      throw new Error(`Duplicate archive entry: ${entry}`)
    }
    seenFiles.add(relPath)
    files.push(relPath)
  }

  const missing = REQUIRED_ENTRYPOINTS.filter(entrypoint => !seenFiles.has(entrypoint))
  if (missing.length > 0) {
    throw new Error(`Archive is missing required entrypoint(s): ${missing.join(', ')}`)
  }
  return files
}

const auditExtractedPluginDir = async (pluginDir: string): Promise<string[]> => {
  await assertValidDirectory(pluginDir, 'Extracted plugin directory')
  const files: string[] = []

  const walk = async (currentDir: string, relDir: string): Promise<void> => {
    const names = (await readdir(currentDir)).sort(compareCodePoint)
    for (const name of names) {
      const fullPath = join(currentDir, name)
      const relPath = relDir === '' ? name : `${relDir}/${name}`
      const entryStat = await lstat(fullPath)
      assertSafeEntryStat(entryStat, relPath, 'extracted archive')
      if (
        isForbiddenSegment(name) ||
        (entryStat.isDirectory() && isTestDirName(name)) ||
        isClaudeGeneratedTypesPath(relPath)
      ) {
        throw new Error(`Forbidden entry in extracted archive: ${relPath}`)
      }
      if (entryStat.isDirectory()) {
        await walk(fullPath, relPath)
      } else {
        if (isTestFileName(name)) {
          throw new Error(`Forbidden test file in extracted archive: ${relPath}`)
        }
        files.push(relPath)
      }
    }
  }

  await walk(resolve(pluginDir), '')
  const present = new Set(files)
  const missing = REQUIRED_ENTRYPOINTS.filter(entrypoint => !present.has(entrypoint))
  if (missing.length > 0) {
    throw new Error(`Extracted archive is missing required entrypoint(s): ${missing.join(', ')}`)
  }
  return files
}

type JsonRpcRequest = {
  method: string
  params?: Record<string, unknown>
}

type JsonRpcReply = {
  id: number | null
  result?: Record<string, unknown>
  error?: { code: number; message: string }
}

const queryDeckService = async (
  pluginDir: string,
  host: 'claude-code' | 'codex',
  workspace: string,
  homeDir: string,
  requests: readonly JsonRpcRequest[],
): Promise<JsonRpcReply[]> => {
  const child = spawn(process.execPath, [join(pluginDir, 'server', 'main.ts'), '--host', host], {
    cwd: workspace,
    env: { ...process.env, HOME: homeDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })

  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })

  const waiting = new Map<number, (reply: JsonRpcReply) => void>()
  let unread = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (unread + chunk).split('\n')
    unread = lines.pop()!
    for (const line of lines) {
      if (line === '') continue
      const message = JSON.parse(line) as JsonRpcReply
      if (typeof message.id === 'number') {
        const resolveReply = waiting.get(message.id)
        if (resolveReply !== undefined) {
          waiting.delete(message.id)
          resolveReply(message)
        }
      }
    }
  })

  const exited = new Promise<never>((_, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      reject(
        new Error(
          `Deck service (--host ${host}) exited unexpectedly (${code}${signal ? `, ${signal}` : ''})${stderr ? `: ${stderr.trim()}` : ''}`,
        ),
      )
    })
  })
  exited.catch(() => undefined)

  try {
    const replies: JsonRpcReply[] = []
    for (let index = 0; index < requests.length; index += 1) {
      const id = index + 1
      const req = requests[index]!
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error(`Timed out waiting for Deck service (--host ${host}) response to ${req.method}`))
          }, 15_000)
        })
        const answer = new Promise<JsonRpcReply>(resolveReply => {
          waiting.set(id, resolveReply)
          child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method: req.method, params: req.params ?? {} })}\n`)
        })
        const reply = await Promise.race([answer, exited, timeout])
        if (reply.error !== undefined) {
          throw new Error(
            `Deck service (--host ${host}) ${req.method} returned error ${reply.error.code}: ${reply.error.message}`,
          )
        }
        replies.push(reply)
      } finally {
        if (timer !== undefined) {
          clearTimeout(timer)
        }
      }
    }
    return replies
  } finally {
    child.kill('SIGKILL')
  }
}

const assertServerInfoVersion = (reply: JsonRpcReply | undefined, host: string, expectedVersion: string): void => {
  const serverInfo = reply?.result?.serverInfo as { name?: unknown; version?: unknown } | undefined
  if (serverInfo?.name !== 'matt-deck' || serverInfo?.version !== expectedVersion) {
    throw new Error(
      `Deck service (--host ${host}) reported unexpected serverInfo: ${JSON.stringify(serverInfo)} (expected version ${expectedVersion})`,
    )
  }
}

const verifyCodexBareCopy = async (
  pluginDir: string,
  workspace: string,
  homeDir: string,
  expectedVersion: string,
): Promise<void> => {
  const [initReply, toolsReply, resourcesReply] = await queryDeckService(pluginDir, 'codex', workspace, homeDir, [
    { method: 'initialize' },
    { method: 'tools/list' },
    { method: 'resources/list' },
  ])
  assertServerInfoVersion(initReply, 'codex', expectedVersion)

  const toolsList = toolsReply?.result?.tools
  if (
    !Array.isArray(toolsList) ||
    !toolsList.some(
      tool => typeof tool === 'object' && tool !== null && (tool as { name?: unknown }).name === 'deck_pane',
    )
  ) {
    throw new Error('Codex Deck service tools/list does not expose deck_pane')
  }

  const resourcesList = resourcesReply?.result?.resources
  if (!Array.isArray(resourcesList) || resourcesList.length === 0) {
    throw new Error('Codex Deck service resources/list returned no Pane resource')
  }
  const paneUri = (resourcesList[0] as { uri?: unknown }).uri
  if (typeof paneUri !== 'string' || paneUri.length === 0) {
    throw new Error(`Invalid Codex Pane resource URI: ${JSON.stringify(paneUri)}`)
  }

  const [paneRead] = await queryDeckService(pluginDir, 'codex', workspace, homeDir, [
    { method: 'resources/read', params: { uri: paneUri } },
  ])
  const paneContents = paneRead?.result?.contents
  const paneText =
    Array.isArray(paneContents) && typeof (paneContents[0] as { text?: unknown } | undefined)?.text === 'string'
      ? (paneContents[0] as { text: string }).text
      : undefined
  if (paneText === undefined) {
    throw new Error('Codex Deck service resources/read returned no pane HTML text')
  }
  const paneVersion = extractSingleVersion(paneText, APP_INFO_VERSION_SOURCE, 'appInfo.version in resources/read')
  if (paneVersion !== expectedVersion) {
    throw new Error(`Codex Pane HTML version "${paneVersion}" does not match expected "${expectedVersion}"`)
  }
}

const verifyClaudeCodeBareCopy = async (
  pluginDir: string,
  workspace: string,
  homeDir: string,
  expectedVersion: string,
): Promise<void> => {
  const [initReply, configReply] = await queryDeckService(pluginDir, 'claude-code', workspace, homeDir, [
    { method: 'initialize' },
    { method: 'tools/call', params: { name: 'deck_config', arguments: {} } },
  ])
  assertServerInfoVersion(initReply, 'claude-code', expectedVersion)
  const structured = configReply?.result?.structuredContent as { configured?: unknown; workspace?: unknown } | undefined
  if (structured?.configured !== false || structured?.workspace !== workspace) {
    throw new Error(`Claude Code deck_config returned unexpected structuredContent: ${JSON.stringify(structured)}`)
  }
}

const verifyCliBareCopy = async (pluginDir: string, workspace: string, homeDir: string): Promise<void> => {
  let cliFailedAsExpected = false
  try {
    await execFileAsync(process.execPath, [join(pluginDir, 'cli', 'main.ts')], {
      cwd: workspace,
      env: { ...process.env, HOME: homeDir },
    })
  } catch (error) {
    const execError = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
    if (execError.code !== 1 || typeof execError.stdout !== 'string') {
      throw new Error(
        `Bare-copy cli/main.ts failed unexpectedly (code=${String(execError.code)}): ${String(execError.stderr ?? '')}`,
      )
    }
    const inspection = JSON.parse(execError.stdout) as {
      configured?: unknown
      workspace?: unknown
      failure?: { message?: unknown }
    }
    if (
      inspection.configured !== false ||
      inspection.workspace !== workspace ||
      typeof inspection.failure?.message !== 'string' ||
      !/not a Configured Project/.test(inspection.failure.message)
    ) {
      throw new Error(`Bare-copy cli/main.ts returned unexpected JSON: ${execError.stdout}`)
    }
    cliFailedAsExpected = true
  }
  if (!cliFailedAsExpected) {
    throw new Error('Bare-copy cli/main.ts unexpectedly exited 0 in an unconfigured workspace')
  }
}

export const verifyBareCopyExecution = async (pluginDir: string, expectedVersion: string): Promise<void> => {
  const tempRoot = await realpath(await mkdtemp(join(tmpdir(), 'matt-deck-bare-run-')))
  const homeDir = join(tempRoot, 'home')
  const workspace = join(tempRoot, 'workspace')
  await mkdir(homeDir)
  await mkdir(workspace)

  try {
    await verifyCodexBareCopy(pluginDir, workspace, homeDir, expectedVersion)
    await verifyClaudeCodeBareCopy(pluginDir, workspace, homeDir, expectedVersion)
    await verifyCliBareCopy(pluginDir, workspace, homeDir)
  } finally {
    await rm(tempRoot, { recursive: true, force: true })
  }
}

export type VerifyArchiveOptions = {
  archivePath: string
  sha256SumsPath: string
  expectedVersion: string
  runBareCopy?: boolean
}

export type VerifyArchiveResult = {
  archiveName: string
  sha256: string
  entries: string[]
}

export const verifyPluginArchive = async (options: VerifyArchiveOptions): Promise<VerifyArchiveResult> => {
  const { archivePath, sha256SumsPath, expectedVersion, runBareCopy = true } = options
  if (!SEMVER_PATTERN.test(expectedVersion)) {
    throw new Error(`Invalid expected SemVer version: "${expectedVersion}"`)
  }
  const expectedArchiveName = archiveFileName(expectedVersion)
  const actualBaseName = basename(archivePath)
  if (actualBaseName !== expectedArchiveName) {
    throw new Error(`Archive filename "${actualBaseName}" does not match expected "${expectedArchiveName}"`)
  }

  const [checksumText, archiveBytes] = await Promise.all([readFile(sha256SumsPath, 'utf8'), readFile(archivePath)])
  const expectedDigest = parseSha256Sums(checksumText, expectedArchiveName)
  const actualDigest = sha256Hex(archiveBytes)
  if (actualDigest !== expectedDigest) {
    throw new Error(`SHA-256 mismatch for ${expectedArchiveName}: expected ${expectedDigest}, got ${actualDigest}`)
  }

  const [entries, verboseLines] = await Promise.all([listArchiveEntries(archivePath), listArchiveVerbose(archivePath)])
  auditTarVerboseListing(verboseLines)
  const auditedFiles = auditArchiveEntries(entries)

  const extractDir = await realpath(await mkdtemp(join(tmpdir(), 'matt-deck-extract-')))
  try {
    await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir], { env: TAR_ENV })
    const topEntries = await readdir(extractDir)
    if (topEntries.length !== 1 || topEntries[0] !== ARCHIVE_ROOT_DIR) {
      throw new Error(
        `Expected single top-level directory "${ARCHIVE_ROOT_DIR}" after extraction, got: ${JSON.stringify(topEntries)}`,
      )
    }
    const extractedPluginDir = join(extractDir, ARCHIVE_ROOT_DIR)
    await auditExtractedPluginDir(extractedPluginDir)
    await verifyPluginVersion(extractedPluginDir, `v${expectedVersion}`)
    if (runBareCopy) {
      await verifyBareCopyExecution(extractedPluginDir, expectedVersion)
    }
  } finally {
    await rm(extractDir, { recursive: true, force: true })
  }

  return {
    archiveName: expectedArchiveName,
    sha256: actualDigest,
    entries: auditedFiles,
  }
}

const atomicWriteFile = async (destPath: string, data: Buffer | string): Promise<void> => {
  const tempPath = join(dirname(destPath), `.${basename(destPath)}.tmp-${process.pid}-${Date.now()}`)
  try {
    await writeFile(tempPath, data)
    await rename(tempPath, destPath)
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export type PackagePluginOptions = {
  outDir: string
  pluginDir?: string
  tag?: string
  verify?: boolean
  privatePathsFile?: string
}

export type PackagePluginResult = {
  version: string
  archiveName: string
  archivePath: string
  sha256SumsPath: string
  sha256: string
  fileCount: number
}

export const packagePlugin = async (options: PackagePluginOptions): Promise<PackagePluginResult> => {
  const pluginDir = resolve(options.pluginDir ?? DEFAULT_PLUGIN_DIR)
  const outDir = resolve(options.outDir)
  const relOut = relative(pluginDir, outDir)
  if (relOut === '' || (!relOut.startsWith('..') && !isAbsolute(relOut))) {
    throw new Error(`Output directory must not be inside plugin source directory: ${options.outDir}`)
  }

  const version = await verifyPluginVersion(pluginDir, options.tag)
  const privatePathPatterns = await loadPrivatePathPatterns(options.privatePathsFile)
  const stagedFiles = await collectPluginFiles(pluginDir, privatePathPatterns)

  const archiveName = archiveFileName(version)
  const archiveBytes = buildDeterministicTarGz(stagedFiles)
  const digest = sha256Hex(archiveBytes)
  const checksumContent = formatSha256Sums(digest, archiveName)

  const stageParent = await realpath(await mkdtemp(join(tmpdir(), 'matt-deck-stage-')))
  const tmpArchivePath = join(stageParent, archiveName)
  const tmpChecksumsPath = join(stageParent, 'SHA256SUMS')

  try {
    await writeFile(tmpArchivePath, archiveBytes)
    await writeFile(tmpChecksumsPath, checksumContent, 'utf8')

    const [entries, verboseLines] = await Promise.all([
      listArchiveEntries(tmpArchivePath),
      listArchiveVerbose(tmpArchivePath),
    ])
    auditTarVerboseListing(verboseLines)
    auditArchiveEntries(entries)

    if (options.verify) {
      await verifyPluginArchive({
        archivePath: tmpArchivePath,
        sha256SumsPath: tmpChecksumsPath,
        expectedVersion: version,
        runBareCopy: true,
      })
    }

    await mkdir(outDir, { recursive: true })
    const finalArchivePath = join(outDir, archiveName)
    const finalChecksumsPath = join(outDir, 'SHA256SUMS')
    await atomicWriteFile(finalArchivePath, archiveBytes)
    await atomicWriteFile(finalChecksumsPath, checksumContent)

    return {
      version,
      archiveName,
      archivePath: finalArchivePath,
      sha256SumsPath: finalChecksumsPath,
      sha256: digest,
      fileCount: stagedFiles.length,
    }
  } finally {
    await rm(stageParent, { recursive: true, force: true })
  }
}

export type ParsedCliArgs =
  | { kind: 'help' }
  | { kind: 'run'; outDir: string; tag?: string; verify: boolean }
  | { kind: 'error'; message: string }

export const parseCliArgs = (argv: readonly string[]): ParsedCliArgs => {
  let outDir: string | undefined
  let tag: string | undefined
  let verify = false

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!
    if (arg === '--help' || arg === '-h') {
      return { kind: 'help' }
    }
    if (arg === '--verify') {
      verify = true
      continue
    }
    if (arg === '--out' || arg.startsWith('--out=')) {
      if (outDir !== undefined) {
        return { kind: 'error', message: 'Duplicate --out option' }
      }
      const value = arg === '--out' ? argv[++index] : arg.slice('--out='.length)
      if (!value || value.startsWith('--')) {
        return { kind: 'error', message: 'Missing value for --out' }
      }
      outDir = value
      continue
    }
    if (arg === '--tag' || arg.startsWith('--tag=')) {
      if (tag !== undefined) {
        return { kind: 'error', message: 'Duplicate --tag option' }
      }
      const value = arg === '--tag' ? argv[++index] : arg.slice('--tag='.length)
      if (!value || value.startsWith('-')) {
        return { kind: 'error', message: 'Missing value for --tag' }
      }
      tag = value
      continue
    }
    return { kind: 'error', message: `Unknown argument: ${arg}` }
  }

  if (outDir === undefined) {
    return { kind: 'error', message: 'Missing required --out <dir> option' }
  }
  return { kind: 'run', outDir, ...(tag === undefined ? {} : { tag }), verify }
}

const isDirectRun = (): boolean => {
  const entry = process.argv[1]
  if (!entry) {
    return false
  }
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return resolve(entry) === fileURLToPath(import.meta.url)
  }
}

if (isDirectRun()) {
  const parsed = parseCliArgs(process.argv.slice(2))
  if (parsed.kind === 'help') {
    process.stdout.write(USAGE)
  } else if (parsed.kind === 'error') {
    process.stderr.write(`${parsed.message}\n\n${USAGE}`)
    process.exitCode = 2
  } else {
    try {
      const result = await packagePlugin({
        outDir: parsed.outDir,
        ...(parsed.tag === undefined ? {} : { tag: parsed.tag }),
        verify: parsed.verify,
      })
      process.stdout.write(`Packaged ${result.archiveName} (${result.fileCount} files, sha256=${result.sha256})\n`)
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    }
  }
}
