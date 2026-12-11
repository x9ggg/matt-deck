// Behavioral tests for Local Markdown setup survey, custom path extraction,
// conflict detection, directory state inspection, and configure write validation
// through the Deck service MCP seam and Codex CLI seam (#169).
import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { test } from 'node:test'
import assert from 'node:assert/strict'

const SERVER = join(import.meta.dirname, '..', 'plugin', 'server', 'main.ts')
const CODEX_CLI = join(import.meta.dirname, '..', 'plugin', 'cli', 'codex.ts')
const CONFIGURE_SKILL = join(import.meta.dirname, '..', 'plugin', 'skills', 'configure', 'SKILL.md')
const exec = promisify(execFile)

const tempDir = async (prefix: string) => realpath(await mkdtemp(join(tmpdir(), prefix)))

const writeDoc = async (root: string, rel: string, content: string) => {
  const full = join(root, rel)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content)
  return full
}

const skill = async (dir: string, name: string) => {
  await writeDoc(dir, `${name}/SKILL.md`, `---\nname: ${name}\ndescription: ${name} skill.\n---\n`)
}

const startDeck = (cwd: string, home: string, host: 'claude-code' | 'codex' = 'claude-code') => {
  const child = spawn(process.execPath, [SERVER, '--host', host], {
    cwd,
    env: { ...process.env, HOME: home },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const pending = new Map<number, { resolve: (message: any) => void; reject: (error: Error) => void }>()
  let nextId = 1
  let exited: Error | undefined

  createInterface({ input: child.stdout }).on('line', line => {
    const message = JSON.parse(line)
    pending.get(message.id)?.resolve(message)
    pending.delete(message.id)
  })
  child.once('exit', (code, signal) => {
    exited = new Error(`Deck service exited (${code}${signal ? `, ${signal}` : ''})`)
    for (const waiter of pending.values()) {
      waiter.reject(exited)
    }
    pending.clear()
  })

  const request = (method: string, params?: object) =>
    new Promise<any>((resolve, reject) => {
      if (exited !== undefined) {
        reject(exited)
        return
      }
      const id = nextId++
      pending.set(id, { resolve, reject })
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    })

  return {
    listTools: async () => (await request('tools/list')).result.tools as any[],
    callTool: async (name: string, args: object = {}) =>
      (await request('tools/call', { name, arguments: args })).result,
    stop: () => {
      child.kill('SIGKILL')
    },
  }
}

test('deck_setup_survey prefills local-markdown with default .scratch or doc-confirmed .scratch without false conflicts', async t => {
  const user = await tempDir('deck-home-')

  // 1. Minimal `# Issue tracker: Local Markdown` doc -> defaults to `.scratch`.
  const minimal = await tempDir('deck-minimal-')
  await writeDoc(minimal, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live locally.\n')
  const minimalDeck = startDeck(minimal, user)
  t.after(minimalDeck.stop)

  const minSurvey = await minimalDeck.callTool('deck_setup_survey')
  assert.equal(minSurvey.isError, false)
  assert.deepEqual(minSurvey.structuredContent.taskSource, {
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'Local Markdown',
    type: 'local-markdown',
    path: '.scratch',
    pathSource: 'default',
    directoryState: 'missing',
  })
  assert.deepEqual(minSurvey.structuredContent.localMarkdown, {
    defaultPath: '.scratch',
    defaultDirectoryState: 'missing',
  })

  // 2. Standard Matt skills template with `.scratch`, concrete example feature
  // ticket, generic `<root>` placeholder, and unrelated `triage-labels.md` link.
  const standard = await tempDir('deck-standard-')
  await mkdir(join(standard, '.scratch'), { recursive: true })
  await writeDoc(
    standard,
    'docs/agents/issue-tracker.md',
    [
      '# Issue tracker: Local Markdown',
      '',
      'Issues and specs live as local Markdown files under `.scratch/`.',
      'See `docs/agents/triage-labels.md` for triage labels and `https://github.com/org/repo/issues/1` for format notes.',
      '',
      '## Layout',
      '- Specs: `.scratch/<feature>/spec.md`',
      '- Maps: `.scratch/<feature>/map.md`',
      '- Tickets: `.scratch/<feature>/issues/<NN>-<slug>.md`',
      '- Standalone tickets: `.scratch/issues/<NN>-<slug>.md`',
      '- Example: `.scratch/auth/issues/01-login.md`',
      '- Generic template notation: `<root>/<feature>/spec.md`',
      '',
    ].join('\n'),
  )
  const stdDeck = startDeck(standard, user)
  t.after(stdDeck.stop)

  const stdSurvey = await stdDeck.callTool('deck_setup_survey')
  assert.equal(stdSurvey.isError, false)
  assert.deepEqual(stdSurvey.structuredContent.taskSource, {
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'Local Markdown',
    type: 'local-markdown',
    path: '.scratch',
    pathSource: 'doc',
    pathEvidence: 'Issues and specs live as local Markdown files under `.scratch/`.',
    directoryState: 'ready',
  })
  assert.deepEqual(stdSurvey.structuredContent.localMarkdown, {
    defaultPath: '.scratch',
    defaultDirectoryState: 'ready',
  })

  // 3. Heading inside a fenced code block is ignored in favor of the real heading.
  const fenced = await tempDir('deck-fenced-')
  await writeDoc(
    fenced,
    'docs/agents/issue-tracker.md',
    [
      '```markdown',
      '# Issue tracker: Linear',
      '```',
      '',
      '# Issue tracker: Local Markdown',
      '',
      'Issues live locally.',
      '',
    ].join('\n'),
  )
  const fencedDeck = startDeck(fenced, user)
  t.after(fencedDeck.stop)

  const fencedSurvey = await fencedDeck.callTool('deck_setup_survey')
  assert.equal(fencedSurvey.structuredContent.taskSource.tracker, 'Local Markdown')
  assert.equal(fencedSurvey.structuredContent.taskSource.type, 'local-markdown')
  assert.equal(fencedSurvey.structuredContent.taskSource.path, '.scratch')
})

test('deck_setup_survey prefills a unique valid custom relative path with evidence across prose, layout, key-value, tree, and replacement wording', async t => {
  const user = await tempDir('deck-home-')

  const cases: { label: string; doc: string; expectedPath: string; evidenceMatch: RegExp; createDir?: boolean }[] = [
    {
      label: 'prose under custom directory',
      doc: '# Issue tracker: Local Markdown\n\nIssues and specs live as local Markdown files under `docs/tasks/`.\nSee `docs/agents/triage-labels.md`.\n',
      expectedPath: 'docs/tasks',
      evidenceMatch: /docs\/tasks\//,
      createDir: true,
    },
    {
      label: 'layout paths only',
      doc: '# Issue tracker: Local Markdown\n\n## Layout\n- Specs: `planning/work/<feature>/spec.md`\n- Tickets: `planning/work/<feature>/issues/<NN>-<slug>.md`\n',
      expectedPath: 'planning/work',
      evidenceMatch: /planning\/work\/<feature>\/spec\.md/,
    },
    {
      label: 'explicit key-value with spaces in path',
      doc: '# Issue tracker: Local Markdown\n\n- **Task directory**: `docs/local tasks/`\n',
      expectedPath: 'docs/local tasks',
      evidenceMatch: /Task directory/,
      createDir: true,
    },
    {
      label: 'fenced tree block',
      doc: [
        '# Issue tracker: Local Markdown',
        '',
        '```text',
        'work/specs/',
        '├── <feature>/',
        '│   ├── spec.md',
        '│   └── issues/',
        '│       └── <NN>-<slug>.md',
        '```',
        '',
      ].join('\n'),
      expectedPath: 'work/specs',
      evidenceMatch: /work\/specs\//,
    },
    {
      label: 'active prose replacing default',
      doc: '# Issue tracker: Local Markdown\n\nThis repo stores tasks under `docs/work/` instead of `.scratch/`.\n',
      expectedPath: 'docs/work',
      evidenceMatch: /docs\/work\//,
    },
    {
      label: 'standalone root issues layout',
      doc: '# Issue tracker: Local Markdown\n\nTickets live at `backlog/tasks/issues/<NN>-<slug>.md`.\n',
      expectedPath: 'backlog/tasks',
      evidenceMatch: /backlog\/tasks\/issues/,
    },
    {
      label: 'unquoted prose path with trailing sentence period',
      doc: '# Issue tracker: Local Markdown\n\nIssues live under docs/plain-tasks/.\n',
      expectedPath: 'docs/plain-tasks',
      evidenceMatch: /docs\/plain-tasks\//,
    },
  ]

  for (const each of cases) {
    const dir = await tempDir('deck-custom-')
    if (each.createDir) {
      await mkdir(join(dir, each.expectedPath), { recursive: true })
    }
    await writeDoc(dir, 'docs/agents/issue-tracker.md', each.doc)
    const deck = startDeck(dir, user)
    t.after(deck.stop)

    const surveyed = await deck.callTool('deck_setup_survey')
    assert.equal(surveyed.isError, false, each.label)
    const ts = surveyed.structuredContent.taskSource
    assert.equal(ts.type, 'local-markdown', each.label)
    assert.equal(ts.path, each.expectedPath, each.label)
    assert.equal(ts.pathSource, 'doc', each.label)
    assert.match(ts.pathEvidence, each.evidenceMatch, each.label)
    assert.equal(ts.directoryState, each.createDir ? 'ready' : 'missing', each.label)
    assert.equal('conflict' in ts, false, each.label)
  }
})

test('deck_setup_survey surfaces multiple-directory and invalid-path conflicts for user confirmation instead of guessing', async t => {
  const user = await tempDir('deck-home-')

  // 1. Two valid directories mentioned across prose and layout.
  const multi = await tempDir('deck-multi-')
  await mkdir(join(multi, '.scratch'), { recursive: true })
  await writeDoc(
    multi,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\nIssues live under `.scratch/`.\nSpecs live at `docs/tasks/<feature>/spec.md`.\n',
  )
  const multiDeck = startDeck(multi, user)
  t.after(multiDeck.stop)

  const multiRes = await multiDeck.callTool('deck_setup_survey')
  assert.deepEqual(multiRes.structuredContent.taskSource, {
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'Local Markdown',
    type: 'local-markdown',
    path: null,
    pathSource: null,
    conflict: {
      kind: 'multiple-doc-paths',
      candidates: [
        { path: '.scratch', evidence: 'Issues live under `.scratch/`.', directoryState: 'ready' },
        { path: 'docs/tasks', evidence: 'Specs live at `docs/tasks/<feature>/spec.md`.', directoryState: 'missing' },
      ],
    },
  })

  // 2. Two directories in one prose sentence (`A or B`).
  const proseOr = await tempDir('deck-prose-or-')
  await writeDoc(
    proseOr,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\nIssues live under `.scratch/` or `work/tasks/`.\n',
  )
  const proseOrDeck = startDeck(proseOr, user)
  t.after(proseOrDeck.stop)

  const proseOrRes = await proseOrDeck.callTool('deck_setup_survey')
  assert.equal(proseOrRes.structuredContent.taskSource.path, null)
  assert.equal(proseOrRes.structuredContent.taskSource.conflict.kind, 'multiple-doc-paths')
  assert.deepEqual(
    proseOrRes.structuredContent.taskSource.conflict.candidates.map((c: any) => c.path),
    ['.scratch', 'work/tasks'],
  )

  // 3. Only invalid path(s) in doc -> never prefilled, reported in conflict.invalidPaths.
  for (const [docLine, bad] of [
    ['Issues live under `../outside/`.', '../outside/'],
    ['Issues live under `/tmp/tasks`.', '/tmp/tasks'],
    ['Issues live under `~/tasks`.', '~/tasks'],
    ['Issues live under `.`.', '.'],
    ['Task directory: .', '.'],
    ['Task directory: ..', '..'],
    ['Issues live under `./.scratch`.', './.scratch'],
  ] as const) {
    const dir = await tempDir('deck-invalid-doc-')
    await writeDoc(dir, 'docs/agents/issue-tracker.md', `# Issue tracker: Local Markdown\n\n${docLine}\n`)
    const deck = startDeck(dir, user)
    t.after(deck.stop)

    const res = await deck.callTool('deck_setup_survey')
    const ts = res.structuredContent.taskSource
    assert.equal(ts.type, 'local-markdown', docLine)
    assert.equal(ts.path, null, docLine)
    assert.equal(ts.pathSource, null, docLine)
    assert.equal(ts.conflict.kind, 'invalid-doc-path', docLine)
    assert.equal(ts.conflict.defaultPath, '.scratch', docLine)
    assert.equal(ts.conflict.defaultDirectoryState, 'missing', docLine)
    assert.equal(ts.conflict.invalidPaths.length, 1, docLine)
    assert.equal(ts.conflict.invalidPaths[0].path, bad, docLine)
    assert.match(ts.conflict.invalidPaths[0].reason, /taskSource\.path/, docLine)
  }

  // 4. Mix of one valid path and one invalid path -> still ambiguous, both surfaced.
  const mixed = await tempDir('deck-mixed-')
  await writeDoc(
    mixed,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\n- Local: `docs/tasks/<feature>/spec.md`\n- Shared: `../shared-tasks/<feature>/spec.md`\n',
  )
  const mixedDeck = startDeck(mixed, user)
  t.after(mixedDeck.stop)

  const mixedRes = await mixedDeck.callTool('deck_setup_survey')
  assert.equal(mixedRes.structuredContent.taskSource.path, null)
  assert.equal(mixedRes.structuredContent.taskSource.conflict.kind, 'multiple-doc-paths')
  assert.deepEqual(
    mixedRes.structuredContent.taskSource.conflict.candidates.map((c: any) => c.path),
    ['docs/tasks'],
  )
  assert.equal(mixedRes.structuredContent.taskSource.conflict.invalidPaths.length, 1)
  assert.equal(mixedRes.structuredContent.taskSource.conflict.invalidPaths[0].path, '../shared-tasks')
})

test('deck_setup_survey surfaces conflicts between issue-tracker doc and existing config while staying silent when they match', async t => {
  const user = await tempDir('deck-home-')
  const baseSkill = { type: 'directory', path: '~/.agents/skills' }

  // 1. Local Markdown path conflict: existing `work/tasks` vs doc `docs/tasks`.
  const pathConflict = await tempDir('deck-conflict-path-')
  await mkdir(join(pathConflict, 'work', 'tasks'), { recursive: true })
  await writeDoc(
    pathConflict,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'local-markdown', path: 'work/tasks' }, skillSource: baseSkill }),
  )
  await writeDoc(pathConflict, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live under `docs/tasks/`.\n')
  const pathDeck = startDeck(pathConflict, user)
  t.after(pathDeck.stop)

  const pathRes = await pathDeck.callTool('deck_setup_survey')
  assert.deepEqual(pathRes.structuredContent.taskSource.conflict, {
    kind: 'existing-config',
    doc: {
      type: 'local-markdown',
      path: 'docs/tasks',
      pathSource: 'doc',
      pathEvidence: 'Issues live under `docs/tasks/`.',
      directoryState: 'missing',
    },
    existing: {
      type: 'local-markdown',
      path: 'work/tasks',
      directoryState: 'ready',
    },
  })
  assert.deepEqual(pathRes.structuredContent.localMarkdown, {
    defaultPath: '.scratch',
    defaultDirectoryState: 'missing',
    existingPath: 'work/tasks',
    existingDirectoryState: 'ready',
  })

  // 2. Existing custom path vs minimal Local Markdown doc (default `.scratch`).
  const defaultConflict = await tempDir('deck-conflict-default-')
  await writeDoc(
    defaultConflict,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'local-markdown', path: 'work/tasks' }, skillSource: baseSkill }),
  )
  await writeDoc(defaultConflict, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live locally.\n')
  const defaultDeck = startDeck(defaultConflict, user)
  t.after(defaultDeck.stop)

  const defaultRes = await defaultDeck.callTool('deck_setup_survey')
  assert.equal(defaultRes.structuredContent.taskSource.path, '.scratch')
  assert.deepEqual(defaultRes.structuredContent.taskSource.conflict, {
    kind: 'existing-config',
    doc: {
      type: 'local-markdown',
      path: '.scratch',
      pathSource: 'default',
      directoryState: 'missing',
    },
    existing: {
      type: 'local-markdown',
      path: 'work/tasks',
      directoryState: 'missing',
    },
  })

  // 3. Type conflict: existing `github-issues` vs doc `# Issue tracker: Local Markdown`.
  const ghToLocal = await tempDir('deck-conflict-gh2local-')
  await writeDoc(
    ghToLocal,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'github-issues' }, skillSource: baseSkill }),
  )
  await writeDoc(ghToLocal, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live locally.\n')
  const ghToLocalDeck = startDeck(ghToLocal, user)
  t.after(ghToLocalDeck.stop)

  const ghToLocalRes = await ghToLocalDeck.callTool('deck_setup_survey')
  assert.deepEqual(ghToLocalRes.structuredContent.taskSource.conflict, {
    kind: 'existing-config',
    doc: { type: 'local-markdown', path: '.scratch', pathSource: 'default', directoryState: 'missing' },
    existing: { type: 'github-issues' },
  })

  // 4. Reverse type conflict: existing `local-markdown` vs doc `# Issue tracker: GitHub`.
  const localToGh = await tempDir('deck-conflict-local2gh-')
  await mkdir(join(localToGh, '.scratch'), { recursive: true })
  await writeDoc(
    localToGh,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'local-markdown', path: '.scratch' }, skillSource: baseSkill }),
  )
  await writeDoc(localToGh, 'docs/agents/issue-tracker.md', '# Issue tracker: GitHub\n\nIssues live on GitHub.\n')
  const localToGhDeck = startDeck(localToGh, user)
  t.after(localToGhDeck.stop)

  const localToGhRes = await localToGhDeck.callTool('deck_setup_survey')
  assert.deepEqual(localToGhRes.structuredContent.taskSource, {
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'GitHub',
    type: 'github-issues',
    conflict: {
      kind: 'existing-config',
      doc: { type: 'github-issues' },
      existing: { type: 'local-markdown', path: '.scratch', directoryState: 'ready' },
    },
  })

  // 5. Matching existing config and doc -> no conflict.
  const matched = await tempDir('deck-matched-')
  await writeDoc(
    matched,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'local-markdown', path: 'docs/tasks' }, skillSource: baseSkill }),
  )
  await writeDoc(matched, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live under `docs/tasks/`.\n')
  const matchedDeck = startDeck(matched, user)
  t.after(matchedDeck.stop)

  const matchedRes = await matchedDeck.callTool('deck_setup_survey')
  assert.equal(matchedRes.structuredContent.taskSource.path, 'docs/tasks')
  assert.equal('conflict' in matchedRes.structuredContent.taskSource, false)

  // 6. Multiple doc paths with existing config includes `existing` in conflict.
  const multiWithExisting = await tempDir('deck-multi-existing-')
  await writeDoc(
    multiWithExisting,
    '.matt-deck/config.json',
    JSON.stringify({ taskSource: { type: 'local-markdown', path: 'tasks' }, skillSource: baseSkill }),
  )
  await writeDoc(
    multiWithExisting,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\nIssues live under `tasks/` or `archive/`.\n',
  )
  const multiWithExistingDeck = startDeck(multiWithExisting, user)
  t.after(multiWithExistingDeck.stop)

  const multiExistingRes = await multiWithExistingDeck.callTool('deck_setup_survey')
  assert.equal(multiExistingRes.structuredContent.taskSource.conflict.kind, 'multiple-doc-paths')
  assert.deepEqual(multiExistingRes.structuredContent.taskSource.conflict.existing, {
    type: 'local-markdown',
    path: 'tasks',
    directoryState: 'missing',
  })
})

