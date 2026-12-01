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

const startDeck = (cwd: string, env: Record<string, string> = {}, host = 'claude-code') => {
  const child = spawn(process.execPath, ['--import', FAKE_CLOCK, SERVER, '--host', host], {
    cwd,
    env: { ...process.env, HOME: mkdtempSync(join(tmpdir(), 'deck-local-home-')), ...env },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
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
