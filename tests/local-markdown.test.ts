// Behavioral tests for the local Markdown Task Source (#167) through the
// external Deck service (`deck_*`) and read-only CLI (`plugin/cli/main.ts`)
// seams (CODING_STANDARDS.md).
import { execFile, spawn } from 'node:child_process'
import { mkdtempSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { promisify } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const SERVER = join(import.meta.dirname, '..', 'plugin', 'server', 'main.ts')
const FAKE_CLOCK = join(import.meta.dirname, 'fake-clock.ts')
const CLI = join(import.meta.dirname, '..', 'plugin', 'cli', 'main.ts')
const exec = promisify(execFile)

const startDeck = (
  cwd: string,
  env: Record<string, string> = {},
  host = 'claude-code',
  extraImports: string[] = [],
) => {
  const child = spawn(
    process.execPath,
    [...extraImports.flatMap(file => ['--import', file]), '--import', FAKE_CLOCK, SERVER, '--host', host],
    {
      cwd,
      env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'deck-local-home-')), ...env },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const waiting = new Map<number, (message: any) => void>()
  let unread = ''
  child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const lines = (unread + chunk).split('\n')
    unread = lines.pop()!
    for (const line of lines.filter(line => line !== '')) {
      const message = JSON.parse(line)
      waiting.get(message.id)?.(message)
      waiting.delete(message.id)
    }
  })
  const exited = new Promise<never>((_, reject) =>
    child.on('exit', (code, signal) => reject(new Error(`Deck service exited (${code}${signal ? `, ${signal}` : ''})`))),
  )
  exited.catch(() => undefined)
  let nextId = 1
  const request = (method: string, params: object = {}) =>
    new Promise<any>((resolve, reject) => {
      const id = nextId++
      waiting.set(id, resolve)
      exited.catch(reject)
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })

  return {
    request,
    callTool: (name: string, args: object = {}) =>
      request('tools/call', { name, arguments: args }).then(reply => reply.result),
    callFrom: (session: string | undefined, name: string, args: object = {}) =>
      request('tools/call', {
        name,
        arguments: args,
        ...(session === undefined ? {} : { _meta: { threadId: session } }),
      }).then(reply => reply.result),
    cpuMs: async () => {
      const { stdout } = await exec('ps', ['-o', 'time=', '-p', String(child.pid)])
      return Math.round(stdout.trim().split(':').reduce((ms, part) => ms * 60 + Number(part) * 1000, 0))
    },
    stop: () => child.kill('SIGKILL'),
  }
}

const tempDir = async (prefix = 'deck-local-') => realpath(await mkdtemp(join(tmpdir(), prefix)))

const writeDoc = async (root: string, relPath: string, content: string) => {
  const full = join(root, relPath)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
  return full
}

const localWorkspace = async (taskPath = '.scratch') => {
  const dir = await tempDir('deck-local-ws-')
  await writeDoc(
    dir,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'local-markdown', path: taskPath },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  return dir
}

test('deck_write_config and deck_config validate, normalize, and persist local-markdown configs while rejecting invalid paths', async t => {
  const dir = await tempDir('deck-local-cfg-')
  const deck = startDeck(dir)
  t.after(deck.stop)

  const invalidPaths: unknown[] = [
    undefined,
    null,
    123,
    '',
    '   ',
    ' .scratch',
    '.scratch ',
    '/',
    '/tmp/tasks',
    '~',
    '~/tasks',
    '~other/tasks',
    '.',
    './',
    './.scratch',
    'docs/./tasks',
    '..',
    '../outside',
    'docs/../tasks',
    'docs/..',
    'docs//tasks',
    'docs\\tasks',
    'C:/tasks',
    '.scratch\nfoo',
  ]

  for (const path of invalidPaths) {
    const taskSource = path === undefined ? { type: 'local-markdown' } : { type: 'local-markdown', path }
    const written = await deck.callTool('deck_write_config', {
      config: { taskSource, skillSource: { type: 'directory', path: '~/.agents/skills' } },
    })
    assert.equal(written.isError, true, `deck_write_config should reject ${JSON.stringify(path)}`)

    // Also verify deck_config rejects the same malformed path if written manually on disk.
    const manual = await tempDir('deck-local-badcfg-')
    await writeDoc(
      manual,
      '.matt-deck/config.json',
      JSON.stringify({ taskSource, skillSource: { type: 'directory', path: '~/.agents/skills' } }),
    )
    const reader = startDeck(manual)
    t.after(reader.stop)
    const read = await reader.callTool('deck_config')
    assert.equal(read.isError, true, `deck_config should reject ${JSON.stringify(path)}`)
    assert.match(read.content[0].text, /\.matt-deck\/config\.json/)
  }

  // Nothing was written to `dir` after all rejected writes.
  assert.deepEqual((await deck.callTool('deck_config')).structuredContent, { configured: false, workspace: dir })

  // Valid relative paths (including trailing slash normalization, spaces inside
  // path, and stripping extra survey keys) persist cleanly.
  const written = await deck.callTool('deck_write_config', {
    config: {
      taskSource: { type: 'local-markdown', path: 'docs/local tasks/', tracker: 'Local Markdown', doc: 'docs/agents/issue-tracker.md' },
      skillSource: { type: 'directory', path: '~/.agents/skills', hostCallsAskMatt: true },
    },
  })
  assert.equal(written.isError, false)
  const expected = {
    taskSource: { type: 'local-markdown', path: 'docs/local tasks' },
    skillSource: { type: 'directory', path: '~/.agents/skills' },
  }
  assert.deepEqual(written.structuredContent, expected)
  assert.deepEqual(JSON.parse(await readFile(join(dir, '.matt-deck', 'config.json'), 'utf8')), expected)
  assert.deepEqual((await deck.callTool('deck_config')).structuredContent, {
    configured: true,
    workspace: dir,
    config: expected,
  })
})

test('symlinked root shares local:<realpath> state across Workspaces while child symlinks are skipped and diagnosed', async t => {
  const sharedReal = await tempDir('deck-shared-scratch-')
  const externalDir = await tempDir('deck-ext-link-')
  const externalFile = await writeDoc(externalDir, 'secret.md', '# Secret\n\nStatus: open\n')
  await writeDoc(externalDir, 'issues/01-ext.md', '# External\n\nStatus: open\n')

  await writeDoc(sharedReal, 'auth/spec.md', '# Auth Spec\n\nShip auth cleanly.\n')
  await writeDoc(sharedReal, 'auth/issues/01-login.md', '# Login\n\nStatus: open\n')
  await writeDoc(sharedReal, 'billing/issues/01-plan.md', '# Plan\n\nStatus: open\n')
  await writeDoc(sharedReal, 'issues/01-root.md', '# Root task\n\nStatus: open\n')

  // Child symlinks at all three conventional levels must be skipped and diagnosed.
  await symlink(externalDir, join(sharedReal, 'linked-feature'))
  await symlink(externalFile, join(sharedReal, 'auth', 'map.md'))
  await symlink(externalFile, join(sharedReal, 'billing', 'issues', '02-linked.md'))
  await symlink(externalFile, join(sharedReal, 'issues', '02-linked.md'))
  await mkdir(join(sharedReal, 'linked-issues-feature'), { recursive: true })
  await symlink(join(externalDir, 'issues'), join(sharedReal, 'linked-issues-feature', 'issues'))

  const wsA = await localWorkspace('.scratch')
  const wsB = await localWorkspace('custom/tasks')
  const wsIsolated = await localWorkspace('.scratch')
  await symlink(sharedReal, join(wsA, '.scratch'))
  await mkdir(join(wsB, 'custom'), { recursive: true })
  await symlink(sharedReal, join(wsB, 'custom', 'tasks'))
  await writeDoc(wsIsolated, '.scratch/auth/issues/01-login.md', '# Isolated Login\n\nStatus: open\n')

  const user = await tempDir('deck-shared-home-')
  const deckA = startDeck(wsA, { HOME: user })
  const deckB = startDeck(wsB, { HOME: user })
  const deckIsolated = startDeck(wsIsolated, { HOME: user })
  t.after(deckA.stop)
  t.after(deckB.stop)
  t.after(deckIsolated.stop)

  await deckA.callTool('deck_heartbeat', { session: 'session-shared' })
  const occupied = await deckA.callTool('deck_occupy', { session: 'session-shared', task: 'auth/01' })
  assert.equal(occupied.structuredContent.ok, true)
  assert.equal(occupied.structuredContent.occupied, true)

  const listA = (await deckA.callTool('deck_tasks')).structuredContent
  const listB = (await deckB.callTool('deck_tasks')).structuredContent
  const listIso = (await deckIsolated.callTool('deck_tasks')).structuredContent

  assert.equal(listA.ok, true)
  assert.equal(listB.ok, true)

  // Both symlinked Workspaces share Occupancy on auth/01, each reporting its
  // own Workspace-relative path (never leaking the external symlink target).
  assert.deepEqual(
    listA.groups.inProgress.map((task: any) => ({ key: task.key, location: task.location, occupant: task.occupant })),
    [{ key: 'auth/01', location: { kind: 'workspace-path', path: '.scratch/auth/issues/01-login.md' }, occupant: 'session-shared' }],
  )
  assert.deepEqual(
    listB.groups.inProgress.map((task: any) => ({ key: task.key, location: task.location, occupant: task.occupant })),
    [{ key: 'auth/01', location: { kind: 'workspace-path', path: 'custom/tasks/auth/issues/01-login.md' }, occupant: 'session-shared' }],
  )
  // Isolated Workspace with its own `.scratch` does NOT see wsA's Occupancy.
  assert.deepEqual(listIso.groups.inProgress, [])
  assert.deepEqual(
    listIso.groups.ready.map((task: any) => task.key),
    ['auth/01'],
  )

  // Every child symlink was skipped (never emitted as a task) and diagnosed.
  const allKeysA = [...listA.containers, ...Object.values(listA.groups).flat()].map((task: any) => task.key)
  assert.deepEqual(allKeysA.sort(), ['auth/01', 'auth/spec', 'billing/01', 'issues/01'])
  const skippedPaths = listA.diagnostics
    .filter((diag: any) => diag.code === 'symlink-skipped')
    .flatMap((diag: any) => diag.paths)
    .sort()
  assert.deepEqual(skippedPaths, [
    '.scratch/auth/map.md',
    '.scratch/billing/issues/02-linked.md',
    '.scratch/issues/02-linked.md',
    '.scratch/linked-feature',
    '.scratch/linked-issues-feature/issues',
  ])
})

