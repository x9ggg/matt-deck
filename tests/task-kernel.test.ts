// Behavioral tests for the Task Key generalization foundation (#166):
// explicit container kinds and Pending Closeout rule, non-numeric Task Keys
// in listTasks/mapViews/snapshotOf, additive SQLite text-key tables with
// legacy read-only compatibility, and source-bound caching across bindings.
import { mkdir, mkdtemp, readFile, readdir, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  compareTaskKeys,
  displayTaskKey,
  isCanonicalTaskKey,
  numericTaskKey,
  parseTaskKeyInput,
} from '../plugin/kernel/keys.ts'
import { mapViews } from '../plugin/kernel/maps.ts'
import { beat, occupy, readOccupancies, release, settleOccupancies } from '../plugin/kernel/occupancy.ts'
import { snapshotOf } from '../plugin/kernel/recommend.ts'
import { evidencedTasks, readReports, saveReport } from '../plugin/kernel/reports.ts'
import { createSourceCache, listTasks, TaskSourceError } from '../plugin/kernel/tasks.ts'
import type { SelectedTaskSource, SourceRead, SourceTask, TaskDiagnostic } from '../plugin/kernel/tasks.ts'
import { nameSession } from '../plugin/server/hosts.ts'

const tempHome = async () => realpath(await mkdtemp(join(tmpdir(), 'deck-kernel-home-')))

const localTask = (
  overrides: Partial<SourceTask> & Pick<SourceTask, 'key' | 'kind'> & { path: string },
): SourceTask => ({
  key: overrides.key,
  display: overrides.display ?? displayTaskKey(overrides.key),
  number: overrides.number ?? numericTaskKey(overrides.key),
  kind: overrides.kind,
  location: overrides.location ?? { kind: 'workspace-path', path: overrides.path },
  title: overrides.title ?? `Title ${overrides.key}`,
  isOpen: overrides.isOpen ?? true,
  closedAt: overrides.closedAt ?? null,
  updatedAt: overrides.updatedAt ?? '2026-12-01T10:00:00Z',
  body: overrides.body ?? '',
  labels: overrides.labels ?? [],
  parent: overrides.parent ?? null,
  blockedBy: overrides.blockedBy ?? [],
  ...(overrides.diagnostics === undefined ? {} : { diagnostics: overrides.diagnostics }),
})

test('canonical Task Key helpers validate, display, and sort numeric and scoped keys', () => {
  assert.equal(parseTaskKeyInput(12), '12')
  assert.equal(parseTaskKeyInput('12'), '12')
  assert.equal(parseTaskKeyInput('auth/spec'), 'auth/spec')
  assert.equal(parseTaskKeyInput('auth/map'), 'auth/map')
  assert.equal(parseTaskKeyInput('auth/01'), 'auth/01')
  assert.equal(parseTaskKeyInput('auth/100'), 'auth/100')
  assert.equal(parseTaskKeyInput('issues/01'), 'issues/01')
  assert.equal(parseTaskKeyInput('登录/02'), '登录/02')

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
    assert.equal(parseTaskKeyInput(invalid), undefined, `should reject ${JSON.stringify(invalid)}`)
    assert.equal(isCanonicalTaskKey(invalid), false, `should reject ${JSON.stringify(invalid)}`)
  }

  assert.equal(displayTaskKey('12'), '#12')
  assert.equal(displayTaskKey('auth/01'), 'auth/01')
  assert.equal(displayTaskKey('auth/spec'), 'auth/spec')

  assert.deepEqual(
    ['10', '2', '1'].sort(compareTaskKeys),
    ['1', '2', '10'],
  )
  assert.deepEqual(
    ['billing/01', 'auth/100', 'auth/02', 'auth/10', 'auth/map', 'auth/spec', 'auth/01'].sort(compareTaskKeys),
    ['auth/spec', 'auth/map', 'auth/01', 'auth/02', 'auth/10', 'auth/100', 'billing/01'],
  )
})

