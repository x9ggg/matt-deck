// Behavioral tests for zero-`git clone` Codex managed distribution (ADR-0008):
// POSIX installer `scripts/install-codex.sh`, read-only `codex.ts status`,
// zero-host-write atomic `codex.ts update`, and managed-preserving `uninstall`.
// Uses isolated temp HOME directories and a local 127.0.0.1 mock HTTP server.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmod, cp, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { after, before, test } from 'node:test'
import { promisify } from 'node:util'
import { gzipSync } from 'node:zlib'

import { CliError, normalizeVersionTag, parseSha256Sums, POLICY_MARK, validateReleaseBaseUrl } from '../plugin/cli/codex-managed.ts'
import { archiveFileName, formatSha256Sums, packagePlugin } from '../scripts/package-plugin.ts'

const execFileAsync = promisify(execFile)

const REPO_ROOT = resolve(import.meta.dirname, '..')
const PLUGIN_SRC = join(REPO_ROOT, 'plugin')
const MANUAL_CODEX_CLI = join(PLUGIN_SRC, 'cli', 'codex.ts')
const INSTALL_SCRIPT = join(REPO_ROOT, 'scripts', 'install-codex.sh')

const OLD_VERSION = '0.3.0'
const NEW_VERSION = '0.4.0'

// Permissions do not block root.
const AS_ROOT = { skip: process.getuid?.() === 0 }

type RunResult = { code: number; stdout: string; stderr: string }

const cleanEnv = (homeDir: string, extra: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: homeDir, NO_PROXY: '127.0.0.1,localhost,::1' }
  for (const key of [
    'HTTP_PROXY',
    'http_proxy',
    'HTTPS_PROXY',
    'https_proxy',
    'ALL_PROXY',
    'all_proxy',
    'MATT_DECK_RELEASE_BASE_URL',
    'MATT_DECK_VERSION',
  ]) {
    delete env[key]
  }
  for (const [key, value] of Object.entries(extra)) {
    if (value === undefined) {
      delete env[key]
    } else {
      env[key] = value
    }
  }
  return env
}

const runExec = async (cmd: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<RunResult> => {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, [...args], { env, maxBuffer: 10 * 1024 * 1024 })
    return { code: 0, stdout, stderr }
  } catch (error: unknown) {
    const err = error as { code?: unknown; stdout?: unknown; stderr?: unknown }
    return {
      code: typeof err.code === 'number' ? err.code : 1,
      stdout: typeof err.stdout === 'string' ? err.stdout : '',
      stderr: typeof err.stderr === 'string' ? err.stderr : String(error),
    }
  }
}

const runInstaller = (homeDir: string, extraEnv: Record<string, string | undefined> = {}) =>
  runExec('sh', [INSTALL_SCRIPT], cleanEnv(homeDir, extraEnv))

const runManagedCli = (homeDir: string, args: readonly string[], extraEnv: Record<string, string | undefined> = {}) =>
  runExec(process.execPath, [join(homeDir, '.matt-deck', 'plugin', 'cli', 'codex.ts'), ...args], cleanEnv(homeDir, extraEnv))

const runManualCli = (homeDir: string, args: readonly string[], extraEnv: Record<string, string | undefined> = {}) =>
  runExec(process.execPath, [MANUAL_CODEX_CLI, ...args], cleanEnv(homeDir, extraEnv))

const sha256Hex = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex')

const makeTempHome = async (t: { after: (fn: () => void | Promise<void>) => void }): Promise<string> => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'deck-managed-home-')))
  t.after(async () => {
    await chmod(dir, 0o755).catch(() => undefined)
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  })
  return dir
}

// --- Release Archive Fixture Builder (interoperates with #178 package-plugin.ts) ---

type ReleaseAsset = {
  version: string
  archiveName: string
  archiveBytes: Buffer
  sumsText: string
  sha256: string
}