test('deck_tasks, deck_map, deck_task, deck_inspect, and CLI cover full local layout, slug rename stability, empty Spec, legacy DB read-only, and key validation', async t => {
  const dir = await localWorkspace('.scratch')
  await mkdir(join(dir, '.git'))
  const nested = join(dir, 'packages', 'web')
  await mkdir(nested, { recursive: true })

  // Multi-feature same numbers, numeric normalization (1 -> 01, 010 -> 10, 100 -> 100),
  // Unicode scope, root issues/, container-less feature, empty Spec, Pending Closeout Spec,
  // closed Spec, and Map with all children closed.
  await writeDoc(dir, '.scratch/empty/spec.md', '# Empty Spec\n\nDraft spec goal. Second sentence.\n')
  await writeDoc(dir, '.scratch/done/spec.md', '# Done Spec\n\nCompleted spec.\n')
  await writeDoc(dir, '.scratch/done/issues/1-ship.md', '# Ship it\n\nStatus: done\nClosed: 2026-12-01T12:00:00Z\n')
  await writeDoc(dir, '.scratch/closed/spec.md', '# Closed Spec\n\nStatus: closed\n')
  await writeDoc(dir, '.scratch/closed/issues/01-done.md', '# Closed child\n\nStatus: closed\n')
  await writeDoc(dir, '.scratch/explore/map.md', '# Explore Map\n\nExplore architecture choices.\n')
  await writeDoc(dir, '.scratch/explore/issues/01-question.md', '# Question\n\nType: research\nStatus: resolved\n')

  await writeDoc(dir, '.scratch/auth/spec.md', '# Auth Spec\n\nShip auth cleanly.\n')
  await writeDoc(
    dir,
    '.scratch/auth/issues/1-login.md',
    '# Login\n\nStatus: open\nAssignee: @alice\n\nImplement login form.\n\n## Acceptance criteria\n\n- [x] Form renders\n- [ ] Errors show\n',
  )
  await writeDoc(
    dir,
    '.scratch/auth/issues/02-session.md',
    '# Session\n\nStatus: open\nBlocked by: 1, done/01\n\nKeep session alive.\n',
  )
  await writeDoc(dir, '.scratch/auth/issues/010-audit.md', '# Audit\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/auth/issues/100-scale.md', '# Scale\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/billing/issues/01-plan.md', '# Billing Plan\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/登录/issues/1-密码.md', '# 密码登录\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/issues/01-standalone.md', '# Root Standalone\n\nStatus: open\n')

  // Legacy SQLite database with ONLY integer tables (no task_occupancies or task_reports).
  const user = await tempDir('deck-legacy-home-')
  await writeDoc(
    user,
    '.agents/skills/ask-matt/SKILL.md',
    '---\nname: ask-matt\ndescription: Recommend the next task.\n---\n\nRecommend what to do next.\n',
  )
  await mkdir(join(user, '.matt-deck'))
  const stateFile = join(user, '.matt-deck', 'deck.sqlite')
  const legacy = new DatabaseSync(stateFile)
  legacy.exec(
    'CREATE TABLE occupancies (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, occupied_at INTEGER NOT NULL, PRIMARY KEY (source, task))',
  )
  legacy.exec(
    'CREATE TABLE reports (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, reported_at INTEGER NOT NULL, result TEXT NOT NULL, evidence TEXT NOT NULL)',
  )
  legacy.prepare('INSERT INTO occupancies VALUES (?, ?, ?, ?)').run('acme/shop', 3, 'old-session', 1000)
  legacy.close()
  const beforeLegacyBytes = await readFile(stateFile)

  const env = { HOME: user }
  const deck = startDeck(dir, env)
  t.after(deck.stop)

  // Read-only inspect and CLI read cleanly without touching legacy SQLite.
  const inspected = (await deck.callTool('deck_inspect')).structuredContent
  assert.equal(inspected.ok, true)
  assert.deepEqual(inspected.occupancies, [])

  const cliOut = await exec(process.execPath, [CLI], { cwd: nested, env: { ...process.env, HOME: user } })
  const cliJson = JSON.parse(cliOut.stdout)
  assert.equal(cliJson.ok, true)
  assert.deepEqual({ ...cliJson, tasks: { ...cliJson.tasks, fetchedAt: 0 } }, { ...inspected, tasks: { ...inspected.tasks, fetchedAt: 0 } })
  assert.deepEqual(await readFile(stateFile), beforeLegacyBytes)
  assert.deepEqual(await readdir(join(user, '.matt-deck')), ['deck.sqlite'])

  // Check containers: empty Spec (0/0 never Pending Closeout), Pending Closeout on 1/1 open Spec,
  // closed Spec and Map never Pending Closeout.
  const list = inspected.tasks
  const byContainer = new Map<string, any>(list.containers.map((each: any) => [each.key, each]))
  const emptySpec = byContainer.get('empty/spec')
  assert.equal(emptySpec.kind, 'spec')
  assert.equal(emptySpec.isExecutable, false)
  assert.equal(emptySpec.isPendingCloseout, false)
  assert.equal(emptySpec.closeoutPrompt, null)
  assert.deepEqual(emptySpec.progress, { closed: 0, inProgress: 0, total: 0 })
  assert.deepEqual(emptySpec.location, { kind: 'workspace-path', path: '.scratch/empty/spec.md' })

  const doneSpec = byContainer.get('done/spec')
  assert.equal(doneSpec.isPendingCloseout, true)
  assert.match(doneSpec.closeoutPrompt, /Spec done\/spec 做收尾核对.*（1\/1）/)
  assert.equal(byContainer.get('closed/spec').isPendingCloseout, false)
  assert.equal(byContainer.get('explore/map').isPendingCloseout, false)

  // Ready group includes normalized multi-feature keys, container-less feature,
  // root issues/, and Unicode scope in natural order; auth/02 is blocked by auth/01.
  assert.deepEqual(
    list.groups.ready.map((task: any) => task.key),
    ['auth/01', 'auth/10', 'auth/100', 'billing/01', 'issues/01', '登录/01'],
  )
  assert.equal(list.groups.ready.find((task: any) => task.key === 'billing/01').parentKey, null)
  assert.equal(list.groups.ready.find((task: any) => task.key === 'issues/01').parentKey, null)
  assert.deepEqual(
    list.groups.blocked.map((task: any) => ({
      key: task.key,
      parentKey: task.parentKey,
      blockerKeys: task.blockerKeys,
      blockedByKeys: task.blockedByKeys,
    })),
    [{ key: 'auth/02', parentKey: 'auth/spec', blockerKeys: ['auth/01'], blockedByKeys: ['auth/01', 'done/01'] }],
  )

  // deck_map returns open containers first with goals, walls, and blockingKeys.
  const mapAnswer = (await deck.callTool('deck_map', { session: 'session-a' })).structuredContent
  assert.equal(mapAnswer.ok, true)
  const emptyView = mapAnswer.maps.find((view: any) => view.key === 'empty/spec')
  assert.equal(emptyView.goal, 'Draft spec goal.')
  assert.deepEqual(emptyView.wall, [])
  const authView = mapAnswer.maps.find((view: any) => view.key === 'auth/spec')
  assert.equal(authView.goal, 'Ship auth cleanly.')
  assert.deepEqual(
    authView.wall.map((card: any) => ({ key: card.key, group: card.group, blockingKeys: card.blockingKeys })),
    [
      { key: 'auth/01', group: 'ready', blockingKeys: ['auth/02'] },
      { key: 'auth/10', group: 'ready', blockingKeys: [] },
      { key: 'auth/100', group: 'ready', blockingKeys: [] },
      { key: 'auth/02', group: 'blocked', blockingKeys: [] },
    ],
  )

  // deck_ask renders scoped display keys in Task Snapshot cleanly without #null.
  const asked = (await deck.callTool('deck_ask')).structuredContent
  assert.equal(asked.ok, true)
  assert.match(asked.args, /- auth\/spec Auth Spec \(spec, 0 of 4 Child Tasks closed\)/)
  assert.match(asked.args, /- auth\/01 Login \(in auth\/spec\)/)
  assert.match(asked.args, /- auth\/02 Session \(in auth\/spec\), blocked by auth\/01/)
  assert.doesNotMatch(asked.args, /#null/)

  // Occupy auth/01 and save a report, then rename slug and edit title:
  // Task Key, Occupancy, hasEvidence, and reports survive unchanged!
  await deck.callTool('deck_heartbeat', { session: 'session-a' })
  assert.equal((await deck.callTool('deck_occupy', { session: 'session-a', task: 'auth/01' })).structuredContent.occupied, true)
  assert.deepEqual(
    (
      await deck.callTool('deck_report', {
        session: 'session-a',
        task: 'auth/01',
        result: 'Form implemented',
        evidence: [{ text: 'renders', source: 'npm test' }],
      })
    ).structuredContent,
    { ok: true },
  )

  await rename(join(dir, '.scratch/auth/issues/1-login.md'), join(dir, '.scratch/auth/issues/01-oauth-login.md'))
  await writeDoc(
    dir,
    '.scratch/auth/issues/01-oauth-login.md',
    '# OAuth Login\n\nStatus: open\nAssignee: @alice\n\nUpdated body.\n\n## Acceptance criteria\n\n- [x] Form renders\n- [ ] Errors show\n',
  )

  const afterRename = (await deck.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    afterRename.groups.inProgress.map((task: any) => ({
      key: task.key,
      title: task.title,
      location: task.location,
      occupant: task.occupant,
      hasEvidence: task.hasEvidence,
    })),
    [
      {
        key: 'auth/01',
        title: 'OAuth Login',
        location: { kind: 'workspace-path', path: '.scratch/auth/issues/01-oauth-login.md' },
        occupant: 'session-a',
        hasEvidence: true,
      },
    ],
  )

  // deck_task returns local detail with workspace-path, null url/number, reports,
  // and omits empty diagnostics.
  const detail = (await deck.callTool('deck_task', { task: 'auth/01' })).structuredContent
  assert.equal(detail.ok, true)
  assert.equal(detail.task.key, 'auth/01')
  assert.equal(detail.task.display, 'auth/01')
  assert.equal(detail.task.number, null)
  assert.equal(detail.task.url, null)
  assert.deepEqual(detail.task.location, { kind: 'workspace-path', path: '.scratch/auth/issues/01-oauth-login.md' })
  assert.equal(detail.task.title, 'OAuth Login')
  assert.equal(detail.task.description, 'Updated body.')
  assert.deepEqual(detail.task.assignees, ['alice'])
  assert.deepEqual(detail.task.acceptance, [
    { text: 'Form renders', isChecked: true },
    { text: 'Errors show', isChecked: false },
  ])
  assert.equal('diagnostics' in detail.task, false)
  assert.equal(detail.reports.length, 1)
  assert.equal(detail.reports[0].result, 'Form implemented')

  // Verify SQLite kept integer tables untouched and routed local keys to additive text tables.
  const db = new DatabaseSync(stateFile, { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(
    db
      .prepare('SELECT source, task, typeof(task) AS kind FROM occupancies')
      .all()
      .map(row => ({ ...row })),
    [{ source: 'acme/shop', task: 3, kind: 'integer' }],
  )
  assert.deepEqual(
    db
      .prepare('SELECT task, typeof(task) AS kind, session FROM task_occupancies')
      .all()
      .map(row => ({ ...row })),
    [{ task: 'auth/01', kind: 'text', session: 'session-a' }],
  )
  assert.deepEqual(
    db
      .prepare('SELECT task, typeof(task) AS kind, result FROM task_reports')
      .all()
      .map(row => ({ ...row })),
    [{ task: 'auth/01', kind: 'text', result: 'Form implemented' }],
  )

  // Non-canonical Task Key inputs are rejected at the tool boundary.
  for (const invalid of [
    0,
    -1,
    1.5,
    '',
    '0',
    '01',
    '#12',
    ' 12',
    '12 ',
    'auth/1',
    'auth/001',
    'auth/010',
    'auth/01-login.md',
    '.scratch/auth/issues/01-login.md',
    '../01',
    './01',
    '#auth/01',
    'auth/',
    '/01',
  ]) {
    const res = await deck.callTool('deck_task', { task: invalid })
    assert.equal(res.isError, true, `deck_task should reject ${JSON.stringify(invalid)}`)
  }
})

test('dual spec.md + map.md attribution follows explicit Parent -> wayfinder Type -> ordinary impl ticket and suppresses Pending Closeout on ambiguity', async t => {
  const dir = await localWorkspace('.scratch')
  await writeDoc(dir, '.scratch/hybrid/spec.md', '# Hybrid Spec\n\nBuild the feature.\n')
  await writeDoc(dir, '.scratch/hybrid/map.md', '# Hybrid Map\n\nExplore options first.\n')

  // Explicit Parent overrides everything (even without Type -> Map, or with Type -> Spec).
  await writeDoc(dir, '.scratch/hybrid/issues/01-explicit-map.md', '# Explicit Map\n\nParent: map.md\nStatus: open\n')
  await writeDoc(
    dir,
    '.scratch/hybrid/issues/02-explicit-spec.md',
    '# Explicit Spec\n\nParent: ../spec.md\nType: task\nStatus: done\n',
  )
  // Wayfinder Type without Parent -> Map.
  await writeDoc(dir, '.scratch/hybrid/issues/03-wayfinder.md', '# Research DB\n\nType: research\nStatus: open\n')
  // Ordinary implementation ticket without Parent or Type -> Spec (closed).
  await writeDoc(
    dir,
    '.scratch/hybrid/issues/04-impl.md',
    '# Build API\n\nStatus: done\n\n## Acceptance criteria\n\n- [x] Endpoint passes tests\n',
  )
  // Ambiguous tickets: (05) bare without Type/Parent/impl markers, (06) wayfinder Answer/claimed without Type,
  // (07) multi-target Parent.
  await writeDoc(dir, '.scratch/hybrid/issues/05-bare.md', '# Unclear Note\n\nStatus: open\n\nJust some text.\n')
  await writeDoc(
    dir,
    '.scratch/hybrid/issues/06-claimed-notype.md',
    '# Claimed Without Type\n\nStatus: claimed\n\n## Answer\n\nStill unclear.\n',
  )
  await writeDoc(dir, '.scratch/hybrid/issues/07-multi-parent.md', '# Multi Parent\n\nParent: spec.md, map.md\nStatus: open\n')

  const deck = startDeck(dir)
  t.after(deck.stop)

  const list = (await deck.callTool('deck_tasks')).structuredContent
  const containers = new Map<string, any>(list.containers.map((each: any) => [each.key, each]))
  const spec = containers.get('hybrid/spec')
  const map = containers.get('hybrid/map')

  assert.equal(spec.kind, 'spec')
  assert.equal(map.kind, 'map')
  assert.deepEqual(spec.childKeys, ['hybrid/02', 'hybrid/04'])
  assert.deepEqual(map.childKeys, ['hybrid/01', 'hybrid/03'])
  // All attributed Spec children (2/2) are closed, yet ambiguous tasks in the
  // same scope MUST suppress Pending Closeout.
  assert.deepEqual(spec.progress, { closed: 2, inProgress: 0, total: 2 })
  assert.equal(spec.isPendingCloseout, false)
  assert.equal(spec.closeoutPrompt, null)

  const allTasks = [...Object.values(list.groups).flat()] as any[]
  for (const key of ['hybrid/05', 'hybrid/06', 'hybrid/07']) {
    const task = allTasks.find(each => each.key === key)
    assert.equal(task.parentKey, null, key)
    assert.equal(
      task.diagnostics.some((diag: any) => diag.code === 'ambiguous-parent'),
      true,
      key,
    )
  }
  assert.equal(
    spec.diagnostics.some((diag: any) => diag.code === 'ambiguous-parent'),
    true,
  )

  // Resolving the ambiguous files immediately lets hybrid/spec enter Pending Closeout.
  await unlink(join(dir, '.scratch/hybrid/issues/05-bare.md'))
  await unlink(join(dir, '.scratch/hybrid/issues/06-claimed-notype.md'))
  await unlink(join(dir, '.scratch/hybrid/issues/07-multi-parent.md'))

  const afterFix = (await deck.callTool('deck_tasks', { refresh: true })).structuredContent
  const fixedSpec = afterFix.containers.find((each: any) => each.key === 'hybrid/spec')
  assert.equal(fixedSpec.isPendingCloseout, true)
  assert.match(fixedSpec.closeoutPrompt, /Spec hybrid\/spec 做收尾核对.*（2\/2）/)
})

test('same-scope duplicate-number collisions emit paths diagnostics, disable execution and detail/occupy, block dependents, and suppress Pending Closeout', async t => {
  const dir = await localWorkspace('.scratch')
  await writeDoc(dir, '.scratch/dup/spec.md', '# Dup Spec\n\nHandle duplicates safely.\n')
  await writeDoc(dir, '.scratch/dup/issues/1-alpha.md', '# Alpha\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/dup/issues/01-beta.md', '# Beta\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/dup/issues/02-done.md', '# Done\n\nStatus: done\n')
  await writeDoc(dir, '.scratch/dup/issues/03-after.md', '# After\n\nStatus: open\nBlocked by: 01\n')

  const deck = startDeck(dir)
  t.after(deck.stop)

  const list = (await deck.callTool('deck_tasks')).structuredContent
  const collision = list.diagnostics.find((diag: any) => diag.code === 'duplicate-task-number' && diag.task === 'dup/01')
  assert.ok(collision)
  assert.deepEqual(collision.paths, ['.scratch/dup/issues/01-beta.md', '.scratch/dup/issues/1-alpha.md'])

  // Colliding key is never executable or listed in ready/inProgress.
  const allTaskKeys = Object.values(list.groups)
    .flat()
    .map((task: any) => task.key)
  assert.equal(allTaskKeys.includes('dup/01'), false)

  // Pending Closeout on dup/spec is suppressed even though dup/02 (1/1) is closed.
  const dupSpec = list.containers.find((each: any) => each.key === 'dup/spec')
  assert.equal(dupSpec.isPendingCloseout, false)
  assert.equal(dupSpec.closeoutPrompt, null)
  assert.equal(
    dupSpec.diagnostics.some((diag: any) => diag.code === 'duplicate-task-number'),
    true,
  )

  // Task blocked by the colliding key stays blocked with a diagnostic.
  const dependent = list.groups.blocked.find((task: any) => task.key === 'dup/03')
  assert.ok(dependent)
  assert.equal(dependent.isExecutable, false)
  assert.equal(
    dependent.diagnostics.some((diag: any) => diag.code === 'colliding-blocker'),
    true,
  )

  // Single-task read and occupancy are refused with the collision message.
  const readCollided = (await deck.callTool('deck_task', { task: 'dup/01' })).structuredContent
  assert.equal(readCollided.ok, false)
  assert.match(readCollided.failure.message, /01-beta\.md/)
  assert.match(readCollided.failure.message, /1-alpha\.md/)

  const occupyCollided = (await deck.callTool('deck_occupy', { session: 'session-a', task: 'dup/01' })).structuredContent
  assert.equal(occupyCollided.ok, false)
  assert.match(occupyCollided.failure.message, /01-beta\.md/)
})

test('sectioned parsing isolates fences, blockquotes, ## Answer and ## Comments; honors closed words, custom triage labels, Type, and claimed without writeback', async t => {
  const dir = await localWorkspace('.scratch')
  await writeDoc(
    dir,
    'docs/agents/triage-labels.md',
    [
      '# Triage Labels',
      '',
      '| Label in mattpocock/skills | Label in our tracker | Meaning |',
      '| --- | --- | --- |',
      '| `needs-triage` | `triage/pending` | Needs review |',
      '| `needs-info` | `waiting/context` | Needs reporter info |',
      '| `ready-for-agent` | `afk-ready` | Ready |',
      '| `ready-for-human` | `human-only` | Human |',
      '| `wontfix` | `declined` | Won\'t fix |',
      '',
    ].join('\n'),
  )

  const claimedContent = [
    '# Decide storage',
    '',
    'Type: research',
    'Status: claimed (alice)',
    'Blocked by: None (can start immediately)',
    '',
    'Compare storage engines.',
    '',
    '```markdown',
    'Status: done',
    'Type: prototype',
    'Blocked by: 99',
    '- [x] Checked inside backtick fence',
    '## Answer',
    '## Comments',
    '```',
    '',
    '~~~text',
    'Status: closed',
    '- [ ] Unchecked inside tilde fence',
    '~~~',
    '',
    '> Status: resolved',
    '> **Status:** wontfix',
    '> Blocked by: 88',
    '> - [x] Checked inside blockquote',
    '> ## Comments',
    '',
    '## Acceptance criteria',
    '',
    '- [x] Benchmarked SQLite',
    '- [x] Benchmarked JSON',
    '',
    '## Answer',
    '',
    'SQLite wins.',
    'Status: resolved',
    '- [ ] Checklist in Answer must be ignored',
    '',
    '### Answer details',
    '',
    'Status: done',
    '- [x] Checklist in Answer subheading must be ignored',
    '',
    '## Comments',
    '',
    'Status: closed',
    'Labels: triage/pending',
    'Blocked by: 77',
    'Closed: 2026-12-01T12:00:00Z',
    '- [ ] Checklist in Comments must be ignored',
    '',
    '### Reviewer note',
    '',
    'Status: wontfix',
    '',
  ].join('\n')
  const claimedFile = await writeDoc(dir, '.scratch/storage/issues/01-decide.md', claimedContent)

  // All 4 closed words across plain, bold, and frontmatter with optional parenthetical notes.
  await writeDoc(dir, '.scratch/storage/issues/02-done.md', '# Done\n\nStatus: DONE (merged)\n')
  await writeDoc(dir, '.scratch/storage/issues/03-closed.md', '# Closed\n\n**Status:** closed (verified)\n')
  await writeDoc(dir, '.scratch/storage/issues/04-resolved.md', '---\nstatus: Resolved (chose A)\n---\n\n# Resolved\n')
  await writeDoc(dir, '.scratch/storage/issues/05-wontfix.md', '# Wontfix\n\nStatus: wontfix（重复）\n')
  // Status: done inside body prose (not top metadata), after empty-value intro
  // lines (`For example:`), or after paragraph lines (`Note: ...`, `**Context:** ...`)
  // separated by blank lines must NOT close open tasks; inline triple-backtick
  // spans must NOT open an unclosed code fence; `Part of ...` prose must NOT be
  // misparsed as an explicit Parent declaration; frontmatter `triage:` and
  // `Type: -` behave consistently.
  await writeDoc(dir, '.scratch/storage/spec.md', '# Storage Spec\n\nPart of the storage overhaul simplifies caching.\n')
  await writeDoc(dir, '.scratch/storage/issues/06-prose.md', '# Prose\n\n## Description\n\nStatus: done\n')
  await writeDoc(dir, '.scratch/storage/issues/07-triage.md', '# Needs review\n\nLabels: triage/pending\n')
  await writeDoc(dir, '.scratch/storage/issues/08-info.md', '---\ntriage: waiting/context\ntype: -\n---\n\n# Needs context\n')
  await writeDoc(dir, '.scratch/storage/issues/09-remapped.md', '# Old default label\n\nLabels: needs-triage\n')
  await writeDoc(
    dir,
    '.scratch/storage/issues/10-part-of-prose.md',
    '# Part Of Prose\n\nStatus: open\n\nPart of the auth redesign replaces cookies.\n',
  )
  await writeDoc(
    dir,
    '.scratch/storage/issues/11-inline-code-span.md',
    [
      '# Inline Backticks',
      '',
      '```status``` must not close this task.',
      '',
      '## Blocked by',
      '',
      '06',
      '',
      '## Acceptance criteria',
      '',
      '- [ ] Inline span did not swallow sections',
      '',
      '## Comments',
      '',
      'Status: done',
      'Secret comment must stay isolated.',
      '',
    ].join('\n'),
  )
  await writeDoc(
    dir,
    '.scratch/storage/issues/12-for-example.md',
    '# Document status\n\nFor example:\n\nStatus: done\n',
  )
  await writeDoc(
    dir,
    '.scratch/storage/issues/13-note-blank.md',
    '# Fix parser\n\nNote: user pasted this line.\n\nStatus: closed\n',
  )
  await writeDoc(
    dir,
    '.scratch/storage/issues/14-context-blank.md',
    '# Context intro\n\n**Context:** Background summary.\n\nStatus: done\n',
  )

  const deck = startDeck(dir)
  t.after(deck.stop)

  const mapAnswer = (await deck.callTool('deck_map', { session: 'session-a' })).structuredContent
  const list = mapAnswer
  assert.deepEqual(
    list.groups.done.map((task: any) => task.key),
    ['storage/02', 'storage/03', 'storage/04', 'storage/05'],
  )
  assert.deepEqual(
    list.groups.blocked.map((task: any) => task.key),
    ['storage/07', 'storage/08', 'storage/11'],
  )
  assert.deepEqual(
    list.groups.ready.map((task: any) => task.key),
    ['storage/01', 'storage/06', 'storage/09', 'storage/10', 'storage/12', 'storage/13', 'storage/14'],
  )

  // storage/08 read frontmatter `triage:` and ignored `type: -` (no `wayfinder:-` label).
  assert.deepEqual(
    list.groups.blocked.find((task: any) => task.key === 'storage/08').labels,
    ['waiting/context'],
  )

  // storage/10 kept its `Part of ...` opening sentence in description and stayed
  // attributed to storage/spec with zero diagnostics; storage/spec kept its goal.
  const partOfTask = list.groups.ready.find((task: any) => task.key === 'storage/10')
  assert.equal(partOfTask.parentKey, 'storage/spec')
  assert.equal('diagnostics' in partOfTask, false)
  const partOfDetail = (await deck.callTool('deck_task', { task: 'storage/10' })).structuredContent
  assert.equal(partOfDetail.task.description, 'Part of the auth redesign replaces cookies.')
  assert.equal(
    mapAnswer.maps.find((view: any) => view.key === 'storage/spec').goal,
    'Part of the storage overhaul simplifies caching.',
  )

  // storage/11 parsed inline triple-backticks as text, NOT an unclosed fence:
  // `## Blocked by`, `## Acceptance criteria`, and `## Comments` all worked.
  const inlineCodeTask = list.groups.blocked.find((task: any) => task.key === 'storage/11')
  assert.deepEqual(inlineCodeTask.blockerKeys, ['storage/06'])
  const inlineCodeDetail = (await deck.callTool('deck_task', { task: 'storage/11' })).structuredContent
  assert.deepEqual(inlineCodeDetail.task.acceptance, [{ text: 'Inline span did not swallow sections', isChecked: false }])
  assert.doesNotMatch(inlineCodeDetail.task.description, /Secret comment/)
  assert.match(inlineCodeDetail.task.description, /```status``` must not close this task\./)

  // storage/12, storage/13, storage/14 stayed open and kept their description intact.
  const noteDetail = (await deck.callTool('deck_task', { task: 'storage/13' })).structuredContent
  assert.equal(noteDetail.task.isOpen, true)
  assert.equal(noteDetail.task.description, 'Note: user pasted this line.\n\nStatus: closed')

  // storage/01 stayed open despite checked boxes + ## Answer + fake statuses in fences/quotes/Answer/Comments,
  // projected wayfinder:research and claimed without fabricating Occupancy or modifying the file.
  const claimedTask = list.groups.ready.find((task: any) => task.key === 'storage/01')
  assert.deepEqual(claimedTask.labels, ['wayfinder:research', 'claimed'])
  assert.equal(claimedTask.occupant, null)
  assert.equal('diagnostics' in claimedTask, false)
  assert.equal(await readFile(claimedFile, 'utf8'), claimedContent)

  // Detail isolates description and acceptance cleanly from metadata, Answer, Comments, fences, and quotes.
  const detail = (await deck.callTool('deck_task', { task: 'storage/01' })).structuredContent
  assert.equal(detail.ok, true)
  assert.deepEqual(detail.task.acceptance, [
    { text: 'Benchmarked SQLite', isChecked: true },
    { text: 'Benchmarked JSON', isChecked: true },
  ])
  assert.doesNotMatch(detail.task.description, /SQLite wins/)
  assert.doesNotMatch(detail.task.description, /Reviewer note/)
  assert.doesNotMatch(detail.task.description, /^Type: research/m)
  assert.match(detail.task.description, /Compare storage engines\./)
})

test('Blocked by resolves same-scope, cross-scope, normalized paths, and unique titles, unlocks only on close, and keeps invalid blockers blocked with diagnostics', async t => {
  const dir = await localWorkspace('.scratch')
  await writeDoc(dir, '.scratch/auth/issues/01-setup.md', '# Setup DB\n\nStatus: open\n\n## Acceptance criteria\n\n- [x] All checked\n\n## Answer\n\nReady to close\n')
  await writeDoc(dir, '.scratch/auth/issues/02-dup-a.md', '# Shared Title\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/auth/issues/03-dup-b.md', '# Shared Title\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/billing/issues/01-plan.md', '# Billing Schema\n\nStatus: open\n')
  await writeDoc(dir, '.scratch/issues/01-root.md', '# Root Prereq\n\nStatus: open\n')

  // Valid Blocked by variants:
  // 04: None (can start immediately) -> ready
  await writeDoc(dir, '.scratch/auth/issues/04-none.md', '# Independent\n\nBlocked by: None (can start immediately)\n')
  // 05: same-scope number with title note + same-scope filename + Markdown link with trailing note + unique title fallback
  await writeDoc(
    dir,
    '.scratch/auth/issues/05-same.md',
    '# Same scope refs\n\nBlocked by: 01 (Setup DB), 01-setup.md, [01-setup](./01-setup.md) (Setup DB), Setup DB\n',
  )
  // 06: cross-scope Task Key (with unnormalized number) + normalized relative paths
  await writeDoc(
    dir,
    '.scratch/auth/issues/06-cross.md',
    '# Cross scope refs\n\n## Blocked by\n\n- billing/1\n- ../../issues/01-root.md\n- .scratch/auth/issues/./01-setup.md\n',
  )
  // Invalid Blocked by variants:
  // 07: missing blocker (and cross-scope title does not match same-scope unique-title fallback)
  await writeDoc(dir, '.scratch/auth/issues/07-missing.md', '# Missing ref\n\nBlocked by: 99, Billing Schema\n')
  // 08: ambiguous title within same scope
  await writeDoc(dir, '.scratch/auth/issues/08-ambig.md', '# Ambiguous ref\n\nBlocked by: Shared Title\n')
  // 09: self-reference
  await writeDoc(dir, '.scratch/auth/issues/09-self.md', '# Self ref\n\nBlocked by: 09\n')
  // 10: unseparated multi-blocker expression (`01 (Setup DB) and 02 (Build API)`)
  // must NOT silently match 01 and drop 02 — must stay blocked with a diagnostic.
  await writeDoc(
    dir,
    '.scratch/auth/issues/10-joined.md',
    '# Unseparated refs\n\nBlocked by: 01 (Setup DB) and 02 (Shared Title)\n',
  )

  const deck = startDeck(dir)
  t.after(deck.stop)

  const initial = (await deck.callTool('deck_tasks')).structuredContent
  const byKey = new Map<string, any>(
    Object.values(initial.groups)
      .flat()
      .map((task: any) => [task.key, task]),
  )

  assert.equal(initial.groups.ready.some((task: any) => task.key === 'auth/04'), true)
  assert.deepEqual(byKey.get('auth/04').blockedByKeys, [])

  // auth/05 stays blocked even though auth/01 has all boxes checked + ## Answer.
  assert.equal(initial.groups.blocked.some((task: any) => task.key === 'auth/05'), true)
  assert.deepEqual(byKey.get('auth/05').blockerKeys, ['auth/01'])
  assert.equal('diagnostics' in byKey.get('auth/05'), false)

  // auth/06 resolved billing/01, issues/01, and auth/01.
  assert.deepEqual(byKey.get('auth/06').blockerKeys, ['auth/01', 'billing/01', 'issues/01'])
  assert.equal('diagnostics' in byKey.get('auth/06'), false)

  // Invalid blockers stay in blocked with isExecutable: false and specific diagnostics.
  for (const [key, expectedCode] of [
    ['auth/07', 'missing-blocker'],
    ['auth/08', 'ambiguous-blocker'],
    ['auth/09', 'self-blocker'],
    ['auth/10', 'missing-blocker'],
  ] as const) {
    const task = initial.groups.blocked.find((each: any) => each.key === key)
    assert.ok(task, `${key} should stay in blocked`)
    assert.equal(task.isExecutable, false, key)
    assert.equal(
      task.diagnostics.some((diag: any) => diag.code === expectedCode),
      true,
      `${key} should carry ${expectedCode}`,
    )
  }

  // Closing auth/01 unlocks auth/05, removes auth/01 from auth/06.blockerKeys,
  // and MUST NOT unlock auth/10 (which had malformed `01 (...) and 02 (...)`).
  await writeDoc(dir, '.scratch/auth/issues/01-setup.md', '# Setup DB\n\nStatus: resolved (migrated)\n')
  const unlocked = (await deck.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.equal(unlocked.groups.ready.some((task: any) => task.key === 'auth/05'), true)
  const unlocked05 = unlocked.groups.ready.find((task: any) => task.key === 'auth/05')
  assert.deepEqual(unlocked05.blockerKeys, [])
  assert.deepEqual(unlocked05.blockedByKeys, ['auth/01'])
  const stillBlocked06 = unlocked.groups.blocked.find((task: any) => task.key === 'auth/06')
  assert.deepEqual(stillBlocked06.blockerKeys, ['billing/01', 'issues/01'])
  assert.equal(unlocked.groups.blocked.some((task: any) => task.key === 'auth/10'), true)
})

test('updatedAt falls back to mtime while closedAt requires explicit valid timestamp and drives done and Map Wall ordering', async t => {
  const dir = await localWorkspace('.scratch')
  await writeDoc(dir, '.scratch/a/spec.md', '# Spec A\n\nOrder done cards.\n')

  // a/01: closed WITHOUT explicit closedAt, latest mtime -> closedAt MUST be null (never mtime!)
  const f01 = await writeDoc(dir, '.scratch/a/issues/01-no-closed-at.md', '# No ClosedAt\n\nStatus: done\n')
  // a/02: closed with invalid calendar date -> closedAt MUST be null; invalid updatedAt falls back to mtime
  const f02 = await writeDoc(
    dir,
    '.scratch/a/issues/02-invalid-dates.md',
    '# Invalid Dates\n\nStatus: done\nUpdated: not-a-date\nClosed: 2026-02-30\n',
  )
  // a/10: closed earlier (04:00Z via +08:00 offset)
  const f10 = await writeDoc(
    dir,
    '.scratch/a/issues/10-tz-earlier.md',
    '# TZ Earlier\n\nStatus: done\nUpdated: 2026-12-01T15:00:00+08:00\nClosed: 2026-12-01T12:00:00+08:00\n',
  )
  // a/03: closed later (10:00Z, microsecond RFC-3339 precision), even though file mtime is older
  const f03 = await writeDoc(
    dir,
    '.scratch/a/issues/03-later.md',
    '# Later\n\nStatus: closed\nClosed: 2026-12-01T10:00:00.000000Z\n',
  )
  // a/04: open with stale Closed header -> closedAt MUST be null
  await writeDoc(dir, '.scratch/a/issues/04-reopened.md', '# Reopened\n\nStatus: open\nClosed: 2026-12-02T00:00:00Z\n')
  // b/01: closed without closedAt -> sorts after a/01 and a/02 by scope + natural key
  const fb01 = await writeDoc(dir, '.scratch/b/issues/01-other.md', '# Other Done\n\nStatus: done\n')

  const newestMtime = new Date('2026-12-05T00:00:00.000Z')
  const midMtime = new Date('2026-12-03T00:00:00.000Z')
  const oldestMtime = new Date('2026-11-01T00:00:00.000Z')
  await utimes(f01, newestMtime, newestMtime)
  await utimes(f02, midMtime, midMtime)
  await utimes(f10, oldestMtime, oldestMtime)
  await utimes(f03, oldestMtime, oldestMtime)
  await utimes(fb01, newestMtime, newestMtime)

  const deck = startDeck(dir)
  t.after(deck.stop)

  const mapAnswer = (await deck.callTool('deck_map', { session: 'session-a' })).structuredContent
  assert.equal(mapAnswer.ok, true)

  // groups.done: dated closedAt descending (10:00Z before 04:00Z), then null closedAt by scope + natural key.
  assert.deepEqual(
    mapAnswer.groups.done.map((task: any) => ({ key: task.key, closedAt: task.closedAt })),
    [
      { key: 'a/03', closedAt: '2026-12-01T10:00:00.000Z' },
      { key: 'a/10', closedAt: '2026-12-01T04:00:00.000Z' },
      { key: 'a/01', closedAt: null },
      { key: 'a/02', closedAt: null },
      { key: 'b/01', closedAt: null },
    ],
  )

  // Map Wall done cards match the same closedAt descending + natural key order,
  // and updatedAt prefers explicit valid timestamp else falls back to mtime.
  const wallA = mapAnswer.maps.find((view: any) => view.key === 'a/spec').wall
  const doneWall = wallA.filter((card: any) => card.group === 'done')
  assert.deepEqual(
    doneWall.map((card: any) => ({ key: card.key, closedAt: card.closedAt, updatedAt: card.updatedAt })),
    [
      { key: 'a/03', closedAt: '2026-12-01T10:00:00.000Z', updatedAt: oldestMtime.toISOString() },
      { key: 'a/10', closedAt: '2026-12-01T04:00:00.000Z', updatedAt: '2026-12-01T07:00:00.000Z' },
      { key: 'a/01', closedAt: null, updatedAt: newestMtime.toISOString() },
      { key: 'a/02', closedAt: null, updatedAt: midMtime.toISOString() },
    ],
  )
  assert.equal(mapAnswer.groups.ready.find((task: any) => task.key === 'a/04').closedAt, null)
})

test('missing root returns empty list without settling or allowing writes; broken symlink, non-directory, and unreadable root return distinguishable errors', async t => {
  // 1. Missing root (ENOENT): empty list, no identity, no state file created, occupy/report rejected.
  const missingWs = await localWorkspace('.scratch')
  const user = await tempDir('deck-missing-home-')
  const deck = startDeck(missingWs, { HOME: user })
  t.after(deck.stop)

  const tasks = (await deck.callTool('deck_tasks')).structuredContent
  assert.equal(tasks.ok, true)
  assert.deepEqual(tasks.containers, [])
  assert.deepEqual(tasks.groups, { ready: [], inProgress: [], blocked: [], done: [] })

  const inspected = (await deck.callTool('deck_inspect')).structuredContent
  assert.equal(inspected.ok, true)
  assert.deepEqual(inspected.occupancies, [])

  const cliOk = await exec(process.execPath, [CLI], { cwd: missingWs, env: { ...process.env, HOME: user } })
  assert.equal(JSON.parse(cliOk.stdout).ok, true)

  const occupied = (await deck.callTool('deck_occupy', { session: 's1', task: 'auth/01' })).structuredContent
  assert.equal(occupied.ok, false)
  const reported = (await deck.callTool('deck_report', { session: 's1', task: 'auth/01', result: 'x', evidence: [] }))
    .structuredContent
  assert.equal(reported.ok, false)
  assert.deepEqual(await readdir(user), [])

  // Once the root is created, binding changes immediately (no stale empty cache).
  await writeDoc(missingWs, '.scratch/auth/issues/01-first.md', '# First\n\nStatus: open\n')
  const afterCreate = (await deck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    afterCreate.groups.ready.map((task: any) => task.key),
    ['auth/01'],
  )

  // 2. Broken symlink & symlink loop -> 'broken-symlink'
  const brokenWs = await localWorkspace('.scratch')
  await symlink(join(brokenWs, 'does-not-exist'), join(brokenWs, '.scratch'))
  const brokenDeck = startDeck(brokenWs)
  t.after(brokenDeck.stop)
  const brokenTasks = (await brokenDeck.callTool('deck_tasks')).structuredContent
  assert.equal(brokenTasks.ok, false)
  assert.equal(brokenTasks.failure.kind, 'broken-symlink')
  const brokenInspect = (await brokenDeck.callTool('deck_inspect')).structuredContent
  assert.equal(brokenInspect.ok, false)
  assert.equal(brokenInspect.failure.kind, 'broken-symlink')
  await assert.rejects(exec(process.execPath, [CLI], { cwd: brokenWs, env: { ...process.env, HOME: user } }), (err: any) => {
    assert.equal(err.code, 1)
    assert.equal(JSON.parse(err.stdout).failure.kind, 'broken-symlink')
    return true
  })

  const loopWs = await localWorkspace('.scratch')
  await symlink(join(loopWs, 'loop-b'), join(loopWs, '.scratch'))
  await symlink(join(loopWs, '.scratch'), join(loopWs, 'loop-b'))
  const loopDeck = startDeck(loopWs)
  t.after(loopDeck.stop)
  assert.equal((await loopDeck.callTool('deck_tasks')).structuredContent.failure.kind, 'broken-symlink')

  // 3. Non-directory (regular file, and symlink pointing to a regular file) -> 'not-directory'
  const fileWs = await localWorkspace('.scratch')
  await writeFile(join(fileWs, '.scratch'), 'not a directory', 'utf8')
  const fileDeck = startDeck(fileWs)
  t.after(fileDeck.stop)
  const fileTasks = (await fileDeck.callTool('deck_tasks')).structuredContent
  assert.equal(fileTasks.ok, false)
  assert.equal(fileTasks.failure.kind, 'not-directory')
  const fileInspect = (await fileDeck.callTool('deck_inspect')).structuredContent
  assert.equal(fileInspect.ok, false)
  assert.equal(fileInspect.failure.kind, 'not-directory')
  await assert.rejects(exec(process.execPath, [CLI], { cwd: fileWs, env: { ...process.env, HOME: user } }), (err: any) => {
    assert.equal(err.code, 1)
    assert.equal(JSON.parse(err.stdout).failure.kind, 'not-directory')
    return true
  })

  const linkToFileWs = await localWorkspace('.scratch')
  const targetFile = join(linkToFileWs, 'plain.txt')
  await writeFile(targetFile, 'hello', 'utf8')
  await symlink(targetFile, join(linkToFileWs, '.scratch'))
  const linkToFileDeck = startDeck(linkToFileWs)
  t.after(linkToFileDeck.stop)
  assert.equal((await linkToFileDeck.callTool('deck_tasks')).structuredContent.failure.kind, 'not-directory')

  // 4. Unreadable directory (EACCES) -> 'unreadable' (skipped when running as root).
  if (process.getuid?.() !== 0) {
    const permWs = await localWorkspace('.scratch')
    const lockedDir = join(permWs, '.scratch')
    await mkdir(lockedDir)
    await chmod(lockedDir, 0o000)
    t.after(() => chmod(lockedDir, 0o755).catch(() => undefined))
    const permDeck = startDeck(permWs)
    t.after(permDeck.stop)
    const permTasks = (await permDeck.callTool('deck_tasks')).structuredContent
    assert.equal(permTasks.ok, false)
    assert.equal(permTasks.failure.kind, 'unreadable')
    const permInspect = (await permDeck.callTool('deck_inspect')).structuredContent
    assert.equal(permInspect.ok, false)
    assert.equal(permInspect.failure.kind, 'unreadable')
    await assert.rejects(exec(process.execPath, [CLI], { cwd: permWs, env: { ...process.env, HOME: user } }), (err: any) => {
      assert.equal(err.code, 1)
      assert.equal(JSON.parse(err.stdout).failure.kind, 'unreadable')
      return true
    })
  }
})

test('local settlement releases only explicitly closed tasks, preserves occupancies of temporarily absent files, and isolates cache/reports across symlink repoints and source switches', async t => {
  const dirA = await tempDir('deck-dir-a-')
  const dirB = await tempDir('deck-dir-b-')
  await writeDoc(dirA, 'auth/issues/01-close-me.md', '# Close Me\n\nStatus: open\n')
  await writeDoc(dirA, 'auth/issues/02-absent.md', '# Temporarily Absent\n\nStatus: open\n')
  await writeDoc(dirB, 'billing/issues/01-other.md', '# Other Target\n\nStatus: open\n')

  const ws = await localWorkspace('.scratch')
  await symlink(dirA, join(ws, '.scratch'))
  const user = await tempDir('deck-settle-home-')
  const deck = startDeck(ws, { HOME: user })
  t.after(deck.stop)

  await deck.callTool('deck_heartbeat', { session: 'session-a' })
  assert.equal((await deck.callTool('deck_occupy', { session: 'session-a', task: 'auth/01' })).structuredContent.occupied, true)
  assert.equal((await deck.callTool('deck_occupy', { session: 'session-a', task: 'auth/02' })).structuredContent.occupied, true)

  // Close auth/01 explicitly AND temporarily remove auth/02 from disk.
  await writeDoc(dirA, 'auth/issues/01-close-me.md', '# Close Me\n\nStatus: done\n')
  await unlink(join(dirA, 'auth/issues/02-absent.md'))

  const settled = (await deck.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    settled.groups.done.map((task: any) => task.key),
    ['auth/01'],
  )
  // auth/01 was released; auth/02 remains occupied in local state and visible to inspect!
  const inspectedWhileAbsent = (await deck.callTool('deck_inspect')).structuredContent
  assert.deepEqual(
    inspectedWhileAbsent.occupancies.map((each: any) => ({ task: each.task, session: each.session })),
    [{ task: 'auth/02', session: 'session-a' }],
  )

  // Restoring auth/02 immediately brings it back into inProgress; ending session-a
  // marks it Orphaned and lets session-b take it over cleanly on text-key tables.
  await writeDoc(dirA, 'auth/issues/02-restored.md', '# Temporarily Absent\n\nStatus: open\n')
  const restored = (await deck.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    restored.groups.inProgress.map((task: any) => task.key),
    ['auth/02'],
  )
  await deck.callTool('deck_end_session', { session: 'session-a' })
  await deck.callTool('deck_heartbeat', { session: 'session-b' })
  const contested = (await deck.callTool('deck_occupy', { session: 'session-b', task: 'auth/02' })).structuredContent
  assert.equal(contested.occupied, false)
  assert.equal(contested.occupant, 'session-a')
  assert.equal(contested.isOrphaned, true)
  const takenOver = (
    await deck.callTool('deck_occupy', { session: 'session-b', task: 'auth/02', takeOver: 'session-a' })
  ).structuredContent
  assert.equal(takenOver.occupied, true)
  assert.equal(takenOver.occupant, 'session-b')

  // Manual release works cleanly.
  assert.deepEqual(
    (await deck.callTool('deck_release', { task: 'auth/02', session: 'session-b' })).structuredContent,
    { ok: true, released: true },
  )
  assert.deepEqual((await deck.callTool('deck_inspect')).structuredContent.occupancies, [])

  // Repoint `.scratch` symlink from dirA to dirB: non-refresh read immediately
  // sees dirB (no stale dirA cache) and deck_report writes under local:<dirB>.
  await rm(join(ws, '.scratch'))
  await symlink(dirB, join(ws, '.scratch'))

  const afterRepoint = (await deck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    afterRepoint.groups.ready.map((task: any) => task.key),
    ['billing/01'],
  )
  assert.deepEqual(
    (
      await deck.callTool('deck_report', {
        session: 'session-a',
        task: 'billing/01',
        result: 'Reported to B',
        evidence: [],
      })
    ).structuredContent,
    { ok: true },
  )

  const db = new DatabaseSync(join(user, '.matt-deck', 'deck.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(
    db
      .prepare('SELECT source, task, result FROM task_reports')
      .all()
      .map(row => ({ ...row })),
    [{ source: `local:${dirB}`, task: 'billing/01', result: 'Reported to B' }],
  )

  // Cross-binding mid-flight switch from slow GitHub Issues to local Markdown:
  // late GitHub response must neither poison cache nor divert deck_report.
  const switchWs = await tempDir('deck-switch-ws-')
  await writeDoc(
    switchWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  await writeDoc(switchWs, '.scratch/local/issues/01-ready.md', '# Local Ready\n\nStatus: open\n')
  const ghDir = await tempDir('deck-gh-slow-')
  const scriptPath = join(ghDir, 'gh-slow.mjs')
  await writeFile(
    scriptPath,
    `import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.env.FAKE_GH_DIR
writeFileSync(join(dir, 'started'), '')
const deadline = Date.now() + 5000
while (!existsSync(join(dir, 'release')) && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 5))
}
process.stdout.write(JSON.stringify([{
  data: {
    repository: {
      nameWithOwner: 'acme/shop',
      issues: {
        nodes: [{
          number: 9, title: 'Old GH', state: 'OPEN', closedAt: null,
          updatedAt: '2026-12-01T00:00:00Z', url: 'https://github.com/acme/shop/issues/9',
          body: '', labels: { nodes: [] }, parent: null, blockedBy: { nodes: [] },
        }],
        pageInfo: { hasNextPage: false, endCursor: null },
      },
    },
  },
}]))
`,
  )
  await writeFile(join(ghDir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 })

  const switchHome = await tempDir('deck-switch-home-')
  const switchDeck = startDeck(switchWs, { HOME: switchHome, PATH: ghDir, FAKE_GH_DIR: ghDir })
  t.after(switchDeck.stop)

  const slowGh = switchDeck.callTool('deck_tasks')
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    try {
      await readFile(join(ghDir, 'started'))
      break
    } catch {
      await new Promise(resolve => setTimeout(resolve, 5))
    }
  }

  // Switch config to local-markdown while GitHub read is still in flight.
  const switched = await switchDeck.callTool('deck_write_config', {
    config: {
      taskSource: { type: 'local-markdown', path: '.scratch' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    },
    replace: true,
  })
  assert.equal(switched.isError, false)

  const localNow = (await switchDeck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    localNow.groups.ready.map((task: any) => task.key),
    ['local/01'],
  )

  // Release slow GitHub read; cache and report attribution MUST stay bound to local-markdown.
  await writeFile(join(ghDir, 'release'), '')
  await slowGh

  const stillLocal = (await switchDeck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    stillLocal.groups.ready.map((task: any) => task.key),
    ['local/01'],
  )
  assert.deepEqual(
    (
      await switchDeck.callTool('deck_report', {
        session: 'session-switch',
        task: 'local/01',
        result: 'Local report',
        evidence: [],
      })
    ).structuredContent,
    { ok: true },
  )

  const switchDb = new DatabaseSync(join(switchHome, '.matt-deck', 'deck.sqlite'), { readOnly: true })
  t.after(() => switchDb.close())
  assert.deepEqual(switchDb.prepare('SELECT * FROM reports').all(), [])
  assert.deepEqual(
    switchDb
      .prepare('SELECT source, task, result FROM task_reports')
      .all()
      .map(row => ({ ...row })),
    [{ source: `local:${join(switchWs, '.scratch')}`, task: 'local/01', result: 'Local report' }],
  )

  // External config edits on disk (without deck_write_config calling invalidate):
  // (a) deck_report refuses to attribute a report when config changes while
  //     its in-flight identity read is running;
  // (b) a late-failing read from a superseded GitHub binding must NOT clear
  //     the new local-markdown binding's warm cache.
  const waitForFile = async (file: string) => {
    const end = Date.now() + 5_000
    while (Date.now() < end) {
      try {
        await readFile(file)
        return
      } catch {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
    }
    throw new Error(`Timed out waiting for ${file}`)
  }

  // (a) In-flight deck_report rejected when config switches on disk mid-flight.
  const reportWs = await tempDir('deck-report-switch-ws-')
  await writeDoc(
    reportWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  await writeDoc(reportWs, '.scratch/local/issues/01-ready.md', '# Local Ready\n\nStatus: open\n')
  const reportGhDir = await tempDir('deck-gh-report-switch-')
  await writeFile(join(reportGhDir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`, { mode: 0o755 })
  const reportHome = await tempDir('deck-report-switch-home-')
  const reportDeck = startDeck(reportWs, { HOME: reportHome, PATH: reportGhDir, FAKE_GH_DIR: reportGhDir })
  t.after(reportDeck.stop)

  const midFlightReport = reportDeck.callTool('deck_report', {
    session: 'session-mid',
    task: 9,
    result: 'Must not commit to superseded source',
    evidence: [],
  })
  await waitForFile(join(reportGhDir, 'started'))
  await writeDoc(
    reportWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'local-markdown', path: '.scratch' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  await writeFile(join(reportGhDir, 'release'), '')
  const reportAnswer = (await midFlightReport).structuredContent
  assert.equal(reportAnswer.ok, false)
  assert.match(reportAnswer.failure.message, /Task Source changed/)
  assert.deepEqual(await readdir(reportHome), [])

  // (b) Late-failing read from superseded GitHub binding must NOT clear local-markdown's warm cache.
  const failWs = await tempDir('deck-late-fail-ws-')
  await writeDoc(
    failWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  await writeDoc(failWs, '.scratch/local/issues/01-cached.md', '# Cached Local\n\nStatus: open\n')
  const failGhDir = await tempDir('deck-gh-late-fail-')
  const failScript = join(failGhDir, 'gh-late-fail.mjs')
  await writeFile(
    failScript,
    `import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = process.env.FAKE_GH_DIR
writeFileSync(join(dir, 'started'), '')
const deadline = Date.now() + 5000
while (!existsSync(join(dir, 'release')) && Date.now() < deadline) {
  await new Promise(resolve => setTimeout(resolve, 5))
}
process.stderr.write('error connecting to api.github.com\\n')
process.exitCode = 1
`,
  )
  await writeFile(join(failGhDir, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${failScript}" "$@"\n`, { mode: 0o755 })
  const failDeck = startDeck(failWs, { HOME: await tempDir('deck-late-fail-home-'), PATH: failGhDir, FAKE_GH_DIR: failGhDir })
  t.after(failDeck.stop)

  const lateFailingGh = failDeck.callTool('deck_tasks', { refresh: true })
  await waitForFile(join(failGhDir, 'started'))
  await writeDoc(
    failWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'local-markdown', path: '.scratch' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  // Populate local-markdown's warm cache with local/01.
  const warmLocal = (await failDeck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    warmLocal.groups.ready.map((task: any) => task.key),
    ['local/01'],
  )
  // Add a second local task on disk, then let the superseded GitHub read fail late.
  await writeDoc(failWs, '.scratch/local/issues/02-after.md', '# Added Later\n\nStatus: open\n')
  await writeFile(join(failGhDir, 'release'), '')
  const failedGhResult = (await lateFailingGh).structuredContent
  assert.equal(failedGhResult.ok, false)
  assert.equal(failedGhResult.failure.kind, 'offline')

  // Non-refresh read MUST still serve the warm local-markdown cache (proving
  // the late GitHub error did not invalidate it), while refresh picks up local/02.
  const stillWarm = (await failDeck.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    stillWarm.groups.ready.map((task: any) => task.key),
    ['local/01'],
  )
  const refreshedLocal = (await failDeck.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    refreshedLocal.groups.ready.map((task: any) => task.key),
    ['local/01', 'local/02'],
  )
})

const HOOK_TOOL = 'deck_prompt_submitted'
const CODEX_SESSION = '019a0000-0000-7000-8000-abcdef123456'
const CODEX_OTHER = '019a0000-0000-7000-8000-fedcba654321'

const writeSkill = (dir: string, name: string, description: string) =>
  writeDoc(dir, `${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`)

const writeInstalledPlugins = (home: string, plugins: Record<string, { scope: string; installPath: string }[]>) =>
  writeDoc(home, '.claude/plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins }))

const localPromptOf = (call: string, formattedPath: string, taskKey: string) =>
  `${call} ${formattedPath}\n\n` +
  `When you finish, call the tool deck_report with task ${JSON.stringify(taskKey)}: what you did, ` +
  'and the Acceptance Evidence for each acceptance criterion with where it comes from.'

const githubPromptOf = (call: string, number: number) =>
  `${call} #${number}\n\n` +
  `When you finish, call the tool deck_report for Task #${number}: what you did, ` +
  'and the Acceptance Evidence for each acceptance criterion with where it comes from.'

test('deck_execute emits Workspace-relative paths (quoted when needed) and stable Task Key deck_report instructions for local Markdown, rejects missing/closed/colliding tasks, and keeps GitHub #N format unchanged', async t => {
  const user = await tempDir('deck-exec-home-')
  const skillsDir = join(user, '.agents', 'skills')
  await writeSkill(skillsDir, 'implement', 'Execute a Task.')
  const pluginPath = join(user, '.claude', 'plugins', 'cache', 'official', 'mattpocock-skills', '1.0.0')
  await writeSkill(join(pluginPath, 'skills', 'engineering'), 'implement', 'Execute a Task.')
  await writeInstalledPlugins(user, { 'mattpocock-skills@official': [{ scope: 'user', installPath: pluginPath }] })

  // 1. Standard `.scratch` root with open, root standalone, closed, and colliding tasks.
  const ws = await localWorkspace('.scratch')
  await writeDoc(ws, '.scratch/auth/spec.md', '# Auth Spec\n\nAuth work.\n')
  await writeDoc(ws, '.scratch/auth/issues/01-login.md', '# Login\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/auth/issues/02-done.md', '# Already Done\n\nStatus: done\n')
  await writeDoc(ws, '.scratch/issues/01-root.md', '# Root Task\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/dup/issues/1-alpha.md', '# Alpha\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/dup/issues/01-beta.md', '# Beta\n\nStatus: open\n')

  const claudeDir = startDeck(ws, { HOME: user }, 'claude-code')
  const codexDir = startDeck(ws, { HOME: user }, 'codex')
  t.after(claudeDir.stop)
  t.after(codexDir.stop)

  const claudeOpen = (await claudeDir.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  const codexOpen = (await codexDir.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  const rootOpen = (await claudeDir.callTool('deck_execute', { task: 'issues/01' })).structuredContent

  assert.deepEqual(claudeOpen, {
    ok: true,
    prompt: localPromptOf('/implement', '.scratch/auth/issues/01-login.md', 'auth/01'),
  })
  assert.deepEqual(codexOpen, {
    ok: true,
    prompt: localPromptOf('$implement', '.scratch/auth/issues/01-login.md', 'auth/01'),
  })
  assert.deepEqual(rootOpen, {
    ok: true,
    prompt: localPromptOf('/implement', '.scratch/issues/01-root.md', 'issues/01'),
  })

  // Slug rename on disk is reflected immediately (reads past cache) while keeping Task Key stable.
  await rename(join(ws, '.scratch/auth/issues/01-login.md'), join(ws, '.scratch/auth/issues/01-oauth-login.md'))
  const afterRename = (await claudeDir.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  assert.deepEqual(afterRename, {
    ok: true,
    prompt: localPromptOf('/implement', '.scratch/auth/issues/01-oauth-login.md', 'auth/01'),
  })

  // Rejects non-existent, numeric GitHub key, closed, and duplicate-number colliding tasks.
  const missingTask = (await claudeDir.callTool('deck_execute', { task: 'auth/99' })).structuredContent
  const numericOnLocal = (await claudeDir.callTool('deck_execute', { task: 1 })).structuredContent
  const closedTask = (await claudeDir.callTool('deck_execute', { task: 'auth/02' })).structuredContent
  const collidedTask = (await claudeDir.callTool('deck_execute', { task: 'dup/01' })).structuredContent

  assert.equal(missingTask.ok, false)
  assert.equal(missingTask.failure.kind, 'not-open')
  assert.match(missingTask.failure.message, /auth\/99/)

  assert.equal(numericOnLocal.ok, false)
  assert.equal(numericOnLocal.failure.kind, 'not-open')

  assert.equal(closedTask.ok, false)
  assert.equal(closedTask.failure.kind, 'not-open')
  assert.match(closedTask.failure.message, /auth\/02 is closed/)

  assert.equal(collidedTask.ok, false)
  assert.equal(collidedTask.failure.kind, 'not-open')
  assert.match(collidedTask.failure.message, /01-beta\.md/)
  assert.match(collidedTask.failure.message, /1-alpha\.md/)

  // 2. Paths with spaces, quotes, or full-width punctuation are properly quoted; plugin skill call prefix works.
  const spacedWs = await tempDir('deck-exec-spaced-')
  await writeDoc(
    spacedWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'local-markdown', path: 'docs/local tasks' },
      skillSource: { type: 'plugin', name: 'mattpocock-skills' },
    }),
  )
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/01-login flow.md', '# Login Flow\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/02-say "hi".md', '# Say Hi\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/03-登录，注册.md', '# CJK Punct\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/04-a\\b.md', '# Backslash Slug\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/say "hi"/issues/01-quoted scope.md', '# Quoted Scope\n\nStatus: open\n')

  const pluginDeck = startDeck(spacedWs, { HOME: user }, 'claude-code')
  t.after(pluginDeck.stop)

  assert.deepEqual((await pluginDeck.callTool('deck_execute', { task: 'my feature/01' })).structuredContent, {
    ok: true,
    prompt: localPromptOf('/mattpocock-skills:implement', '"docs/local tasks/my feature/issues/01-login flow.md"', 'my feature/01'),
  })
  assert.deepEqual((await pluginDeck.callTool('deck_execute', { task: 'my feature/02' })).structuredContent, {
    ok: true,
    prompt: localPromptOf('/mattpocock-skills:implement', '"docs/local tasks/my feature/issues/02-say \\"hi\\".md"', 'my feature/02'),
  })
  assert.deepEqual((await pluginDeck.callTool('deck_execute', { task: 'my feature/03' })).structuredContent, {
    ok: true,
    prompt: localPromptOf('/mattpocock-skills:implement', '"docs/local tasks/my feature/issues/03-登录，注册.md"', 'my feature/03'),
  })
  assert.deepEqual((await pluginDeck.callTool('deck_execute', { task: 'my feature/04' })).structuredContent, {
    ok: true,
    prompt: localPromptOf('/mattpocock-skills:implement', '"docs/local tasks/my feature/issues/04-a\\\\b.md"', 'my feature/04'),
  })
  assert.deepEqual((await pluginDeck.callTool('deck_execute', { task: 'say "hi"/01' })).structuredContent, {
    ok: true,
    prompt: localPromptOf('/mattpocock-skills:implement', '"docs/local tasks/say \\"hi\\"/issues/01-quoted scope.md"', 'say "hi"/01'),
  })

  // 3. Missing root, broken symlink root, and missing implement skill all return structured failures.
  const missingRootWs = await localWorkspace('.scratch')
  const emptyHome = await tempDir('deck-exec-empty-home-')
  await writeSkill(join(emptyHome, '.agents', 'skills'), 'implement', 'Execute a Task.')
  const missingRootDeck = startDeck(missingRootWs, { HOME: emptyHome })
  t.after(missingRootDeck.stop)
  const execMissingRoot = (await missingRootDeck.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  assert.equal(execMissingRoot.ok, false)
  assert.equal(execMissingRoot.failure.kind, 'not-open')
  // Only `.agents` exists under emptyHome; no `.matt-deck` state was created.
  assert.deepEqual(await readdir(emptyHome), ['.agents'])

  const brokenWs = await localWorkspace('.scratch')
  await symlink(join(brokenWs, 'no-such-dir'), join(brokenWs, '.scratch'))
  const brokenDeck = startDeck(brokenWs, { HOME: user })
  t.after(brokenDeck.stop)
  const execBroken = (await brokenDeck.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  assert.equal(execBroken.ok, false)
  assert.equal(execBroken.failure.kind, 'broken-symlink')

  const noSkillHome = await tempDir('deck-exec-noskill-')
  await writeSkill(join(noSkillHome, '.agents', 'skills'), 'tdd', 'Write tests first.')
  const noSkillDeck = startDeck(ws, { HOME: noSkillHome })
  t.after(noSkillDeck.stop)
  assert.deepEqual((await noSkillDeck.callTool('deck_execute', { task: 'auth/01' })).structuredContent, {
    ok: false,
    failure: { kind: 'unknown-skill', message: 'the Skill Source has no skill named implement' },
  })

  // 4. GitHub Issues keeps the exact `#N` prompt format unchanged on both hosts and rejects non-numeric keys.
  const ghWs = await tempDir('deck-exec-gh-')
  await writeDoc(
    ghWs,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  const ghClaude = startDeck(ghWs, { HOME: user }, 'claude-code')
  const ghCodex = startDeck(ghWs, { HOME: user }, 'codex')
  t.after(ghClaude.stop)
  t.after(ghCodex.stop)

  assert.deepEqual((await ghClaude.callTool('deck_execute', { task: 7 })).structuredContent, {
    ok: true,
    prompt: githubPromptOf('/implement', 7),
  })
  assert.deepEqual((await ghCodex.callTool('deck_execute', { task: '7' })).structuredContent, {
    ok: true,
    prompt: githubPromptOf('$implement', 7),
  })
  const localKeyOnGh = (await ghClaude.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  assert.equal(localKeyOnGh.ok, false)
  assert.equal(localKeyOnGh.failure.kind, 'not-open')
})

test('shared submit-hook parser in deck_occupy and Codex deck_prompt_submitted recognizes indexed paths and full Task Keys, rejects bare numbers and stale/colliding paths, and disambiguates multi-feature numbers', async t => {
  const user = await tempDir('deck-hook-home-')
  await writeSkill(join(user, '.agents', 'skills'), 'implement', 'Execute a Task.')

  // 1. Multi-feature workspace where auth/01, billing/01, and issues/01 share number 01.
  const ws = await localWorkspace('.scratch')
  await writeDoc(ws, '.scratch/auth/spec.md', '# Auth Spec\n\nAuth.\n')
  await writeDoc(ws, '.scratch/auth/issues/01-login.md', '# Auth Login\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/auth/issues/02-closed.md', '# Auth Closed\n\nStatus: closed\n')
  await writeDoc(ws, '.scratch/billing/issues/01-plan.md', '# Billing Plan\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/issues/01-root.md', '# Root Cleanup\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/dup/issues/1-alpha.md', '# Alpha\n\nStatus: open\n')
  await writeDoc(ws, '.scratch/dup/issues/01-beta.md', '# Beta\n\nStatus: open\n')

  const claude = startDeck(ws, { HOME: user }, 'claude-code')
  const codex = startDeck(ws, { HOME: user }, 'codex')
  t.after(claude.stop)
  t.after(codex.stop)

  await claude.callTool('deck_heartbeat', { session: 'claude-a' })

  // Bare numbers and invalid/non-canonical references MUST be rejected on BOTH hosts without guessing.
  const rejectedBare = ['01', '#01', '1', '#1', '01.', '#01，接着做', '"01"', '"#01"', "'01'"]
  const rejectedOther = [
    '',
    '   ',
    '先看看',
    'auth/1',
    'auth/001',
    '01-login',
    'https://github.com/acme/shop/issues/1',
    '../outside/01-login.md',
    '/tmp/01-login.md',
    '\\\\server\\share\\01-login.md',
    '~/.scratch/auth/issues/01-login.md',
    '".scratch/auth/issues/01-login.md',
    '".scratch/auth/issues/01-login.md"extra',
  ]
  for (const ref of rejectedBare) {
    const answer = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: ref })).structuredContent
    assert.equal(answer.ok, false, `bare ${ref} should fail`)
    assert.equal(answer.failure.kind, 'no-reference', `bare ${ref} kind`)
    assert.match(answer.failure.message, /Bare task number/, `bare ${ref} message`)
    assert.equal(answer.task, undefined, `bare ${ref} must not name a task`)
  }
  for (const ref of rejectedOther) {
    const answer = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: ref })).structuredContent
    assert.equal(answer.ok, false, `other ${ref} should fail`)
    assert.equal(answer.failure.kind, 'no-reference', `other ${ref} kind`)
  }

  // Codex hook receives all rejected forms at once (plus wrong-host /implement and indented $implement): answers silent and occupies nothing.
  const codexRejected = await codex.callFrom(CODEX_SESSION, HOOK_TOOL, {
    prompt: [
      ...[...rejectedBare, ...rejectedOther].map(ref => `$implement ${ref}`),
      '/implement .scratch/auth/issues/01-login.md',
      ' $implement auth/01',
      'mid-line $implement .scratch/auth/issues/01-login.md',
    ].join('\n'),
  })
  assert.deepEqual(codexRejected, { content: [], isError: false })
  assert.deepEqual((await claude.callTool('deck_tasks', { refresh: true })).structuredContent.groups.inProgress, [])

  // Unmatched/root-stripped/bare-filename/Windows-separator paths fail clearly with refresh guidance (NOT silent no-reference).
  for (const unmatched of [
    '01-login.md',
    'auth/issues/01-login.md',
    '.scratch/auth/issues/01-nonexistent.md',
    '.scratch\\auth\\issues\\01-login.md',
  ]) {
    const answer = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: unmatched })).structuredContent
    assert.equal(answer.ok, false, unmatched)
    assert.equal(answer.failure.kind, 'not-open', unmatched)
    assert.match(answer.failure.message, /refresh/i, unmatched)
    assert.equal(answer.task, undefined, unmatched)
  }

  // Closed and colliding tasks fail cleanly by both path and canonical Task Key.
  for (const closedRef of ['.scratch/auth/issues/02-closed.md', 'auth/02']) {
    const answer = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: closedRef })).structuredContent
    assert.equal(answer.ok, false, closedRef)
    assert.equal(answer.task, 'auth/02', closedRef)
    assert.equal(answer.failure.kind, 'not-open', closedRef)
    assert.match(answer.failure.message, /auth\/02 is closed/, closedRef)
  }
  for (const dupRef of ['.scratch/dup/issues/01-beta.md', './.scratch/dup/issues/1-alpha.md', 'dup/01']) {
    const answer = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: dupRef })).structuredContent
    assert.equal(answer.ok, false, dupRef)
    assert.equal(answer.task, 'dup/01', dupRef)
    assert.equal(answer.failure.kind, 'not-open', dupRef)
    assert.match(answer.failure.message, /01-beta\.md/, dupRef)
  }

  // Multi-feature disambiguation: full Execute Prompt from deck_execute, `./` prefix,
  // and canonical Task Keys each hit ONLY their exact target task.
  const execAuth = (await claude.callTool('deck_execute', { task: 'auth/01' })).structuredContent
  assert.equal(execAuth.ok, true)
  const authArgs = execAuth.prompt.slice('/implement '.length)
  const occAuth = (await claude.callTool('deck_occupy', { session: 'claude-a', reference: authArgs })).structuredContent
  assert.deepEqual(occAuth, {
    ok: true,
    task: 'auth/01',
    occupied: true,
    occupant: 'claude-a',
    occupantHost: 'claude-code',
    occupantShort: 'claude-a',
  })

  // `./` prefix + trailing punctuation hits billing/01 alone; auth/01 and issues/01 unaffected.
  const occBilling = (
    await claude.callTool('deck_occupy', { session: 'claude-a', reference: './.scratch/billing/issues/01-plan.md，先写测试' })
  ).structuredContent
  assert.equal(occBilling.ok, true)
  assert.equal(occBilling.task, 'billing/01')
  assert.equal(occBilling.occupied, true)

  // Codex hook recognizes full canonical Task Key (`issues/01`) with trailing punctuation,
  // skipping earlier bare numbers and stale paths on previous lines.
  const codexMixed = await codex.callFrom(CODEX_SESSION, HOOK_TOOL, {
    prompt: [
      'a draft mentioning $implement auth/01 in the middle',
      '$implement 01',
      '$implement #01',
      '$implement .scratch/auth/issues/01-stale.md',
      '$implement .scratch/auth/issues/02-closed.md',
      '$implement .scratch/dup/issues/01-beta.md',
      '$implement issues/01，开始处理',
    ].join('\n'),
  })
  assert.deepEqual(codexMixed, { content: [], isError: false })

  const afterOcc = (await claude.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    Object.fromEntries(afterOcc.groups.inProgress.map((task: any) => [task.key, task.occupant])),
    {
      'auth/01': 'claude-a',
      'billing/01': 'claude-a',
      'issues/01': CODEX_SESSION,
    },
  )

  // Stale/renamed path rejection EVEN within the 15-second cache window:
  // release auth/01, warm cache via deck_tasks, rename 01-login.md -> 01-oauth-login.md,
  // then try occupying with the old path on BOTH Claude Code and Codex.
  assert.deepEqual((await claude.callTool('deck_release', { task: 'auth/01', session: 'claude-a' })).structuredContent, {
    ok: true,
    released: true,
  })
  await codex.callTool('deck_tasks', { refresh: true })
  await rename(join(ws, '.scratch/auth/issues/01-login.md'), join(ws, '.scratch/auth/issues/01-oauth-login.md'))

  const staleClaude = (
    await claude.callTool('deck_occupy', { session: 'claude-a', reference: '.scratch/auth/issues/01-login.md' })
  ).structuredContent
  assert.equal(staleClaude.ok, false)
  assert.equal(staleClaude.failure.kind, 'not-open')
  assert.equal(staleClaude.task, undefined)
  assert.match(staleClaude.failure.message, /refresh/i)

  // Codex hook must also read fresh on local Markdown and refuse the stale path instead of using cache.
  await codex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: '$implement .scratch/auth/issues/01-login.md' })
  const stillFree = (await claude.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.equal(stillFree.groups.ready.some((task: any) => task.key === 'auth/01'), true)

  // Now using the NEW path OR stable canonical Task Key `auth/01` succeeds on Codex hook.
  await codex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: '$implement ./.scratch/auth/issues/01-oauth-login.md' })
  const reoccupied = (await claude.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.equal(
    reoccupied.groups.inProgress.find((task: any) => task.key === 'auth/01')?.occupant,
    CODEX_SESSION,
  )

  // 2. Quoted paths with spaces, escaped quotes, backslashes, full-width punctuation, and quoted Task Keys round-trip end-to-end on BOTH hosts.
  const spacedWs = await localWorkspace('docs/local tasks')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/01-login flow.md', '# Login Flow\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/02-say "hi".md', '# Say Hi\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/03-登录，注册.md', '# CJK\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/04-single quote.md', '# Single\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/05-a\\b.md', '# Backslash A\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/my feature/issues/06-c\\d.md', '# Backslash B\n\nStatus: open\n')
  await writeDoc(spacedWs, 'docs/local tasks/say "hi"/issues/01-quoted scope.md', '# Quoted Scope\n\nStatus: open\n')

  const spacedUser = await tempDir('deck-spaced-hook-home-')
  await writeSkill(join(spacedUser, '.agents', 'skills'), 'implement', 'Execute a Task.')
  const spacedClaude = startDeck(spacedWs, { HOME: spacedUser }, 'claude-code')
  const spacedCodex = startDeck(spacedWs, { HOME: spacedUser }, 'codex')
  t.after(spacedClaude.stop)
  t.after(spacedCodex.stop)

  const exec01 = (await spacedClaude.callTool('deck_execute', { task: 'my feature/01' })).structuredContent
  const exec02 = (await spacedCodex.callTool('deck_execute', { task: 'my feature/02' })).structuredContent
  const exec03 = (await spacedCodex.callTool('deck_execute', { task: 'my feature/03' })).structuredContent
  const exec05 = (await spacedClaude.callTool('deck_execute', { task: 'my feature/05' })).structuredContent
  const exec06 = (await spacedCodex.callTool('deck_execute', { task: 'my feature/06' })).structuredContent
  const execQuotedScope = (await spacedClaude.callTool('deck_execute', { task: 'say "hi"/01' })).structuredContent

  const occ01 = (
    await spacedClaude.callTool('deck_occupy', { session: 'claude-s', reference: exec01.prompt.slice('/implement '.length) })
  ).structuredContent
  assert.equal(occ01.ok, true)
  assert.equal(occ01.task, 'my feature/01')
  assert.equal(occ01.occupied, true)

  // Backslash filename Execute Prompt round-trips on BOTH Claude Code (`deck_occupy`) and Codex (`deck_prompt_submitted`).
  const occ05 = (
    await spacedClaude.callTool('deck_occupy', { session: 'claude-s', reference: exec05.prompt.slice('/implement '.length) })
  ).structuredContent
  assert.equal(occ05.ok, true)
  assert.equal(occ05.task, 'my feature/05')
  assert.equal(occ05.occupied, true)

  const occQuotedScope = (
    await spacedClaude.callTool('deck_occupy', {
      session: 'claude-s',
      reference: execQuotedScope.prompt.slice('/implement '.length),
    })
  ).structuredContent
  assert.equal(occQuotedScope.ok, true)
  assert.equal(occQuotedScope.task, 'say "hi"/01')
  assert.equal(occQuotedScope.occupied, true)

  await spacedCodex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: exec02.prompt })
  await spacedCodex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: exec03.prompt })
  await spacedCodex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: exec06.prompt })

  // Single-quoted `./` path and quoted Task Key with space also resolve cleanly.
  const occ04 = (
    await spacedClaude.callTool('deck_occupy', {
      session: 'claude-s',
      reference: "'./docs/local tasks/my feature/issues/04-single quote.md' 先看测试",
    })
  ).structuredContent
  assert.equal(occ04.ok, true)
  assert.equal(occ04.task, 'my feature/04')

  const spacedList = (await spacedClaude.callTool('deck_tasks', { refresh: true })).structuredContent
  assert.deepEqual(
    Object.fromEntries(spacedList.groups.inProgress.map((task: any) => [task.key, task.occupant])),
    {
      'my feature/01': 'claude-s',
      'my feature/02': CODEX_SESSION,
      'my feature/03': CODEX_SESSION,
      'my feature/04': 'claude-s',
      'my feature/05': 'claude-s',
      'my feature/06': CODEX_SESSION,
      'say "hi"/01': 'claude-s',
    },
  )

  // Quoted canonical Task Keys with spaces or escaped quotes work in deck_occupy too.
  const quotedKey = (
    await spacedClaude.callTool('deck_occupy', { session: 'claude-other', reference: '"my feature/01" 继续' })
  ).structuredContent
  assert.equal(quotedKey.ok, true)
  assert.equal(quotedKey.task, 'my feature/01')
  assert.equal(quotedKey.occupied, false)
  assert.equal(quotedKey.occupant, 'claude-s')

  const quotedEscapedKey = (
    await spacedClaude.callTool('deck_occupy', { session: 'claude-other', reference: '"say \\"hi\\"/01" 继续' })
  ).structuredContent
  assert.equal(quotedEscapedKey.ok, true)
  assert.equal(quotedEscapedKey.task, 'say "hi"/01')
  assert.equal(quotedEscapedKey.occupied, false)
  assert.equal(quotedEscapedKey.occupant, 'claude-s')

  // Linear-time guard on local Markdown: 60,000-character inputs finish well under 1s CPU time.
  const hugeInputs = [
    'a'.repeat(60_000),
    `"${'a'.repeat(60_000)}`,
    `${'a/'.repeat(30_000)}issues/01.md`,
  ]
  for (const word of hugeInputs) {
    const began = await codex.cpuMs()
    await codex.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: `$implement ${word}` })
    const ms = (await codex.cpuMs()) - began
    assert.ok(ms < 1_000, `${word.slice(0, 20)}… took ${ms} ms`)
  }
})