test('listTasks keeps an explicit empty Spec in containers as non-executable and never triggers Pending Closeout on 0/0', () => {
  const diagnostics: TaskDiagnostic[] = [
    { code: 'ambiguous-parent', message: 'cannot determine container', task: 'auth/02', paths: ['.scratch/auth/issues/02.md'] },
  ]
  const source: SourceRead = {
    identity: 'local:/workspace/.scratch',
    diagnostics,
    tasks: [
      localTask({ key: 'empty/spec', kind: 'spec', path: '.scratch/empty/spec.md', title: 'Empty Spec', body: 'Draft spec goal.' }),
      localTask({ key: 'done/spec', kind: 'spec', path: '.scratch/done/spec.md', title: 'Done Spec', body: 'Completed spec.' }),
      localTask({
        key: 'done/01',
        kind: 'task',
        path: '.scratch/done/issues/01-a.md',
        parent: 'done/spec',
        isOpen: false,
        closedAt: '2026-12-01T12:00:00Z',
      }),
      localTask({ key: 'closed/spec', kind: 'spec', path: '.scratch/closed/spec.md', isOpen: false }),
      localTask({ key: 'closed/01', kind: 'task', path: '.scratch/closed/issues/01-a.md', parent: 'closed/spec', isOpen: false }),
      localTask({ key: 'explore/map', kind: 'map', path: '.scratch/explore/map.md', title: 'Explore Map' }),
      localTask({ key: 'explore/01', kind: 'task', path: '.scratch/explore/issues/01-q.md', parent: 'explore/map', isOpen: false }),
      localTask({ key: 'auth/spec', kind: 'spec', path: '.scratch/auth/spec.md', title: 'Auth Spec', body: 'Ship auth cleanly.' }),
      localTask({ key: 'auth/01', kind: 'task', path: '.scratch/auth/issues/01-login.md', parent: 'auth/spec', title: 'Login' }),
      localTask({
        key: 'auth/02',
        kind: 'task',
        path: '.scratch/auth/issues/02-session.md',
        parent: 'auth/spec',
        title: 'Session',
        blockedBy: ['auth/01', 'done/01'],
        diagnostics,
      }),
      localTask({ key: 'auth/10', kind: 'task', path: '.scratch/auth/issues/10-audit.md', parent: 'auth/spec', title: 'Audit' }),
      localTask({ key: 'issues/01', kind: 'task', path: '.scratch/issues/01-standalone.md', title: 'Standalone' }),
    ],
  }

  const list = listTasks(source, 1_000, new Map(), new Set(['done/01']), nameSession)
  const byContainer = new Map(list.containers.map(each => [each.key, each]))

  // Empty Spec is a container (never in groups), not executable, and 0/0 does
  // not trigger Pending Closeout.
  const emptySpec = byContainer.get('empty/spec')!
  assert.equal(emptySpec.kind, 'spec')
  assert.equal(emptySpec.isExecutable, false)
  assert.equal(emptySpec.isPendingCloseout, false)
  assert.equal(emptySpec.closeoutPrompt, null)
  assert.deepEqual(emptySpec.progress, { closed: 0, inProgress: 0, total: 0 })
  assert.deepEqual(emptySpec.childKeys, [])
  assert.deepEqual(emptySpec.location, { kind: 'workspace-path', path: '.scratch/empty/spec.md' })
  assert.equal(
    Object.values(list.groups).flat().some(task => task.key === 'empty/spec'),
    false,
  )

  // Open Spec with >= 1 closed Child Tasks triggers Pending Closeout with its
  // display key; closed Spec and Map with all children closed never do.
  const doneSpec = byContainer.get('done/spec')!
  assert.equal(doneSpec.isPendingCloseout, true)
  assert.match(doneSpec.closeoutPrompt ?? '', /Spec done\/spec 做收尾核对.*（1\/1）/)
  assert.equal(byContainer.get('closed/spec')!.isPendingCloseout, false)
  assert.equal(byContainer.get('explore/map')!.isPendingCloseout, false)

  // Non-numeric Tasks group by blockerKeys, sort naturally, carry locations and
  // optional diagnostics.
  assert.deepEqual(
    list.groups.ready.map(task => task.key),
    ['auth/01', 'auth/10', 'issues/01'],
  )
  assert.deepEqual(
    list.groups.blocked.map(task => ({
      key: task.key,
      kind: task.kind,
      parentKey: task.parentKey,
      blockerKeys: task.blockerKeys,
      blockedByKeys: task.blockedByKeys,
      diagnostics: task.diagnostics,
    })),
    [
      {
        key: 'auth/02',
        kind: 'task',
        parentKey: 'auth/spec',
        blockerKeys: ['auth/01'],
        blockedByKeys: ['auth/01', 'done/01'],
        diagnostics,
      },
    ],
  )
  assert.deepEqual(list.diagnostics, diagnostics)
  assert.equal(list.groups.done.find(task => task.key === 'done/01')!.hasEvidence, true)
  // Done tasks without closedAt come after dated ones, tie-broken naturally.
  assert.deepEqual(
    list.groups.done.map(task => task.key),
    ['done/01', 'closed/01', 'explore/01'],
  )

  // Map Views resolve goals, children, locations, and blockingKeys by TaskKey.
  const maps = mapViews(list, source, 'session-a')
  const emptyView = maps.find(view => view.key === 'empty/spec')!
  assert.equal(emptyView.goal, 'Draft spec goal.')
  assert.deepEqual(emptyView.wall, [])
  assert.deepEqual(emptyView.location, { kind: 'workspace-path', path: '.scratch/empty/spec.md' })

  const authView = maps.find(view => view.key === 'auth/spec')!
  assert.equal(authView.goal, 'Ship auth cleanly.')
  assert.deepEqual(
    authView.wall.map(card => ({
      key: card.key,
      kind: card.kind,
      group: card.group,
      location: card.location,
      blockingKeys: card.blockingKeys,
    })),
    [
      {
        key: 'auth/01',
        kind: 'task',
        group: 'ready',
        location: { kind: 'workspace-path', path: '.scratch/auth/issues/01-login.md' },
        blockingKeys: ['auth/02'],
      },
      {
        key: 'auth/10',
        kind: 'task',
        group: 'ready',
        location: { kind: 'workspace-path', path: '.scratch/auth/issues/10-audit.md' },
        blockingKeys: [],
      },
      {
        key: 'auth/02',
        kind: 'task',
        group: 'blocked',
        location: { kind: 'workspace-path', path: '.scratch/auth/issues/02-session.md' },
        blockingKeys: [],
      },
    ],
  )

  // Task Snapshot renders scoped display keys cleanly without #null.
  const snap = snapshotOf(list)
  assert.match(snap, /- auth\/spec Auth Spec \(spec, 0 of 3 Child Tasks closed\)/)
  assert.match(snap, /- auth\/01 Login \(in auth\/spec\)/)
  assert.match(snap, /- auth\/02 Session \(in auth\/spec\), blocked by auth\/01/)
  assert.doesNotMatch(snap, /#null/)
})

test('SQLite routes non-numeric Task Keys to additive text tables while keeping GitHub integer tables backward-compatible and legacy reads strictly read-only', async t => {
  const home = await tempHome()
  await mkdir(join(home, '.matt-deck'))
  const stateFile = join(home, '.matt-deck', 'deck.sqlite')

  // Legacy database created by an older Deck process: only integer tables, no
  // task_occupancies or task_reports.
  const legacy = new DatabaseSync(stateFile)
  legacy.exec(
    'CREATE TABLE occupancies (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, occupied_at INTEGER NOT NULL, PRIMARY KEY (source, task))',
  )
  legacy.exec(
    'CREATE TABLE reports (source TEXT NOT NULL, task INTEGER NOT NULL, session TEXT NOT NULL, reported_at INTEGER NOT NULL, result TEXT NOT NULL, evidence TEXT NOT NULL)',
  )
  legacy.prepare('INSERT INTO occupancies VALUES (?, ?, ?, ?)').run('acme/shop', 3, 'old-session', 1000)
  legacy
    .prepare('INSERT INTO reports VALUES (?, ?, ?, ?, ?, ?)')
    .run('acme/shop', 3, 'old-session', 1000, '旧汇报', JSON.stringify([{ text: 'ok', source: 'tests' }]))
  legacy.close()
  const beforeLegacyRead = await readFile(stateFile)

  // Read-only helpers read legacy GitHub rows and missing text-key tables
  // without creating tables, WAL files, or modifying bytes.
  assert.equal(readOccupancies(home, 'acme/shop', 2000).get('3')?.session, 'old-session')
  assert.equal(readOccupancies(home, 'local:/repo/.scratch', 2000).size, 0)
  assert.equal(readReports(home, 'acme/shop', '3', nameSession).length, 1)
  assert.deepEqual(readReports(home, 'local:/repo/.scratch', 'auth/01', nameSession), [])
  assert.deepEqual([...evidencedTasks(home, 'acme/shop')], ['3'])
  assert.deepEqual([...evidencedTasks(home, 'local:/repo/.scratch')], [])
  assert.deepEqual(await readFile(stateFile), beforeLegacyRead)
  assert.deepEqual(await readdir(join(home, '.matt-deck')), ['deck.sqlite'])

  // Writing both GitHub numeric keys and local scoped keys routes each to its
  // own table without cross-contamination.
  beat(home, 'sess-a', 5000, 'codex')
  beat(home, 'sess-b', 5000, 'claude-code')
  occupy(home, 'acme/shop', '5', 'sess-a', 5000, undefined)
  occupy(home, 'local:/repo/.scratch', 'auth/01', 'sess-a', 5000, undefined)
  occupy(home, 'local:/repo/.scratch', 'auth/02', 'sess-a', 5000, undefined)
  saveReport(home, 'acme/shop', '5', {
    session: 'sess-a',
    reportedAt: 5000,
    result: 'gh done',
    evidence: [{ text: 'pass', source: 'npm test' }],
  })
  saveReport(home, 'local:/repo/.scratch', 'auth/01', {
    session: 'sess-a',
    reportedAt: 5000,
    result: 'local done',
    evidence: [{ text: 'pass', source: 'npm test' }],
  })

  const db = new DatabaseSync(stateFile, { readOnly: true })
  t.after(() => db.close())
  const rowsOf = (sql: string) => db.prepare(sql).all().map(row => ({ ...row }))
  assert.deepEqual(rowsOf('SELECT source, task, typeof(task) AS kind, session FROM occupancies ORDER BY task'), [
    { source: 'acme/shop', task: 3, kind: 'integer', session: 'old-session' },
    { source: 'acme/shop', task: 5, kind: 'integer', session: 'sess-a' },
  ])
  assert.deepEqual(rowsOf('SELECT source, task, typeof(task) AS kind, session FROM task_occupancies ORDER BY task'), [
    { source: 'local:/repo/.scratch', task: 'auth/01', kind: 'text', session: 'sess-a' },
    { source: 'local:/repo/.scratch', task: 'auth/02', kind: 'text', session: 'sess-a' },
  ])
  assert.deepEqual(rowsOf('SELECT source, task, typeof(task) AS kind FROM reports ORDER BY task'), [
    { source: 'acme/shop', task: 3, kind: 'integer' },
    { source: 'acme/shop', task: 5, kind: 'integer' },
  ])
  assert.deepEqual(rowsOf('SELECT source, task, typeof(task) AS kind FROM task_reports ORDER BY task'), [
    { source: 'local:/repo/.scratch', task: 'auth/01', kind: 'text' },
  ])

  // Takeover, release, reports, evidence, and closed-only settlement work on
  // text-key tables (absent auth/02 stays held; explicitly closed auth/01 releases).
  const taken = occupy(home, 'local:/repo/.scratch', 'auth/02', 'sess-b', 5100, 'sess-a')
  assert.equal(taken.session, 'sess-b')
  const settled = settleOccupancies(
    home,
    'local:/repo/.scratch',
    [],
    5200,
    5200,
    new Set(['auth/01']),
  )
  assert.deepEqual([...settled.keys()], ['auth/02'])
  assert.equal(readOccupancies(home, 'local:/repo/.scratch', 5200).has('auth/01'), false)
  assert.equal(readOccupancies(home, 'local:/repo/.scratch', 5200).get('auth/02')?.session, 'sess-b')
  assert.equal(release(home, 'local:/repo/.scratch', 'auth/02', 'sess-b'), true)
  assert.equal(readOccupancies(home, 'local:/repo/.scratch', 5300).size, 0)
  assert.deepEqual([...evidencedTasks(home, 'local:/repo/.scratch')], ['auth/01'])
  assert.equal(readReports(home, 'local:/repo/.scratch', 'auth/01', nameSession)[0]?.result, 'local done')
})

test('createSourceCache isolates in-flight reads, cache entries and report identity across source binding switches', async () => {
  let resolveA!: (value: SourceRead) => void
  let rejectOldFail!: (error: Error) => void
  let onAStart: (() => void) | undefined
  let aReads = 0
  let bReads = 0
  const waitAStart = () =>
    new Promise<void>(resolve => {
      onAStart = resolve
    })

  const sourceA: SelectedTaskSource = {
    binding: 'github-issues',
    settleMode: 'missing-or-closed',
    source: {
      read: () => {
        aReads++
        return new Promise<SourceRead>((resolve, reject) => {
          resolveA = resolve
          rejectOldFail = reject
          onAStart?.()
          onAStart = undefined
        })
      },
      readOne: async () => {
        throw new TaskSourceError('failed', 'unused')
      },
    },
  }
  const sourceB: SelectedTaskSource = {
    binding: 'local-markdown:.scratch:/workspace/.scratch',
    settleMode: 'closed-only',
    source: {
      read: async () => {
        bReads++
        return { identity: 'local:/workspace/.scratch', tasks: [] }
      },
      readOne: async () => {
        throw new TaskSourceError('failed', 'unused')
      },
    },
  }

  let active: SelectedTaskSource = sourceA
  const cache = createSourceCache(async () => active, 15_000)

  // Start slow read on binding A, then switch config to binding B before A finishes.
  const started1 = waitAStart()
  const slowA = cache.read(false)
  await started1
  active = sourceB

  // A non-refresh read after the switch must NOT coalesce onto A's in-flight read.
  const freshB = await cache.read(false)
  assert.equal(freshB.binding, sourceB.binding)
  assert.equal(freshB.source.identity, 'local:/workspace/.scratch')
  assert.equal(aReads, 1)
  assert.equal(bReads, 1)

  // Late resolution of A must neither overwrite B's cache nor divert reports.
  resolveA({ identity: 'acme/shop', tasks: [] })
  await slowA
  assert.equal((await cache.read(false)).source.identity, 'local:/workspace/.scratch')
  assert.equal(bReads, 1)
  assert.equal(await cache.identityForReport(), 'local:/workspace/.scratch')

  // Switching back to A while a read on A fails late after switching again to B
  // must NOT clear B's cache.
  active = sourceA
  const started2 = waitAStart()
  const failingA = cache.read(true)
  await started2
  active = sourceB
  await cache.read(true)
  assert.equal(bReads, 2)
  rejectOldFail(new TaskSourceError('offline', 'offline'))
  await assert.rejects(failingA, /offline/)
  assert.equal((await cache.read(false)).source.identity, 'local:/workspace/.scratch')
  assert.equal(bReads, 2)

  // Switching while identityForReport() itself is awaiting an in-flight read
  // refuses to attribute the report to the superseded source.
  active = sourceA
  const started3 = waitAStart()
  const reportIdPromise = cache.identityForReport()
  await started3
  active = sourceB
  resolveA({ identity: 'acme/shop', tasks: [] })
  await assert.rejects(reportIdPromise, /Task Source changed/)

  // Even when NO read for B has started yet, a late read from A after switching
  // to B must NOT commit to cache or knownIdentity.
  active = sourceA
  const started4 = waitAStart()
  const orphanA = cache.read(true)
  await started4
  active = sourceB
  resolveA({ identity: 'acme/shop', tasks: [] })
  await orphanA
  assert.equal((await cache.read(false)).source.identity, 'local:/workspace/.scratch')
  assert.equal(bReads, 3)

  // A source whose root does not exist yet (identity === null) yields null
  // without caching a bogus identity.
  active = {
    binding: 'local-markdown:.scratch:missing',
    settleMode: 'closed-only',
    source: {
      read: async () => ({ identity: null, tasks: [] }),
      readOne: async () => {
        throw new TaskSourceError('failed', 'unused')
      },
    },
  }
  assert.equal(await cache.identityForReport(), null)
})
