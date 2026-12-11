// This repository as a plugin source: what an install copies out of it must
// run as copied, with no `npm install` or build step.
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, link, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'

import {
  ARCHIVE_ROOT_DIR,
  REQUIRED_ENTRYPOINTS,
  SEMVER_PATTERN,
  archiveFileName,
  auditArchiveEntries,
  auditTarVerboseListing,
  listArchiveEntries,
  packagePlugin,
  parseSha256Sums,
  readPluginVersions,
  verifyPluginVersion,
} from '../scripts/package-plugin.ts'

const execFileAsync = promisify(execFile)
const REPO = join(import.meta.dirname, '..')
const PLUGIN = join(REPO, 'plugin')
const PACKAGE_SCRIPT = join(REPO, 'scripts', 'package-plugin.ts')

const makeTempDir = async (t: TestContext, prefix: string): Promise<string> => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), prefix)))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const copyPluginFixture = async (t: TestContext): Promise<string> => {
  const parent = await makeTempDir(t, 'deck-plugin-fixture-')
  const fixture = join(parent, 'plugin')
  await cp(PLUGIN, fixture, { recursive: true })
  return fixture
}

const startBareDeck = (t: TestContext, pluginDir: string, host: 'claude-code' | 'codex', workspace: string, homeDir: string) => {
  const child = spawn(process.execPath, [join(pluginDir, 'server', 'main.ts'), '--host', host], {
    cwd: workspace,
    env: { ...process.env, HOME: homeDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  t.after(() => child.kill('SIGKILL'))

  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
    stderr += chunk
  })

  const waiting = new Map<number, (message: any) => void>()
  let unread = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (unread + chunk).split('\n')
    unread = lines.pop()!
    for (const line of lines) {
      if (line === '') continue
      const message = JSON.parse(line)
      const resolve = waiting.get(message.id)
      if (resolve !== undefined) {
        waiting.delete(message.id)
        resolve(message)
      }
    }
  })

  const exited = new Promise<never>((_, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) =>
      reject(new Error(`Deck service (${host}) exited (${code}${signal ? `, ${signal}` : ''}): ${stderr}`)),
    )
  })
  exited.catch(() => undefined)

  let nextId = 1
  const request = (method: string, params: object = {}) =>
    Promise.race([
      new Promise<any>(resolve => {
        const id = nextId++
        waiting.set(id, resolve)
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      }),
      exited,
    ])

  return { request, stop: () => child.kill('SIGKILL') }
}

const walkWithLstat = async (root: string): Promise<Array<{ relPath: string; isDir: boolean; nlink: number }>> => {
  const entries: Array<{ relPath: string; isDir: boolean; nlink: number }> = []
  const walk = async (dir: string, relDir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const fullPath = join(dir, name)
      const relPath = relDir === '' ? name : `${relDir}/${name}`
      const entryStat = await lstat(fullPath)
      assert.equal(entryStat.isSymbolicLink(), false, `unexpected symlink: ${relPath}`)
      assert.ok(entryStat.isFile() || entryStat.isDirectory(), `unexpected special file: ${relPath}`)
      if (entryStat.isDirectory()) {
        entries.push({ relPath, isDir: true, nlink: entryStat.nlink })
        await walk(fullPath, relPath)
      } else {
        assert.equal(entryStat.nlink, 1, `unexpected hardlink: ${relPath}`)
        entries.push({ relPath, isDir: false, nlink: entryStat.nlink })
      }
    }
  }
  await walk(root, '')
  return entries
}

test('the marketplace publishes the plugin directory as matt-deck', async () => {
  const marketplace = JSON.parse(await readFile(join(REPO, '.claude-plugin', 'marketplace.json'), 'utf8'))

  assert.deepEqual(
    marketplace.plugins.map(({ name, source }: { name: string; source: string }) => ({ name, source })),
    [{ name: 'matt-deck', source: './plugin' }],
  )
})