test('deck_setup_survey detects ready, symlinked, missing, broken-symlink, not-directory, and unreadable directory states cleanly', async t => {
  const user = await tempDir('deck-home-')

  // Symlinked `.scratch` pointing to a real directory -> `ready`, even with no doc.
  const symlinked = await tempDir('deck-dir-symlink-')
  const externalTarget = await tempDir('deck-dir-target-')
  await symlink(externalTarget, join(symlinked, '.scratch'))
  const symDeck = startDeck(symlinked, user)
  t.after(symDeck.stop)
  const symRes = await symDeck.callTool('deck_setup_survey')
  assert.equal(symRes.structuredContent.taskSource, null)
  assert.deepEqual(symRes.structuredContent.localMarkdown, {
    defaultPath: '.scratch',
    defaultDirectoryState: 'ready',
  })

  // Broken symlink `.scratch` -> `broken-symlink`.
  const broken = await tempDir('deck-dir-broken-')
  await symlink(join(broken, 'does-not-exist'), join(broken, '.scratch'))
  await writeDoc(broken, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n')
  const brokenDeck = startDeck(broken, user)
  t.after(brokenDeck.stop)
  const brokenRes = await brokenDeck.callTool('deck_setup_survey')
  assert.equal(brokenRes.structuredContent.taskSource.directoryState, 'broken-symlink')
  assert.equal(brokenRes.structuredContent.localMarkdown.defaultDirectoryState, 'broken-symlink')

  // Regular file at default path (and file blocking parent segment) -> `not-directory`.
  const fileScratch = await tempDir('deck-dir-file-scratch-')
  await writeDoc(fileScratch, '.scratch', 'a regular file\n')
  await writeDoc(fileScratch, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n')
  const fileDeck = startDeck(fileScratch, user)
  t.after(fileDeck.stop)
  const fileRes = await fileDeck.callTool('deck_setup_survey')
  assert.equal(fileRes.structuredContent.taskSource.directoryState, 'not-directory')

  const parentFile = await tempDir('deck-dir-parent-file-')
  await writeDoc(parentFile, 'work', 'a file blocking work/tasks\n')
  await writeDoc(parentFile, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live under `work/tasks/`.\n')
  const parentDeck = startDeck(parentFile, user)
  t.after(parentDeck.stop)
  const parentRes = await parentDeck.callTool('deck_setup_survey')
  assert.equal(parentRes.structuredContent.taskSource.directoryState, 'not-directory')

  // Unreadable directory -> `unreadable` (skip under root where chmod 000 does not block reads).
  if (process.getuid?.() !== 0) {
    const locked = await tempDir('deck-dir-locked-')
    const secret = join(locked, 'private-tasks')
    await mkdir(secret)
    await chmod(secret, 0o000)
    t.after(() => chmod(secret, 0o700).catch(() => {}))
    await writeDoc(locked, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live under `private-tasks/`.\n')
    const lockedDeck = startDeck(locked, user)
    t.after(lockedDeck.stop)
    const lockedRes = await lockedDeck.callTool('deck_setup_survey')
    assert.equal(lockedRes.structuredContent.taskSource.directoryState, 'unreadable')
  }
})

test('deck_write_config exposes local-markdown validation errors, strips survey metadata, and works end-to-end on Claude Code and Codex without altering Skill Source ranking', async t => {
  const user = await tempDir('deck-home-')
  // Two copies of Matt skills: `~/.claude/skills` (not called by Codex) and
  // `~/.agents/skills` (called by Codex for both ask-matt and implement).
  await skill(join(user, '.claude', 'skills'), 'ask-matt')
  await skill(join(user, '.claude', 'skills'), 'implement')
  await skill(join(user, '.agents', 'skills'), 'ask-matt')
  await skill(join(user, '.agents', 'skills'), 'implement')

  const project = await tempDir('deck-e2e-local-')
  await writeDoc(project, 'docs/agents/issue-tracker.md', '# Issue tracker: Local Markdown\n\nIssues live under `docs/tasks/`.\n')

  const codexDeck = startDeck(project, user, 'codex')
  const claudeDeck = startDeck(project, user, 'claude-code')
  t.after(codexDeck.stop)
  t.after(claudeDeck.stop)

  // Tool descriptions advertise local-markdown support on both hosts.
  for (const deck of [codexDeck, claudeDeck]) {
    const listed = await deck.listTools()
    const surveyTool = listed.find(tool => tool.name === 'deck_setup_survey')
    const writeTool = listed.find(tool => tool.name === 'deck_write_config')
    assert.match(surveyTool.description, /local-markdown/)
    assert.match(writeTool.description, /local-markdown/)
    assert.match(writeTool.inputSchema.properties.config.description, /local-markdown/)
  }

  // Codex survey prefills Local Markdown AND keeps Codex Skill Source ranking intact.
  const codexSurvey = await codexDeck.callTool('deck_setup_survey')
  assert.equal(codexSurvey.structuredContent.host, 'codex')
  assert.equal(codexSurvey.structuredContent.taskSource.type, 'local-markdown')
  assert.equal(codexSurvey.structuredContent.taskSource.path, 'docs/tasks')
  assert.deepEqual(codexSurvey.structuredContent.skillSources, [
    { type: 'directory', path: '~/.agents/skills', hostCallsAskMatt: true, hostCallsImplement: true },
    { type: 'directory', path: '~/.claude/skills', hostCallsAskMatt: false, hostCallsImplement: false },
  ])

  // Specific validation errors returned clearly on invalid paths.
  const badCases: [unknown, RegExp][] = [
    ['', /non-empty relative path/],
    [' .scratch', /leading or trailing whitespace/],
    ['/tmp/tasks', /not an absolute path/],
    ['~/tasks', /not a home-relative/],
    ['../outside', /without "\." or "\.\." segments/],
    ['./.scratch', /without "\." or "\.\." segments/],
    ['docs\\tasks', /backslashes or drive prefixes/],
    ['docs//tasks', /empty path segments/],
    ['.scratch\nnext', /control characters/],
  ]
  for (const [badPath, pattern] of badCases) {
    const failed = await codexDeck.callTool('deck_write_config', {
      config: {
        taskSource: { type: 'local-markdown', path: badPath },
        skillSource: codexSurvey.structuredContent.skillSources[0],
      },
    })
    assert.equal(failed.isError, true, String(badPath))
    assert.match(failed.content[0].text, pattern, String(badPath))
  }

  // Initial write strips all survey metadata and normalizes trailing slash.
  const initialWrite = await codexDeck.callTool('deck_write_config', {
    config: {
      taskSource: { ...codexSurvey.structuredContent.taskSource, path: 'docs/tasks/' },
      skillSource: codexSurvey.structuredContent.skillSources[0],
    },
  })
  assert.equal(initialWrite.isError, false)
  assert.deepEqual(initialWrite.structuredContent, {
    taskSource: { type: 'local-markdown', path: 'docs/tasks' },
    skillSource: { type: 'directory', path: '~/.agents/skills' },
  })
  assert.deepEqual(JSON.parse(await readFile(join(project, '.matt-deck', 'config.json'), 'utf8')), {
    taskSource: { type: 'local-markdown', path: 'docs/tasks' },
    skillSource: { type: 'directory', path: '~/.agents/skills' },
  })

  // Re-run configuration from Claude Code host: replace path and verify survey reflects conflict with doc.
  const replaced = await claudeDeck.callTool('deck_write_config', {
    config: {
      taskSource: { type: 'local-markdown', path: 'work/custom' },
      skillSource: { type: 'directory', path: '~/.agents/skills' },
    },
    replace: true,
  })
  assert.equal(replaced.isError, false)
  assert.deepEqual(replaced.structuredContent.taskSource, { type: 'local-markdown', path: 'work/custom' })

  const afterRerun = await claudeDeck.callTool('deck_setup_survey')
  assert.equal(afterRerun.structuredContent.existing.configured, true)
  assert.deepEqual(afterRerun.structuredContent.existing.config.taskSource, {
    type: 'local-markdown',
    path: 'work/custom',
  })
  assert.equal(afterRerun.structuredContent.taskSource.conflict.kind, 'existing-config')
  assert.equal(afterRerun.structuredContent.taskSource.conflict.doc.path, 'docs/tasks')
  assert.equal(afterRerun.structuredContent.taskSource.conflict.existing.path, 'work/custom')
})

test('deck_setup_survey avoids false positives on shell commands, metadata tokens, prose words, relative issue examples, and fenced code blocks while catching lazy-in and 3+ comma-list paths', async t => {
  const user = await tempDir('deck-home-')

  // 1. Realistic Matt skills local Markdown template with backticked commands,
  // metadata prose (`Status:`, `## Comments`, Chinese prose), `Directory: per-feature`,
  // relative issue examples, and fenced markdown/sh examples -> uniquely `.scratch`.
  const realistic = await tempDir('deck-realistic-')
  await mkdir(join(realistic, '.scratch'), { recursive: true })
  await writeDoc(
    realistic,
    'docs/agents/issue-tracker.md',
    [
      '# Issue tracker: Local Markdown',
      '',
      'Issues and specs live as local Markdown files under `.scratch/` and `Status:` tracks triage state.',
      '',
      '## Conventions',
      '- Directory: per-feature',
      '- Create dir: `mkdir -p .scratch/<feature>/issues/`',
      '- Triage state for issues is stored in `Status:` near the top of each file.',
      '- Comments on issues are saved in `## Comments` at the bottom.',
      '- 任务分诊状态记录在 `Status:` 行中。',
      '- Blocking example: `Blocked by: auth/issues/01-login.md`',
      '- Relative example: `auth/issues/01-login.md`',
      '- Feature issues folder: `auth/issues/`',
      '- Triage labels: see `docs/agents/triage-labels.md`.',
      '',
      '```markdown',
      '# Ticket title',
      'Status: open',
      'Blocked by: ../other/issues/01-setup.md',
      '- Specs: `other/dir/<feature>/spec.md`',
      '```',
      '',
      '```sh',
      'mkdir -p tmp/other/<feature>/issues',
      '```',
      '',
    ].join('\n'),
  )
  const realisticDeck = startDeck(realistic, user)
  t.after(realisticDeck.stop)

  const realisticRes = await realisticDeck.callTool('deck_setup_survey')
  assert.deepEqual(realisticRes.structuredContent.taskSource, {
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'Local Markdown',
    type: 'local-markdown',
    path: '.scratch',
    pathSource: 'doc',
    pathEvidence: 'Issues and specs live as local Markdown files under `.scratch/` and `Status:` tracks triage state.',
    directoryState: 'ready',
  })

  // 2. Shell command with custom path (`git add docs/tasks/<feature>/spec.md`)
  // extracts `docs/tasks`, never `"git add docs/tasks"`.
  const shellCmd = await tempDir('deck-shell-cmd-')
  await writeDoc(
    shellCmd,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\n- Commit with `git add docs/tasks/<feature>/spec.md`\n',
  )
  const shellDeck = startDeck(shellCmd, user)
  t.after(shellDeck.stop)

  const shellRes = await shellDeck.callTool('deck_setup_survey')
  assert.equal(shellRes.structuredContent.taskSource.path, 'docs/tasks')
  assert.equal(shellRes.structuredContent.taskSource.pathSource, 'doc')
  assert.equal('conflict' in shellRes.structuredContent.taskSource, false)

  // 3. Lazy `in` phrases before `under`, bare backticked prose words (`git`),
  // unquoted slash-pairs (`plain/markdown`), and prefix-contrast clauses all resolve cleanly.
  for (const [line, expected] of [
    ['Issues and specs live in this repository under `docs/tasks/`.', 'docs/tasks'],
    ['Issues are stored in Markdown files under `docs/tasks/`.', 'docs/tasks'],
    ['Issues are tracked in `git` under `docs/tasks/`.', 'docs/tasks'],
    ['Issues are stored in plain/markdown files under `docs/tasks/`.', 'docs/tasks'],
    ['Instead of `.scratch/`, issues live under `docs/work/`.', 'docs/work'],
    ['Instead of GitHub Issues, this repo stores tasks under `docs/work/`.', 'docs/work'],
    ['Rather than `.scratch/`, tasks are stored in `docs/work/`.', 'docs/work'],
    ['而不是 `.scratch/`，任务存放在 `docs/work/`。', 'docs/work'],
  ] as const) {
    const dir = await tempDir('deck-lazy-in-')
    await writeDoc(dir, 'docs/agents/issue-tracker.md', `# Issue tracker: Local Markdown\n\n${line}\n`)
    const deck = startDeck(dir, user)
    t.after(deck.stop)

    const res = await deck.callTool('deck_setup_survey')
    assert.equal(res.structuredContent.taskSource.path, expected, line)
    assert.equal(res.structuredContent.taskSource.pathSource, 'doc', line)
    assert.equal('conflict' in res.structuredContent.taskSource, false, line)
  }

  // 4. Relative example `auth/issues/01-login.md` and fenced ticket examples
  // beside custom `docs/tasks/` do not cause false conflicts.
  const customWithExamples = await tempDir('deck-custom-examples-')
  await writeDoc(
    customWithExamples,
    'docs/agents/issue-tracker.md',
    [
      '# Issue tracker: Local Markdown',
      '',
      'Issues live under `docs/tasks/`.',
      '- Relative example: `auth/issues/01-login.md`',
      '- Blocking example: `Blocked by: auth/issues/01-login.md`',
      '',
      '```markdown',
      'Blocked by: ../other/issues/01-setup.md',
      '- Specs: `other/dir/<feature>/spec.md`',
      '```',
      '',
    ].join('\n'),
  )
  const customExDeck = startDeck(customWithExamples, user)
  t.after(customExDeck.stop)

  const customExRes = await customExDeck.callTool('deck_setup_survey')
  assert.equal(customExRes.structuredContent.taskSource.path, 'docs/tasks')
  assert.equal(customExRes.structuredContent.taskSource.pathSource, 'doc')
  assert.equal('conflict' in customExRes.structuredContent.taskSource, false)

  // 5. Three comma-separated directories trigger `multiple-doc-paths` with all 3 candidates.
  const threeDirs = await tempDir('deck-three-dirs-')
  await writeDoc(
    threeDirs,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\nIssues live under `tasks/`, `specs/`, and `archive/`.\n',
  )
  const threeDeck = startDeck(threeDirs, user)
  t.after(threeDeck.stop)

  const threeRes = await threeDeck.callTool('deck_setup_survey')
  assert.equal(threeRes.structuredContent.taskSource.path, null)
  assert.equal(threeRes.structuredContent.taskSource.conflict.kind, 'multiple-doc-paths')
  assert.deepEqual(
    threeRes.structuredContent.taskSource.conflict.candidates.map((c: any) => c.path),
    ['tasks', 'specs', 'archive'],
  )
})

test('configure skill and Codex-generated matt-deck-configure cover Local Markdown, custom paths, conflicts, and GitHub Issues including re-run switching', async () => {
  const user = await tempDir('deck-codex-home-')
  await exec(process.execPath, [CODEX_CLI, 'install'], { env: { ...process.env, HOME: user } })

  const codexSkill = await readFile(join(user, '.agents', 'skills', 'matt-deck-configure', 'SKILL.md'), 'utf8')
  assert.ok(codexSkill.includes(CONFIGURE_SKILL), codexSkill)

  const skillText = await readFile(CONFIGURE_SKILL, 'utf8')
  assert.match(skillText, /github-issues/)
  assert.match(skillText, /local-markdown/)
  assert.match(skillText, /\.scratch/)
  assert.match(skillText, /multiple-doc-paths/)
  assert.match(skillText, /invalid-doc-path/)
  assert.match(skillText, /existing-config/)
  assert.match(skillText, /Local Markdown/)
})

test('deck_setup_survey computes deterministic taskSourceDecision and skillSourceChoices across first-run, re-run, conflicts, and Codex host matching', async t => {
  const user = await tempDir('deck-decisions-home-')
  const claudeSkills = join(user, '.claude', 'skills')
  const codexSkills = join(user, '.agents', 'skills')
  await skill(claudeSkills, 'ask-matt')
  await skill(claudeSkills, 'implement')
  await skill(codexSkills, 'ask-matt')
  await skill(codexSkills, 'implement')

  // 1. First-run GitHub prefill -> auto-adopt, non-Codex choices list in discovery order.
  const ghFirst = await tempDir('deck-dec-gh-first-')
  await writeDoc(ghFirst, 'docs/agents/issue-tracker.md', '# Issue tracker: GitHub\n')
  const ghFirstDeck = startDeck(ghFirst, user, 'claude-code')
  t.after(ghFirstDeck.stop)
  const ghFirstSurvey = (await ghFirstDeck.callTool('deck_setup_survey')).structuredContent
  assert.deepEqual(ghFirstSurvey.taskSourceDecision, {
    kind: 'auto-adopt',
    doc: 'docs/agents/issue-tracker.md',
    value: { type: 'github-issues' },
  })
  assert.equal(ghFirstSurvey.skillSourceChoices[0].isRecommended, true)
  assert.equal(ghFirstSurvey.skillSourceChoices[0].isExisting, false)

  // 2. Re-run on GitHub Issues project -> ask-rerun with github-issues recommended;
  // on Codex where existing ~/.claude/skills calls neither ask-matt nor implement
  // while ~/.agents/skills calls both, ~/.agents/skills is recommended first and
  // existing ~/.claude/skills stays marked isExisting.
  const ghRerun = await tempDir('deck-dec-gh-rerun-')
  await writeDoc(ghRerun, 'docs/agents/issue-tracker.md', '# Issue tracker: GitHub\n')
  await writeDoc(
    ghRerun,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'github-issues' },
      skillSource: { type: 'directory', path: '~/.claude/skills' },
    }),
  )
  const ghRerunCodex = startDeck(ghRerun, user, 'codex')
  t.after(ghRerunCodex.stop)
  const ghRerunSurvey = (await ghRerunCodex.callTool('deck_setup_survey')).structuredContent
  assert.deepEqual(ghRerunSurvey.taskSourceDecision, {
    kind: 'ask-rerun',
    doc: 'docs/agents/issue-tracker.md',
    recommended: { type: 'github-issues' },
  })
  assert.equal(ghRerunSurvey.skillSourceChoices[0].path, '~/.agents/skills')
  assert.equal(ghRerunSurvey.skillSourceChoices[0].isRecommended, true)
  assert.equal(ghRerunSurvey.skillSourceChoices[0].isExisting, false)
  const existingChoice = ghRerunSurvey.skillSourceChoices.find((c: any) => c.path === '~/.claude/skills')
  assert.ok(existingChoice !== undefined)
  assert.equal(existingChoice.isExisting, true)
  assert.equal(existingChoice.isRecommended, false)

  // 3. Re-run where existing Skill Source is not on disk -> appended on Codex
  // when a callable candidate exists, and placed first on Claude Code.
  const missingExisting = await tempDir('deck-dec-missing-skill-')
  await writeDoc(
    missingExisting,
    '.matt-deck/config.json',
    JSON.stringify({
      taskSource: { type: 'local-markdown', path: '.scratch' },
      skillSource: { type: 'plugin', name: 'uninstalled-skills' },
    }),
  )
  const missingCodex = startDeck(missingExisting, user, 'codex')
  const missingClaude = startDeck(missingExisting, user, 'claude-code')
  t.after(missingCodex.stop)
  t.after(missingClaude.stop)
  const missingCodexSurvey = (await missingCodex.callTool('deck_setup_survey')).structuredContent
  const missingClaudeSurvey = (await missingClaude.callTool('deck_setup_survey')).structuredContent
  assert.equal(missingCodexSurvey.skillSourceChoices[0].path, '~/.agents/skills')
  assert.equal(missingCodexSurvey.skillSourceChoices.at(-1).name, 'uninstalled-skills')
  assert.equal(missingCodexSurvey.skillSourceChoices.at(-1).isExisting, true)
  assert.equal(missingClaudeSurvey.skillSourceChoices[0].name, 'uninstalled-skills')
  assert.equal(missingClaudeSurvey.skillSourceChoices[0].isRecommended, true)

  // 4. multiple-doc-paths conflict prioritizes ready directory over missing directory,
  // and prioritizes matching existing config path when present.
  const multiDir = await tempDir('deck-dec-multi-')
  await mkdir(join(multiDir, 'docs', 'tasks'), { recursive: true })
  await writeDoc(
    multiDir,
    'docs/agents/issue-tracker.md',
    '# Issue tracker: Local Markdown\n\nIssues live under `.scratch/` or `docs/tasks/`.\n',
  )
  const multiDeck = startDeck(multiDir, user, 'claude-code')
  t.after(multiDeck.stop)
  const multiSurvey = (await multiDeck.callTool('deck_setup_survey')).structuredContent
  assert.equal(multiSurvey.taskSourceDecision.kind, 'ask-conflict')
  assert.deepEqual(multiSurvey.taskSourceDecision.recommended, { type: 'local-markdown', path: 'docs/tasks' })

  // 5. Unsupported tracker -> stop-unsupported; no tracker doc with ready .scratch -> ask-choose-type recommending local-markdown.
  const linearDir = await tempDir('deck-dec-linear-')
  await writeDoc(linearDir, 'docs/agents/issue-tracker.md', '# Issue tracker: Linear\n')
  const linearDeck = startDeck(linearDir, user, 'claude-code')
  t.after(linearDeck.stop)
  assert.deepEqual((await linearDeck.callTool('deck_setup_survey')).structuredContent.taskSourceDecision, {
    kind: 'stop-unsupported',
    doc: 'docs/agents/issue-tracker.md',
    tracker: 'Linear',
  })

  const scratchReadyDir = await tempDir('deck-dec-scratch-ready-')
  await mkdir(join(scratchReadyDir, '.scratch'), { recursive: true })
  const scratchReadyDeck = startDeck(scratchReadyDir, user, 'claude-code')
  t.after(scratchReadyDeck.stop)
  const scratchReadySurvey = (await scratchReadyDeck.callTool('deck_setup_survey')).structuredContent
  assert.deepEqual(scratchReadySurvey.taskSourceDecision, {
    kind: 'ask-choose-type',
    doc: null,
    recommendedType: 'local-markdown',
    recommendedLocalPath: '.scratch',
    recommendedLocalDirectoryState: 'ready',
  })
})