test('local Markdown end-to-end closed loop: occupy/takeOver/release, deck_report (both hosts) + evidence, deck_ask Task Snapshot + Pending Closeout prompt, deck_recommend, and SQLite text-table isolation', async t => {
  const user = await tempDir('deck-loop-home-')
  await writeSkill(join(user, '.agents', 'skills'), 'ask-matt', 'Recommend the next Task.')
  await writeSkill(join(user, '.agents', 'skills'), 'implement', 'Execute a Task.')

  const wsA = await localWorkspace('.scratch')
  await writeDoc(wsA, '.scratch/auth/spec.md', '# Auth Spec\n\nShip authentication.\n')
  await writeDoc(wsA, '.scratch/auth/issues/01-login.md', '# Login\n\nStatus: open\nLabels: ready-for-agent\n')
  await writeDoc(wsA, '.scratch/auth/issues/02-session.md', '# Session\n\nStatus: open\nBlocked by: 01\n')
  await writeDoc(wsA, '.scratch/done/spec.md', '# Done Spec\n\nAll children closed.\n')
  await writeDoc(wsA, '.scratch/done/issues/01-finished.md', '# Finished\n\nStatus: done\n')
  await writeDoc(wsA, '.scratch/explore/map.md', '# Explore Map\n\nOpen questions.\n')
  await writeDoc(wsA, '.scratch/explore/issues/01-spike.md', '# Spike\n\nType: research\nStatus: open\n')
  await writeDoc(wsA, '.scratch/issues/01-root.md', '# Root Task\n\nStatus: open\n')

  // Separate workspace with identical feature keys MUST stay completely isolated by local:<realpath>.
  const wsB = await localWorkspace('.scratch')
  await writeDoc(wsB, '.scratch/auth/issues/01-login.md', '# Other Workspace Login\n\nStatus: open\n')

  const claude = startDeck(wsA, { HOME: user }, 'claude-code')
  const codex = startDeck(wsA, { HOME: user }, 'codex')
  const isolated = startDeck(wsB, { HOME: user }, 'claude-code')
  t.after(claude.stop)
  t.after(codex.stop)
  t.after(isolated.stop)

  // 1. Occupy on Claude Code, end session -> Orphaned -> appears in deck_ask Task Snapshot.
  await claude.callTool('deck_heartbeat', { session: 'claude-ended' })
  assert.equal(
    (await claude.callTool('deck_occupy', { session: 'claude-ended', task: 'auth/01' })).structuredContent.occupied,
    true,
  )
  await claude.callTool('deck_end_session', { session: 'claude-ended' })

  const askedClaude = (await claude.callTool('deck_ask')).structuredContent
  const askedCodex = (await codex.callTool('deck_ask')).structuredContent
  assert.equal(askedClaude.ok, true)
  assert.equal(askedClaude.call, '/ask-matt')
  assert.equal(askedCodex.ok, true)
  assert.equal(askedCodex.call, '$ask-matt')
  assert.equal(askedCodex.prompt, `$ask-matt ${askedCodex.args}`)

  const expectedSnapshot = [
    'Specs and Maps:',
    '- auth/spec Auth Spec (spec, 0 of 2 Child Tasks closed)',
    '- done/spec Done Spec (spec, 1 of 1 Child Tasks closed)',
    '- explore/map Explore Map (map, 0 of 1 Child Tasks closed)',
    'Ready:',
    '- explore/01 Spike [wayfinder:research] (in explore/map)',
    '- issues/01 Root Task',
    'In progress:',
    '- auth/01 Login [ready-for-agent] (in auth/spec), Orphaned: its Session has ended',
    'Blocked:',
    '- auth/02 Session (in auth/spec), blocked by auth/01',
    'Done: 1 Task closed',
  ].join('\n')
  assert.ok(askedClaude.args.includes(expectedSnapshot), askedClaude.args)
  assert.match(askedClaude.args, /task \(the Task Key of the Task to do next, e\.g\. "auth\/01", or null\)/)
  assert.doesNotMatch(askedClaude.args, /#null/)

  // Pending Closeout Spec carries closeoutPrompt referencing both Spec Task Key and Workspace-relative path.
  const listA = (await claude.callTool('deck_tasks', { refresh: true })).structuredContent
  const mapA = (await claude.callTool('deck_map', { session: 'claude-live' })).structuredContent
  const doneContainer = listA.containers.find((each: any) => each.key === 'done/spec')
  const doneMap = mapA.maps.find((each: any) => each.key === 'done/spec')
  assert.equal(doneContainer.isPendingCloseout, true)
  assert.match(doneContainer.closeoutPrompt, /Spec done\/spec 做收尾核对（路径：\.scratch\/done\/spec\.md）。.*（1\/1）/)
  assert.equal(doneMap.closeoutPrompt, doneContainer.closeoutPrompt)

  // 2. deck_recommend + deck_recommendation persist and read canonical local Task Keys across processes.
  const rec = {
    task: 'auth/01',
    nextStep: 'Take over Orphaned auth/01 and finish login.',
    skill: '$tdd',
    reason: 'Unblocks auth/02.',
    blockers: '',
  }
  assert.equal((await codex.callTool('deck_recommend', { requestId: askedCodex.requestId, ...rec })).isError, false)
  assert.deepEqual((await claude.callTool('deck_recommendation', { requestId: askedCodex.requestId })).structuredContent, {
    found: true,
    recommendation: rec,
  })
  const badRecs = await Promise.all(
    ['01', '#01', 'auth/1', '.scratch/auth/issues/01-login.md'].map(badTask =>
      codex.callTool('deck_recommend', {
        requestId: 'bad-req',
        task: badTask,
        nextStep: '',
        skill: '',
        reason: '',
        blockers: '',
      }),
    ),
  )
  assert.deepEqual(
    badRecs.map(res => res.isError),
    [true, true, true, true],
  )

  // 3. Codex takes over Orphaned auth/01, reports via `_meta.threadId` (no explicit `session`), then releases.
  const taken = (
    await codex.callFrom(CODEX_SESSION, 'deck_occupy', {
      session: CODEX_SESSION,
      task: 'auth/01',
      takeOver: 'claude-ended',
    })
  ).structuredContent
  assert.deepEqual(taken, {
    ok: true,
    occupied: true,
    occupant: CODEX_SESSION,
    occupantHost: 'codex',
    occupantShort: 'ef123456',
  })

  // First report has empty evidence -> hasEvidence stays false.
  const firstReport = (
    await claude.callTool('deck_report', {
      session: 'claude-ended',
      task: 'auth/01',
      result: 'Halfway done.',
      evidence: [],
    })
  ).structuredContent
  assert.deepEqual(firstReport, { ok: true })
  assert.equal(
    (await claude.callTool('deck_tasks', { refresh: true })).structuredContent.groups.inProgress.find(
      (task: any) => task.key === 'auth/01',
    ).hasEvidence,
    false,
  )

  // Second report from Codex via `_meta.threadId` carries Acceptance Evidence -> hasEvidence becomes true.
  const codexReport = (
    await codex.callFrom(CODEX_SESSION, 'deck_report', {
      task: 'auth/01',
      result: 'Implemented login with tests.',
      evidence: [{ text: 'Login tests pass', source: 'npm test' }],
    })
  ).structuredContent
  assert.deepEqual(codexReport, { ok: true })

  // Report on a closed local task also succeeds (deck_report never closes/requires open).
  assert.deepEqual(
    (
      await claude.callTool('deck_report', {
        session: 'claude-ended',
        task: 'done/01',
        result: 'Verified closed task.',
        evidence: [{ text: 'Verified', source: 'commit abc' }],
      })
    ).structuredContent,
    { ok: true },
  )

  const detail = (await claude.callTool('deck_task', { task: 'auth/01' })).structuredContent
  assert.equal(detail.ok, true)
  assert.equal(detail.reports.length, 2)
  assert.equal(detail.reports[0].session, 'claude-ended')
  assert.equal(detail.reports[0].sessionHost, 'claude-code')
  assert.equal(detail.reports[1].session, CODEX_SESSION)
  assert.equal(detail.reports[1].sessionHost, 'codex')
  assert.equal(detail.reports[1].sessionShort, 'ef123456')
  assert.deepEqual(detail.reports[1].evidence, [{ text: 'Login tests pass', source: 'npm test' }])

  // Release auth/01 -> moves back to ready, keeping hasEvidence: true.
  assert.deepEqual((await codex.callTool('deck_release', { task: 'auth/01', session: CODEX_SESSION })).structuredContent, {
    ok: true,
    released: true,
  })
  const afterRelease = (await claude.callTool('deck_tasks', { refresh: true })).structuredContent
  const releasedTask = afterRelease.groups.ready.find((task: any) => task.key === 'auth/01')
  assert.ok(releasedTask)
  assert.equal(releasedTask.occupant, null)
  assert.equal(releasedTask.hasEvidence, true)

  // Isolated workspace sees NO occupancy and NO reports for its own auth/01.
  const isoDetail = (await isolated.callTool('deck_task', { task: 'auth/01' })).structuredContent
  assert.equal(isoDetail.ok, true)
  assert.deepEqual(isoDetail.reports, [])
  const isoList = (await isolated.callTool('deck_tasks')).structuredContent
  assert.equal(isoList.groups.ready[0].hasEvidence, false)

  // SQLite persistence uses ONLY text-key tables (`task_occupancies`, `task_reports`) keyed by `local:<realpath>`;
  // legacy GitHub integer tables (`occupancies`, `reports`) remain completely untouched.
  await claude.callTool('deck_occupy', { session: 'claude-keep', task: 'issues/01' })
  const db = new DatabaseSync(join(user, '.matt-deck', 'deck.sqlite'), { readOnly: true })
  t.after(() => db.close())
  const realRootA = await realpath(join(wsA, '.scratch'))
  assert.deepEqual(db.prepare('SELECT * FROM occupancies').all(), [])
  assert.deepEqual(db.prepare('SELECT * FROM reports').all(), [])
  assert.deepEqual(
    db
      .prepare('SELECT source, task, session FROM task_occupancies')
      .all()
      .map(row => ({ ...row })),
    [{ source: `local:${realRootA}`, task: 'issues/01', session: 'claude-keep' }],
  )
  assert.deepEqual(
    db
      .prepare('SELECT source, task, result FROM task_reports ORDER BY rowid')
      .all()
      .map(row => ({ ...row })),
    [
      { source: `local:${realRootA}`, task: 'auth/01', result: 'Halfway done.' },
      { source: `local:${realRootA}`, task: 'auth/01', result: 'Implemented login with tests.' },
      { source: `local:${realRootA}`, task: 'done/01', result: 'Verified closed task.' },
    ],
  )

  // 4. Missing root directory: deck_ask returns empty snapshot, deck_release returns released:false,
  //    deck_occupy and deck_report refuse, and NO deck.sqlite is created.
  const emptyWs = await localWorkspace('.scratch')
  const freshHome = await tempDir('deck-empty-loop-home-')
  await writeSkill(join(freshHome, '.agents', 'skills'), 'ask-matt', 'Recommend.')
  const emptyDeck = startDeck(emptyWs, { HOME: freshHome })
  t.after(emptyDeck.stop)

  const emptyAsk = (await emptyDeck.callTool('deck_ask')).structuredContent
  assert.equal(emptyAsk.ok, true)
  assert.ok(emptyAsk.args.includes('Specs and Maps: none\nReady: none\nIn progress: none\nBlocked: none\nDone: 0 Tasks closed'))
  assert.equal((await emptyDeck.callTool('deck_occupy', { session: 's1', task: 'auth/01' })).structuredContent.ok, false)
  assert.equal(
    (await emptyDeck.callTool('deck_occupy', { session: 's1', reference: '.scratch/auth/issues/01-login.md' })).structuredContent.ok,
    false,
  )
  assert.equal(
    (await emptyDeck.callTool('deck_report', { session: 's1', task: 'auth/01', result: 'x', evidence: [] })).structuredContent.ok,
    false,
  )
  assert.deepEqual((await emptyDeck.callTool('deck_release', { task: 'auth/01', session: 's1' })).structuredContent, {
    ok: true,
    released: false,
  })
  assert.deepEqual(await readdir(freshHome), ['.agents'])
})

test('symlink repointing, root removal/breakage, and config switches prevent late reports and stale hook calls from polluting the new source', async t => {
  const dirA = await tempDir('deck-repoint-a-')
  const dirB = await tempDir('deck-repoint-b-')
  await writeDoc(dirA, 'auth/issues/01-login.md', '# Auth Login\n\nStatus: open\n')
  await writeDoc(dirA, 'dup/issues/1-a.md', '# Dup A\n\nStatus: open\n')
  await writeDoc(dirA, 'dup/issues/01-b.md', '# Dup B\n\nStatus: open\n')
  await writeDoc(dirB, 'billing/issues/01-plan.md', '# Billing Plan\n\nStatus: open\n')

  const ws = await localWorkspace('.scratch')
  await symlink(dirA, join(ws, '.scratch'))
  const user = await tempDir('deck-repoint-home-')
  await writeSkill(join(user, '.agents', 'skills'), 'ask-matt', 'Ask.')
  await writeSkill(join(user, '.agents', 'skills'), 'implement', 'Impl.')

  const claude = startDeck(ws, { HOME: user }, 'claude-code')
  const codex = startDeck(ws, { HOME: user }, 'codex')
  t.after(claude.stop)
  t.after(codex.stop)

  // Warm cache, occupy, and report on dirA.
  await claude.callTool('deck_heartbeat', { session: 'session-a' })
  assert.equal((await claude.callTool('deck_occupy', { session: 'session-a', task: 'auth/01' })).structuredContent.occupied, true)
  assert.deepEqual(
    (
      await claude.callTool('deck_report', {
        session: 'session-a',
        task: 'auth/01',
        result: 'Report on A',
        evidence: [{ text: 'A ok', source: 'test A' }],
      })
    ).structuredContent,
    { ok: true },
  )

  // Colliding task key and GitHub numeric key are rejected by deck_report on local Markdown.
  const dupReport = (
    await claude.callTool('deck_report', { session: 'session-a', task: 'dup/01', result: 'no', evidence: [] })
  ).structuredContent
  assert.equal(dupReport.ok, false)
  assert.match(dupReport.failure.message, /1-a\.md/)

  const ghKeyOnLocalReport = (
    await claude.callTool('deck_report', { session: 'session-a', task: 9, result: 'late gh', evidence: [] })
  ).structuredContent
  assert.equal(ghKeyOnLocalReport.ok, false)
  assert.match(ghKeyOnLocalReport.failure.message, /#9/)

  // Repoint `.scratch` symlink from dirA -> dirB (which has billing/01 and NO auth/01).
  await rm(join(ws, '.scratch'))
  await symlink(dirB, join(ws, '.scratch'))

  // Late report for dirA's `auth/01` MUST be rejected and NEVER written under local:<dirB>.
  const lateReportToB = (
    await claude.callTool('deck_report', {
      session: 'session-a',
      task: 'auth/01',
      result: 'Late report from A',
      evidence: [{ text: 'stale', source: 'old' }],
    })
  ).structuredContent
  assert.equal(lateReportToB.ok, false)
  assert.match(lateReportToB.failure.message, /auth\/01/)

  // Late submit-hook calls referencing dirA's old path MUST be rejected on both hosts.
  const lateOccClaude = (
    await claude.callTool('deck_occupy', { session: 'session-b', reference: '.scratch/auth/issues/01-login.md' })
  ).structuredContent
  assert.equal(lateOccClaude.ok, false)
  assert.equal(lateOccClaude.failure.kind, 'not-open')
  assert.match(lateOccClaude.failure.message, /refresh/i)

  await codex.callFrom(CODEX_OTHER, HOOK_TOOL, { prompt: '$implement .scratch/auth/issues/01-login.md' })

  // Valid report on dirB writes strictly to local:<dirB>.
  assert.deepEqual(
    (
      await claude.callTool('deck_report', {
        session: 'session-b',
        task: 'billing/01',
        result: 'Report on B',
        evidence: [],
      })
    ).structuredContent,
    { ok: true },
  )

  const db = new DatabaseSync(join(user, '.matt-deck', 'deck.sqlite'), { readOnly: true })
  t.after(() => db.close())
  assert.deepEqual(db.prepare('SELECT * FROM reports').all(), [])
  assert.deepEqual(
    db
      .prepare('SELECT source, task, result FROM task_reports ORDER BY rowid')
      .all()
      .map(row => ({ ...row })),
    [
      { source: `local:${dirA}`, task: 'auth/01', result: 'Report on A' },
      { source: `local:${dirB}`, task: 'billing/01', result: 'Report on B' },
    ],
  )
  assert.deepEqual(
    db
      .prepare('SELECT source, task, session FROM task_occupancies ORDER BY rowid')
      .all()
      .map(row => ({ ...row })),
    [{ source: `local:${dirA}`, task: 'auth/01', session: 'session-a' }],
  )

  // Repointing back to dirA restores dirA's intact occupancy and report with zero dirB contamination.
  await rm(join(ws, '.scratch'))
  await symlink(dirA, join(ws, '.scratch'))
  const backA = (await claude.callTool('deck_tasks')).structuredContent
  assert.deepEqual(
    backA.groups.inProgress.map((task: any) => ({ key: task.key, occupant: task.occupant, hasEvidence: task.hasEvidence })),
    [{ key: 'auth/01', occupant: 'session-a', hasEvidence: true }],
  )

  // Removing `.scratch` after warm cache immediately invalidates known identity so occupy/report refuse.
  await rm(join(ws, '.scratch'))
  assert.equal((await claude.callTool('deck_occupy', { session: 'session-b', task: 'auth/01' })).structuredContent.ok, false)
  assert.equal(
    (await claude.callTool('deck_report', { session: 'session-b', task: 'auth/01', result: 'no root', evidence: [] }))
      .structuredContent.ok,
    false,
  )

  // Replacing `.scratch` with a broken symlink causes read/execute/occupy/report/ask to report broken-symlink.
  await symlink(join(ws, 'dangling-target'), join(ws, '.scratch'))
  for (const [tool, args] of [
    ['deck_tasks', {}],
    ['deck_execute', { task: 'auth/01' }],
    ['deck_occupy', { session: 'session-b', task: 'auth/01' }],
    ['deck_report', { session: 'session-b', task: 'auth/01', result: 'broken', evidence: [] }],
    ['deck_ask', {}],
  ] as const) {
    const res = (await claude.callTool(tool, args)).structuredContent
    assert.equal(res.ok, false, tool)
    assert.equal(res.failure.kind, 'broken-symlink', tool)
  }

  // Switching config from local-markdown to github-issues rejects a late local Task Key report without invoking gh or writing SQLite.
  await writeDoc(
    ws,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    }),
  )
  const lateLocalOnGh = (
    await claude.callTool('deck_report', { session: 'session-a', task: 'auth/01', result: 'late local', evidence: [] })
  ).structuredContent
  assert.equal(lateLocalOnGh.ok, false)
  assert.match(lateLocalOnGh.failure.message, /GitHub Issues has no Task auth\/01/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM task_reports').get()!.n, 2)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM reports').get()!.n, 0)
})