test('the published plugin declares no packages to install', async () => {
  const manifest = JSON.parse(await readFile(join(REPO, 'plugin', 'package.json'), 'utf8'))

  assert.equal(manifest.dependencies, undefined)
  assert.equal(manifest.scripts, undefined)
})

test('the Deck service answers from a bare copy of the published plugin', async t => {
  // A copy holding only the plugin directory, as an install leaves it: no
  // node_modules beside it or above it.
  const installRoot = await makeTempDir(t, 'deck-install-')
  const installed = join(installRoot, 'matt-deck')
  await cp(join(REPO, 'plugin'), installed, { recursive: true })
  const workspace = await makeTempDir(t, 'deck-')
  const homeDir = await makeTempDir(t, 'deck-bare-home-')
  const env = { ...process.env, HOME: homeDir }
  // Started as Claude Code starts it from the plugin's manifest, which names
  // the host.
  const { command, args } = JSON.parse(await readFile(join(installed, '.claude-plugin', 'plugin.json'), 'utf8')).mcpServers.deck
  assert.equal(command, 'node')
  assert.deepEqual(args, ['${CLAUDE_PLUGIN_ROOT}/server/main.ts', '--host', 'claude-code'])

  const child = spawn(process.execPath, args.map((arg: string) => arg.replace('${CLAUDE_PLUGIN_ROOT}', installed)), {
    cwd: workspace,
    env,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  t.after(() => child.kill('SIGKILL'))
  const reply = new Promise<any>((resolve, reject) => {
    createInterface({ input: child.stdout }).once('line', line => resolve(JSON.parse(line)))
    child.on('exit', (code, signal) => reject(new Error(`Deck service exited (${code}${signal ? `, ${signal}` : ''})`)))
  })
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'deck_config', arguments: {} } })}\n`,
  )

  assert.deepEqual((await reply).result.structuredContent, { configured: false, workspace })

  // The CLI ships in that same bare copy and needs neither Claude Code nor
  // installed packages to explain an unconfigured project.
  await assert.rejects(
    promisify(execFile)(process.execPath, [join(installed, 'cli', 'main.ts')], { cwd: workspace, env }),
    (error: any) => {
      assert.equal(error.code, 1)
      const inspection = JSON.parse(error.stdout)
      assert.equal(inspection.configured, false)
      assert.equal(inspection.workspace, workspace)
      assert.match(inspection.failure.message, /not a Configured Project/)
      return true
    },
  )
})

test('plugin version is consistent across plugin.json, server/main.ts, and codex/pane.html', async () => {
  const versions = await readPluginVersions(PLUGIN)
  const verified = await verifyPluginVersion(PLUGIN)

  assert.equal(versions.pluginJson, verified)
  assert.equal(versions.serverMain, verified)
  assert.equal(versions.codexPane, verified)
  assert.match(verified, SEMVER_PATTERN)
  assert.equal(await verifyPluginVersion(PLUGIN, `v${verified}`), verified)

  await assert.rejects(() => verifyPluginVersion(PLUGIN, 'v9.9.9'), /does not match plugin version/)
})

test('version verification rejects mismatches and invalid SemVer across the three version sites', async t => {
  const fixture = await copyPluginFixture(t)
  const pluginJsonPath = join(fixture, '.claude-plugin', 'plugin.json')
  const serverMainPath = join(fixture, 'server', 'main.ts')
  const codexPanePath = join(fixture, 'codex', 'pane.html')

  const [origPluginJson, origServerMain, origCodexPane] = await Promise.all([
    readFile(pluginJsonPath, 'utf8'),
    readFile(serverMainPath, 'utf8'),
    readFile(codexPanePath, 'utf8'),
  ])
  const currentVersion = await verifyPluginVersion(fixture)

  // Drift in server/main.ts
  await writeFile(serverMainPath, origServerMain.replace(`version: '${currentVersion}'`, `version: '9.9.9'`))
  await assert.rejects(() => verifyPluginVersion(fixture), /Version mismatch across plugin files/)
  await writeFile(serverMainPath, origServerMain)

  // Drift in codex/pane.html
  await writeFile(codexPanePath, origCodexPane.replace(`version: '${currentVersion}'`, `version: '9.9.9'`))
  await assert.rejects(() => verifyPluginVersion(fixture), /Version mismatch across plugin files/)
  await writeFile(codexPanePath, origCodexPane)

  // Drift in .claude-plugin/plugin.json
  await writeFile(pluginJsonPath, origPluginJson.replace(`"version": "${currentVersion}"`, `"version": "9.9.9"`))
  await assert.rejects(() => verifyPluginVersion(fixture), /Version mismatch across plugin files/)

  // Consistent but invalid SemVer across all three sites
  await writeFile(pluginJsonPath, origPluginJson.replace(`"version": "${currentVersion}"`, `"version": "0.3"`))
  await writeFile(serverMainPath, origServerMain.replace(`version: '${currentVersion}'`, `version: '0.3'`))
  await writeFile(codexPanePath, origCodexPane.replace(`version: '${currentVersion}'`, `version: '0.3'`))
  await assert.rejects(() => verifyPluginVersion(fixture), /Invalid SemVer version/)
})

test('package-plugin CLI builds a verified archive + SHA256SUMS and runs cleanly from a bare extracted copy', async t => {
  const version = await verifyPluginVersion(PLUGIN)
  const archiveName = archiveFileName(version)
  const outDir = await makeTempDir(t, 'deck-release-out-')

  const { stdout } = await execFileAsync(process.execPath, [
    PACKAGE_SCRIPT,
    '--out',
    outDir,
    '--tag',
    `v${version}`,
    '--verify',
  ])
  assert.match(stdout, new RegExp(archiveName.replaceAll('.', '\\.')))

  const archivePath = join(outDir, archiveName)
  const checksumsPath = join(outDir, 'SHA256SUMS')
  const [archiveBytes, checksumsText] = await Promise.all([readFile(archivePath), readFile(checksumsPath, 'utf8')])

  const actualSha256 = createHash('sha256').update(archiveBytes).digest('hex')
  assert.match(actualSha256, /^[0-9a-f]{64}$/)
  assert.equal(checksumsText, `${actualSha256}  ${archiveName}\n`)
  assert.equal(parseSha256Sums(checksumsText, archiveName), actualSha256)

  // Inspect raw tar listing and verbose mode bits directly.
  const { stdout: listStdout } = await execFileAsync('tar', ['-tzf', archivePath])
  const tarEntries = listStdout.split('\n').filter(line => line.length > 0)
  assert.ok(tarEntries.length >= REQUIRED_ENTRYPOINTS.length)

  for (const entry of tarEntries) {
    assert.ok(entry.startsWith(`${ARCHIVE_ROOT_DIR}/`), `entry outside root dir: ${entry}`)
    assert.ok(!entry.startsWith('/'), `absolute path: ${entry}`)
    assert.ok(!entry.split('/').includes('..'), `path traversal: ${entry}`)
    assert.ok(!entry.split('/').includes('node_modules'), `node_modules in archive: ${entry}`)
    assert.ok(!entry.split('/').includes('.git'), `.git in archive: ${entry}`)
    assert.ok(!entry.split('/').includes('.DS_Store'), `.DS_Store in archive: ${entry}`)
    assert.ok(!entry.split('/').some(seg => seg.startsWith('._')), `AppleDouble entry in archive: ${entry}`)
    assert.ok(!/\.(?:test|spec)\.[^./]+$/i.test(entry), `test file in archive: ${entry}`)
  }
  assert.ok(!tarEntries.includes(`${ARCHIVE_ROOT_DIR}/hooks/register.test.tsx`))
  for (const entrypoint of REQUIRED_ENTRYPOINTS) {
    assert.ok(tarEntries.includes(`${ARCHIVE_ROOT_DIR}/${entrypoint}`), `missing entrypoint: ${entrypoint}`)
  }

  const { stdout: verboseStdout } = await execFileAsync('tar', ['-tvzf', archivePath])
  const verboseLines = verboseStdout.split('\n').filter(line => line.length > 0)
  assert.equal(verboseLines.length, tarEntries.length)
  for (const line of verboseLines) {
    assert.ok(line[0] === '-' || line[0] === 'd', `non-regular entry in tar: ${line}`)
  }

  // Unpack into a bare temp directory (no node_modules anywhere beside or above it)
  // and verify lstat hygiene + real runtime execution for both Hosts and the CLI.
  const extractDir = await makeTempDir(t, 'deck-release-extract-')
  await execFileAsync('tar', ['-xzf', archivePath, '-C', extractDir])
  assert.deepEqual(await readdir(extractDir), [ARCHIVE_ROOT_DIR])

  const barePlugin = join(extractDir, ARCHIVE_ROOT_DIR)
  const unpacked = await walkWithLstat(barePlugin)
  const unpackedFiles = new Set(unpacked.filter(entry => !entry.isDir).map(entry => entry.relPath))
  for (const entrypoint of REQUIRED_ENTRYPOINTS) {
    assert.ok(unpackedFiles.has(entrypoint), `missing unpacked entrypoint: ${entrypoint}`)
  }
  assert.ok(!unpacked.some(entry => entry.relPath.includes('node_modules')))
  assert.ok(!unpacked.some(entry => entry.relPath.includes('.git')))
  assert.ok(!unpacked.some(entry => /\.(?:test|spec)\.[^./]+$/i.test(entry.relPath)))

  const homeDir = await makeTempDir(t, 'deck-release-home-')
  const workspace = await makeTempDir(t, 'deck-release-workspace-')

  const claudeDeck = startBareDeck(t, barePlugin, 'claude-code', workspace, homeDir)
  const claudeInit = await claudeDeck.request('initialize')
  assert.equal(claudeInit.result.serverInfo.version, version)
  const claudeConfig = await claudeDeck.request('tools/call', { name: 'deck_config', arguments: {} })
  assert.deepEqual(claudeConfig.result.structuredContent, { configured: false, workspace })
  claudeDeck.stop()

  const codexDeck = startBareDeck(t, barePlugin, 'codex', workspace, homeDir)
  const codexInit = await codexDeck.request('initialize')
  assert.equal(codexInit.result.serverInfo.version, version)
  const codexTools = await codexDeck.request('tools/list')
  assert.ok(codexTools.result.tools.some((tool: any) => tool.name === 'deck_pane'))
  const codexResources = await codexDeck.request('resources/list')
  assert.ok(codexResources.result.resources.length > 0)
  const paneResource = await codexDeck.request('resources/read', { uri: codexResources.result.resources[0].uri })
  assert.match(paneResource.result.contents[0].text, new RegExp(`version:\\s*'${version.replaceAll('.', '\\.')}'`))
  codexDeck.stop()

  await assert.rejects(
    execFileAsync(process.execPath, [join(barePlugin, 'cli', 'main.ts')], {
      cwd: workspace,
      env: { ...process.env, HOME: homeDir },
    }),
    (error: any) => {
      assert.equal(error.code, 1)
      const inspection = JSON.parse(error.stdout)
      assert.equal(inspection.configured, false)
      assert.equal(inspection.workspace, workspace)
      assert.match(inspection.failure.message, /not a Configured Project/)
      return true
    },
  )

  // Re-running into the same outDir is idempotent and byte-for-byte identical.
  const second = await packagePlugin({ outDir, tag: `v${version}`, verify: false })
  assert.equal(second.archiveName, archiveName)
  assert.equal(second.sha256, actualSha256)
  assert.equal((await readFile(archivePath)).equals(archiveBytes), true)
  const secondChecksums = await readFile(checksumsPath, 'utf8')
  assert.equal(secondChecksums, checksumsText)
  assert.equal(parseSha256Sums(secondChecksums, archiveName), second.sha256)
})

test('packagePlugin produces byte-for-byte deterministic tar.gz archives across separate runs, mtimes, and long paths', async t => {
  const version = await verifyPluginVersion(PLUGIN)
  const outDir1 = await makeTempDir(t, 'deck-det-out-1-')
  const outDir2 = await makeTempDir(t, 'deck-det-out-2-')
  const fixture = await copyPluginFixture(t)

  // Perturb every file and directory mtime in the copied fixture to verify
  // archive bytes do not depend on filesystem timestamps or output paths.
  const fixedTime = new Date(1_700_000_000_000)
  const touchTree = async (dir: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const fullPath = join(dir, name)
      const st = await lstat(fullPath)
      if (st.isDirectory()) {
        await touchTree(fullPath)
      }
      await utimes(fullPath, fixedTime, fixedTime)
    }
    await utimes(dir, fixedTime, fixedTime)
  }
  await touchTree(fixture)

  const run1 = await packagePlugin({ outDir: outDir1, tag: `v${version}`, verify: false })
  await new Promise(resolveDelay => setTimeout(resolveDelay, 20))
  const run2 = await packagePlugin({ pluginDir: fixture, outDir: outDir2, tag: `v${version}`, verify: false })

  const [bytes1, bytes2, sums1, sums2] = await Promise.all([
    readFile(run1.archivePath),
    readFile(run2.archivePath),
    readFile(run1.sha256SumsPath, 'utf8'),
    readFile(run2.sha256SumsPath, 'utf8'),
  ])

  assert.equal(run1.sha256, run2.sha256)
  assert.equal(bytes1.equals(bytes2), true)
  assert.equal(sums1, sums2)
  // RFC 1952 gzip header: zero MTIME (bytes 4..7) and Unix OS byte (3).
  assert.deepEqual(bytes1.subarray(4, 8), Buffer.from([0, 0, 0, 0]))
  assert.equal(bytes1[9], 3)

  // Verify tar headers do not leak local OS username and report root owner.
  const { stdout: verboseStdout } = await execFileAsync('tar', ['-tvzf', run1.archivePath])
  const verboseLines = verboseStdout.split('\n').filter(line => line.length > 0)
  assert.ok(verboseLines.length > 0)
  for (const line of verboseLines) {
    assert.match(line, /\broot\b/)
  }

  // Verify POSIX ustar `prefix` field handles archive entry paths > 100 bytes cleanly with real `tar`.
  const longFixture = await copyPluginFixture(t)
  const longRelDir = join('codex', 'a'.repeat(40), 'b'.repeat(40))
  const longRelFile = join(longRelDir, 'long-entry-name.txt')
  await mkdir(join(longFixture, longRelDir), { recursive: true })
  await writeFile(join(longFixture, longRelFile), 'ustar-prefix-payload\n', 'utf8')
  const longOutDir = await makeTempDir(t, 'deck-det-long-out-')
  const longResult = await packagePlugin({ pluginDir: longFixture, outDir: longOutDir, tag: `v${version}`, verify: false })

  const extractDir = await makeTempDir(t, 'deck-det-long-extract-')
  await execFileAsync('tar', ['-xzf', longResult.archivePath, '-C', extractDir])
  assert.equal(await readFile(join(extractDir, ARCHIVE_ROOT_DIR, longRelFile), 'utf8'), 'ustar-prefix-payload\n')
})

test('package-plugin CLI reports clean exit codes for help, bad args, and tag mismatch', async t => {
  const { stdout: helpOut } = await execFileAsync(process.execPath, [PACKAGE_SCRIPT, '--help'])
  assert.match(helpOut, /--out <dir>/)

  await assert.rejects(execFileAsync(process.execPath, [PACKAGE_SCRIPT]), (error: any) => {
    assert.equal(error.code, 2)
    assert.match(error.stderr, /Missing required --out/)
    return true
  })

  await assert.rejects(execFileAsync(process.execPath, [PACKAGE_SCRIPT, '--unknown']), (error: any) => {
    assert.equal(error.code, 2)
    assert.match(error.stderr, /Unknown argument/)
    return true
  })

  const outDir = await makeTempDir(t, 'deck-release-bad-tag-')
  await assert.rejects(
    execFileAsync(process.execPath, [PACKAGE_SCRIPT, '--out', outDir, '--tag', 'v9.9.9']),
    (error: any) => {
      assert.equal(error.code, 1)
      assert.match(error.stderr, /does not match plugin version/)
      return true
    },
  )
  assert.deepEqual(await readdir(outDir), [])
})

test('packagePlugin rejects symlinks, hardlinks, forbidden entries, private paths, and missing entrypoints', async t => {
  const outDir = await makeTempDir(t, 'deck-release-reject-out-')

  {
    const fixture = await copyPluginFixture(t)
    await symlink(join(fixture, 'package.json'), join(fixture, 'linked.json'))
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden symlink/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await link(join(fixture, 'package.json'), join(fixture, 'hardlinked.json'))
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden hardlink/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await mkdir(join(fixture, 'node_modules', 'pkg'), { recursive: true })
    await writeFile(join(fixture, 'node_modules', 'pkg', 'index.js'), 'export {}\n')
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden entry.*node_modules/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await mkdir(join(fixture, '.git'))
    await writeFile(join(fixture, '.git', 'HEAD'), 'ref: refs/heads/main\n')
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden entry.*\.git/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await writeFile(join(fixture, '.DS_Store'), '')
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden entry.*\.DS_Store/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await writeFile(join(fixture, '._package.json'), '')
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Forbidden entry.*\._package\.json/)
  }

  {
    const fixture = await copyPluginFixture(t)
    const privatePath = ['/', 'Users', '/', 'example'].join('')
    await writeFile(join(fixture, 'server', 'leak.txt'), `path=${privatePath}\n`)
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Private path pattern/)
  }

  {
    const fixture = await copyPluginFixture(t)
    await rm(join(fixture, 'skills', 'configure', 'SKILL.md'))
    await assert.rejects(() => packagePlugin({ pluginDir: fixture, outDir }), /Missing required plugin entrypoint/)
  }

  assert.deepEqual(await readdir(outDir), [])
})

test('archive and SHA256SUMS auditors reject tampered entries and malformed checksum files', () => {
  const validEntries = REQUIRED_ENTRYPOINTS.map(entrypoint => `${ARCHIVE_ROOT_DIR}/${entrypoint}`)
  assert.deepEqual(auditArchiveEntries(validEntries), [...REQUIRED_ENTRYPOINTS])

  assert.throws(() => auditArchiveEntries(['/etc/passwd', ...validEntries]), /Forbidden absolute path/)
  assert.throws(() => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/../escape`, ...validEntries]), /Forbidden path traversal/)
  assert.throws(() => auditArchiveEntries([`./${ARCHIVE_ROOT_DIR}/package.json`, ...validEntries]), /Forbidden leading dot/)
  assert.throws(() => auditArchiveEntries(['other-root/package.json', ...validEntries]), /must live under matt-deck-plugin/)
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/node_modules/pkg/index.js`, ...validEntries]),
    /Forbidden path segment/,
  )
  assert.throws(() => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/.git/HEAD`, ...validEntries]), /Forbidden path segment/)
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/._package.json`, ...validEntries]),
    /Forbidden path segment/,
  )
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/hooks/register.test.tsx`, ...validEntries]),
    /Forbidden test file/,
  )
  assert.throws(() => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/tests/a.ts`, ...validEntries]), /Forbidden path segment/)

  assert.throws(
    () => auditTarVerboseListing(['lrwxr-xr-x  0 root wheel 0 Jan 1 00:00 matt-deck-plugin/link -> /etc/passwd']),
    /Forbidden non-regular tar entry/,
  )
  assert.throws(
    () => auditTarVerboseListing(['hrw-r--r--  0 root wheel 0 Jan 1 00:00 matt-deck-plugin/a link to matt-deck-plugin/b']),
    /Forbidden non-regular tar entry/,
  )

  const digest = 'a'.repeat(64)
  const archive = 'matt-deck-plugin-v0.3.0.tar.gz'
  assert.equal(parseSha256Sums(`${digest}  ${archive}\n`, archive), digest)
  assert.throws(() => parseSha256Sums(`${digest} ${archive}\n`, archive), /Invalid SHA256SUMS format/)
  assert.throws(() => parseSha256Sums(`${'A'.repeat(64)}  ${archive}\n`, archive), /Invalid SHA256SUMS format/)
  assert.throws(() => parseSha256Sums(`${digest}  other.tar.gz\n`, archive), /SHA256SUMS targets/)
  assert.throws(() => parseSha256Sums(`${digest}  ${archive}\n${digest}  ${archive}\n`, archive), /exactly one/)
})

test('packagePlugin excludes Claude-generated .claude-plugin/types/ deterministically and auditors reject it', async t => {
  const version = await verifyPluginVersion(PLUGIN)
  const cleanFixture = await copyPluginFixture(t)
  const dirtyFixture = await copyPluginFixture(t)

  // Ensure the baseline copy has no `.claude-plugin/types/` even if `claude plugin test plugin`
  // has already generated one in this working tree.
  await rm(join(cleanFixture, '.claude-plugin', 'types'), { recursive: true, force: true })
  await rm(join(dirtyFixture, '.claude-plugin', 'types'), { recursive: true, force: true })

  // Recreate the generated `.claude-plugin/types/` tree produced by `claude plugin test plugin`.
  const generatedTypesDir = join(dirtyFixture, '.claude-plugin', 'types')
  await mkdir(join(generatedTypesDir, 'claude-code'), { recursive: true })
  await writeFile(join(generatedTypesDir, '.gitignore'), '*\n', 'utf8')
  await writeFile(join(generatedTypesDir, 'tsconfig.json'), '{"compilerOptions":{"noEmit":true}}\n', 'utf8')
  await writeFile(join(generatedTypesDir, 'claude-code', 'index.d.ts'), 'export {}\n', 'utf8')

  const cleanOutDir = await makeTempDir(t, 'deck-types-clean-out-')
  const dirtyOutDir = await makeTempDir(t, 'deck-types-dirty-out-')

  const cleanResult = await packagePlugin({ pluginDir: cleanFixture, outDir: cleanOutDir, tag: `v${version}`, verify: false })
  const dirtyResult = await packagePlugin({ pluginDir: dirtyFixture, outDir: dirtyOutDir, tag: `v${version}`, verify: false })

  assert.equal(dirtyResult.sha256, cleanResult.sha256)
  assert.equal(dirtyResult.fileCount, cleanResult.fileCount)
  const [cleanBytes, dirtyBytes, dirtyEntries] = await Promise.all([
    readFile(cleanResult.archivePath),
    readFile(dirtyResult.archivePath),
    listArchiveEntries(dirtyResult.archivePath),
  ])
  assert.equal(dirtyBytes.equals(cleanBytes), true)
  assert.ok(
    !dirtyEntries.some(
      entry =>
        entry === `${ARCHIVE_ROOT_DIR}/.claude-plugin/types` ||
        entry.startsWith(`${ARCHIVE_ROOT_DIR}/.claude-plugin/types/`),
    ),
    `unexpected .claude-plugin/types entry in archive: ${dirtyEntries.join(', ')}`,
  )

  const validEntries = REQUIRED_ENTRYPOINTS.map(entrypoint => `${ARCHIVE_ROOT_DIR}/${entrypoint}`)
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/.claude-plugin/types/`, ...validEntries]),
    /Forbidden generated types entry/,
  )
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/.claude-plugin/types/.gitignore`, ...validEntries]),
    /Forbidden generated types entry/,
  )
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/.claude-plugin/types/tsconfig.json`, ...validEntries]),
    /Forbidden generated types entry/,
  )
  assert.throws(
    () => auditArchiveEntries([`${ARCHIVE_ROOT_DIR}/.claude-plugin/types/claude-code/index.d.ts`, ...validEntries]),
    /Forbidden generated types entry/,
  )
})