const stampPluginVersion = async (pluginDir: string, version: string): Promise<void> => {
  const manifestPath = join(pluginDir, '.claude-plugin', 'plugin.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
  manifest.version = version
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  const serverPath = join(pluginDir, 'server', 'main.ts')
  const serverText = await readFile(serverPath, 'utf8')
  const serverRe = /(\bserverInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*)(['"])[^'"]+\2/
  assert.match(serverText, serverRe)
  await writeFile(serverPath, serverText.replace(serverRe, `$1$2${version}$2`), 'utf8')

  const panePath = join(pluginDir, 'codex', 'pane.html')
  const paneText = await readFile(panePath, 'utf8')
  const paneRe = /(\bappInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*)(['"])[^'"]+\2/
  assert.match(paneText, paneRe)
  await writeFile(panePath, paneText.replace(paneRe, `$1$2${version}$2`), 'utf8')
}

const buildReleaseAsset = async (workRoot: string, version: string): Promise<ReleaseAsset> => {
  const srcCopy = join(workRoot, `src-v${version}`)
  const outDir = join(workRoot, `out-v${version}`)
  await cp(PLUGIN_SRC, srcCopy, { recursive: true })
  await stampPluginVersion(srcCopy, version)
  const result = await packagePlugin({
    outDir,
    pluginDir: srcCopy,
    tag: `v${version}`,
    verify: false,
  })
  const [archiveBytes, sumsText] = await Promise.all([
    readFile(result.archivePath),
    readFile(result.sha256SumsPath, 'utf8'),
  ])
  return {
    version,
    archiveName: result.archiveName,
    archiveBytes,
    sumsText,
    sha256: result.sha256,
  }
}

// Minimal POSIX ustar + gzip builder to craft deterministic tampered archives
// (path traversal, absolute paths, symlinks, hardlinks, wrong root, node_modules).
type UstarEntry = {
  name: string
  typeflag: '0' | '1' | '2' | '5'
  content?: Buffer
  linkname?: string
  mode?: number
}

const buildUstarGzip = (entries: readonly UstarEntry[]): Buffer => {
  const chunks: Buffer[] = []
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0)
    const body = entry.typeflag === '0' ? (entry.content ?? Buffer.alloc(0)) : Buffer.alloc(0)
    const mode = entry.mode ?? (entry.typeflag === '5' ? 0o755 : 0o644)
    header.write(entry.name, 0, 100, 'utf8')
    header.write(`${mode.toString(8).padStart(7, '0')}\0`, 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${body.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write(entry.typeflag, 156, 1, 'ascii')
    if (entry.linkname) {
      header.write(entry.linkname, 157, 100, 'utf8')
    }
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    header.write('root\0', 265, 32, 'ascii')
    header.write('wheel\0', 297, 32, 'ascii')
    header.write('0000000\0', 329, 8, 'ascii')
    header.write('0000000\0', 337, 8, 'ascii')

    let sum = 0
    for (let i = 0; i < 512; i += 1) {
      sum += header[i]!
    }
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    chunks.push(header)
    if (body.length > 0) {
      chunks.push(body)
      const rem = body.length % 512
      if (rem !== 0) {
        chunks.push(Buffer.alloc(512 - rem, 0))
      }
    }
  }
  chunks.push(Buffer.alloc(1024, 0))
  return gzipSync(Buffer.concat(chunks))
}

const buildMismatchArchive = async (workRoot: string): Promise<{ archiveBytes: Buffer; sumsText: string }> => {
  const stageRoot = join(workRoot, 'mismatch-stage')
  const pluginCopy = join(stageRoot, 'matt-deck-plugin')
  await cp(PLUGIN_SRC, pluginCopy, { recursive: true })
  await stampPluginVersion(pluginCopy, NEW_VERSION)
  // Break 3-way consistency: revert pane.html appInfo.version back to OLD_VERSION.
  const panePath = join(pluginCopy, 'codex', 'pane.html')
  const paneText = await readFile(panePath, 'utf8')
  await writeFile(
    panePath,
    paneText.replace(/(\bappInfo\s*:\s*\{[^{}]*?\bversion\s*:\s*)(['"])[^'"]+\2/, `$1$2${OLD_VERSION}$2`),
    'utf8',
  )
  // Remove test files/dirs recursively so archive passes tar hygiene and fails specifically on 3-way version check.
  const stripTests = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const full = join(dir, name)
      const st = await lstat(full)
      if (st.isDirectory()) {
        if (name === 'tests' || name === '__tests__') {
          await rm(full, { recursive: true, force: true })
        } else {
          await stripTests(full)
        }
      } else if (/\.(?:test|spec)\.[^./]+$/i.test(name)) {
        await rm(full)
      }
    }
  }
  await stripTests(pluginCopy)
  const archiveName = archiveFileName(NEW_VERSION)
  const archivePath = join(stageRoot, archiveName)
  const tarExtra = process.platform === 'darwin' ? ['--no-mac-metadata', '--no-xattrs'] : []
  await execFileAsync('tar', ['-c', '-z', ...tarExtra, '-f', archivePath, '-C', stageRoot, 'matt-deck-plugin'], {
    env: { ...process.env, COPYFILE_DISABLE: '1', TZ: 'UTC' },
  })
  const archiveBytes = await readFile(archivePath)
  const sumsText = formatSha256Sums(sha256Hex(archiveBytes), archiveName)
  return { archiveBytes, sumsText }
}

// --- Local Loopback Mock Release HTTP Server ---

type MockReleaseState = {
  latestVersion: string
  latestStatus?: number
  latestLocation?: string
  assets: Map<string, { archiveBytes: Buffer; sumsText: string; archiveStatus?: number; sumsStatus?: number; redirectArchive?: boolean }>
}

type MockServerHandle = {
  baseUrl: string
  requests: { method: string; url: string }[]
  state: MockReleaseState
  close: () => Promise<void>
}

const startMockReleaseServer = async (
  t: { after: (fn: () => void | Promise<void>) => void },
  initialState: MockReleaseState,
): Promise<MockServerHandle> => {
  const requests: { method: string; url: string }[] = []
  const state = initialState

  const server = createServer((req, res) => {
    const url = req.url ?? '/'
    const method = req.method ?? 'GET'
    requests.push({ method, url })

    if (url === '/releases/latest') {
      const status = state.latestStatus ?? 302
      if (status >= 300 && status < 400) {
        const location = state.latestLocation ?? `/releases/tag/v${state.latestVersion}`
        res.writeHead(status, { Location: location })
        res.end()
        return
      }
      res.writeHead(status, { 'Content-Type': 'text/plain' })
      res.end('error')
      return
    }

    const cdnMatch = /^\/cdn\/v([^/]+)\/(.+)$/.exec(url)
    if (cdnMatch !== null) {
      const asset = state.assets.get(cdnMatch[1]!)
      if (asset && cdnMatch[2] === archiveFileName(cdnMatch[1]!)) {
        res.writeHead(asset.archiveStatus ?? 200, { 'Content-Type': 'application/gzip' })
        res.end(asset.archiveBytes)
        return
      }
    }

    const dlMatch = /^\/releases\/download\/v([^/]+)\/(.+)$/.exec(url)
    if (dlMatch !== null) {
      const version = dlMatch[1]!
      const file = dlMatch[2]!
      const asset = state.assets.get(version)
      if (!asset) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      if (file === 'SHA256SUMS') {
        const status = asset.sumsStatus ?? 200
        res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end(status === 200 ? asset.sumsText : 'error')
        return
      }
      if (file === archiveFileName(version)) {
        if (asset.redirectArchive) {
          res.writeHead(302, { Location: `/cdn/v${version}/${file}` })
          res.end()
          return
        }
        const status = asset.archiveStatus ?? 200
        res.writeHead(status, { 'Content-Type': 'application/gzip' })
        res.end(status === 200 ? asset.archiveBytes : 'error')
        return
      }
    }

    res.writeHead(404)
    res.end('not found')
  })

  await new Promise<void>(resolveListen => {
    server.listen(0, '127.0.0.1', () => resolveListen())
  })
  const { port } = server.address() as AddressInfo
  const close = async () => {
    server.closeAllConnections?.()
    await new Promise<void>(resolveClose => server.close(() => resolveClose()))
  }
  t.after(close)

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    requests,
    state,
    close,
  }
}

let fixtureRoot = ''
let assetV030!: ReleaseAsset
let assetV040!: ReleaseAsset
let mismatchArchive!: { archiveBytes: Buffer; sumsText: string }

before(async () => {
  fixtureRoot = await realpath(await mkdtemp(join(tmpdir(), 'deck-managed-fixtures-')))
  assetV030 = await buildReleaseAsset(fixtureRoot, OLD_VERSION)
  assetV040 = await buildReleaseAsset(fixtureRoot, NEW_VERSION)
  mismatchArchive = await buildMismatchArchive(fixtureRoot)
})

after(async () => {
  if (fixtureRoot) {
    await rm(fixtureRoot, { recursive: true, force: true }).catch(() => undefined)
  }
})

const defaultAssets = () =>
  new Map([
    [OLD_VERSION, { archiveBytes: assetV030.archiveBytes, sumsText: assetV030.sumsText }],
    [NEW_VERSION, { archiveBytes: assetV040.archiveBytes, sumsText: assetV040.sumsText, redirectArchive: true }],
  ])

const installManagedV030 = async (t: { after: (fn: () => void | Promise<void>) => void }) => {
  const homeDir = await makeTempHome(t)
  const server = await startMockReleaseServer(t, {
    latestVersion: OLD_VERSION,
    assets: defaultAssets(),
  })
  const install = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(install.code, 0, install.stderr)
  server.requests.length = 0
  return { homeDir, server }
}

// =============================================================================
// 1. `scripts/install-codex.sh` Tests
// =============================================================================

test('install-codex.sh deploys managed v0.3.0 copy, registers Codex, preserves deck.sqlite, and passes status', async t => {
  const homeDir = await makeTempHome(t)
  const deckHome = join(homeDir, '.matt-deck')
  const sqlitePath = join(deckHome, 'deck.sqlite')
  const sqliteSentinel = Buffer.from('matt-deck-sqlite-sentinel-bytes-v1\n')
  await mkdir(deckHome, { recursive: true })
  await writeFile(sqlitePath, sqliteSentinel)

  const server = await startMockReleaseServer(t, {
    latestVersion: OLD_VERSION,
    assets: defaultAssets(),
  })

  const res = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(res.code, 0, res.stderr)
  assert.match(res.stdout, /步骤 1\/2 完成/)
  assert.match(res.stdout, /步骤 2\/2 完成/)

  const managedDir = join(deckHome, 'plugin')
  assert.equal((await lstat(managedDir)).isDirectory(), true)
  assert.equal((await lstat(managedDir)).isSymbolicLink(), false)
  assert.deepEqual(JSON.parse(await readFile(join(managedDir, '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: OLD_VERSION,
  })
  assert.deepEqual(await readFile(sqlitePath), sqliteSentinel)

  const deckEntries = (await readdir(deckHome)).sort()
  assert.deepEqual(deckEntries, ['deck.sqlite', 'plugin'])

  const status = await runManagedCli(homeDir, ['status'])
  assert.equal(status.code, 0, status.stdout + status.stderr)
  assert.match(status.stdout, /安装模式：managed/)
  assert.match(status.stdout, /原因码：none/)
  assert.match(status.stdout, /v0\.3\.0/)
  assert.match(status.stdout, /宿主运行态/)
})

test('install-codex.sh honors MATT_DECK_VERSION pinning without requesting /releases/latest and supports in-place upgrade', async t => {
  const homeDir = await makeTempHome(t)
  const server = await startMockReleaseServer(t, {
    latestVersion: OLD_VERSION,
    assets: defaultAssets(),
  })

  const first = await runInstaller(homeDir, {
    MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    MATT_DECK_VERSION: OLD_VERSION,
  })
  assert.equal(first.code, 0, first.stderr)
  assert.equal(server.requests.some(r => r.url === '/releases/latest'), false)

  const hooksBefore = await readFile(join(homeDir, '.codex', 'hooks.json'))
  server.requests.length = 0

  const upgrade = await runInstaller(homeDir, {
    MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    MATT_DECK_VERSION: `v${NEW_VERSION}`,
  })
  assert.equal(upgrade.code, 0, upgrade.stderr)
  assert.equal(server.requests.some(r => r.url === '/releases/latest'), false)
  assert.deepEqual(JSON.parse(await readFile(join(homeDir, '.matt-deck', 'plugin', '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: NEW_VERSION,
  })
  assert.deepEqual(await readFile(join(homeDir, '.codex', 'hooks.json')), hooksBefore)
  assert.deepEqual(await readdir(join(homeDir, '.matt-deck')), ['plugin'])
})

test('install-codex.sh reports step 1 success and step 2 failure separately when ~/.codex is unwritable, leaving lock released', AS_ROOT, async t => {
  const homeDir = await makeTempHome(t)
  const codexDir = join(homeDir, '.codex')
  await mkdir(codexDir)
  await chmod(codexDir, 0o555)
  try {
    const server = await startMockReleaseServer(t, {
      latestVersion: OLD_VERSION,
      assets: defaultAssets(),
    })

    const res = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.notEqual(res.code, 0)
    assert.match(res.stderr, /步骤 1\/2 已成功/)
    assert.match(res.stderr, /步骤 2\/2 失败/)
    assert.ok(res.stderr.includes(join(homeDir, '.matt-deck', 'plugin')), res.stderr)
    assert.ok(res.stderr.includes(`v${OLD_VERSION}`), res.stderr)
    assert.ok(res.stderr.includes(`node "${join(homeDir, '.matt-deck', 'plugin', 'cli', 'codex.ts')}" install`), res.stderr)

    // Managed copy is deployed and lock is cleanly released.
    assert.deepEqual(await readdir(join(homeDir, '.matt-deck')), ['plugin'])
  } finally {
    await chmod(codexDir, 0o755).catch(() => undefined)
  }

  // User fixes ~/.codex permission and completes registration directly.
  const retry = await runManagedCli(homeDir, ['install'])
  assert.equal(retry.code, 0, retry.stderr)
  const status = await runManagedCli(homeDir, ['status'])
  assert.equal(status.code, 0, status.stdout)
})

test('install-codex.sh recovers valid .plugin.prev when plugin directory is missing (on both failed download and successful upgrade)', async t => {
  const { homeDir, server } = await installManagedV030(t)
  const deckHome = join(homeDir, '.matt-deck')
  const managedDir = join(deckHome, 'plugin')
  const prevDir = join(deckHome, '.plugin.prev')

  // Simulate crash mid-swap: rename(plugin, .plugin.prev) succeeded, second rename never happened.
  await cp(managedDir, prevDir, { recursive: true })
  await rm(managedDir, { recursive: true, force: true })

  // Even when download fails (HTTP 500), crash recovery restores plugin from .plugin.prev first.
  server.state.latestStatus = 500
  const failed = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(failed.code, 1)
  assert.deepEqual(await readdir(deckHome), ['plugin'])
  assert.deepEqual(JSON.parse(await readFile(join(managedDir, '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: OLD_VERSION,
  })

  // Simulate crash mid-swap again, then run installer pointing to v0.4.0 -> recovers and upgrades cleanly.
  await cp(managedDir, prevDir, { recursive: true })
  await rm(managedDir, { recursive: true, force: true })
  server.state.latestStatus = 302
  server.state.latestVersion = NEW_VERSION
  const ok = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(ok.code, 0, ok.stderr)
  assert.deepEqual(await readdir(deckHome), ['plugin'])
  assert.deepEqual(JSON.parse(await readFile(join(managedDir, '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: NEW_VERSION,
  })
})

test('install-codex.sh enforces pre-network checks: held lock, non-HTTPS remote URL, old Node, symlinked/unmanaged plugin', async t => {
  const server = await startMockReleaseServer(t, {
    latestVersion: OLD_VERSION,
    assets: defaultAssets(),
  })

  // 1. Held .plugin.lock is never auto-reclaimed.
  {
    const homeDir = await makeTempHome(t)
    const lockDir = join(homeDir, '.matt-deck', '.plugin.lock')
    await mkdir(lockDir, { recursive: true })
    const res = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.ok(res.stderr.includes(lockDir), res.stderr)
    assert.equal((await lstat(lockDir)).isDirectory(), true)
    assert.equal(server.requests.length, 0)
  }

  // 2. Non-HTTPS remote base URL rejected before touching HOME or network.
  {
    const homeDir = await makeTempHome(t)
    const res = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: 'http://example.com/x9ggg/matt-deck' })
    assert.equal(res.code, 1)
    assert.deepEqual(await readdir(homeDir), [])
  }

  // 3. Old Node versions (22.17.0, 23.5.0) rejected before network.
  for (const fakeVer of ['v22.17.0', 'v23.5.0']) {
    const homeDir = await makeTempHome(t)
    const fakeBin = join(homeDir, 'fake-bin')
    await mkdir(fakeBin)
    await writeFile(join(fakeBin, 'node'), `#!/bin/sh\necho "${fakeVer}"\n`, { mode: 0o755 })
    const res = await runInstaller(homeDir, {
      MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
      PATH: `${fakeBin}${delimiter}${process.env.PATH ?? ''}`,
    })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /Node\.js 版本/)
    assert.equal(server.requests.length, 0)
  }

  // 4. Symlinked or unmanaged ~/.matt-deck/plugin rejected before network, untouched.
  for (const kind of ['symlink', 'unmanaged'] as const) {
    const homeDir = await makeTempHome(t)
    const deckHome = join(homeDir, '.matt-deck')
    await mkdir(deckHome)
    const managedDir = join(deckHome, 'plugin')
    if (kind === 'symlink') {
      await symlink(PLUGIN_SRC, managedDir)
    } else {
      await mkdir(managedDir)
      await writeFile(join(managedDir, 'user-note.txt'), 'keep me\n')
    }
    const res = await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.equal(server.requests.length, 0)
    if (kind === 'symlink') {
      assert.equal((await lstat(managedDir)).isSymbolicLink(), true)
    } else {
      assert.equal(await readFile(join(managedDir, 'user-note.txt'), 'utf8'), 'keep me\n')
    }
  }
})

// =============================================================================
// 2. `status` (Strictly Read-Only) & `uninstall` Managed Preservation Tests
// =============================================================================

test('status is strictly read-only in an empty read-only HOME and reports unregistered', AS_ROOT, async t => {
  const homeDir = await makeTempHome(t)
  await chmod(homeDir, 0o555)
  t.after(async () => {
    await chmod(homeDir, 0o755).catch(() => undefined)
  })

  const res = await runManualCli(homeDir, ['status'])
  assert.equal(res.code, 1)
  assert.match(res.stdout, /安装模式：unregistered/)
  assert.match(res.stdout, /原因码：unregistered\b/)
  assert.match(res.stdout, /宿主运行态/)
  assert.deepEqual(await readdir(homeDir), [])
})

test('uninstall preserves ~/.matt-deck/plugin and deck.sqlite with reminder, and status reports expected unregistered state', async t => {
  const { homeDir } = await installManagedV030(t)
  const deckHome = join(homeDir, '.matt-deck')
  const managedDir = join(deckHome, 'plugin')
  const sqlitePath = join(deckHome, 'deck.sqlite')
  const sentinel = Buffer.from('keep-my-sqlite-data')
  await writeFile(sqlitePath, sentinel)

  const uninstalled = await runManagedCli(homeDir, ['uninstall'])
  assert.equal(uninstalled.code, 0, uninstalled.stderr)
  assert.ok(uninstalled.stdout.includes(managedDir), uninstalled.stdout)
  assert.ok(uninstalled.stdout.includes(sqlitePath), uninstalled.stdout)
  assert.equal((await lstat(managedDir)).isDirectory(), true)
  assert.deepEqual(await readFile(sqlitePath), sentinel)

  const status = await runManagedCli(homeDir, ['status'])
  assert.equal(status.code, 1)
  assert.match(status.stdout, /状态：未注册（托管副本已保留）/)
  assert.match(status.stdout, /安装模式：unregistered/)
  assert.match(status.stdout, /原因码：unregistered\n/)
  assert.doesNotMatch(status.stdout, /skill-missing|hook-missing/)
})

test('status exits 0 for healthy manual checkout install', async t => {
  const homeDir = await makeTempHome(t)
  const installed = await runManualCli(homeDir, ['install'])
  assert.equal(installed.code, 0, installed.stderr)

  const status = await runManualCli(homeDir, ['status'])
  assert.equal(status.code, 0, status.stdout + status.stderr)
  assert.match(status.stdout, /安装模式：manual/)
  assert.match(status.stdout, /原因码：none/)
})

test('status diagnoses node-missing, plugin-missing, registration-drift, skill-missing, skill-drift, hook-missing, hooks-invalid, config-invalid, swap-incomplete, and lock-present', async t => {
  // node-missing (nonexistent path + non-executable file when non-root)
  {
    const { homeDir } = await installManagedV030(t)
    const configPath = join(homeDir, '.codex', 'config.toml')
    const orig = await readFile(configPath, 'utf8')
    await writeFile(configPath, orig.replace(/command = .*/, `command = ${JSON.stringify(join(homeDir, 'missing-node'))}`))
    const missingRes = await runManagedCli(homeDir, ['status'])
    assert.equal(missingRes.code, 1)
    assert.match(missingRes.stdout, /\bnode-missing\b/)

    if (process.getuid?.() !== 0) {
      const nonExec = join(homeDir, 'non-exec-node')
      await writeFile(nonExec, '#!/bin/sh\n', { mode: 0o644 })
      await chmod(nonExec, 0o644)
      await writeFile(configPath, orig.replace(/command = .*/, `command = ${JSON.stringify(nonExec)}`))
      const nonExecRes = await runManagedCli(homeDir, ['status'])
      assert.equal(nonExecRes.code, 1)
      assert.match(nonExecRes.stdout, /\bnode-missing\b/)
    }
  }

  // plugin-missing
  {
    const { homeDir } = await installManagedV030(t)
    await rm(join(homeDir, '.matt-deck', 'plugin', 'server', 'main.ts'))
    const res = await runManagedCli(homeDir, ['status'])
    assert.equal(res.code, 1)
    assert.match(res.stdout, /\bplugin-missing\b/)
  }

  // registration-drift (managed CLI invoked while config.toml points to manual checkout)
  {
    const { homeDir } = await installManagedV030(t)
    const manualInstall = await runManualCli(homeDir, ['install'])
    assert.equal(manualInstall.code, 0, manualInstall.stderr)
    const res = await runManagedCli(homeDir, ['status'])
    assert.equal(res.code, 1)
    assert.match(res.stdout, /\bregistration-drift\b/)
  }

  // skill-missing and skill-drift
  {
    const { homeDir } = await installManagedV030(t)
    const skillFile = join(homeDir, '.agents', 'skills', 'matt-deck-configure', 'SKILL.md')
    const policyFile = join(homeDir, '.agents', 'skills', 'matt-deck-configure', 'agents', 'openai.yaml')
    const origSkill = await readFile(skillFile, 'utf8')

    // Missing SKILL.md
    await rm(skillFile)
    const missingSkill = await runManagedCli(homeDir, ['status'])
    assert.equal(missingSkill.code, 1)
    assert.match(missingSkill.stdout, /\bskill-missing\b/)

    // Third-party SKILL.md (lacks GENERATED_MARK)
    await writeFile(skillFile, '---\nname: matt-deck-configure\ndescription: custom\n---\n')
    const customSkill = await runManagedCli(homeDir, ['status'])
    assert.equal(customSkill.code, 1)
    assert.match(customSkill.stdout, /\bskill-drift\b/)

    // Generated SKILL.md pointing at wrong plugin copy
    const driftedSkillContent = origSkill.replace(join(homeDir, '.matt-deck', 'plugin'), PLUGIN_SRC)
    assert.notEqual(driftedSkillContent, origSkill)
    await writeFile(skillFile, driftedSkillContent)
    const driftedSkill = await runManagedCli(homeDir, ['status'])
    assert.equal(driftedSkill.code, 1)
    assert.match(driftedSkill.stdout, /\bskill-drift\b/)

    // Restore SKILL.md, delete openai.yaml -> skill-missing
    await writeFile(skillFile, origSkill)
    await rm(policyFile)
    const missingPolicy = await runManagedCli(homeDir, ['status'])
    assert.equal(missingPolicy.code, 1)
    assert.match(missingPolicy.stdout, /\bskill-missing\b/)
  }

  // hook-missing and hooks-invalid
  {
    const { homeDir } = await installManagedV030(t)
    const hooksPath = join(homeDir, '.codex', 'hooks.json')

    await writeFile(hooksPath, '{}\n')
    const missingHook = await runManagedCli(homeDir, ['status'])
    assert.equal(missingHook.code, 1)
    assert.match(missingHook.stdout, /\bhook-missing\b/)

    await writeFile(hooksPath, '{ not valid json')
    const badJson = await runManagedCli(homeDir, ['status'])
    assert.equal(badJson.code, 1)
    assert.match(badJson.stdout, /\bhooks-invalid\b/)

    await writeFile(hooksPath, '{"x": 1.0}')
    const rewrittenJson = await runManagedCli(homeDir, ['status'])
    assert.equal(rewrittenJson.code, 1)
    assert.match(rewrittenJson.stdout, /\bhooks-invalid\b/)
  }

  // config-invalid
  for (const broken of [
    '[mcp_servers.matt_deck]\ncommand = "node"\nargs = [\n',
    '[mcp_servers]\nmatt_deck = { command = "node" }\n',
    '[mcp_servers.matt_deck]\ncommand = "/bin/sh"\nargs = ["/opt/server/main.ts", "--host", "claude-code"]\n',
  ]) {
    const { homeDir } = await installManagedV030(t)
    await writeFile(join(homeDir, '.codex', 'config.toml'), broken)
    const res = await runManagedCli(homeDir, ['status'])
    assert.equal(res.code, 1, broken)
    assert.match(res.stdout, /\bconfig-invalid\b/, broken)
  }

  // swap-incomplete and lock-present
  {
    const { homeDir } = await installManagedV030(t)
    await mkdir(join(homeDir, '.matt-deck', '.plugin.prev'))
    await mkdir(join(homeDir, '.matt-deck', '.plugin.lock'))
    const res = await runManagedCli(homeDir, ['status'])
    assert.equal(res.code, 1)
    assert.match(res.stdout, /\bswap-incomplete\b/)
    assert.match(res.stdout, /\block-present\b/)
  }
})

test('status and update reject invalid CLI arguments with exit code 2', async t => {
  const homeDir = await makeTempHome(t)
  for (const args of [
    ['status', 'extra'],
    ['update', '--version'],
    ['update', '--version='],
    ['update', '--version', '-bad'],
    ['update', '--version', 'v0.4.0', '--version', 'v0.4.0'],
    ['update', '--unknown'],
    ['update', 'extra'],
  ]) {
    const res = await runManualCli(homeDir, args)
    assert.equal(res.code, 2, JSON.stringify(args))
    assert.match(res.stderr, /Usage:/)
  }
  assert.deepEqual(await readdir(homeDir), [])
})

// =============================================================================
// 3. `update` Happy Path, Zero-Host-Write Boundary & Idempotency Tests
// =============================================================================

test('update atomically upgrades v0.3.0 -> v0.4.0 via latest 302 with zero host writes even when ~/.codex and ~/.agents are read-only', async t => {
  const { homeDir, server } = await installManagedV030(t)
  const deckHome = join(homeDir, '.matt-deck')
  const sqlitePath = join(deckHome, 'deck.sqlite')
  const sqliteSentinel = Buffer.from('sqlite-untouched-by-update\n')
  await writeFile(sqlitePath, sqliteSentinel)

  const configPath = join(homeDir, '.codex', 'config.toml')
  const hooksPath = join(homeDir, '.codex', 'hooks.json')
  const skillPath = join(homeDir, '.agents', 'skills', 'matt-deck-configure', 'SKILL.md')
  const policyPath = join(homeDir, '.agents', 'skills', 'matt-deck-configure', 'agents', 'openai.yaml')

  const [configBefore, hooksBefore, skillBefore, policyBefore] = await Promise.all([
    readFile(configPath),
    readFile(hooksPath),
    readFile(skillPath),
    readFile(policyPath),
  ])

  const readOnlyDirs = [
    join(homeDir, '.codex'),
    join(homeDir, '.agents', 'skills', 'matt-deck-configure', 'agents'),
    join(homeDir, '.agents', 'skills', 'matt-deck-configure'),
    join(homeDir, '.agents', 'skills'),
    join(homeDir, '.agents'),
  ]
  const lockHostReadOnly = process.getuid?.() !== 0
  if (lockHostReadOnly) {
    for (const dir of readOnlyDirs) {
      await chmod(dir, 0o555)
    }
  }
  try {
    server.state.latestVersion = NEW_VERSION
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 0, res.stderr)
    assert.match(res.stdout, /v0\.3\.0.*v0\.4\.0/)
    assert.match(res.stdout, /hooks\.json.*未改动/)
    assert.match(res.stdout, /重启 Codex 桌面应用/)

    // Verify updated managed copy + zero leftover lock/prev/staging.
    assert.deepEqual((await readdir(deckHome)).sort(), ['deck.sqlite', 'plugin'])
    assert.deepEqual(JSON.parse(await readFile(join(deckHome, 'plugin', '.matt-deck-managed'), 'utf8')), {
      managed: true,
      version: NEW_VERSION,
    })
    assert.equal(JSON.parse(await readFile(join(deckHome, 'plugin', '.claude-plugin', 'plugin.json'), 'utf8')).version, NEW_VERSION)
    assert.match(await readFile(join(deckHome, 'plugin', 'server', 'main.ts'), 'utf8'), /version:\s*'0\.4\.0'/)
    assert.match(await readFile(join(deckHome, 'plugin', 'codex', 'pane.html'), 'utf8'), /version:\s*'0\.4\.0'/)

    // Verify byte-for-byte zero host writes and untouched deck.sqlite.
    assert.deepEqual(await readFile(configPath), configBefore)
    assert.deepEqual(await readFile(hooksPath), hooksBefore)
    assert.deepEqual(await readFile(skillPath), skillBefore)
    assert.deepEqual(await readFile(policyPath), policyBefore)
    assert.deepEqual(await readFile(sqlitePath), sqliteSentinel)
  } finally {
    if (lockHostReadOnly) {
      for (const dir of [...readOnlyDirs].reverse()) {
        await chmod(dir, 0o755).catch(() => undefined)
      }
    }
  }

  const status = await runManagedCli(homeDir, ['status'])
  assert.equal(status.code, 0, status.stdout + status.stderr)
  assert.match(status.stdout, /v0\.4\.0/)
})

test('update supports --version and MATT_DECK_VERSION pinning and skips idempotently with zero archive downloads when up to date', async t => {
  const { homeDir, server } = await installManagedV030(t)

  // Explicit --version skips /releases/latest and upgrades to v0.4.0.
  const pinned = await runManagedCli(homeDir, ['update', '--version', `v${NEW_VERSION}`], {
    MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
  })
  assert.equal(pinned.code, 0, pinned.stderr)
  assert.equal(server.requests.some(r => r.url === '/releases/latest'), false)
  assert.deepEqual(JSON.parse(await readFile(join(homeDir, '.matt-deck', 'plugin', '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: NEW_VERSION,
  })

  // Idempotent skip via latest 302 -> only /releases/latest hits mock server, ZERO archive/SHA256SUMS downloads.
  server.requests.length = 0
  server.state.latestVersion = NEW_VERSION
  const upToDateLatest = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(upToDateLatest.code, 0, upToDateLatest.stderr)
  assert.match(upToDateLatest.stdout, /已是最新版本 v0\.4\.0/)
  assert.deepEqual(server.requests.map(r => r.url), ['/releases/latest'])

  // Idempotent skip via MATT_DECK_VERSION -> ZERO HTTP requests at all.
  server.requests.length = 0
  const upToDateEnv = await runManagedCli(homeDir, ['update'], {
    MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    MATT_DECK_VERSION: NEW_VERSION,
  })
  assert.equal(upToDateEnv.code, 0, upToDateEnv.stderr)
  assert.match(upToDateEnv.stdout, /已是最新版本 v0\.4\.0/)
  assert.equal(server.requests.length, 0)
})

// =============================================================================
// 4. `update` Pre-Network Guards (ZERO HTTP requests even when target == current)
// =============================================================================

test('update rejects manual checkout, unregistered, registration drift, missing/non-exec node, and invalid config BEFORE any HTTP request', async t => {
  // 1. Manual checkout invocation
  {
    const homeDir = await makeTempHome(t)
    const server = await startMockReleaseServer(t, { latestVersion: NEW_VERSION, assets: defaultAssets() })
    await runManualCli(homeDir, ['install'])
    const res = await runManualCli(homeDir, ['update', '--version', `v${OLD_VERSION}`], {
      MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /git pull/)
    assert.match(res.stderr, /install-codex\.sh/)
    assert.equal(server.requests.length, 0)
  }

  // 2. Unregistered (even when target --version matches installed v0.3.0!)
  {
    const { homeDir, server } = await installManagedV030(t)
    await runManagedCli(homeDir, ['uninstall'])
    const res = await runManagedCli(homeDir, ['update', '--version', `v${OLD_VERSION}`], {
      MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    })
    assert.equal(res.code, 1)
    assert.ok(res.stderr.includes(`node "${join(homeDir, '.matt-deck', 'plugin', 'cli', 'codex.ts')}" install`), res.stderr)
    assert.equal(server.requests.length, 0)
  }

  // 3. Registration drift to manual checkout (must print active checkout path and warn about switching)
  {
    const { homeDir, server } = await installManagedV030(t)
    await runManualCli(homeDir, ['install'])
    const res = await runManagedCli(homeDir, ['update', '--version', `v${OLD_VERSION}`], {
      MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    })
    assert.equal(res.code, 1)
    assert.ok(res.stderr.includes(PLUGIN_SRC), res.stderr)
    assert.match(res.stderr, /切离.*手动检出/)
    assert.equal(server.requests.length, 0)
  }

  // 4. Missing or non-executable registered node
  {
    const { homeDir, server } = await installManagedV030(t)
    const configPath = join(homeDir, '.codex', 'config.toml')
    const orig = await readFile(configPath, 'utf8')
    await writeFile(configPath, orig.replace(/command = .*/, `command = ${JSON.stringify(join(homeDir, 'gone-node'))}`))
    const res = await runManagedCli(homeDir, ['update', '--version', `v${OLD_VERSION}`], {
      MATT_DECK_RELEASE_BASE_URL: server.baseUrl,
    })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /node 不可用/)
    assert.equal(server.requests.length, 0)

    if (process.getuid?.() !== 0) {
      const nonExec = join(homeDir, 'non-exec-node')
      await writeFile(nonExec, '#!/bin/sh\n', { mode: 0o644 })
      await chmod(nonExec, 0o644)
      await writeFile(configPath, orig.replace(/command = .*/, `command = ${JSON.stringify(nonExec)}`))
      const resNonExec = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
      assert.equal(resNonExec.code, 1)
      assert.equal(server.requests.length, 0)
    }
  }

  // 5. Invalid config.toml (hand-written / unclosed)
  {
    const { homeDir, server } = await installManagedV030(t)
    await writeFile(join(homeDir, '.codex', 'config.toml'), '[mcp_servers]\nmatt_deck = { command = "node" }\n')
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.equal(server.requests.length, 0)
  }
})

// =============================================================================
// 5. `update` Failure, Tampering, Lock, Permission & Recovery Tests
// =============================================================================

const assertOldVersionIntactAndClean = async (homeDir: string): Promise<void> => {
  const deckHome = join(homeDir, '.matt-deck')
  const entries = (await readdir(deckHome)).sort()
  assert.deepEqual(entries, ['plugin'])
  assert.deepEqual(JSON.parse(await readFile(join(deckHome, 'plugin', '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: OLD_VERSION,
  })
}

test('update fails safely on SHA256 mismatch, malformed SHA256SUMS, HTTP 500, and unreachable server', async t => {
  // 1. SHA-256 mismatch
  {
    const { homeDir, server } = await installManagedV030(t)
    server.state.latestVersion = NEW_VERSION
    server.state.assets.set(NEW_VERSION, {
      archiveBytes: assetV040.archiveBytes,
      sumsText: formatSha256Sums('0'.repeat(64), assetV040.archiveName),
    })
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /SHA-256/)
    await assertOldVersionIntactAndClean(homeDir)
  }

  // 2. Malformed SHA256SUMS variants
  for (const badSums of [
    '',
    `${assetV040.sha256} ${assetV040.archiveName}\n`,
    `${assetV040.sha256}  wrong-name.tar.gz\n`,
    `${assetV040.sumsText}${assetV040.sumsText}`,
  ]) {
    const { homeDir, server } = await installManagedV030(t)
    server.state.latestVersion = NEW_VERSION
    server.state.assets.set(NEW_VERSION, { archiveBytes: assetV040.archiveBytes, sumsText: badSums })
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1, JSON.stringify(badSums))
    await assertOldVersionIntactAndClean(homeDir)
  }

  // 3. HTTP 500 on /releases/latest and on archive download
  {
    const { homeDir, server } = await installManagedV030(t)
    server.state.latestStatus = 500
    const resLatest = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(resLatest.code, 1)
    await assertOldVersionIntactAndClean(homeDir)

    server.state.latestStatus = 302
    server.state.latestVersion = NEW_VERSION
    server.state.assets.set(NEW_VERSION, { archiveBytes: Buffer.alloc(0), sumsText: assetV040.sumsText, archiveStatus: 500 })
    const resDl = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(resDl.code, 1)
    await assertOldVersionIntactAndClean(homeDir)
  }

  // 4. Unreachable loopback port
  {
    const { homeDir, server } = await installManagedV030(t)
    const closedUrl = server.baseUrl
    await server.close()
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: closedUrl })
    assert.equal(res.code, 1)
    await assertOldVersionIntactAndClean(homeDir)
  }
})

test('update rejects tampered archives (traversal, absolute, symlink, hardlink, wrong root, node_modules, version mismatch) and leaves v0.3.0 intact', async t => {
  const tamperedCases: [string, Buffer][] = [
    [
      'path traversal',
      buildUstarGzip([{ name: 'matt-deck-plugin/../escape.txt', typeflag: '0', content: Buffer.from('x') }]),
    ],
    [
      'absolute path',
      buildUstarGzip([{ name: '/opt/matt-deck-evil.txt', typeflag: '0', content: Buffer.from('x') }]),
    ],
    [
      'symlink entry',
      buildUstarGzip([
        { name: 'matt-deck-plugin/package.json', typeflag: '0', content: Buffer.from('{}') },
        { name: 'matt-deck-plugin/link', typeflag: '2', linkname: 'package.json' },
      ]),
    ],
    [
      'hardlink entry',
      buildUstarGzip([
        { name: 'matt-deck-plugin/package.json', typeflag: '0', content: Buffer.from('{}') },
        { name: 'matt-deck-plugin/hard', typeflag: '1', linkname: 'matt-deck-plugin/package.json' },
      ]),
    ],
    [
      'wrong top-level root',
      buildUstarGzip([{ name: 'wrong-root/package.json', typeflag: '0', content: Buffer.from('{}') }]),
    ],
    [
      'node_modules entry',
      buildUstarGzip([{ name: 'matt-deck-plugin/node_modules/pkg/index.js', typeflag: '0', content: Buffer.from('') }]),
    ],
  ]

  for (const [label, archiveBytes] of tamperedCases) {
    const { homeDir, server } = await installManagedV030(t)
    server.state.latestVersion = NEW_VERSION
    server.state.assets.set(NEW_VERSION, {
      archiveBytes,
      sumsText: formatSha256Sums(sha256Hex(archiveBytes), archiveFileName(NEW_VERSION)),
    })
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1, label)
    await assertOldVersionIntactAndClean(homeDir)
  }

  // Internal 3-way version mismatch (archive named v0.4.0, pane.html says 0.3.0)
  {
    const { homeDir, server } = await installManagedV030(t)
    server.state.latestVersion = NEW_VERSION
    server.state.assets.set(NEW_VERSION, mismatchArchive)
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /版本号.*不一致/)
    await assertOldVersionIntactAndClean(homeDir)
  }
})

test('update respects .plugin.lock, rejects non-HTTPS remote URL, symlinked/unmanaged plugin, and unwritable ~/.matt-deck', async t => {
  // 1. Held .plugin.lock
  {
    const { homeDir, server } = await installManagedV030(t)
    const lockPath = join(homeDir, '.matt-deck', '.plugin.lock')
    await mkdir(lockPath)
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.ok(res.stderr.includes(lockPath), res.stderr)
    assert.equal((await lstat(lockPath)).isDirectory(), true)
    assert.equal(server.requests.length, 0)
  }

  // 2. Non-HTTPS remote base URL
  {
    const { homeDir } = await installManagedV030(t)
    const res = await runManagedCli(homeDir, ['update'], {
      MATT_DECK_RELEASE_BASE_URL: 'http://example.com/x9ggg/matt-deck',
    })
    assert.equal(res.code, 1)
    assert.match(res.stderr, /非 HTTPS/)
  }

  // 3. Unmanaged ~/.matt-deck/plugin (missing .matt-deck-managed)
  {
    const { homeDir, server } = await installManagedV030(t)
    await rm(join(homeDir, '.matt-deck', 'plugin', '.matt-deck-managed'))
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.equal(server.requests.length, 0)
  }

  // 4. Symlinked ~/.matt-deck/plugin
  {
    const homeDir = await makeTempHome(t)
    const server = await startMockReleaseServer(t, { latestVersion: NEW_VERSION, assets: defaultAssets() })
    await mkdir(join(homeDir, '.matt-deck'))
    await symlink(PLUGIN_SRC, join(homeDir, '.matt-deck', 'plugin'))
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.equal(server.requests.length, 0)
  }

  // 5. Unwritable ~/.matt-deck
  if (process.getuid?.() !== 0) {
    const { homeDir, server } = await installManagedV030(t)
    const deckHome = join(homeDir, '.matt-deck')
    await chmod(deckHome, 0o555)
    try {
      const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
      assert.equal(res.code, 1)
      assert.equal(server.requests.length, 0)
    } finally {
      await chmod(deckHome, 0o755).catch(() => undefined)
    }
  }
})

test('update cleans valid leftover .plugin.prev before upgrading and refuses invalid leftover .plugin.prev', async t => {
  // Valid leftover .plugin.prev -> cleaned and upgraded to v0.4.0.
  {
    const { homeDir, server } = await installManagedV030(t)
    const deckHome = join(homeDir, '.matt-deck')
    await cp(join(deckHome, 'plugin'), join(deckHome, '.plugin.prev'), { recursive: true })
    server.state.latestVersion = NEW_VERSION
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 0, res.stderr)
    assert.deepEqual(await readdir(deckHome), ['plugin'])
    assert.deepEqual(JSON.parse(await readFile(join(deckHome, 'plugin', '.matt-deck-managed'), 'utf8')), {
      managed: true,
      version: NEW_VERSION,
    })
  }

  // Invalid / unmanaged leftover .plugin.prev -> refused before network, untouched.
  {
    const { homeDir, server } = await installManagedV030(t)
    const deckHome = join(homeDir, '.matt-deck')
    const prevDir = join(deckHome, '.plugin.prev')
    await mkdir(prevDir)
    await writeFile(join(prevDir, 'precious.txt'), 'do not delete\n')
    server.state.latestVersion = NEW_VERSION
    const res = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
    assert.equal(res.code, 1)
    assert.equal(server.requests.length, 0)
    assert.equal(await readFile(join(prevDir, 'precious.txt'), 'utf8'), 'do not delete\n')
  }
})

test('update and install-codex.sh reject unwritable plugin or .plugin.prev directories (including nested subdirs) before network or disk mutation', AS_ROOT, async t => {
  // 1. Unwritable plugin root and nested subdir for both `codex.ts update` and `install-codex.sh`
  for (const mode of ['update', 'installer'] as const) {
    for (const relTarget of ['', 'server'] as const) {
      const { homeDir, server } = await installManagedV030(t)
      const deckHome = join(homeDir, '.matt-deck')
      const managedDir = join(deckHome, 'plugin')
      const targetDir = relTarget === '' ? managedDir : join(managedDir, relTarget)
      server.state.latestVersion = NEW_VERSION

      await chmod(targetDir, 0o555)
      try {
        const res =
          mode === 'update'
            ? await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
            : await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
        assert.equal(res.code, 1, `${mode} plugin/${relTarget}`)
        assert.equal(server.requests.length, 0, `${mode} plugin/${relTarget}`)
        assert.deepEqual((await readdir(deckHome)).sort(), ['plugin'], `${mode} plugin/${relTarget}`)
        assert.deepEqual(JSON.parse(await readFile(join(managedDir, '.matt-deck-managed'), 'utf8')), {
          managed: true,
          version: OLD_VERSION,
        })
      } finally {
        await chmod(targetDir, 0o755).catch(() => undefined)
      }
    }
  }

  // 2. Unwritable .plugin.prev root and nested subdir for both `codex.ts update` and `install-codex.sh`
  for (const mode of ['update', 'installer'] as const) {
    for (const relTarget of ['', 'server'] as const) {
      const { homeDir, server } = await installManagedV030(t)
      const deckHome = join(homeDir, '.matt-deck')
      const managedDir = join(deckHome, 'plugin')
      const prevDir = join(deckHome, '.plugin.prev')
      await cp(managedDir, prevDir, { recursive: true })
      const targetDir = relTarget === '' ? prevDir : join(prevDir, relTarget)
      server.state.latestVersion = NEW_VERSION

      await chmod(targetDir, 0o555)
      try {
        const res =
          mode === 'update'
            ? await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
            : await runInstaller(homeDir, { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
        assert.equal(res.code, 1, `${mode} .plugin.prev/${relTarget}`)
        assert.equal(server.requests.length, 0, `${mode} .plugin.prev/${relTarget}`)
        assert.deepEqual((await readdir(deckHome)).sort(), ['.plugin.prev', 'plugin'], `${mode} .plugin.prev/${relTarget}`)
        assert.deepEqual(JSON.parse(await readFile(join(managedDir, '.matt-deck-managed'), 'utf8')), {
          managed: true,
          version: OLD_VERSION,
        })
        assert.deepEqual(JSON.parse(await readFile(join(prevDir, '.matt-deck-managed'), 'utf8')), {
          managed: true,
          version: OLD_VERSION,
        })
      } finally {
        await chmod(targetDir, 0o755).catch(() => undefined)
      }
    }
  }
})

test('status, update, and uninstall handle quoted TOML table headers containing ] after [mcp_servers.matt_deck]', async t => {
  const { homeDir, server } = await installManagedV030(t)
  const configPath = join(homeDir, '.codex', 'config.toml')
  const trailingSection = '\n[projects."/a[1]/repo"]\ntrust_level = "trusted"\n'
  await writeFile(configPath, `${await readFile(configPath, 'utf8')}${trailingSection}`, 'utf8')
  const configBeforeUpdate = await readFile(configPath)

  const status = await runManagedCli(homeDir, ['status'])
  assert.equal(status.code, 0, status.stdout + status.stderr)
  assert.match(status.stdout, /安装模式：managed/)
  assert.match(status.stdout, /原因码：none/)

  server.state.latestVersion = NEW_VERSION
  const updated = await runManagedCli(homeDir, ['update'], { MATT_DECK_RELEASE_BASE_URL: server.baseUrl })
  assert.equal(updated.code, 0, updated.stderr)
  assert.deepEqual(JSON.parse(await readFile(join(homeDir, '.matt-deck', 'plugin', '.matt-deck-managed'), 'utf8')), {
    managed: true,
    version: NEW_VERSION,
  })
  assert.deepEqual(await readFile(configPath), configBeforeUpdate)

  const uninstalled = await runManagedCli(homeDir, ['uninstall'])
  assert.equal(uninstalled.code, 0, uninstalled.stderr)
  const configAfterUninstall = await readFile(configPath, 'utf8')
  assert.ok(configAfterUninstall.includes('[projects."/a[1]/repo"]\ntrust_level = "trusted"\n'), configAfterUninstall)
})

test('status omits [skill-drift] when unregistered, names missing required entrypoints, and uninstall does not label unmanaged ~/.matt-deck/plugin as managed', async t => {
  // 1. Unregistered status must not print [skill-drift] inline when skill/policy are dirs or drifted.
  {
    const homeDir = await makeTempHome(t)
    const skillDir = join(homeDir, '.agents', 'skills', 'matt-deck-configure')
    await mkdir(join(skillDir, 'SKILL.md'), { recursive: true })
    await mkdir(join(skillDir, 'agents', 'openai.yaml'), { recursive: true })
    const res = await runManualCli(homeDir, ['status'])
    assert.equal(res.code, 1)
    assert.match(res.stdout, /原因码：unregistered\n/)
    assert.doesNotMatch(res.stdout, /\[skill-drift\]/)

    await rm(join(skillDir, 'agents', 'openai.yaml'), { recursive: true, force: true })
    await writeFile(join(skillDir, 'agents', 'openai.yaml'), `${POLICY_MARK}\npolicy:\n  allow_implicit_invocation: true\n`)
    const resDriftedPolicy = await runManualCli(homeDir, ['status'])
    assert.equal(resDriftedPolicy.code, 1)
    assert.match(resDriftedPolicy.stdout, /原因码：unregistered\n/)
    assert.doesNotMatch(resDriftedPolicy.stdout, /\[skill-drift\]/)
  }

  // 2. Managed status reports exact missing required entrypoint filename when plugin-missing triggers.
  {
    const { homeDir } = await installManagedV030(t)
    await rm(join(homeDir, '.matt-deck', 'plugin', 'cli', 'end-session.ts'))
    const res = await runManagedCli(homeDir, ['status'])
    assert.equal(res.code, 1)
    assert.match(res.stdout, /\bplugin-missing\b/)
    assert.ok(res.stdout.includes('cli/end-session.ts'), res.stdout)
  }

  // 3. Uninstall must not claim an unmanaged ~/.matt-deck/plugin directory is Deck's managed copy.
  {
    const homeDir = await makeTempHome(t)
    await runManualCli(homeDir, ['install'])
    const fakePluginDir = join(homeDir, '.matt-deck', 'plugin')
    await mkdir(fakePluginDir, { recursive: true })
    await writeFile(join(fakePluginDir, 'user-data.txt'), 'keep\n')

    const res = await runManualCli(homeDir, ['uninstall'])
    assert.equal(res.code, 0, res.stderr)
    assert.doesNotMatch(res.stdout, /托管副本/)
    assert.equal(await readFile(join(fakePluginDir, 'user-data.txt'), 'utf8'), 'keep\n')
  }

  // 4. CliError preserves English Error.message for programmatic callers and Chinese display for CLI stderr.
  for (const fn of [
    () => normalizeVersionTag('not-semver'),
    () => validateReleaseBaseUrl('http://example.com/x9ggg/matt-deck'),
    () => parseSha256Sums('bad-line\n', 'matt-deck-plugin-v0.4.0.tar.gz'),
  ]) {
    assert.throws(fn, (error: unknown) => {
      assert.ok(error instanceof CliError)
      assert.doesNotMatch(error.message, /[\u4e00-\u9fff]/)
      assert.match(error.display, /[\u4e00-\u9fff]/)
      return true
    })
  }
})