test('mid-flight ABA symlink flips (dirA->dirB->dirA and broken->dirA->broken) neither poison cache nor write Occupancy or reports', async t => {
  const dirA = await tempDir('deck-aba-a-')
  const dirB = await tempDir('deck-aba-b-')
  await writeDoc(dirA, 'auth/issues/01-login.md', '# Auth Login\n\nStatus: open\n')
  await writeDoc(dirB, 'billing/issues/01-plan.md', '# Billing Plan\n\nStatus: open\n')

  // Test-only ESM preload that deterministically performs an A->B->A symlink flip
  // between the pre-read selection lstat (#1), the scan lstat (#2), and the post-read
  // verification lstat (#3).
  const helperDir = await tempDir('deck-aba-hook-')
  const abaImport = join(helperDir, 'aba-flip.mjs')
  await writeFile(
    abaImport,
    `import fsPromises from 'node:fs/promises'
import { symlinkSync, unlinkSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const linkPath = process.env.ABA_LINK_PATH
const targetA = process.env.ABA_TARGET_A
const targetB = process.env.ABA_TARGET_B
let seen = 0

const origLstat = fsPromises.lstat
fsPromises.lstat = async function (path, options) {
  if (String(path) === linkPath) {
    seen++
    if (seen === 2) {
      unlinkSync(linkPath)
      symlinkSync(targetB, linkPath)
    } else if (seen === 3) {
      unlinkSync(linkPath)
      symlinkSync(targetA, linkPath)
    }
  }
  return origLstat.call(this, path, options)
}
syncBuiltinESMExports()
`,
    'utf8',
  )

  // (a1) dirA -> dirB -> dirA during deck_occupy: active binding stays dirA,
  //      read returned dirB -> MUST refuse and write NO Occupancy under dirB.
  const occWs = await localWorkspace('.scratch')
  const occLink = join(occWs, '.scratch')
  await symlink(dirA, occLink)
  const occHome = await tempDir('deck-aba-occ-home-')
  const occDeck = startDeck(
    occWs,
    { HOME: occHome, ABA_LINK_PATH: occLink, ABA_TARGET_A: dirA, ABA_TARGET_B: dirB },
    'claude-code',
    [abaImport],
  )
  t.after(occDeck.stop)

  const occResult = (await occDeck.callTool('deck_occupy', { session: 's1', task: 'billing/01' })).structuredContent
  assert.equal(occResult.ok, false)
  assert.equal(occResult.failure.kind, 'failed')
  assert.match(occResult.failure.message, /Task Source changed/)
  assert.deepEqual(await readdir(occHome), [])

  // (a2) dirA -> dirB -> dirA during Codex deck_prompt_submitted: MUST write NO Occupancy under dirB.
  const hookWs = await localWorkspace('.scratch')
  const hookLink = join(hookWs, '.scratch')
  await symlink(dirA, hookLink)
  const hookHome = await tempDir('deck-aba-hook-home-')
  const hookDeck = startDeck(
    hookWs,
    { HOME: hookHome, ABA_LINK_PATH: hookLink, ABA_TARGET_A: dirA, ABA_TARGET_B: dirB },
    'codex',
    [abaImport],
  )
  t.after(hookDeck.stop)

  const hookResult = await hookDeck.callFrom(CODEX_SESSION, HOOK_TOOL, { prompt: '$implement billing/01' })
  assert.deepEqual(hookResult, { content: [], isError: false })
  const hookDb = new DatabaseSync(join(hookHome, '.matt-deck', 'deck.sqlite'), { readOnly: true })
  t.after(() => hookDb.close())
  assert.deepEqual(hookDb.prepare('SELECT * FROM task_occupancies').all(), [])

  // (b1) broken-symlink -> dirA -> broken-symlink during deck_tasks:
  //      MUST NOT cache dirA's tasks under the broken-symlink error binding.
  const cacheWs = await localWorkspace('.scratch')
  const cacheLink = join(cacheWs, '.scratch')
  const brokenTarget = join(cacheWs, 'does-not-exist')
  await symlink(brokenTarget, cacheLink)
  const cacheHome = await tempDir('deck-aba-cache-home-')
  const cacheDeck = startDeck(
    cacheWs,
    { HOME: cacheHome, ABA_LINK_PATH: cacheLink, ABA_TARGET_A: brokenTarget, ABA_TARGET_B: dirA },
    'claude-code',
    [abaImport],
  )
  t.after(cacheDeck.stop)

  const firstBrokenAba = (await cacheDeck.callTool('deck_tasks')).structuredContent
  assert.equal(firstBrokenAba.ok, true)
  assert.deepEqual(
    firstBrokenAba.groups.ready.map((task: any) => task.key),
    ['auth/01'],
  )
  // Immediately following non-refresh read MUST observe broken-symlink, never cached dirA tasks.
  const afterBrokenAba = (await cacheDeck.callTool('deck_tasks')).structuredContent
  assert.equal(afterBrokenAba.ok, false)
  assert.equal(afterBrokenAba.failure.kind, 'broken-symlink')

  // (b2) broken-symlink -> dirA -> broken-symlink during deck_report:
  //      MUST reject and write ZERO rows to SQLite.
  const repWs = await localWorkspace('.scratch')
  const repLink = join(repWs, '.scratch')
  const repBroken = join(repWs, 'does-not-exist')
  await symlink(repBroken, repLink)
  const repHome = await tempDir('deck-aba-rep-home-')
  const repDeck = startDeck(
    repWs,
    { HOME: repHome, ABA_LINK_PATH: repLink, ABA_TARGET_A: repBroken, ABA_TARGET_B: dirA },
    'claude-code',
    [abaImport],
  )
  t.after(repDeck.stop)

  const repResult = (
    await repDeck.callTool('deck_report', { session: 's1', task: 'auth/01', result: 'must fail', evidence: [] })
  ).structuredContent
  assert.equal(repResult.ok, false)
  assert.equal(repResult.failure.kind, 'failed')
  assert.match(repResult.failure.message, /Task Source changed/)
  assert.deepEqual(await readdir(repHome), [])
})
