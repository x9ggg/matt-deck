// The Mod under the engine's test kit. The hooks registered on `on` stand for
// the engine beneath the Mod: the Deck service (`mcp.*`), panes, the clock,
// turns, tool calls and the session.
import { expect, mock, test } from 'claude-code/testing'
import type { Engine, MockClock } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE = 'matt-deck'
const SERVER = 'plugin:matt-deck:deck'
const PLUGIN_ROOT = '/plugins/matt-deck'
const WORKSPACE = '/work/shop'

const CONFIGURED = {
  configured: true,
  workspace: WORKSPACE,
  config: {
    taskSource: { type: 'github-issues' },
    skillSource: { type: 'plugin', name: 'mattpocock-skills' },
  },
}

type Answer = {
  structuredContent?: unknown
  isError: boolean
  text?: string
  content?: { type: string; text?: string }[]
}

// A Task as `deck_tasks` lists it. Unless told otherwise it declares a
// Blocking Edge to each of its blockers and to nothing else, and its
// occupant is a Claude Code Session, cut short as the Deck service does.
const task = (
  number: number,
  title: string,
  more: { blockers?: number[]; occupant?: string; [field: string]: unknown } = {},
) => ({
  number,
  title,
  isOpen: true,
  labels: [] as string[],
  parent: null as number | null,
  blockers: [] as number[],
  blockedBy: more.blockers ?? ([] as number[]),
  closedAt: null as string | null,
  occupant: null as string | null,
  occupantHost: more.occupant === undefined ? null : 'claude-code',
  occupantShort: more.occupant?.slice(0, 8) ?? null,
  isOrphaned: false,
  hasEvidence: false,
  ...more,
})

// The Claude Code Session `session` holding a Task, as `deck_occupy` names it.
const heldBy = (session: string) => ({ occupant: session, occupantHost: 'claude-code', occupantShort: session.slice(0, 8) })

const spec = (number: number, title: string, children: number[], progress: object, more: Parameters<typeof task>[2] = {}) => ({
  ...task(number, title, more),
  kind: 'spec',
  isPendingCloseout: false,
  group: 'ready',
  children,
  progress,
  closeoutPrompt: null,
  ...more,
})

// 12:00 on 2026-11-12, when the tests read the Task Source.
const NOW = Date.UTC(2026, 10, 12, 12, 0)

const tasks = (lists: {
  containers?: object[]
  ready?: object[]
  inProgress?: object[]
  blocked?: object[]
  done?: object[]
  doneTotal?: number
  diagnostics?: object[]
}) => ({
  isError: false,
  structuredContent: {
    ok: true,
    fetchedAt: NOW,
    // Executable as the Deck service says it is, unless the test says
    // otherwise: a ready Task or one in progress, never a Spec or Map.
    containers: (lists.containers ?? []).map(each => ({ isExecutable: false, ...each })),
    groups: {
      ready: (lists.ready ?? []).map(each => ({ isExecutable: true, ...each })),
      inProgress: (lists.inProgress ?? []).map(each => ({ isExecutable: true, ...each })),
      blocked: (lists.blocked ?? []).map(each => ({ isExecutable: false, ...each })),
      done: (lists.done ?? []).map(each => ({ isExecutable: false, ...each })),
    },
    ...(lists.doneTotal === undefined ? {} : { doneTotal: lists.doneTotal }),
    ...(lists.diagnostics === undefined ? {} : { diagnostics: lists.diagnostics }),
  },
})

// The project of the examples in `docs/pane-layout.md`, cut short.
const PROJECT = tasks({
  containers: [
    spec(1, '规格：里程碑一，Claude Code 上的 Matt Deck 闭环', [2, 3, 5, 7], { closed: 1, inProgress: 0, total: 4 }),
    spec(30, '已经关闭的规格', [], { closed: 0, inProgress: 0, total: 0 }, { isOpen: false }),
  ],
  ready: [task(3, 'Pane 布局设计', { labels: ['ready-for-human'], parent: 1 })],
  blocked: [
    task(5, '任务列表：按分组展示 Task', { labels: ['ready-for-agent'], parent: 1, blockers: [3] }),
    task(7, 'Map View', { labels: ['ready-for-agent'], parent: 1, blockers: [3, 5] }),
  ],
  done: [
    task(15, '配置技能', { isOpen: false, labels: ['ready-for-agent'], closedAt: '2026-11-11T14:07:00Z' }),
    task(2, '骨架：Configured Project 里出现 Pane', { isOpen: false, parent: 1, closedAt: '2026-11-11T05:40:00Z' }),
  ],
})

// A Task as `deck_task` reads it, after the examples in `docs/pane-layout.md`.
const DETAILS: Record<number, object> = {
  7: {
    number: 7,
    title: 'Map View',
    isOpen: true,
    closedAt: null,
    updatedAt: '2026-11-11T09:00:00Z',
    labels: ['ready-for-agent'],
    assignees: [],
    url: 'https://github.com/acme/shop/issues/7',
    description: '在 Pane 里展示一个 Spec 的 Child Task 和它们的阻塞关系。',
    acceptance: [
      { text: '树按 Blocking Edge 缩进', isChecked: true },
      { text: '可以从树钻进 Task 详情', isChecked: false },
    ],
  },
  15: {
    number: 15,
    title: '配置技能',
    isOpen: false,
    closedAt: '2026-11-11T14:07:00Z',
    updatedAt: '2026-11-11T14:07:00Z',
    labels: ['ready-for-agent'],
    assignees: ['octocat'],
    url: 'https://github.com/acme/shop/issues/15',
    description: '首次配置一个项目。',
    acceptance: [],
  },
}

const detailOf = (number: number, reports: object[] = []): Answer => ({
  isError: false,
  structuredContent: {
    ok: true,
    reports,
    task: DETAILS[number] ?? {
      number,
      title: `Task ${number}`,
      isOpen: true,
      closedAt: null,
      updatedAt: '2026-11-11T09:00:00Z',
      labels: [],
      assignees: [],
      url: `https://github.com/acme/shop/issues/${number}`,
      description: '',
      acceptance: [],
    },
  },
})

// The skills of the examples in `docs/pane-layout.md`, in a directory Skill
// Source.
const SKILL = (name: string, description: string) => ({
  name,
  call: `/${name}`,
  description,
  path: `~/.claude/skills/${name}/SKILL.md`,
})
const SKILLS: Answer = {
  isError: false,
  structuredContent: {
    ok: true,
    source: { type: 'directory', path: '~/.claude/skills' },
    skills: [
      SKILL('implement', '开始做一个 Task。'),
      SKILL('ask-matt', '问下一步该做什么。'),
      SKILL('tdd', '先写测试，再写实现。'),
      SKILL('wayfinder', '为不清晰的大工作建立 Map。'),
    ],
  },
}
const DIRECTORY = {
  ...CONFIGURED,
  config: { ...CONFIGURED.config, skillSource: { type: 'directory', path: '~/.claude/skills' } },
}

// A skill as `deck_skill` reads it, from what `deck_skills` lists.
const skillTextOf = (skills: Answer, name: string): Answer => ({
  isError: false,
  structuredContent: {
    ok: true,
    skill: {
      ...(skills.structuredContent as { skills: { name: string }[] }).skills.find(skill => skill.name === name),
      text: `# ${name}\n\n原文。\n`,
    },
  },
})

// What `deck_ask` answers for the `count`th Recommendation Request.
const asked = (count: number): Answer => ({
  isError: false,
  structuredContent: {
    ok: true,
    requestId: `request-${count}`,
    command: 'mattpocock-skills:ask-matt',
    args: `Matt Deck Recommendation Request request-${count}. 快照 ${count}`,
  },
})

// The Recommendation of the examples in `docs/pane-layout.md`, as
// `deck_recommendation` reads it.
const RECOMMENDED: Answer = {
  isError: false,
  structuredContent: {
    found: true,
    recommendation: {
      task: 3,
      nextStep: '先画停靠在侧边的线框图，再画输入框上方的。',
      skill: '/prototype',
      reason: '它挡着 #5、#7、#8，放开 10 个 Task。',
      blockers: '',
    },
  },
}

// A turn of the main loop starting with `text`, and ending with `answer`.
const turnStart = ($: Engine, turnId: string, text = '你好') => $.turn.start({ text, turnId })
const turnEnd = ($: Engine, turnId: string, answer = '') =>
  $.turn.complete({ answer, durationMs: 1, isAborted: false, turnId, reason: 'answer' })

// The clock of the fake engine the current test made.
let clock: MockClock

// A fake engine: the Deck service answering `deck_config` with `config`, or
// out of reach when there is none, and `deck_tasks` with what `tasks` gives
// at each call; a clock that moves only when the test moves it; and a pane
// list kept the way the engine keeps it. On a narrow terminal the first,
// unasked open leaves the pane open but undrawn. Returns what the Mod did.
// What this fake Deck service's deck_occupy answers its arguments, `occupy`
// answering for a Session and a Task: given a reference, it plays the
// service's reading only for a first word that begins with a Task's number,
// `#12` or `12`, which it names in the answer, and answers any other
// reference, a link included, as referring to none. How the service reads a
// reference is tested on the service.
const occupiedBy = (args: Record<string, unknown>, occupy: (session: string, task: any) => Answer): Answer => {
  if (args.reference === undefined) return occupy(args.session as string, args.task)
  const number = /^#?(\d+)/.exec((args.reference as string).trim())?.[1]
  if (number === undefined) {
    return { isError: false, structuredContent: { ok: false, failure: { kind: 'no-reference', message: 'refers to no Task' } } }
  }
  const answer = occupy(args.session as string, Number(number))
  return { ...answer, structuredContent: { task: Number(number), ...(answer.structuredContent as object) } }
}

const engine = (
  on: On,
  {
    config,
    tasks = () => PROJECT,
    map = () => ({ isError: false, structuredContent: { ok: false, failure: { kind: 'failed', message: 'not mocked' } } }),
    detail = task => detailOf(task as number),
    isNarrow = false,
    skills = () => SKILLS,
    skillText = name => skillTextOf(skills() as Answer, name),
    draft = '',
    canFill = true,
    waitFor = () => undefined,
    connecting = () => undefined,
    onSessionId,
    onOpen,
    ask = asked,
    recommendation = () => ({ isError: false, structuredContent: { found: false } }),
    occupy = session => ({ isError: false, structuredContent: { ok: true, occupied: true, ...heldBy(session) } }),
    occupyRaw,
    release = () => ({ isError: false, structuredContent: { ok: true, released: true } }),
    execute = task =>
      ((skills() as Answer).structuredContent as any)?.skills?.some((skill: any) => skill.name === 'implement')
        ? { isError: false, structuredContent: { ok: true, prompt: executedBy(task as number) } }
        : { isError: false, structuredContent: { ok: false, failure: { kind: 'unknown-skill', message: 'the Skill Source has no skill named implement' } } },
    isDropped = () => false,
    run = () => ({ exitCode: 0, stdout: '', stderr: '' }),
  }: {
    config: Answer | Promise<Answer> | (() => Answer | Promise<Answer>) | undefined
    tasks?: () => Answer | Promise<Answer>
    map?: (args: Record<string, unknown>) => Answer | Promise<Answer>
    detail?: (task: any) => Answer | Promise<Answer>
    isNarrow?: boolean
    skills?: () => Answer | Promise<Answer>
    skillText?: (name: string) => Answer | Promise<Answer>
    // What the prompt box holds, and whether the host lets it be filled.
    draft?: string
    canFill?: boolean
    // What a call of a tool waits on before it answers, as a call does that
    // a permission hook keeps waiting.
    waitFor?: (tool: string) => Promise<void> | undefined
    // What a connection to the Deck service waits on before it is made.
    connecting?: () => Promise<void> | undefined
    // What `$.session.id()` waits on before answering, for testing post-call races.
    onSessionId?: () => Promise<void> | undefined
    // What `$.ui.open()` waits on before answering, for testing navigation races.
    onOpen?: (e: { id: string; rows?: number }) => Promise<void> | undefined
    // What `deck_ask` answers at its `count`th call, and `deck_recommendation`
    // for a request.
    ask?: (count: number) => Answer | Promise<Answer>
    recommendation?: (requestId: string) => Answer | Promise<Answer>
    // What `deck_occupy` answers for a Session and a Task, or raw arguments.
    occupy?: (session: string, task: any) => Answer | Promise<Answer>
    occupyRaw?: (args: Record<string, unknown>) => Answer | Promise<Answer>
    // What `deck_release` answers for a Task.
    release?: (task: any) => Answer | Promise<Answer>
    // What `deck_execute` answers for a Task: by default its Execute Prompt
    // as this fake Deck service writes it where the Skill Source holds
    // implement, else why not.
    execute?: (task: any) => Answer | Promise<Answer>
    // Whether a hook beneath stops a prompt sent with `text`.
    isDropped?: (text: string) => boolean
    // What a command the Mod runs on the host ends with; one that throws
    // could not start or outlasted its time.
    run?: (argv: readonly string[]) => { exitCode: number; stdout: string; stderr: string }
  },
) => {
  const seen = {
    opened: [] as string[],
    // The tool calls that reached the engine, as the Mod passed them on.
    tools: [] as Record<string, unknown>[],
    // The rows each open asked for, `undefined` where it asked for none.
    openedRows: [] as (number | undefined)[],
    closed: [] as string[],
    calls: [] as { server: string; tool: string; args?: Record<string, unknown> }[],
    clock: undefined as unknown as MockClock,
    filled: [] as { text: string; mode: string }[],
    copied: [] as string[],
    toasts: [] as string[],
    // The commands the Mod ran, as the person typing them.
    ran: [] as { command: string; args: string }[],
    // The commands the Mod ran on the host, with how it ran them.
    processes: [] as { argv: readonly string[]; init?: { env?: Record<string, string>; timeoutMs?: number } }[],
    // The id `$.session.id()` answers: a /clear moves it on.
    sessionId: 'a1b2c3d4-session',
    // Widening the terminal places a previously undrawn Pane, without ui.open.
    widen: () => void (panes = panes.map(pane => ({ ...pane, isPlaced: true }))),
    narrow: () => void (panes = panes.map(pane => ({ ...pane, isPlaced: false }))),
  }
  let asks = 0
  let panes: { id: string; isPlaced: boolean }[] = []

  seen.clock = mock.clock(on, { now: NOW })
  clock = seen.clock
  on('session.id', () => {
    const waiting = onSessionId?.()
    if (waiting !== undefined) {
      return waiting.then(() => ({ value: seen.sessionId }))
    }

    return { value: seen.sessionId }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('mcp.connect', async () => {
    await connecting()

    return {
      value:
        config === undefined
          ? { isConnected: false, reason: 'failed', message: 'The deck server failed to start.' }
          : { isConnected: true, server: SERVER },
    }
  })
  on('mcp.call', async (_, e) => {
    seen.calls.push(e)
    await waitFor(e.tool)
    const answer =
      e.tool === 'deck_tasks'
        ? await tasks()
        : e.tool === 'deck_map'
          ? await map(e.args!)
          : e.tool === 'deck_task'
            ? await detail(e.args!.number ?? e.args!.task)
            : e.tool === 'deck_skills'
              ? await skills()
              : e.tool === 'deck_skill'
                ? await skillText(e.args!.name as string)
                : e.tool === 'deck_ask'
                  ? await ask(++asks)
                  : e.tool === 'deck_recommendation'
                    ? await recommendation(e.args!.requestId as string)
                    : e.tool === 'deck_occupy'
                      ? occupyRaw !== undefined
                        ? await occupyRaw(e.args!)
                        : occupiedBy(e.args!, (s, t) => occupy(s, t) as Answer)
                      : e.tool === 'deck_release'
                        ? await release(e.args!.task)
                        : e.tool === 'deck_execute'
                          ? await execute(e.args!.task)
                          : typeof config === 'function'
                            ? await config()
                            : await config!

    return {
      value: {
        // As the host relays it: the result as text, no structuredContent.
        content: answer.content ?? [{ type: 'text', text: answer.text ?? JSON.stringify(answer.structuredContent) }],
        isError: answer.isError,
      },
    }
  })
  on('ui.open', (_, e) => {
    const finish = () => {
      const isPlaced = !(isNarrow && seen.opened.length === 0)
      seen.opened.push(e.id)
      seen.openedRows.push(e.rows)
      panes = [...panes.filter(pane => pane.id !== e.id), { id: e.id, isPlaced }]

      return { value: isPlaced ? { isPlaced } : { isPlaced, reason: 'narrow' } }
    }
    const waiting = onOpen?.(e)

    return waiting === undefined ? finish() : waiting.then(finish)
  })
  on('ui.close', (_, e) => {
    seen.closed.push(e.id)
    panes = panes.filter(pane => pane.id !== e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: panes.map(({ id, isPlaced }) => ({ id, title: id, isShown: isPlaced, isFocused: false, isPlaced })),
  }))
  // The focus event names the Mod's plugin: answered for any plugin.
  on('ui.focus', { plugin: '*' }, () => ({}))
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('prompt.fill', (_, e) => {
    if (!canFill) {
      return { isFilled: false, refusal: 'no_composer' }
    }
    seen.filled.push({ text: e.text, mode: e.mode })

    return { isFilled: true }
  })
  on('ui.copy', (_, e) => {
    seen.copied.push(e.text)

    return { value: { isCopied: true } }
  })
  on('ui.toast', (_, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('prompt.submit', (_, e) => (isDropped(e.text) ? { drop: '不发' } : { text: e.text }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', (_, e) => {
    seen.tools.push(e)

    return { result: {} }
  })
  on('command.run', (_, e) => {
    seen.ran.push({ command: e.command, args: e.args })

    return { text: '' }
  })
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('process.hookEnv', () => ({ value: { CLAUDE_PLUGIN_ROOT: PLUGIN_ROOT } }))
  on('process.run', (_, e) => {
    seen.processes.push(e)

    return { value: { ...run(e.argv), isStdoutTruncated: false, isStderrTruncated: false } }
  })

  return seen
}

const PANE_TARGET = {
  plugin: 'matt-deck',
  component: 'Pane',
  requestId: PANE,
  props: {
    title: 'Matt Deck',
    isFocused: false,
    bodyColumns: 42,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const INLINE = {
  ...PANE_TARGET,
  props: { ...PANE_TARGET.props, bodyColumns: 96, placement: 'inline', scroll: { offset: 0, bodyRows: 15 } },
} as const

// The person typing `/deck` in a terminal too narrow for an unasked pane.
const DECK_COMMAND = {
  command: 'deck',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: false, columns: 80 },
} as const

// A Session starting, and what it starts off the event running as far as it
// can: the read of the project config and what follows it.
const start = async ($: Engine) => {
  const started = await $.session.start({ cwd: WORKSPACE, surface: 'terminal', isInteractive: true })
  await clock.settle()

  return started
}

// The person moving the focus onto an element of the pane.
const focus = ($: Engine, element: string) =>
  $.ui.focus({ component: 'Pane', requestId: PANE, plugin: 'matt-deck', element, origin: { kind: 'person' } })

// The text of every element of a type, in document order.
const texts = async (ui: { findAll: (query: { type: string }) => Promise<{ text: string }[]> }, type = 'Text') =>
  (await ui.findAll({ type })).map(found => found.text)

test('in a Configured Project the pane opens and its top shows the project and the Session', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })

  await start($)

  expect(seen.calls[0]).toEqual({ server: SERVER, tool: 'deck_config', args: {} })
  expect(seen.opened).toEqual([PANE])

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE_TARGET, surface })
    expect(await ui.find({ type: 'Text', text: /shop/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /a1b2c3d4/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: '本 Session 没有在执行 Task' })).toBeDefined()
    await ui.unmount()
  }
})

test('without a project config the pane stays closed and reads no Task', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false } })

  await start($)

  expect(seen.opened).toEqual([])
  expect(seen.calls.map(call => call.tool)).toEqual(['deck_config'])
})

test('a malformed config opens the pane with the reason', async ($, on) => {
  engine(on, { config: { isError: true, text: '.matt-deck/config.json is malformed: bad' } })

  await start($)

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /config\.json is malformed/ })).toBeDefined()
  await ui.unmount()
})

// What a call waits on until the test lets it go.
const gate = () => {
  let release = () => {}
  const waiting = new Promise<void>(resolve => {
    release = resolve
  })

  return { waiting, release }
}

const UNANSWERED = ['Deck 服务还没应答，可能在等权限批准。', '运行 /matt-deck:configure 允许它的工具。']

test('a read of the project config not answered after ten seconds says what it may be waiting on and how to allow it', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await seen.clock.advance(9_000)
  expect(await texts(ui)).toEqual(['正在读取项目配置…'])

  await seen.clock.advance(1_000)
  expect(await texts(ui)).toEqual(UNANSWERED)

  release()
  await seen.clock.settle()
  const lines = await texts(ui)
  expect(lines).toContain('shop')
  expect(lines).not.toContain(UNANSWERED[0])
  await ui.unmount()
})

test('the start of a Session does not wait on the read of the project config, and the pane opens once it answers', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })

  await start($)
  expect(seen.calls.map(call => call.tool)).toEqual(['deck_config'])
  expect(seen.opened).toEqual([])

  release()
  await seen.clock.settle()
  expect(seen.opened).toEqual([PANE])
  expect(seen.calls.map(call => call.tool)).toContain('deck_heartbeat')
})

test('a read of the Tasks not answered after ten seconds says the same in place of the notice, in both placements', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_tasks' ? waiting : undefined),
  })
  await start($)
  const docked = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await seen.clock.advance(9_000)
  expect(await texts(docked)).toContain('正在读取 Task…')

  await seen.clock.advance(1_000)
  await docked.unmount()
  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    const lines = await texts(ui)
    expect(lines.slice(lines.indexOf(UNANSWERED[0]!))).toEqual(UNANSWERED)
    expect(lines).not.toContain('正在读取 Task…')
    await ui.unmount()
  }

  release()
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(ui)).not.toContain(UNANSWERED[0])
  expect(await ui.find({ type: 'Text', text: /Pane 布局设计/ })).toBeDefined()
  await ui.unmount()
})

test('the deck command closes an open pane and opens a closed one', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)

  await $.command.run(DECK_COMMAND)
  expect(seen.closed).toEqual([PANE])

  await $.command.run(DECK_COMMAND)
  expect(seen.opened).toEqual([PANE, PANE])
})

test('without a project config the deck command opens no pane and points at the configure skill', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false } })
  await start($)

  const answer = await $.command.run(DECK_COMMAND)

  expect(seen.opened).toEqual([])
  expect(answer.text).toMatch(/未配置/)
  expect(answer.text).toContain('/work/shop/.matt-deck/config.json')
  expect(answer.text).toContain('/matt-deck:configure')
})

test('with the Deck service out of reach the pane stays closed and the deck command says why', async ($, on) => {
  const seen = engine(on, { config: undefined })
  await start($)

  const answer = await $.command.run(DECK_COMMAND)

  expect(seen.opened).toEqual([])
  expect(answer.text).toContain('The deck server failed to start.')
})

// What `/deck` answers while the project config is being read.
const WAITING = /项目配置[\s\S]*权限批准[\s\S]*再运行一次 \/deck/

test('without a project config, /deck run during the read opens no pane, then says it is unconfigured', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)

  const during = await $.command.run(DECK_COMMAND)
  expect(during.text).toMatch(WAITING)
  expect(seen.opened).toEqual([])

  release()
  await seen.clock.settle()
  expect(seen.opened).toEqual([])
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(/未配置/)
  expect(seen.opened).toEqual([])
  expect(seen.calls.filter(call => call.tool === 'deck_config')).toHaveLength(1)
})

test('in a Configured Project, /deck run during the read at the start leaves the pane to open once it answers', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)

  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  expect(seen.opened).toEqual([])

  release()
  await seen.clock.settle()
  expect(seen.opened).toEqual([PANE])
  expect(seen.closed).toEqual([])
  expect(seen.calls.filter(call => call.tool === 'deck_config')).toHaveLength(1)
  expect(seen.calls.map(call => call.tool)).toContain('deck_heartbeat')
})

test('/deck run before the read at the start has begun reads once and keeps what the start does', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  // The start's handling is over; its read is still to come off the event.
  await $.session.start({ cwd: WORKSPACE, surface: 'terminal', isInteractive: true })

  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()

  expect(seen.opened).toEqual([PANE])
  expect(seen.calls.filter(call => call.tool === 'deck_config')).toHaveLength(1)
  expect(seen.calls.map(call => call.tool)).toContain('deck_heartbeat')
})

test('/deck after a /clear with no read under way starts one off the command, and only one', async ($, on) => {
  const state = clearableState(on)
  let waiting: Promise<void> | undefined
  const seen = engine(on, {
    config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)
  // The end's check runs while the id has not yet moved on: nothing to read.
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.settle()
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  const blocked = gate()
  waiting = blocked.waiting
  const before = seen.calls.length

  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect(seen.calls.slice(before).map(call => call.tool)).toEqual(['deck_config'])
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  blocked.release()
  await seen.clock.settle()

  expect(seen.calls.slice(before).filter(call => call.tool === 'deck_config')).toHaveLength(1)
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(/未配置/)
  expect(seen.opened).toEqual([])
})

test('/deck closes a drawn pane while the project config is read again after a /clear', async ($, on) => {
  const state = clearableState(on)
  let waiting: Promise<void> | undefined
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)
  const blocked = gate()
  waiting = blocked.waiting
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()

  expect((await $.command.run(DECK_COMMAND)).text).toBe('Matt Deck 已关闭。')
  expect(seen.closed).toEqual([PANE])
  blocked.release()
  await seen.clock.settle()
})

test('the deck command draws a pane a narrow terminal left undrawn in a Configured Project', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, isNarrow: true })
  await start($)

  await $.command.run(DECK_COMMAND)

  expect(seen.closed).toEqual([])
  expect(seen.opened).toEqual([PANE, PANE])
})

test('the tasks tab lists open Specs and Maps first, then the Tasks by group', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE_TARGET, surface })

    expect(await texts(ui, 'Button')).toEqual([
      '刷新',
      '下一步',
      '任务',
      '地图',
      '技能',
      '全部 5  ◇ 1  ▶ 0  □ 2  ◆ 2',
      // The action bar's actions: #3 is ready to execute.
      '执行',
      '详情',
      '◇ Spec #1 规格：里程碑一，Claude Code… 1/4',
      '◇ #3  Pane 布局设计                 可执行',
      '□ #5  任务列表：按分组展示 Task 被 #3 阻塞',
      '□ #7  Map View               被 #3 #5 阻塞',
      // Closing times are drawn in the local time zone.
      expect.stringMatching(/^◆ #15 配置技能                 11-1[12] \d\d:\d\d$/),
      expect.stringMatching(/^◆ #2  骨架：Configured Projec… 11-1[01] \d\d:\d\d$/),
    ])
    // The group titles with their counts; an empty group is left out.
    const lines = await texts(ui)
    expect(lines).toContain('可执行 1')
    expect(lines).toContain('阻塞 2')
    expect(lines).toContain('已完成 2')
    expect(lines.some(line => line.startsWith('进行中'))).toBe(false)
    // The closed Spec is not listed.
    expect(lines.some(line => line.includes('已经关闭的规格'))).toBe(false)
    // The focus lands on the first ready Task, and the action bar shows it.
    expect((await ui.find({ key: 'task:3' }))?.props.autoFocus).toBe(true)
    expect(lines).toContain('#3  ready-for-human')
    // A blocked row is dimmed whole.
    expect((await ui.find({ key: 'task:5' }))?.children).toEqual(
      Array(4).fill(expect.objectContaining({ props: expect.objectContaining({ dimColor: true }) })),
    )
    await ui.unmount()
  }
})

// #3, the one ready Task, taken by another Session, under a Spec or a Map.
const noneReady = (kind: 'spec' | 'map') =>
  tasks({
    containers: [
      spec(1, '规格：里程碑一，Claude Code 上的 Matt Deck 闭环', [3, 5, 7], { closed: 0, inProgress: 1, total: 3 }, { kind }),
    ],
    inProgress: [task(3, 'Pane 布局设计', { labels: ['ready-for-human'], parent: 1, occupant: '3f9c21d0-other' })],
    blocked: [
      task(5, '任务列表：按分组展示 Task', { labels: ['ready-for-agent'], parent: 1, blockers: [3] }),
      task(7, 'Map View', { labels: ['ready-for-agent'], parent: 1, blockers: [3, 5] }),
    ],
  })

test('with no Task ready the focus lands on the first row, a Spec or a Map as well', async ($, on) => {
  let answer = PROJECT
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const landings = async (ui: { findAll: (query: { type: string }) => Promise<{ key?: string; props: { autoFocus?: true } }[]> }) =>
    (await ui.findAll({ type: 'Button' })).filter(button => button.props.autoFocus === true).map(button => button.key)

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    expect(await landings(ui)).toEqual(['task:3'])
    await ui.unmount()
  }

  // #3, the one ready Task, is taken by another Session while the pane is open.
  for (const [kind, head] of [['spec', 'Spec'], ['map', 'Map']] as const) {
    answer = noneReady(kind)
    await seen.clock.advance(60_000)
    for (const target of [PANE_TARGET, INLINE]) {
      // The focus was last on #3, which stays listed, in progress.
      await focus($, 'task:3')
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      expect(await landings(ui)).toEqual(['task:1'])
      // The engine moves the focus onto that row as the pane takes the
      // keyboard (`docs/pane-layout.md`, the eighth round), and the action
      // bar follows it: docked `#1 …`, above the prompt `◐ Spec #1 <title> …`,
      // ◐ since #3 is held by another Session.
      await focus($, 'task:1')
      expect(
        await ui.find({ type: 'Box', text: new RegExp(`^(#1 |◐ ${head} #1 .*)◇ 0  ▶ 1  □ 2  ◆ 0地图  详情$`) }),
      ).toBeDefined()

      // The map tab's tree has no ready Task either: its first row.
      await ui.press({ key: 'tab:map' })
      expect(await landings(ui)).toEqual(['task:3'])
      await ui.press({ key: 'tab:tasks' })
      await ui.unmount()
    }
  }
})

// #1's Child Tasks: #2, an open Spec of its own over #3; #4, a closed Spec
// over #6; #5, a ready Task. #3 and #6 are #1's grandchildren.
const NESTED = tasks({
  containers: [
    spec(1, '上级规格', [2, 4, 5], { closed: 1, inProgress: 0, total: 3 }),
    spec(2, '子规格', [3], { closed: 0, inProgress: 0, total: 1 }, { parent: 1 }),
    spec(4, '已关闭的子规格', [6], { closed: 1, inProgress: 0, total: 1 }, { parent: 1, isOpen: false, group: 'done' }),
  ],
  ready: [task(3, '孙辈', { parent: 2 }), task(5, '直接的 Child Task', { parent: 1 })],
  done: [task(6, '已关闭的孙辈', { parent: 4, isOpen: false, closedAt: '2026-11-11T12:00:00Z' })],
})

test("the action bar counts a Spec's Child Tasks that are Specs by their own group, as its progress does", async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => NESTED })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await focus($, 'task:1')
    // Progress 1/3: #2 and #5 ready, #4 done, #3 not counted.
    expect(await ui.find({ type: 'Box', text: /^(#1 |◇ Spec #1 .*)◇ 2  ▶ 0  □ 0  ◆ 1地图  详情$/ })).toBeDefined()
    await ui.unmount()
  }
})

// Spec #1 over #3, ready, and the Child Tasks in progress given; Map #21
// beside it with nothing in progress. `spec` is the Spec's own, `map` the
// Map's.
const occupiedUnder = (inProgress: object[], { spec: more = {}, map: mapMore = {} }: { spec?: Parameters<typeof spec>[4]; map?: Parameters<typeof spec>[4] } = {}) =>
  tasks({
    containers: [
      spec(1, '规格：里程碑一', [3, 4, 16, 17], { closed: 0, inProgress: inProgress.length, total: 4 }, more),
      { ...spec(21, 'Codex 适配走哪条路', [22], { closed: 0, inProgress: 0, total: 1 }, mapMore), kind: 'map' },
    ],
    ready: [task(3, 'Pane 布局设计', { parent: 1 }), task(22, '要定的事', { parent: 21 })],
    inProgress,
  })
const CHILD_MINE = task(16, '命令行', { parent: 1, occupant: 'a1b2c3d4-session' })
const CHILD_OTHERS = task(17, '从本仓库安装', { parent: 1, occupant: '3f9c21d0-other' })
const CHILD_ORPHANED = task(4, '核对 Pane 的生命周期', { parent: 1, occupant: '77e0aa15-ended', isOrphaned: true })

test("a Spec's row takes its glyph from its Child Tasks in progress, ▲ before ▶ before ◐, with none is drawn as a Task's row, dimmed when blocked, in both placements and the switch list, and a closed Spec stays ◆", async ($, on) => {
  let answer = occupiedUnder([CHILD_MINE, CHILD_OTHERS, CHILD_ORPHANED])
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  for (const [inProgress, more, glyph, color, dim] of [
    [[CHILD_MINE, CHILD_OTHERS, CHILD_ORPHANED], {}, '▲', 'warning', false],
    [[CHILD_MINE, CHILD_OTHERS], {}, '▶', 'suggestion', false],
    [[CHILD_OTHERS], {}, '◐', 'inactive', false],
    // With a Child Task in progress the Spec's own Occupancy and group do not
    // count, and the row is not dimmed.
    [[CHILD_OTHERS], { group: 'blocked', occupant: 'a1b2c3d4-session' }, '◐', 'inactive', false],
    // With none, its own Occupancy as a Task's row.
    [[], { group: 'inProgress', occupant: 'a1b2c3d4-session' }, '▶', 'suggestion', false],
    [[], { group: 'inProgress', occupant: '3f9c21d0-other' }, '◐', 'inactive', false],
    [[], { group: 'inProgress', occupant: '77e0aa15-ended', isOrphaned: true }, '▲', 'warning', false],
    [[], { group: 'blocked' }, '□', undefined, true],
    [[], {}, '◇', 'suggestion', false],
  ] as const) {
    answer = occupiedUnder([...inProgress], { spec: more })
    await seen.clock.advance(60_000)
    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      const drawn = async (key: string) => {
        const row = await ui.find({ key })
        expect(row?.text).toMatch(new RegExp(`^${glyph} Spec #1 `))
        expect(row?.children[0].props.color).toBe(color)
        expect(row?.children.map(child => Boolean(child.props?.dimColor))).toEqual(row?.children.map(() => dim))
      }
      await drawn('task:1')
      expect((await ui.find({ key: 'task:21' }))?.text).toMatch(/^◇ Map #21 /)
      if (target === PANE_TARGET) {
        await ui.press({ key: 'tab:map' })
        await ui.press({ key: 'switch' })
        await drawn('switch:1')
        expect((await ui.find({ key: 'switch:21' }))?.text).toMatch(/^◇ Map #21 /)
        await ui.press({ key: 'back' })
        await ui.press({ key: 'tab:tasks' })
      }
      await ui.unmount()
    }
  }

  // Closed, it is drawn in the switch list only, ◆ whatever its Child Tasks
  // are doing.
  answer = occupiedUnder([CHILD_MINE], { spec: { isOpen: false, group: 'done' } })
  await seen.clock.advance(60_000)
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await ui.press({ key: 'switch' })
  const closed = await ui.find({ key: 'switch:1' })
  expect(closed?.text).toMatch(/^◆ Spec #1 /)
  expect(closed?.children[0].props.color).toBe('warning')
  await ui.unmount()
})

test('a blocked Map with none of its Child Tasks in progress is a dimmed □ row, in both placements and the switch list', async ($, on) => {
  // Blocked, the Map's □ and its whole row are dimmed, in both placements and
  // the switch list.
  const answer = occupiedUnder([], { map: { group: 'blocked' } })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    const drawn = async (key: string) => {
      const row = await ui.find({ key })
      expect(row?.text).toMatch(/^□ Map #21 /)
      expect(row?.children[0].props.color).toBe(undefined)
      expect(row?.children.map(child => Boolean(child.props?.dimColor))).toEqual(row?.children.map(() => true))
    }
    await drawn('task:21')
    if (target === PANE_TARGET) {
      await ui.press({ key: 'tab:map' })
      await ui.press({ key: 'switch' })
      await drawn('switch:21')
      await ui.press({ key: 'back' })
      await ui.press({ key: 'tab:tasks' })
    }
    await ui.unmount()
  }
})

test("with none of its Child Tasks in progress, the action bar above the prompt takes a Spec's or a Map's glyph as a Task's row does", async ($, on) => {
  let answer = occupiedUnder([])
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  for (const [own, glyph, color, dim] of [
    [{ group: 'inProgress', occupant: 'a1b2c3d4-session' }, '▶', 'suggestion', false],
    [{ group: 'inProgress', occupant: '3f9c21d0-other' }, '◐', 'inactive', false],
    [{ group: 'inProgress', occupant: '77e0aa15-ended', isOrphaned: true }, '▲', 'warning', false],
    [{ group: 'blocked' }, '□', undefined, true],
  ] as const) {
    for (const [number, head, given] of [
      [1, 'Spec', { spec: own }],
      [21, 'Map', { map: own }],
    ] as const) {
      answer = occupiedUnder([], given)
      await seen.clock.advance(60_000)
      const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
      await focus($, `task:${number}`)
      const bar = await ui.find({ type: 'Box', text: new RegExp(`^${glyph} ${head} #${number} .*详情$`) })
      const drawn = bar?.children[0].children[0]
      expect(drawn?.children).toEqual([glyph])
      expect(drawn?.props.color).toBe(color)
      expect(Boolean(drawn?.props.dimColor)).toBe(dim)
      await ui.unmount()
    }
  }
})

test('the action bar follows the focus from row to row and keeps the last row', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:5')
  expect(await texts(ui)).toContain('#5  ready-for-agent')

  // On a Spec the bar counts its Child Tasks by group, then its action.
  await focus($, 'task:1')
  expect((await ui.find({ type: 'Box', text: /^#1  / }))?.text).toBe('#1  ◇ 1  ▶ 0  □ 2  ◆ 1地图  详情')

  // Off the rows (onto a tab) the bar stays where it was.
  await focus($, 'tab:map')
  expect((await ui.find({ type: 'Box', text: /^#1  / }))?.text).toBe('#1  ◇ 1  ▶ 0  □ 2  ◆ 1地图  详情')
  await ui.unmount()
})

test('the filter goes through all and the four groups, writing every count', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const rows = async () => (await texts(ui, 'Button')).filter(text => /^[◇▶□◆◈▲◐] /.test(text))

  await ui.press({ key: 'filter' })
  expect(await rows()).toEqual(['◇ #3  Pane 布局设计                 可执行'])
  // One group alone has no title.
  expect(await texts(ui)).not.toContain('可执行 1')

  await ui.press({ key: 'filter' })
  expect(await rows()).toEqual([])
  expect(await texts(ui)).toContain('没有进行中的 Task。')

  await ui.press({ key: 'filter' })
  expect((await rows()).map(row => row.slice(0, 4))).toEqual(['□ #5', '□ #7'])

  await ui.press({ key: 'filter' })
  expect((await rows()).map(row => row.slice(0, 5))).toEqual(['◆ #15', '◆ #2 '])

  await ui.press({ key: 'filter' })
  // The Spec and the five Tasks.
  expect((await rows()).length).toBe(6)
  // Specs and Maps are not counted.
  expect((await ui.find({ key: 'filter' }))?.text).toBe('全部 5  ◇ 1  ▶ 0  □ 2  ◆ 2')
  await ui.unmount()
})

// A project with `count` blocked Tasks, #101 on.
const manyBlocked = (count: number) =>
  tasks({
    ready: [task(3, 'Pane 布局设计')],
    blocked: Array.from({ length: count }, (_, index) =>
      task(101 + index, `被阻塞的 Task ${index + 1}`, { blockers: [3] }),
    ),
  })

test('a group of more than five rows shows five and opens on the row under them', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => manyBlocked(7) })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  expect((await ui.findAll({ type: 'Button', text: /^□ / })).length).toBe(5)
  expect((await ui.find({ key: 'more:blocked' }))?.text).toBe('  还有 2 个')

  await ui.press({ key: 'more:blocked' })

  expect((await ui.findAll({ type: 'Button', text: /^□ / })).length).toBe(7)
  expect((await ui.find({ key: 'filter' }))?.text).toBe('全部 8  ◇ 1  ▶ 0  □ 7  ◆ 0')
  expect((await ui.find({ key: 'more:blocked' }))).toBeUndefined()
  await ui.unmount()
})

test('a list taller than the pane turns pages, keeping the top and the tabs, and moves the focus', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => manyBlocked(11) })
  await start($)
  await seen.clock.settle()
  // Four rows fit under the fixed seven, with one for the way back and one
  // for the way on.
  const ui = await $.ui.mount({
    ...PANE_TARGET,
    props: { ...PANE_TARGET.props, scroll: { offset: 0, bodyRows: 13 } },
    surface: 'terminal',
  })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  const rows = async () => (await ui.findAll({ type: 'Button', text: /^□ / })).map(row => row.key)

  expect(await rows()).toEqual(['task:101', 'task:102', 'task:103', 'task:104', 'task:105'])
  expect((await ui.find({ key: 'page:next' }))?.text).toBe('  还有 6 个')
  expect(await ui.find({ key: 'page:prev' })).toBeUndefined()

  await ui.press({ key: 'page:next' })

  expect(await rows()).toEqual(['task:106', 'task:107', 'task:108', 'task:109'])
  expect((await ui.find({ key: 'page:prev' }))?.text).toBe('  前面还有 5 个')
  expect((await ui.find({ key: 'page:next' }))?.text).toBe('  还有 2 个')
  // The focus is moved onto the new page's first row, and the action bar
  // with it. (The test kit does not answer the Mod's own `$.ui.focus`, so
  // the move itself is checked in a real Pane: see the layout doc.)
  expect(await texts(ui)).toContain('#106 ')
  // The top and the tabs are still drawn.
  expect(await ui.find({ key: 'refresh' })).toBeDefined()
  expect(await ui.find({ key: 'tab:tasks' })).toBeDefined()

  await ui.press({ key: 'page:next' })
  expect(await rows()).toEqual(['task:110', 'task:111'])
  expect(await ui.find({ key: 'page:next' })).toBeUndefined()

  // Back, the focus lands on the last row of the page before.
  await ui.press({ key: 'page:prev' })
  expect(await texts(ui)).toContain('#109 ')
  await ui.unmount()
})

test('the pane reads the Tasks again on its timer, after a turn, after a deck tool, and on r', async ($, on) => {
  let answer = PROJECT
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const reads = () => seen.calls.filter(call => call.tool === 'deck_tasks').map(call => call.args)
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(reads()).toEqual([{}])
  // The already closed Tasks and Spec in the first read are just a baseline.
  expect(seen.toasts).toEqual([])

  // A Task changed on GitHub shows at the next timed read.
  answer = tasks({ done: [task(3, 'Pane 布局设计', { isOpen: false, closedAt: '2026-11-12T12:00:00Z' })] })
  await seen.clock.advance(59_000)
  expect(await ui.find({ type: 'Button', text: /^◆ #3 / })).toBeUndefined()
  await seen.clock.advance(1_000)
  expect(reads()).toEqual([{}, {}])
  expect(await ui.find({ type: 'Button', text: /^◆ #3 / })).toBeDefined()
  // No parent in this read: no progress count.
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #3 Pane 布局设计'])

  // The end of one of this Session's turns: the turn may have changed the
  // Tasks a moment ago, so the read goes past the Deck service's cache.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await seen.clock.settle()
  expect(reads()).toEqual([{}, {}, { refresh: true }])
  // A subagent's turn is not this Session's.
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer', agentId: 'a1' })
  await seen.clock.settle()
  expect(reads()).toEqual([{}, {}, { refresh: true }])

  // A deck tool the agent called, past the cache as well; another tool is
  // not one.
  await $.tool.call({ tool: 'mcp__plugin_matt-deck_deck__deck_config' })
  await seen.clock.settle()
  expect(reads()).toEqual([{}, {}, { refresh: true }, { refresh: true }])
  await $.tool.call({ tool: 'mcp__github__issue_read' })
  await seen.clock.settle()
  expect(reads()).toEqual([{}, {}, { refresh: true }, { refresh: true }])

  // r reads past the Deck service's cache.
  await ui.press({ key: 'refresh' })
  expect(reads()).toEqual([{}, {}, { refresh: true }, { refresh: true }, { refresh: true }])
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #3 Pane 布局设计'])
  await ui.unmount()
})

for (const kind of ['spec', 'map']) {
  test(`a closed Child Task announces its title and the ${kind}'s progress from that read, only once`, async ($, on) => {
    const project = (isOpen: boolean) => tasks({
      containers: [spec(1, '上级', [15, 17], { closed: isOpen ? 0 : 1, inProgress: 0, total: 2 }, { kind })],
      ready: [task(17, '继续'), ...(isOpen ? [task(15, '配置技能', { parent: 1 })] : [])],
      done: isOpen ? [] : [task(15, '配置技能（已更新）', { parent: 1, isOpen: false })],
    })
    let answer = project(true)
    const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
    await start($)
    await seen.clock.settle()
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    answer = project(false)
    await ui.press({ key: 'refresh' })
    expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 配置技能（已更新）  ·  1 / 2'])

    // Even a Task reopened and closed again was already announced in this Pane.
    answer = project(true)
    await ui.press({ key: 'refresh' })
    answer = project(false)
    await ui.press({ key: 'refresh' })
    expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 配置技能（已更新）  ·  1 / 2'])
    await ui.unmount()
  })
}

test('Pending Closeout announces only the closed Child Task; closing the Spec announces the Spec itself', async ($, on) => {
  let answer = tasks({
    containers: [spec(1, '规格标题', [15], { closed: 0, inProgress: 0, total: 1 })],
    inProgress: [task(15, '配置技能', { parent: 1, occupant: 'other-session' })],
  })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  answer = tasks({
    containers: [spec(1, '规格标题', [15], { closed: 1, inProgress: 0, total: 1 }, { isPendingCloseout: true })],
    done: [task(15, '配置技能', { parent: 1, isOpen: false })],
  })
  await ui.press({ key: 'refresh' })
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 配置技能  ·  1 / 1'])
  answer = tasks({
    containers: [spec(1, '规格标题', [15], { closed: 1, inProgress: 0, total: 1 }, { isOpen: false, group: 'done' })],
    done: [task(15, '配置技能', { parent: 1, isOpen: false })],
  })
  await ui.press({ key: 'refresh' })
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 配置技能  ·  1 / 1', '◆ 成就已解锁  #1 规格标题'])
  await ui.unmount()
})

test('one read closing several Tasks announces their numbers together, without newly discovered closed Tasks', async ($, on) => {
  let answer = tasks({ ready: [task(15, '配置技能')], blocked: [task(17, '安装', { blockers: [15] })] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  answer = tasks({ done: [task(17, '安装', { isOpen: false }), task(15, '配置技能', { isOpen: false }), task(99, '刚读到', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 #17'])
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #15 #17'])
})

test('failed reads neither establish nor erase the successful baseline for unlocks', async ($, on) => {
  let answer: Answer = failed('offline')
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  answer = PROJECT
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
  answer = failed('offline')
  await seen.clock.advance(60_000)
  answer = tasks({ done: [task(3, 'Pane 布局设计', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #3 Pane 布局设计'])
})

test('reopening the Pane starts a new baseline; changing its height keeps the current baseline', async ($, on) => {
  let answer = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  await $.command.run(DECK_COMMAND)
  answer = tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
  await $.command.run(DECK_COMMAND)
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])

  answer = tasks({ ready: [task(19, '后来的 Task')] })
  await seen.clock.advance(60_000)
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await ui.press({ key: 'task:19' }) // Opening a detail changes the Pane's height with ui.open.
  answer = tasks({ done: [task(19, '后来的 Task', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #19 后来的 Task'])
  await ui.unmount()
})

test('a Pane first placed by widening the terminal establishes its baseline then, without another open', async ($, on) => {
  let answer = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, isNarrow: true, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  answer = tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
  seen.widen()
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装'])
})

test('a closure read while the Pane is undrawn is not replayed when the terminal widens', async ($, on) => {
  let answer = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  seen.narrow()
  answer = tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
  seen.widen()
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])

  // Subsequent visible closures still announce normally.
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装'])
})

test('an older read arriving after the terminal widens does not become the baseline', async ($, on) => {
  let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '配置技能')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, isNarrow: true, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  let finish!: (answer: Answer) => void
  answer = new Promise<Answer>(resolve => { finish = resolve })
  await seen.clock.advance(60_000)
  // #15 closes, and a newer read answers first while the Pane is still undrawn.
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false })] })
  await $.tool.call({ tool: 'mcp__plugin_matt-deck_deck__deck_config' })
  await seen.clock.settle()
  seen.widen()
  finish(tasks({ ready: [task(15, '配置技能')] }))
  await seen.clock.settle()
  await seen.clock.advance(60_000)
  expect(seen.toasts).toEqual([])
})

test('overlapping reads announce a closure once and ignore an older response arriving late', async ($, on) => {
  let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  let finish!: (answer: Answer) => void
  answer = new Promise<Answer>(resolve => { finish = resolve })
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  answer = tasks({ ready: [task(15, '配置技能')], done: [task(17, '安装', { isOpen: false })] })
  await $.tool.call({ tool: 'mcp__plugin_matt-deck_deck__deck_config' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装'])
  // An older response must not announce #15, now open again in the newer read.
  finish(tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] }))
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装'])
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  await Promise.all([ui.press({ key: 'refresh' }), ui.press({ key: 'refresh' })])
  expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装', '◆ 成就已解锁  #15 配置技能'])
  await ui.unmount()
})

test('the top says how fresh the Tasks are', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(ui)).toContain('刚刚')

  // The Deck service answers from what it read at NOW.
  await seen.clock.advance(3 * 60_000)
  expect(await texts(ui)).toContain('3 分钟前')
  expect((await ui.find({ type: 'Text', text: '3 分钟前' }))?.props.color).toBe('inactive')

  await seen.clock.advance(8 * 60_000)
  expect((await ui.find({ type: 'Text', text: '11 分钟前' }))?.props.color).toBe('warning')
  await ui.unmount()
})

const failed = (kind: string, message = '') => ({
  isError: false,
  structuredContent: { ok: false, failure: { kind, message } },
})

const FAILURES = [
  { answer: failed('unauthenticated', 'To get started with GitHub CLI, please run:  gh auth login'), says: 'gh 未登录。运行 gh auth login 后按 r 重试。' },
  { answer: failed('offline', 'error connecting to api.github.com'), says: '连不上 GitHub。检查网络后按 r 重试。' },
  { answer: failed('gh-missing'), says: '找不到 gh 命令。安装 GitHub CLI 后按 r 重试。' },
  { answer: { isError: true, text: 'boom' }, says: 'Deck 服务出错：boom。按 r 重试。' },
]
for (const { answer, says } of FAILURES) {
  test(`a Task Source that cannot be read says why, not an empty list: ${says}`, async ($, on) => {
    const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
    await start($)
    await seen.clock.settle()

    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      const lines = await texts(ui)
      expect(lines).toContain('✕ 读取 Task 失败')
      // Docked, the reason is broken at spaces into rows of the box's width.
      expect(lines.join(' ')).toContain(says)
      expect(lines).toContain('读取失败')
      expect(lines).not.toContain('Task Source 里还没有 Task。')
      await ui.unmount()
    }
  })
}

test('a failed read keeps the list read before it, under the reason', async ($, on) => {
  let answer: Answer = PROJECT
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  answer = failed('offline', 'error connecting to api.github.com')
  await ui.press({ key: 'refresh' })

  expect(await texts(ui)).toContain('连不上 GitHub。检查网络后按 r 重试。')
  expect(await ui.find({ type: 'Button', text: /^◇ #3 / })).toBeDefined()
  await ui.unmount()
})

test('the reason of a failed read takes its rows from the list under it, which turns pages sooner', async ($, on) => {
  let answer: Answer = manyBlocked(11)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  // Thirteen rows under the fixed seven: the eleven blocked Tasks fit.
  const ui = await $.ui.mount({
    ...PANE_TARGET,
    props: { ...PANE_TARGET.props, scroll: { offset: 0, bodyRows: 20 } },
    surface: 'terminal',
  })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  const rows = async () => (await ui.findAll({ type: 'Button', text: /^□ / })).length
  expect(await rows()).toBe(11)
  expect(await ui.find({ key: 'page:next' })).toBeUndefined()

  // The reason is two rows in a box 40 columns wide inside, five with its
  // title and border: eight are left, one of them for the way on.
  answer = failed('unauthenticated')
  await ui.press({ key: 'refresh' })

  const lines = await texts(ui)
  expect(lines).toContain('gh 未登录。运行 gh auth login 后按 r')
  expect(lines).toContain('重试。')
  expect(await rows()).toBe(7)
  expect((await ui.find({ key: 'page:next' }))?.text).toBe('  还有 4 个')
  await ui.unmount()
})

test('above the prompt a failed read leaves the first row without counts, even with a list read before', async ($, on) => {
  let answer: Answer = PROJECT
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })

  answer = failed('offline', 'error connecting to api.github.com')
  await ui.press({ key: 'refresh' })

  expect(await texts(ui, 'Box')).toContain('shop · a1b2c3d4读取失败  刷新')
  await ui.unmount()
})

test('above the prompt the pane is four rows while the Tasks are being read', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_tasks' ? waiting : undefined),
  })
  await start($)
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })

  // Under the top and the tabs: the notice, then a blank row.
  const lines = await texts(ui)
  expect(lines.slice(lines.indexOf('正在读取 Task…'))).toEqual(['正在读取 Task…', ' '])
  await ui.unmount()
  release()
  await seen.clock.settle()
})

test('above the prompt the action bar names a Spec once, then its progress and its Child Tasks by group', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })

  await focus($, 'task:1')

  expect(await texts(ui, 'Box')).toContain(
    '◇ Spec #1 规格：里程碑一，Claude Code 上的 Matt De…   1/4   ◇ 1  ▶ 0  □ 2  ◆ 1',
  )
  await ui.unmount()
})

test("above the prompt the action bar dims a blocked Spec's words as its glyph, not its counts or actions, unless a Child Task is in progress", async ($, on) => {
  let answer = occupiedUnder([], { spec: { group: 'blocked' } })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  for (const [inProgress, glyph, dim] of [
    [[], '□', true],
    [[CHILD_OTHERS], '◐', false],
  ] as const) {
    answer = occupiedUnder([...inProgress], { spec: { group: 'blocked' } })
    await seen.clock.advance(60_000)
    const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
    await focus($, 'task:1')
    // The Spec's glyph, then its words: the word Spec, its number, title and
    // progress; then its four counts; the actions at the right end.
    const bar = await ui.find({
      type: 'Box',
      text: new RegExp(`^${glyph} Spec #1 规格：里程碑一 +\\d/4 +◇ \\d+ {2}▶ \\d+ {2}□ \\d+ {2}◆ \\d+.*详情$`),
    })
    expect(bar).toBeDefined()
    const words = await ui.find({ type: 'Text', text: /^ Spec #1 规格：/ })
    expect(words?.text).toMatch(/^ Spec #1 规格：里程碑一 +\d\/4 +$/)
    expect(Boolean(words?.props.dimColor)).toBe(dim)
    // Dimmed are the action bar's glyph and words, and the Spec's row in the
    // list below: not the counts, nor the actions.
    expect((await ui.findAll({ type: 'Text' })).filter(text => text.props.dimColor).map(text => text.text)).toEqual(
      dim ? [glyph, words?.text, glyph, ' Spec #1 0/4'] : [],
    )
    expect((await ui.findAll({ type: 'Button' })).filter(button => button.props.dimColor).map(button => button.key)).toEqual([])
    await ui.unmount()
  }
})

test("above the prompt the action bar dims a blocked Map's words as a Spec's, and leaves a Spec's words undimmed when Pending Closeout, occupied itself or ready", async ($, on) => {
  let answer = occupiedUnder([], { map: { group: 'blocked' } })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  // A blocked Map with none of its Child Tasks in progress: its glyph and its
  // words, the word Map, its number, title and progress, are dimmed, as is its
  // row in the list below; not its four counts.
  let ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await focus($, 'task:21')
  const bar = await ui.find({
    type: 'Box',
    text: /^□ Map #21 Codex 适配走哪条路 +0\/1 +◇ \d+ {2}▶ \d+ {2}□ \d+ {2}◆ \d+.*详情$/,
  })
  expect(bar).toBeDefined()
  const words = await ui.find({ type: 'Text', text: /^ Map #21 / })
  expect(words?.text).toMatch(/^ Map #21 Codex 适配走哪条路 +0\/1 +$/)
  expect(words?.props.dimColor).toBe(true)
  expect((await ui.findAll({ type: 'Text' })).filter(text => text.props.dimColor).map(text => text.text)).toEqual([
    '□',
    words?.text,
    '□',
    ' Map #21 0/1',
  ])
  await ui.unmount()

  // Pending Closeout though blocked, occupied itself, or ready: the Spec's
  // words are not dimmed. Pending Closeout, they end after the title, with no
  // progress.
  for (const [own, glyph, tail] of [
    [{ group: 'blocked', isPendingCloseout: true }, '◈', /规格：里程碑一 {3}$/],
    [{ group: 'inProgress', occupant: 'a1b2c3d4-session' }, '▶', / +0\/4 +$/],
    [{}, '◇', / +0\/4 +$/],
  ] as const) {
    answer = occupiedUnder([], { spec: own })
    await seen.clock.advance(60_000)
    ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
    await focus($, 'task:1')
    expect(await ui.find({ type: 'Box', text: new RegExp(`^${glyph} Spec #1 规格：里程碑一 .*详情$`) })).toBeDefined()
    const specWords = await ui.find({ type: 'Text', text: /^ Spec #1 规格：/ })
    expect(specWords?.text).toMatch(tail)
    expect(Boolean(specWords?.props.dimColor)).toBe(false)
    await ui.unmount()
  }
})

test("a Pending Closeout Spec's action bar writes 待收尾核对 in warning in both placements; above the prompt after the title, without progress or counts, its ◈ undimmed though blocked", async ($, on) => {
  // Pending Closeout and blocked: open, not occupied, a blocker of its own.
  const answer = occupiedUnder([], { spec: { group: 'blocked', isPendingCloseout: true } })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await focus($, 'task:1')
    const closeout = await ui.findAll({ type: 'Text', text: /待收尾核对/ })
    expect(closeout.map(text => [text.text, text.props.color, Boolean(text.props.dimColor)])).toEqual([
      ['待收尾核对', 'warning', false],
    ])
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await focus($, 'task:1')
  // The glyph, the word Spec, its number and title, then 待收尾核对: no
  // progress, no counts.
  const bar = await ui.find({ type: 'Box', text: /^◈ Spec #1 .*详情$/ })
  expect(bar?.text).toMatch(/^◈ Spec #1 规格：里程碑一 {3}待收尾核对/)
  expect(bar?.text).not.toMatch(/\d+\/\d+|[◇▶□◆] \d/)
  const words = await ui.find({ type: 'Text', text: /^ Spec #1 规格：/ })
  expect(words?.text).toBe(' Spec #1 规格：里程碑一   ')
  expect(words?.props.color).toBe(undefined)
  // The ◈ of the top's done count, of the action bar, and of the Spec's row
  // in the list below.
  const glyphs = await ui.findAll({ type: 'Text', text: /^◈$/ })
  expect(glyphs.map(glyph => [glyph.props.color, Boolean(glyph.props.dimColor)])).toEqual([
    ['warning', false],
    ['warning', false],
    ['warning', false],
  ])
  await ui.unmount()
})

test('a Task Source with no Task says so, apart from a failed read', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => tasks({}) })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    const lines = await texts(ui)
    expect(lines).toContain('Task Source 里还没有 Task。')
    expect(lines).toContain('在 Session 里用 Matt skills 建立。')
    expect(lines).not.toContain('✕ 读取 Task 失败')
    expect(lines).toContain('刚刚')
    expect((await ui.find({ key: 'filter' }))?.text).toBe(target === INLINE ? '全部 0' : '全部 0  ◇ 0  ▶ 0  □ 0  ◆ 0')
    await ui.unmount()
  }
})

const inline = (bodyColumns: number) => ({ ...INLINE, props: { ...INLINE.props, bodyColumns } })

test('above the prompt the pane is four rows: top with counts, tabs, action bar, the list in one row', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...inline(96), surface: 'terminal' })
  const boxes = await texts(ui, 'Box')

  expect(boxes).toContain('shop · a1b2c3d4   ◇ 1 可执行  ▶ 0 进行中  □ 2 阻塞  ◆ 2/5刚刚  刷新')
  // The tabs, and at their right end the primary button, in every tab.
  expect(boxes).toContain('下一步  任务  地图  技能我现在该做什么 n')
  expect(boxes).toContain('◇ #3  Pane 布局设计   可执行   ready-for-human')
  // The list's row: Specs and Maps first, then the groups in order, as many
  // as fit, and the chosen filter at its end.
  const items = (await ui.findAll({ type: 'Button' })).map(button => button.text)
  expect(items.slice(5)).toEqual(['我现在该做什么', '执行', '详情', '◇ Spec #1 1/4', '◇ #3 Pane 布局设计', '□ #5 任务列表：按分组展示 Task', '还有 3 个', '全部 5'])
  await ui.unmount()

  // Narrower, the top gives up the words after the counts, then the Session
  // and the freshness.
  const narrow = await $.ui.mount({ ...inline(60), surface: 'terminal' })
  expect(await texts(narrow, 'Box')).toContain('shop · a1b2c3d4   ◇ 1  ▶ 0  □ 2  ◆ 2/5刚刚  刷新')
  await narrow.unmount()
  const narrower = await $.ui.mount({ ...inline(40), surface: 'terminal' })
  expect(await texts(narrower, 'Box')).toContain('shop   ◇ 1  ▶ 0  □ 2  ◆ 2/5  刷新')
  await narrower.unmount()
})

test('above the prompt the list row turns pages by width', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...inline(60), surface: 'terminal' })
  const keys = async () =>
    (await ui.findAll({ type: 'Button' })).map(button => button.key).filter(key => key?.startsWith('task:'))

  expect(await keys()).toEqual(['task:1', 'task:3'])
  expect((await ui.find({ key: 'page:next' }))?.text).toBe('还有 4 个')

  await ui.press({ key: 'page:next' })

  expect((await ui.find({ key: 'page:prev' }))?.text).toBe('前面 2 个')
  expect(await keys()).toEqual(['task:5'])
  // The action bar is on the new page's first row, its title cut to fit.
  expect(await texts(ui, 'Box')).toContain('□ #5  任务列表：按…   被 #3 阻塞   ready-for-agent')

  await ui.press({ key: 'page:prev' })
  expect(await keys()).toEqual(['task:1', 'task:3'])
  await ui.unmount()
})

test('a Task waiting on triage or information, with no blocker, is blocked, its row ending in its label, written once above the prompt', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () =>
      tasks({
        blocked: [
          task(8, '等分诊', { labels: ['needs-triage'] }),
          task(9, '等补充', { labels: ['needs-info'] }),
          task(5, '任务列表', { labels: ['ready-for-agent'], blockers: [3] }),
        ],
      }),
  })
  await start($)
  await seen.clock.settle()

  for (const [number, label] of [[8, 'needs-triage'], [9, 'needs-info']] as const) {
    const docked = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await focus($, `task:${number}`)
    expect((await docked.find({ key: `task:${number}` }))?.text).toMatch(new RegExp(`^□ #${number} .* ${label}$`))
    expect(await texts(docked)).toContain(`#${number} ${label}`)
    // Its row is dimmed whole, as a row with a blocker is.
    expect((await docked.find({ key: `task:${number}` }))?.children).toEqual(
      Array(4).fill(expect.objectContaining({ props: expect.objectContaining({ dimColor: true }) })),
    )
    await docked.unmount()

    for (const columns of [96, 60]) {
      const ui = await $.ui.mount({ ...inline(columns), surface: 'terminal' })
      await focus($, `task:${number}`)
      const bar = (await ui.find({ type: 'Box', text: new RegExp(`^□ #${number} .*详情$`) }))?.text
      expect(bar).toMatch(new RegExp(`^□ #${number} .*   ${label}详情$`))
      expect(bar!.split(label).length - 1).toBe(1)
      await ui.unmount()
    }
  }

  // A blocked Task's bar still says its blockers, then its label.
  for (const columns of [96, 60]) {
    const ui = await $.ui.mount({ ...inline(columns), surface: 'terminal' })
    await focus($, 'task:5')
    expect(await texts(ui, 'Box')).toContain('□ #5 任务列表   被 #3 阻塞   ready-for-agent详情')
    await ui.unmount()
  }
})

test('the tabs switch the content under the top, which stays', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'tab:next' })
  expect(await ui.find({ key: 'filter' })).toBeUndefined()
  expect((await ui.find({ key: 'tab:next' }))?.children).toEqual([
    expect.objectContaining({ props: expect.objectContaining({ bold: true, underline: true }) }),
  ])
  expect(await ui.find({ key: 'refresh' })).toBeDefined()

  await ui.press({ key: 'tab:skills' })
  expect(await texts(ui)).toContain('Skill Source  插件 mattpocock-skills')

  await ui.press({ key: 'tab:tasks' })
  expect(await ui.find({ key: 'filter' })).toBeDefined()
  await ui.unmount()
})

test('a Task opened from its row shows its status, description, acceptance criteria and blockers', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:7' })
  await seen.clock.settle()

  expect(seen.calls.at(-1)).toEqual({ server: SERVER, tool: 'deck_task', args: { number: 7 } })
  // The list gives way to the detail; the top and the tabs stay.
  expect(await ui.find({ key: 'filter' })).toBeUndefined()
  expect(await ui.find({ key: 'tab:tasks' })).toBeDefined()
  const boxes = await texts(ui, 'Box')
  expect(boxes).toContain('返回  任务 / #1 / #7')
  expect(boxes).toContain('#7 Map View')
  expect(boxes).toContain('□ 被 #3 #5 阻塞')
  expect(await texts(ui)).toContain('ready-for-agent · 未指派 · 更新 11-11')
  // The title is bold, its number in the colour of its status.
  expect((await ui.find({ type: 'Text', text: 'Map View' }))?.props.bold).toBe(true)
  expect((await ui.find({ key: 'parent:1' }))?.text).toBe('属于 Spec #1 规格：里程碑一，Claude Code …')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('在 Pane 里展示一个 Spec 的 Child Task 和它们的阻塞关系。')
  expect(boxes).toContain('[x] 树按 Blocking Edge 缩进')
  expect(boxes).toContain('[ ] 可以从树钻进 Task 详情')
  expect(await texts(ui)).toContain('被阻塞 2')
  expect((await ui.find({ key: 'blocker:3' }))?.text).toBe('◇ #3  Pane 布局设计')
  expect((await ui.find({ key: 'blocker:5' }))?.text).toBe('□ #5  任务列表：按分组展示 Task')
  expect((await ui.find({ type: 'Link' }))?.props.href).toBe('https://github.com/acme/shop/issues/7')
  await ui.unmount()
})

test('from a detail b goes back one step at a time, to the row it came from, with the filter kept', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  await ui.press({ key: 'filter' })
  await focus($, 'task:7')

  // o drills into the row the action bar is about.
  await ui.press({ key: 'open' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7')

  // On into a blocker, and on into the one blocking that.
  await ui.press({ key: 'blocker:5' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7 / #5')
  expect(await texts(ui, 'Box')).toContain('#5 Task 5')
  await ui.press({ key: 'blocker:3' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7 / #5 / #3')

  await ui.press({ key: 'back' })
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7 / #5')
  await ui.press({ key: 'back' })
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7')
  await ui.press({ key: 'back' })

  // The list, still filtered to the blocked group, the action bar on the row.
  expect((await ui.findAll({ type: 'Button', text: /^□ #/ })).map(row => row.key)).toEqual(['task:5', 'task:7'])
  expect(await texts(ui)).toContain('#7  ready-for-agent')
  expect(await ui.find({ key: 'back' })).toBeUndefined()
  await ui.unmount()
})

test('a tab left from a detail shows its list when it is shown again', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:3' })
  await seen.clock.settle()
  await ui.press({ key: 'tab:skills' })
  expect(await ui.find({ key: 'back' })).toBeUndefined()
  expect(await texts(ui)).toContain('Skill Source  插件 mattpocock-skills')
  await ui.press({ key: 'tab:tasks' })

  expect(await ui.find({ key: 'back' })).toBeUndefined()
  expect(await ui.find({ key: 'filter' })).toBeDefined()
  await ui.unmount()
})

test('a closed Task with no acceptance criteria shows when it was closed and says it has none', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:15' })
  await seen.clock.settle()

  const lines = await texts(ui)
  expect(await texts(ui, 'Box')).toContain('◆ 已解锁')
  // Closing times are drawn in the local time zone.
  expect(lines).toContainEqual(expect.stringMatching(/^ready-for-agent · octocat · 11-1[12] \d\d:\d\d$/))
  expect(lines).toContain('正文里没有验收条件。')
  // Nothing blocks it, and it belongs to nothing.
  expect(lines.some(line => line.startsWith('被阻塞'))).toBe(false)
  expect(await ui.find({ type: 'Button', text: /^属于/ })).toBeUndefined()
  await ui.unmount()
})

test('above the prompt a detail grows the pane under the top and the tabs, and b gives back the four rows', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await focus($, 'task:7')

  await ui.press({ key: 'open' })
  await seen.clock.settle()

  expect(seen.openedRows).toEqual([4, undefined])
  expect(await texts(ui, 'Box')).toContain('下一步  任务  地图  技能')
  expect(await texts(ui, 'Box')).toContain('返回  任务 / #1 / #7')
  expect(await texts(ui, 'Box')).toContain('#7 Map View')

  await ui.press({ key: 'back' })
  expect(seen.openedRows).toEqual([4, undefined, 4])
  expect(await texts(ui, 'Box')).toContain('□ #7  Map View   被 #3 #5 阻塞   ready-for-agent')
  await ui.unmount()
})

test('a Task that cannot be read says why under the way back', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    detail: () => failed('offline', 'error connecting to api.github.com'),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:3' })
  await seen.clock.settle()

  const lines = await texts(ui)
  expect(lines).toContain('✕ 读取 #3 失败')
  expect(lines).toContain('连不上 GitHub。检查网络后按 r 重试。')
  expect(await ui.find({ key: 'back' })).toBeDefined()
  await ui.unmount()
})

test('the map tab shows the first open Spec: its card, the action bar, and its Child Tasks in a tree of Blocking Edges', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'tab:map' })

  const boxes = await texts(ui, 'Box')
  // The card: which Spec, its title cut to the box, its Child Tasks by group,
  // its progress. The project has another Spec to switch to.
  expect(boxes).toContain('Spec #1切换')
  expect(await texts(ui)).toContain('规格：里程碑一，Claude Code 上的 Matt D…')
  expect(boxes).toContain('◇ 1  ▶ 0  □ 2  ◆ 1')
  expect(boxes).toContain('解锁进度1 / 4 · 25%')
  // The action bar is on the first ready Task, which blocks two others.
  expect(boxes).toContain('#3  挡着 #5 #7执行  详情')
  // A Task hangs under the lowest-numbered Task blocking it, and says what
  // else blocks it; the top level is ready, then closed.
  expect((await texts(ui, 'Button')).filter(text => /^[◇▶□◆├└│ ]/.test(text))).toEqual([
    '◇ #3  Pane 布局设计                 可执行',
    '├─ □ #5 任务列表：按分组展示 Task',
    '└─ □ #7 Map View',
    expect.stringMatching(/^◆ #2  骨架：Configured Projec… 11-1[01] \d\d:\d\d$/),
  ])
  expect(await texts(ui)).toContain('     还被 #5 阻塞')
  expect((await ui.find({ key: 'task:3' }))?.props.autoFocus).toBe(true)
  // A blocked node is dimmed whole: the tree's lines, and the row under it.
  expect((await ui.find({ key: 'task:5' }))?.children).toEqual(
    Array(4).fill(expect.objectContaining({ props: expect.objectContaining({ dimColor: true }) })),
  )
  expect((await ui.find({ type: 'Text', text: '     还被 #5 阻塞' }))?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('the tree keeps its shape as blockers close, and names a blocker outside the Spec', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () =>
      tasks({
        containers: [
          spec(1, '规格一', [3, 4, 5, 6, 7, 8, 9], { closed: 2, inProgress: 0, total: 7 }),
          spec(40, '另一个规格', [41], { closed: 0, inProgress: 0, total: 1 }),
        ],
        // #5 is blocked by #3, which has closed: it is ready, still under #3.
        ready: [task(5, '跟在 #3 后面', { parent: 1, blockedBy: [3] }), task(41, '别处的 Task', { parent: 40 })],
        blocked: [
          // Blocked only from outside the Spec: at the top, saying by what.
          task(6, '等别处', { parent: 1, blockers: [41] }),
          // Blocking each other: drawn once each, not forever.
          task(8, '环一', { parent: 1, blockers: [9] }),
          task(9, '环二', { parent: 1, blockers: [8] }),
          // Under a Task on the loop, though its number is lower.
          task(7, '跟在环后面', { parent: 1, blockers: [8] }),
        ],
        // The latest closed first, as the tasks tab has them.
        done: [
          task(4, '后关闭的', { isOpen: false, parent: 1, closedAt: '2026-11-11T09:00:00Z' }),
          task(3, '已经关闭', { isOpen: false, parent: 1, closedAt: '2026-11-11T05:40:00Z' }),
        ],
      }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'tab:map' })

  expect((await texts(ui, 'Button')).filter(text => /^[◇▶□◆├└│ ]/.test(text))).toEqual([
    '□ #6  等别处                   被 #41 阻塞',
    expect.stringMatching(/^◆ #4  后关闭的 +11-1[12] \d\d:\d\d$/),
    expect.stringMatching(/^◆ #3  已经关闭                 11-1[01] \d\d:\d\d$/),
    '└─ ◇ #5 跟在 #3 后面',
    // A loop is cut where it is reached, after the top level.
    '□ #8  环一                      被 #9 阻塞',
    '├─ □ #7 跟在环后面',
    '└─ □ #9 环二',
  ])
  await focus($, 'task:6')
  expect(await texts(ui, 'Box')).toContain('#6  被 #41 阻塞详情')
  await ui.unmount()
})

// A project with a Spec, a Map and a closed Spec.
const SPECS_AND_MAPS = tasks({
  containers: [
    spec(1, '规格：里程碑一', [3], { closed: 0, inProgress: 0, total: 1 }),
    { ...spec(21, 'Codex 适配走哪条路', [22], { closed: 0, inProgress: 0, total: 1 }), kind: 'map' },
    spec(30, '里程碑零', [31], { closed: 1, inProgress: 0, total: 1 }, { isOpen: false, group: 'done' }),
  ],
  ready: [task(3, '规格一的 Task', { parent: 1 }), task(22, '要定的事', { parent: 21 })],
  done: [task(31, '里程碑零的 Task', { isOpen: false, parent: 30, closedAt: '2026-11-10T05:40:00Z' })],
})

test('s lists only the Specs and Maps, the closed last, and enter shows the one chosen', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => SPECS_AND_MAPS })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })

  await ui.press({ key: 'switch' })

  expect(await texts(ui, 'Box')).toContain('返回  地图 / 切换')
  expect((await ui.findAll({ type: 'Button', text: /^[◇◆] / })).map(button => button.text)).toEqual([
    '◇ Spec #1 规格：里程碑一               0/1',
    '◇ Map #21 Codex 适配走哪条路           0/1',
    '◆ Spec #30 里程碑零                    1/1',
  ])
  // The one shown is where the focus is.
  expect((await ui.find({ key: 'switch:1' }))?.props.autoFocus).toBe(true)

  await ui.press({ key: 'switch:21' })
  expect(await ui.find({ key: 'back' })).toBeUndefined()
  expect(await texts(ui, 'Box')).toContain('Map #21切换')
  expect((await ui.find({ key: 'task:22' }))?.text).toMatch(/^◇ #22 要定的事/)

  // b goes back without switching; a closed Spec can be chosen too.
  await ui.press({ key: 'switch' })
  await ui.press({ key: 'back' })
  expect(await texts(ui, 'Box')).toContain('Map #21切换')
  await ui.press({ key: 'switch' })
  await ui.press({ key: 'switch:30' })
  expect(await texts(ui, 'Box')).toContain('Spec #30切换')
  await ui.unmount()
})

test('m on a Spec in the tasks tab opens its Map View', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => SPECS_AND_MAPS })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:21')

  await ui.press({ key: 'map' })

  expect((await ui.find({ key: 'tab:map' }))?.children).toEqual([
    expect.objectContaining({ props: expect.objectContaining({ bold: true, underline: true }) }),
  ])
  expect(await texts(ui, 'Box')).toContain('Map #21切换')
  await ui.unmount()
})

test('the row saying what a Task belongs to opens that Spec\'s Map View', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'task:7' })
  await seen.clock.settle()

  await ui.press({ key: 'parent:1' })

  expect((await ui.find({ key: 'tab:map' }))?.children).toEqual([
    expect.objectContaining({ props: expect.objectContaining({ bold: true, underline: true }) }),
  ])
  expect(await texts(ui, 'Box')).toContain('Spec #1切换')
  // The detail is left behind, as when a tab is left from one.
  expect(await ui.find({ key: 'back' })).toBeUndefined()
  await ui.unmount()
})

test('with one Spec there is nothing to switch to, and with none the map tab says so', async ($, on) => {
  let answer = tasks({ containers: [spec(1, '唯一的规格', [3], { closed: 0, inProgress: 0, total: 1 })], ready: [task(3, 'T', { parent: 1 })] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  expect(await ui.find({ key: 'switch' })).toBeUndefined()
  expect(await texts(ui, 'Box')).toContain('Spec #1')

  answer = tasks({ ready: [task(3, 'T')] })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()

  const lines = await texts(ui)
  expect(lines).toContain('还没有 Spec 或 Map。')
  expect(lines).toContain('带 Child Task 的 Task 会出现在这里。')
  await ui.unmount()
})

test('above the prompt the map tab grows the pane, the card in one row, and gives the four rows back', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })

  await ui.press({ key: 'tab:map' })

  expect(seen.openedRows).toEqual([4, undefined])
  const boxes = await texts(ui, 'Box')
  expect(boxes).toContain('Spec #1 规格：里程碑一，Claude Code 上的 Matt Deck 闭环1 / 4 · 25%  切换')
  expect(boxes).toContain('#3  挡着 #5 #7执行  详情')
  expect((await ui.find({ key: 'task:5' }))?.text).toBe('├─ □ #5 任务列表：按分组展示 Task')

  // Into a node's detail and back, the pane stays tall.
  await ui.press({ key: 'task:5' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('返回  地图 / #1 / #5')
  await ui.press({ key: 'back' })
  expect(seen.openedRows).toEqual([4, undefined, undefined])
  expect(await texts(ui, 'Box')).toContain('#5  被 #3 阻塞详情')

  await ui.press({ key: 'tab:tasks' })
  expect(seen.openedRows).toEqual([4, undefined, undefined, 4])
  await ui.unmount()
})

test('a tree taller than the pane turns pages under the card', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () =>
      tasks({
        containers: [spec(1, '大规格', [3, ...Array.from({ length: 8 }, (_, i) => 101 + i)], { closed: 0, inProgress: 0, total: 9 })],
        ready: [task(3, '起点', { parent: 1 })],
        blocked: Array.from({ length: 8 }, (_, i) => task(101 + i, `第 ${i + 1} 个`, { parent: 1, blockers: [3] })),
      }),
  })
  await start($)
  await seen.clock.settle()
  // Five rows fit under the fixed twelve.
  const ui = await $.ui.mount({
    ...PANE_TARGET,
    props: { ...PANE_TARGET.props, scroll: { offset: 0, bodyRows: 17 } },
    surface: 'terminal',
  })
  await ui.press({ key: 'tab:map' })
  const nodes = async () => (await ui.findAll({ type: 'Button' })).map(b => b.key).filter(key => key?.startsWith('task:'))

  expect(await nodes()).toEqual(['task:3', 'task:101', 'task:102', 'task:103'])
  expect((await ui.find({ key: 'page:next' }))?.text).toBe('  还有 5 个')

  await ui.press({ key: 'page:next' })
  expect(await nodes()).toEqual(['task:104', 'task:105', 'task:106'])
  expect((await ui.find({ key: 'page:prev' }))?.text).toBe('  前面还有 4 个')

  // The tasks tab keeps its own page.
  await ui.press({ key: 'tab:tasks' })
  expect(await ui.find({ key: 'page:prev' })).toBeUndefined()
  await ui.unmount()
})

test('the skills tab names the Skill Source and lists /ask-matt apart, then the rest, each with its description', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'tab:skills' })

  expect(seen.calls.filter(call => call.tool === 'deck_skills')).toEqual([{ server: SERVER, tool: 'deck_skills', args: {} }])
  const lines = await texts(ui)
  expect(lines).toContain('Skill Source  目录 ~/.claude/skills')
  expect(lines).toContain('通用入口')
  expect(lines).toContain('技能 3')
  expect((await ui.findAll({ type: 'Button', text: /^\// })).map(row => [row.key, row.text])).toEqual([
    ['skill:ask-matt', '/ask-matt               问下一步该做什么。'],
    ['skill:implement', '/implement               开始做一个 Task。'],
    ['skill:tdd', '/tdd                  先写测试，再写实现。'],
    ['skill:wayfinder', '/wayfinder      为不清晰的大工作建立 Map。'],
  ])
  // The command name in the colour of commands; the focus lands on the first.
  expect((await ui.find({ type: 'Text', text: '/implement' }))?.props.color).toBe('suggestion')
  expect((await ui.find({ key: 'skill:ask-matt' }))?.props.autoFocus).toBe(true)
  // The action bar is about /ask-matt.
  expect(await texts(ui, 'Box')).toContain('/ask-matt预填  原文')
  await ui.unmount()
})

test('o shows a skill\'s file as written under the way back, and b goes back to its row', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })
  await focus($, 'skill:tdd')

  await ui.press({ key: 'open' })
  await seen.clock.settle()

  expect(seen.calls.at(-1)).toEqual({ server: SERVER, tool: 'deck_skill', args: { name: 'tdd' } })
  expect(await ui.find({ key: 'skill:tdd' })).toBeUndefined()
  expect(await ui.find({ key: 'tab:skills' })).toBeDefined()
  expect(await texts(ui, 'Box')).toContain('返回  技能 / /tdd预填')
  // The command name bold, in the colour of commands.
  const title = (await ui.findAll({ type: 'Text', text: '/tdd' })).find(found => found.text === '/tdd' && found.props.bold)
  expect(title?.props.color).toBe('suggestion')
  expect(await texts(ui)).toContain('~/.claude/skills/tdd/SKILL.md')
  expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n原文。\n')

  await ui.press({ key: 'back' })

  expect(await ui.find({ key: 'back' })).toBeUndefined()
  expect(await ui.find({ key: 'skill:tdd' })).toBeDefined()
  expect(await texts(ui, 'Box')).toContain('/tdd预填  原文')
  await ui.unmount()
})

test('above the prompt the skills tab is four rows, and a skill\'s text grows the pane and gives the rows back', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })

  const boxes = await texts(ui, 'Box')
  expect(boxes).toContain('/ask-matt  问下一步该做什么。预填  原文')
  expect(boxes).toContain('/ask-matt   /implement   /tdd   /wayfinderSkill Source 目录 ~/.claude/skills')
  expect(seen.openedRows).toEqual([4])

  await focus($, 'skill:implement')
  await ui.press({ key: 'open' })
  await seen.clock.settle()
  expect(seen.openedRows).toEqual([4, undefined])
  expect(await texts(ui, 'Box')).toContain('返回  技能 / /implement预填')

  await ui.press({ key: 'back' })
  expect(seen.openedRows).toEqual([4, undefined, 4])
  expect(await texts(ui, 'Box')).toContain('/implement  开始做一个 Task。预填  原文')
  await ui.unmount()
})

// A plugin Skill Source: its skills are called with the plugin's prefix.
const PLUGIN_SKILLS: Answer = {
  isError: false,
  structuredContent: {
    ok: true,
    source: { type: 'plugin', name: 'mattpocock-skills' },
    skills: [
      { ...SKILL('tdd', '先写测试，再写实现。'), call: '/mattpocock-skills:tdd' },
      { ...SKILL('ask-matt', '问下一步该做什么。'), call: '/mattpocock-skills:ask-matt' },
    ],
  },
}

// The plugin's skills with its /implement.
const PLUGIN_SKILLS_WITH_IMPLEMENT: Answer = {
  isError: false,
  structuredContent: {
    ...(PLUGIN_SKILLS.structuredContent as { skills: object[] }),
    skills: [
      { ...SKILL('implement', '开始做一个 Task。'), call: '/mattpocock-skills:implement' },
      ...(PLUGIN_SKILLS.structuredContent as { skills: object[] }).skills,
    ],
  },
}

test('e puts the skill\'s call in an empty prompt box for the person to send', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, skills: () => PLUGIN_SKILLS })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })

  // From the list, on the row the action bar is about.
  await focus($, 'skill:tdd')
  await ui.press({ key: 'prefill' })
  await seen.clock.settle()
  // And from a skill's text.
  await ui.press({ key: 'skill:ask-matt' })
  await seen.clock.settle()
  await ui.press({ key: 'prefill' })
  await seen.clock.settle()

  expect(seen.filled).toEqual([
    { text: '/mattpocock-skills:tdd ', mode: 'replace' },
    { text: '/mattpocock-skills:ask-matt ', mode: 'replace' },
  ])
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('e leaves a draft in the prompt box as it is and says so', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, draft: '先看一下 #7 的' })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })

  await ui.press({ key: 'prefill' })
  await seen.clock.settle()

  expect(seen.filled).toEqual([])
  expect(seen.copied).toEqual([])
  expect(seen.toasts).toEqual(['输入框里已有草稿，没有覆盖。清空后再按 e：/ask-matt'])
  await ui.unmount()
})

test('where the host cannot fill the prompt box, e copies the call to the clipboard and says so', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, canFill: false })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })

  await ui.press({ key: 'prefill' })
  await seen.clock.settle()

  expect(seen.copied).toEqual(['/ask-matt'])
  expect(seen.toasts).toEqual(['不能预填输入框，已复制到剪贴板：/ask-matt'])
  await ui.unmount()
})

test('a Skill Source that is not there, or holds no skill, says why in place of the list', async ($, on) => {
  const answers: Answer[] = [
    {
      isError: false,
      structuredContent: { ok: false, failure: { kind: 'missing', message: 'the directory ~/.claude/skills does not exist' } },
    },
    { isError: false, structuredContent: { ok: true, source: { type: 'directory', path: '~/.claude/skills' }, skills: [] } },
  ]
  let answer = answers[0]!
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, skills: () => answer })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    expect(await texts(ui)).toContain('✕ 读取技能失败')
    expect(await texts(ui)).toContain('Skill Source 不存在。运行 /matt-deck:configure 重新选定。')
    expect(await ui.find({ key: 'prefill' })).toBeUndefined()
    await ui.unmount()
  }

  // r reads the skills again.
  answer = answers[1]!
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(await texts(ui)).toContain('Skill Source  目录 ~/.claude/skills')
  expect(await texts(ui)).toContain('Skill Source 里没有技能。')
  await ui.unmount()
})

test('skills more than the pane holds turn pages of their own, apart from the tasks tab\'s', async ($, on) => {
  const many: Answer = {
    isError: false,
    structuredContent: {
      ok: true,
      source: { type: 'directory', path: '~/.claude/skills' },
      skills: [SKILL('ask-matt', '问下一步该做什么。'), ...Array.from({ length: 12 }, (_, i) => SKILL(`skill-${i + 10}`, `第 ${i + 10} 个。`))],
    },
  }
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, skills: () => many })
  await start($)
  await seen.clock.settle()
  const short = { ...PANE_TARGET, props: { ...PANE_TARGET.props, scroll: { offset: 0, bodyRows: 14 } } }
  const ui = await $.ui.mount({ ...short, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })

  const rowsShown = async () => (await ui.findAll({ type: 'Button', text: /^\// })).map(row => row.key)
  expect(await rowsShown()).toEqual(['skill:ask-matt', 'skill:skill-10', 'skill:skill-11'])
  await ui.press({ key: 'page:next' })
  expect((await rowsShown())[0]).toBe('skill:skill-12')
  expect(await texts(ui, 'Box')).toContain('/skill-12预填  原文')

  await ui.press({ key: 'tab:tasks' })
  expect(await ui.find({ key: 'page:prev' })).toBeUndefined()
  await ui.press({ key: 'tab:skills' })
  expect(await ui.find({ key: 'page:prev' })).toBeDefined()
  await ui.unmount()
})

test('n while the Session is idle runs /ask-matt with the request at once, and the stages follow its turn to the Recommendation', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, recommendation: () => RECOMMENDED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  expect(await texts(ui)).toContain('在本 Session 运行 /ask-matt。')

  await ui.press({ key: 'ask' })

  expect(seen.ran).toEqual([
    { command: 'mattpocock-skills:ask-matt', args: 'Matt Deck Recommendation Request request-1. 快照 1' },
  ])
  expect(await texts(ui)).toContain('已交给 Session，等这一回合开始。')
  expect((await ui.find({ type: 'Text', text: '已发出' }))?.props).toEqual(expect.objectContaining({ bold: true }))
  // Sent at once, it was never held: that stage is not one gone through.
  expect((await ui.find({ type: 'Text', text: '持有中' }))?.props).toEqual(expect.objectContaining({ dimColor: true }))

  await turnStart($, 't1', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')
  expect(await texts(ui)).toContain('/ask-matt 运行中，已附带 Task Snapshot。')
  expect((await ui.find({ type: 'Text', text: '运行中' }))?.props).toEqual(expect.objectContaining({ bold: true }))
  expect((await ui.find({ type: 'Text', text: '已发出' }))?.props).toEqual(expect.objectContaining({ color: 'suggestion' }))

  await turnEnd($, 't1', '先做 #3。')
  await seen.clock.settle()

  expect(seen.calls.filter(call => call.tool === 'deck_recommendation').map(call => call.args)).toEqual([
    { requestId: 'request-1' },
  ])
  expect((await ui.find({ type: 'Text', text: '已回答' }))?.props).toEqual(expect.objectContaining({ bold: true }))
  const shown = await texts(ui)
  for (const line of [
    '下一个成就',
    '#3 Pane 布局设计',
    '先画停靠在侧边的线框图，再画输入框上方的。',
    '/prototype',
    '它挡着 #5、#7、#8，放开 10 个 Task。',
  ]) {
    expect(shown.some(text => text.includes(line))).toBe(true)
  }
  // A field with nothing in it says so.
  expect(shown).toContain('无')
  expect((await ui.find({ key: 'ask' }))?.text).toBe('再问一次')
  await ui.unmount()
})

test('n while the Session is busy holds the request, which goes once the turn has ended, with the Task Snapshot of then', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')

  await ui.press({ key: 'ask' })

  expect(await texts(ui)).toContain('Session 忙碌，空闲后自动发出。')
  // While held, sent or running there is no n to make another request.
  expect(await ui.find({ key: 'ask' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: '持有中' }))?.props).toEqual(expect.objectContaining({ bold: true }))
  expect(await ui.find({ key: 'cancel' })).toBeDefined()
  // Nothing is made or run while the turn goes on: the Task Snapshot is the
  // one of when the request goes.
  const asks = () => seen.calls.filter(call => call.tool === 'deck_ask').length
  expect(asks()).toBe(0)
  expect(seen.ran).toEqual([])

  // Not from within the turn's end, which the engine would refuse, but just
  // after it.
  await turnEnd($, 't1')
  expect(seen.ran).toEqual([])
  await seen.clock.advance(100)
  expect(asks()).toBe(1)
  expect(seen.ran).toEqual([
    { command: 'mattpocock-skills:ask-matt', args: 'Matt Deck Recommendation Request request-1. 快照 1' },
  ])
  expect(await texts(ui)).toContain('已交给 Session，等这一回合开始。')
  expect(await ui.find({ key: 'cancel' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: '持有中' }))?.props).toEqual(expect.objectContaining({ color: 'suggestion' }))

  expect(await ui.find({ key: 'ask' })).toBeUndefined()
  await turnStart($, 't2', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')
  expect(await ui.find({ key: 'ask' })).toBeUndefined()
  expect(asks()).toBe(1)
  await ui.unmount()
})

test('while the request is held, sent or running, n is taken by the stages, in both placements, and does nothing', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const docked = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await docked.press({ key: 'tab:next' })
  const asks = () => seen.calls.filter(call => call.tool === 'deck_ask').length
  // A key no Button of the Pane holds goes to the prompt, and the keyboard
  // with it: one Button holds n, and pressing it makes nothing.
  const expectStagesTakeN = async (stage: string) => {
    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      const holders = (await ui.findAll({ type: 'Button' })).filter(button => button.props.hotkey === 'n')
      expect(holders).toHaveLength(1)
      const [before, ran] = [asks(), seen.ran.length]
      await ui.press({ key: holders[0].key! })
      await seen.clock.advance(100)
      expect([asks(), seen.ran.length]).toEqual([before, ran])
      expect((await ui.find({ type: 'Text', text: stage }))?.props).toEqual(expect.objectContaining({ bold: true }))
      await ui.unmount()
    }
  }
  await turnStart($, 't1')
  await docked.press({ key: 'ask' })

  await docked.unmount()

  await expectStagesTakeN('持有中')
  await turnEnd($, 't1')
  await seen.clock.advance(100)
  expect(seen.ran).toHaveLength(1)
  await expectStagesTakeN('已发出')
  await turnStart($, 't2', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')
  await expectStagesTakeN('运行中')

  expect(asks()).toBe(1)
})

test('n pressed again and again while the request is held, then c, cancels it', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')
  await ui.press({ key: 'ask' })
  const stages = (await ui.findAll({ type: 'Button' })).find(button => button.props.hotkey === 'n')!

  await ui.press({ key: stages.key! })
  await ui.press({ key: stages.key! })
  await ui.press({ key: 'cancel' })
  await turnEnd($, 't1')
  await seen.clock.advance(1_000)

  expect(seen.calls.filter(call => call.tool === 'deck_ask')).toEqual([])
  expect(seen.ran).toEqual([])
  expect(await texts(ui)).toContain('已取消。请求没有发出。')
  await ui.unmount()
})

test('a held request can be cancelled, and is not sent when the turn ends', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')
  await ui.press({ key: 'ask' })

  await ui.press({ key: 'cancel' })
  await turnEnd($, 't1')
  await seen.clock.advance(1_000)

  expect(seen.calls.filter(call => call.tool === 'deck_ask')).toEqual([])
  expect(seen.ran).toEqual([])
  expect(await texts(ui)).toContain('已取消。请求没有发出。')
  expect((await ui.find({ key: 'ask' }))?.text).toBe('我现在该做什么')

  // Asked again, it goes.
  await ui.press({ key: 'ask' })
  expect(seen.ran).toHaveLength(1)
  await ui.unmount()
})

test('a held request cancelled just as it is about to go is not sent', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  // The write that sends the request says it is on its way, then waits for
  // the one that cancels it, and so comes too late: it is made again, of a
  // request now cancelled.
  let sending = () => undefined as void
  const isSending = new Promise<void>(go => (sending = go))
  let cancelled = () => undefined as void
  const isCancelled = new Promise<void>(go => (cancelled = go))
  on('state.set', { plugin: 'matt-deck', key: 'ask' }, async (_, e, next) => {
    if (e.value.value.status === 'sent') {
      sending()
      await isCancelled
    }
    const set = await next(e)
    if (e.value.value.status === 'cancelled') {
      cancelled()
    }

    return set
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')
  await ui.press({ key: 'ask' })
  await turnEnd($, 't1')

  const advanced = seen.clock.advance(100)
  await isSending
  await Promise.all([advanced, ui.press({ key: 'cancel' })])

  expect(seen.calls.filter(call => call.tool === 'deck_ask')).toEqual([])
  expect(seen.ran).toEqual([])
  expect(await texts(ui)).toContain('已取消。请求没有发出。')
  await ui.unmount()
})

test('a /clear drops the held request', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')
  await ui.press({ key: 'ask' })

  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await turnEnd($, 't1')
  await seen.clock.advance(1_000)

  expect(seen.ran).toEqual([])
  expect(await texts(ui)).toContain('在本 Session 运行 /ask-matt。')
  await ui.unmount()
})

test('a turn that ends without deck_recommend shows its answer as written', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await ui.press({ key: 'ask' })
  await turnStart($, 't1', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')

  // Another turn's end is not the request's.
  await turnEnd($, 't0', '别的回合。')
  await seen.clock.settle()
  expect(await texts(ui)).toContain('/ask-matt 运行中，已附带 Task Snapshot。')

  await turnEnd($, 't1', '先做 #3。它挡着 #5、#7、#8。')
  await seen.clock.settle()

  expect(await texts(ui)).toContain('没有收到 deck_recommend 的回报。')
  expect((await ui.find({ type: 'Markdown' }))?.props).toEqual(expect.objectContaining({ text: '先做 #3。它挡着 #5、#7、#8。' }))
  expect((await ui.find({ key: 'ask' }))?.text).toBe('再问一次')

  // Asked again: a new request, its own id.
  await ui.press({ key: 'ask' })
  expect(seen.ran.map(run => run.args)).toEqual([
    'Matt Deck Recommendation Request request-1. 快照 1',
    'Matt Deck Recommendation Request request-2. 快照 2',
  ])
  expect(await texts(ui)).toContain('已交给 Session，等这一回合开始。')
  await ui.unmount()
})

test('a turn begun while the request is being made holds it, to be made anew when the turn ends', async ($, on) => {
  // The first deck_ask answers only when the test lets it, and says when it
  // has been asked.
  let asked = () => undefined as void
  const isAsked = new Promise<void>(go => (asked = go))
  let release = () => undefined as void
  const released = new Promise<void>(go => (release = go))
  let count = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => {
      if (tool !== 'deck_ask' || ++count > 1) {
        return undefined
      }
      asked()

      return released
    },
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })

  const pressed = ui.press({ key: 'ask' })
  await isAsked
  await turnStart($, 't1')
  release()
  await pressed

  expect(seen.ran).toEqual([])
  expect(await texts(ui)).toContain('Session 忙碌，空闲后自动发出。')
  await turnEnd($, 't1')
  await seen.clock.advance(100)
  expect(seen.ran.map(run => run.args)).toEqual(['Matt Deck Recommendation Request request-2. 快照 2'])
  expect((await ui.find({ type: 'Text', text: '持有中' }))?.props).toEqual(expect.objectContaining({ color: 'suggestion' }))
  await ui.unmount()
})

test('n pressed twice before the Pane is drawn again makes one request', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })

  await Promise.all([ui.press({ key: 'ask' }), ui.press({ key: 'ask' })])

  expect(seen.calls.filter(call => call.tool === 'deck_ask')).toHaveLength(1)
  expect(seen.ran.map(run => run.args)).toEqual(['Matt Deck Recommendation Request request-1. 快照 1'])
  expect(await texts(ui)).toContain('已交给 Session，等这一回合开始。')
  await ui.unmount()
})

test('n pressed twice while the Session is busy holds one request, sent once when the turn has ended', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await turnStart($, 't1')

  await Promise.all([ui.press({ key: 'ask' }), ui.press({ key: 'ask' })])

  expect(await texts(ui)).toContain('Session 忙碌，空闲后自动发出。')
  expect(seen.ran).toEqual([])
  await turnEnd($, 't1')
  await seen.clock.advance(1_000)
  expect(seen.ran.map(run => run.args)).toEqual(['Matt Deck Recommendation Request request-1. 快照 1'])
  await ui.unmount()
})

test('n that reaches the Mod once the request is running makes no new request', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  // The second press of n waits until the test lets it through: a press on a
  // Pane drawn before the request it then finds.
  let letThrough = () => undefined as void
  const isLetThrough = new Promise<void>(go => (letThrough = go))
  let presses = 0
  on('ui.press', async (_, e, next) => {
    if (e.element === 'ask' && ++presses === 2) {
      await isLetThrough
    }

    return next(e)
  })
  // The first press settles only with the second, so the test waits on the
  // request it sends.
  let sent = () => undefined as void
  const isSent = new Promise<void>(go => (sent = go))
  on('state.set', { plugin: 'matt-deck', key: 'ask' }, (_, e, next) => {
    if (e.value.value.requestId !== undefined) {
      sent()
    }

    return next(e)
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })

  const pressed = [ui.press({ key: 'ask' }), ui.press({ key: 'ask' })]
  await isSent
  await turnStart($, 't1', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')
  letThrough()
  await Promise.all(pressed)

  expect(await texts(ui)).toContain('/ask-matt 运行中，已附带 Task Snapshot。')
  expect(seen.calls.filter(call => call.tool === 'deck_ask')).toHaveLength(1)
  expect(seen.ran.map(run => run.args)).toEqual(['Matt Deck Recommendation Request request-1. 快照 1'])
  await ui.unmount()
})

test('a request the Deck service cannot make is not sent, and says why', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    ask: () => ({
      isError: false,
      structuredContent: { ok: false, failure: { kind: 'unknown-skill', message: 'the Skill Source has no skill named ask-matt' } },
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })

  await ui.press({ key: 'ask' })

  expect(seen.ran).toEqual([])
  expect(seen.toasts).toEqual(['“我现在该做什么”没有发出：the Skill Source has no skill named ask-matt'])
  expect((await ui.find({ key: 'ask' }))?.text).toBe('我现在该做什么')
  await ui.unmount()
})

test('above the prompt the stages take the primary button\'s place in every tab, and the answer is two rows, o showing it all', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, recommendation: () => RECOMMENDED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...inline(96), surface: 'terminal' })
  expect(await ui.find({ key: 'ask' })).toBeDefined()

  await ui.press({ key: 'ask' })
  await turnStart($, 't1', '/mattpocock-skills:ask-matt Matt Deck Recommendation Request request-1. 快照 1')
  // In the tasks tab too, the stages stand where the button was.
  expect(await ui.find({ key: 'ask' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: '运行中' }))?.props).toEqual(expect.objectContaining({ bold: true }))

  await turnEnd($, 't1', '先做 #3。')
  await seen.clock.settle()
  await ui.press({ key: 'tab:next' })
  const boxes = await texts(ui, 'Box')
  expect(boxes).toContain('下一步  任务  地图  技能再问一次')
  expect(boxes).toContain('下一个成就  ◇ #3 Pane 布局设计   技能 /prototype   阻塞 无执行这个 Task e  全文')
  expect(await texts(ui)).toContain('下一步 先画停靠在侧边的线框图，再画输入框上方的。  理由 它挡着 #5、#7、#8，放开 10 个 Task。')

  const rows = seen.openedRows.length
  await ui.press({ key: 'answer' })
  expect(seen.openedRows.slice(rows)).toEqual([undefined])
  expect(await texts(ui)).toContain('它挡着 #5、#7、#8，放开 10 个 Task。')
  await ui.press({ key: 'back' })
  expect(seen.openedRows.slice(rows)).toEqual([undefined, 4])
  await ui.unmount()
})

// The Execute Prompt of the Task `number` as this fake Deck service's
// deck_execute writes it: no text the Mod could write itself, so a Mod that
// prefills it took it from deck_execute.
const executedBy = (number: number) => `Execute Prompt of #${number} as deck_execute writes it 9w3k`

// The Execute Prompt of the Task `number` as the person sends it: the Skill
// Source's /implement on the Task, and the ask to report.
const executePrompt = (call: string, number: number) =>
  `${call} #${number}\n\n` +
  `When you finish, call the tool deck_report for Task #${number}: what you did, ` +
  'and the Acceptance Evidence for each acceptance criterion with where it comes from. '

test('e on a ready Task puts its Execute Prompt in the prompt box, from the list, the detail and the Map View, and occupies nothing', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // The action bar is about #3, where the focus lands.
  expect(await texts(ui, 'Button')).toEqual(expect.arrayContaining(['执行', '详情']))
  await ui.press({ key: 'execute' })
  await seen.clock.settle()
  // A blocked Task has nothing to execute.
  await focus($, 'task:5')
  expect(await ui.find({ key: 'execute' })).toBeUndefined()
  // From the detail's way back.
  await ui.press({ key: 'task:3' })
  await seen.clock.settle()
  await ui.press({ key: 'execute' })
  await seen.clock.settle()
  // From the Map View's action bar.
  await ui.press({ key: 'back' })
  await ui.press({ key: 'tab:map' })
  await focus($, 'task:3')
  await ui.press({ key: 'execute' })
  await seen.clock.settle()

  expect(seen.filled.map(fill => fill.text)).toEqual(Array(3).fill(`${executedBy(3)} `))
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
  await ui.unmount()
})

test('e on the Recommendation puts the recommended Task\'s Execute Prompt in the prompt box, in both placements', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, recommendation: () => RECOMMENDED })
  await start($)
  await seen.clock.settle()
  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await ui.press({ key: 'tab:next' })
    if (target === PANE_TARGET) {
      await ui.press({ key: 'ask' })
      await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
      await turnEnd($, 't1')
      await seen.clock.settle()
    }
    expect((await ui.find({ key: 'execute' }))?.text).toBe('执行这个 Task')
    await ui.press({ key: 'execute' })
    await seen.clock.settle()
    await ui.unmount()
  }

  expect(seen.filled.map(fill => fill.text)).toEqual(Array(2).fill(`${executedBy(3)} `))
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
})

test('without /implement in the Skill Source, e says so and fills nothing', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, skills: () => PLUGIN_SKILLS })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'execute' })
  await seen.clock.settle()

  expect(seen.filled).toEqual([])
  expect(seen.toasts).toEqual(['Skill Source 里没有 implement 技能，不能预填执行 #3。'])
  await ui.unmount()
})

// The person sending `text`, which runs the command `name` with `args`
// when given.
const submit = ($: Engine, text: string, command?: { name: string; args: string }) =>
  $.prompt.submit({ text, ...(command === undefined ? {} : { command }), wait: false, origin: { kind: 'composer' } })

test('a sent /implement hands its arguments, as sent, to the Deck service to occupy the Task they refer to for this Session, the Execute Prompt or typed by hand', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT })
  await start($)
  await seen.clock.settle()
  const occupies = () => seen.calls.filter(call => call.tool === 'deck_occupy').map(call => call.args)
  const execute = executePrompt('/mattpocock-skills:implement', 3).trim()

  await submit($, execute, { name: 'mattpocock-skills:implement', args: execute.slice(execute.indexOf(' ') + 1) })
  await seen.clock.settle()
  expect(occupies()).toEqual([{ session: 'a1b2c3d4-session', reference: execute.slice(execute.indexOf(' ') + 1) }])
  // The Tasks are read again to show it.
  expect(seen.calls.at(-1)?.tool).toBe('deck_tasks')

  for (const args of ['#7', '7 先写测试', 'https://github.com/acme/shop/issues/7']) {
    await submit($, `/mattpocock-skills:implement ${args}`, { name: 'mattpocock-skills:implement', args })
  }
  await seen.clock.settle()
  // The Deck service reads which Task each refers to, and checks a link is
  // to the Task Source's repository.
  expect(occupies().slice(1)).toEqual(['#7', '7 先写测试', 'https://github.com/acme/shop/issues/7'].map(reference => ({ session: 'a1b2c3d4-session', reference })))
})

test('a prompt that does not run /implement, or that was not sent, asks the Deck service nothing; /implement on no Task, told so, says nothing', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    isDropped: text => text.endsWith('不发'),
  })
  await start($)
  await seen.clock.settle()

  // Another skill on a Task, and the text of one that runs no command.
  await submit($, '/mattpocock-skills:tdd #3', { name: 'mattpocock-skills:tdd', args: '#3' })
  await submit($, '帮我 /mattpocock-skills:implement #3')
  // Stopped by a hook beneath.
  await submit($, '/mattpocock-skills:implement #3 不发', { name: 'mattpocock-skills:implement', args: '#3 不发' })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])

  // /implement on no Task: the Deck service reads it and says so.
  await submit($, '/mattpocock-skills:implement 先看看', { name: 'mattpocock-skills:implement', args: '先看看' })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_occupy').map(call => call.args)).toEqual([{ session: 'a1b2c3d4-session', reference: '先看看' }])
  expect(seen.toasts).toEqual([])
})

test('a Task held by another Session stays with it, and the person is told who holds it', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    occupy: () => ({ isError: false, structuredContent: { ok: true, occupied: false, ...heldBy('3f9c21d0-other'), isOrphaned: false } }),
  })
  await start($)
  await seen.clock.settle()

  await submit($, '/mattpocock-skills:implement #3', { name: 'mattpocock-skills:implement', args: '#3' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#3 正由 Session 3f9c21d0 执行，本 Session 没有登记 Occupancy。'])
})

test('a Task whose Session has ended stays Orphaned, and the person is told that Session has ended', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    occupy: () => ({
      isError: false,
      structuredContent: { ok: true, occupied: false, ...heldBy('9043fe32-ended'), isOrphaned: true },
    }),
  })
  await start($)
  await seen.clock.settle()

  await submit($, '/mattpocock-skills:implement #3', { name: 'mattpocock-skills:implement', args: '#3' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#3 的 Session 已结束，本 Session 没有登记 Occupancy。在 Pane 里按 t 接管或 x 释放。'])
  expect(seen.calls.filter(call => call.tool === 'deck_occupy').map(call => call.args)).toEqual([
    { session: 'a1b2c3d4-session', reference: '#3' },
  ])
})

// The project with #16 executed by this Session and #17 by another.
const OCCUPIED = tasks({
  ready: [task(3, 'Pane 布局设计', { labels: ['ready-for-human'] })],
  inProgress: [
    task(16, '命令行', { labels: ['ready-for-agent'], occupant: 'a1b2c3d4-session' }),
    task(17, '从本仓库安装', { labels: ['ready-for-agent'], occupant: '3f9c21d0-other' }),
  ],
})

test('an occupied Task is in progress, with the Session occupying it, and the top names this Session\'s Task', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => OCCUPIED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  const lines = await texts(ui)
  expect(lines.join('')).toContain('本 Session ▶ #16 命令行')
  expect((await ui.find({ key: 'task:16' }))?.text).toMatch(/^▶ #16 命令行 +本 Session$/)
  expect((await ui.find({ key: 'task:17' }))?.text).toMatch(/^◐ #17 从本仓库安装 +3f9c21d0$/)
  expect((await ui.find({ type: 'Text', text: '◐' }))?.props).toEqual(expect.objectContaining({ color: 'inactive' }))
  // Nothing to execute on a Task in progress.
  for (const row of ['task:16', 'task:17']) {
    await focus($, row)
    expect(await ui.find({ key: 'execute' })).toBeUndefined()
  }
  await ui.unmount()

  const inline = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect((await texts(inline)).join('')).toContain('▶ #16')
  await focus($, 'task:17')
  expect((await texts(inline)).join('')).toMatch(/◐ #17 从本仓库安装 +3f9c21d0/)
  await inline.unmount()
})

test('on a Task in progress the action bar and the detail release this Session\'s, and take over another\'s', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => OCCUPIED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const actions = async () => (await ui.findAll({ type: 'Button' })).map(button => button.key)

  await focus($, 'task:16')
  expect((await ui.find({ key: 'release' }))?.text).toBe('释放')
  expect(await ui.find({ key: 'takeover' })).toBeUndefined()
  await focus($, 'task:17')
  expect((await ui.find({ key: 'takeover' }))?.text).toBe('接管')
  expect(await ui.find({ key: 'release' })).toBeUndefined()
  // The detail's way back has the same.
  await ui.press({ key: 'task:17' })
  await seen.clock.settle()
  expect(await actions()).toEqual(expect.arrayContaining(['back', 'takeover']))
  await ui.press({ key: 'back' })
  await ui.press({ key: 'task:16' })
  await seen.clock.settle()
  expect(await actions()).toEqual(expect.arrayContaining(['back', 'release']))
  await ui.unmount()

  const inline = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await inline.press({ key: 'back' })
  await focus($, 'task:17')
  expect((await inline.find({ key: 'takeover' }))?.text).toBe('接管')
  await inline.unmount()
})

test('x releases this Session\'s Occupancy, and the Tasks are read again to show it', async ($, on) => {
  let list = OCCUPIED
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => list })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:16')
  list = tasks({
    ready: [task(3, 'Pane 布局设计'), task(16, '命令行')],
    inProgress: [task(17, '从本仓库安装', { occupant: '3f9c21d0-other' })],
  })
  await ui.press({ key: 'release' })
  await seen.clock.settle()

  expect(seen.calls.filter(call => call.tool === 'deck_release').map(call => call.args)).toEqual([
    { task: 16, session: 'a1b2c3d4-session' },
  ])
  expect(seen.calls.at(-1)?.tool).toBe('deck_tasks')
  expect((await ui.find({ key: 'task:16' }))?.text).toMatch(/^◇ #16 命令行 +可执行$/)
  expect((await texts(ui)).join('')).toContain('本 Session 没有在执行 Task')
  await ui.unmount()
})

test('a release the Deck service refuses says why', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    release: () => ({ isError: false, structuredContent: { ok: false, failure: { kind: 'offline', message: '连不上 GitHub' } } }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:16')
  await ui.press({ key: 'release' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#16 的 Occupancy 没有释放：连不上 GitHub'])
  await ui.unmount()
})

test('a release of an Occupancy that passed to another Session says it released nothing', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    release: () => ({ isError: false, structuredContent: { ok: true, released: false } }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:16')
  await ui.press({ key: 'release' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#16 的 Occupancy 已转给别的 Session，没有释放。'])
  await ui.unmount()
})

// What the take-over confirmation of #17 says, docked.
const TAKEOVER_LINES = ['◐ #17 正由 Session 3f9c21d0 执行', '接管会把 Occupancy 转给本 Session。']

test('t on another Session\'s Task asks to confirm; c leaves everything as it was', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await seen.clock.settle()

  // In the action bar's place, the list under it as it was.
  const lines = await texts(ui)
  expect(lines.join('\n')).toContain(TAKEOVER_LINES[0])
  expect(lines).toContain(TAKEOVER_LINES[1])
  expect((await ui.find({ key: 'takeover:confirm' }))?.text).toBe('接管')
  expect((await ui.find({ key: 'takeover:cancel' }))?.text).toBe('取消')
  expect(await ui.find({ key: 'open' })).toBeUndefined()
  expect((await ui.find({ key: 'task:17' }))?.text).toMatch(/^◐ #17 从本仓库安装 +3f9c21d0$/)

  await ui.press({ key: 'takeover:cancel' })
  await seen.clock.settle()
  // From the detail: the asking under the way back, with no second t beside it.
  await ui.press({ key: 'task:17' })
  await seen.clock.settle()
  await ui.press({ key: 'takeover' })
  expect((await texts(ui)).join('\n')).toContain(TAKEOVER_LINES[0])
  expect(await ui.find({ key: 'takeover' })).toBeUndefined()
  expect(await ui.find({ key: 'takeover:confirm' })).toBeDefined()
  // Going back gives the asking up.
  await ui.press({ key: 'back' })
  await seen.clock.settle()
  expect((await texts(ui)).join('\n')).not.toContain(TAKEOVER_LINES[0])
  await seen.clock.settle()

  expect((await texts(ui)).join('\n')).not.toContain(TAKEOVER_LINES[0])
  expect((await ui.find({ key: 'takeover' }))?.text).toBe('接管')
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
  expect(seen.filled).toEqual([])
  await ui.unmount()
})

test('a confirmed take-over moves the Occupancy to this Session, then puts the Execute Prompt in the prompt box', async ($, on) => {
  let list = OCCUPIED
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => list,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  list = tasks({
    inProgress: [
      task(16, '命令行', { occupant: 'a1b2c3d4-session' }),
      task(17, '从本仓库安装', { occupant: 'a1b2c3d4-session' }),
    ],
  })
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()

  expect(seen.calls.filter(call => call.tool === 'deck_occupy').map(call => call.args)).toEqual([
    { session: 'a1b2c3d4-session', task: 17, takeOver: '3f9c21d0-other' },
  ])
  expect(seen.filled.map(fill => fill.text)).toEqual([`${executedBy(17)} `])
  expect((await texts(ui)).join('\n')).not.toContain(TAKEOVER_LINES[0])
  expect((await ui.find({ key: 'task:17' }))?.text).toMatch(/^▶ #17 从本仓库安装 +本 Session$/)
  await ui.unmount()
})

test('a take-over the Deck service refuses says why and fills nothing', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    occupy: () => ({ isError: false, structuredContent: { ok: false, failure: { kind: 'not-open', message: '#17 is closed' } } }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#17 没有接管：#17 is closed'])
  expect(seen.filled).toEqual([])
  await ui.unmount()
})

test('a take-over of a Task that passed to a third Session says who holds it and fills nothing', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    occupy: () => ({ isError: false, structuredContent: { ok: true, occupied: false, ...heldBy('77e0aa15-third') } }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual(['#17 已改由 Session 77e0aa15 执行，没有接管。'])
  expect(seen.filled).toEqual([])
  await ui.unmount()
})

// A Codex Session, as the Deck service names it: its id begins with the time
// it was started, so it goes by its last 8 characters.
const BY_CODEX = {
  occupant: '019a8c3e-1f2b-7c4d-9e0f-0a1b045b96fc',
  occupantHost: 'codex',
  occupantShort: '045b96fc',
}

// The project with #16 executed by this Session and #17, under Spec #1, by a
// Codex Session; #17's title too long for its row docked.
const CODEX_OCCUPIED = tasks({
  containers: [spec(1, '规格：里程碑二', [16, 17], { closed: 0, inProgress: 2, total: 2 })],
  inProgress: [
    task(16, '命令行', { parent: 1, occupant: 'a1b2c3d4-session' }),
    task(17, '从本仓库安装并在 Codex 里打开', { parent: 1, ...BY_CODEX }),
  ],
})

test('a Task a Codex Session holds is written Codex and the last 8 of its id, in the list, the Map View and above the prompt, its title cut to make room', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => CODEX_OCCUPIED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // Docked the row is the pane's 42 columns, the title giving way.
  expect((await ui.find({ key: 'task:17' }))?.text).toBe('◐ #17 从本仓库安装并在 Cod… Codex 045b96fc')
  await ui.press({ key: 'tab:map' })
  expect((await ui.find({ key: 'task:17' }))?.text).toBe('◐ #17 从本仓库安装并在 Cod… Codex 045b96fc')
  await ui.press({ key: 'task:17' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('◐ 进行中 · Codex 045b96fc')
  await ui.unmount()

  const inline = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await inline.press({ key: 'back' })
  await inline.press({ key: 'tab:tasks' })
  await focus($, 'task:17')
  expect((await texts(inline)).join('')).toMatch(/◐ #17 从本仓库安装并在 Codex 里打开 +Codex 045b96fc/)
  await inline.unmount()
})

test('the take-over confirmation of a Task a Codex Session holds names that Session by its host', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => CODEX_OCCUPIED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
  })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await focus($, 'task:17')
    await ui.press({ key: 'takeover' })
    expect((await texts(ui)).join('\n')).toContain('◐ #17 正由 Codex 045b96fc 执行')
    await ui.press({ key: 'takeover:cancel' })
    await ui.unmount()
  }
})

test('a Task a Codex Session holds, or passed to while taking it over, says so in the toast', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => OCCUPIED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    occupy: () => ({ isError: false, structuredContent: { ok: true, occupied: false, ...BY_CODEX, isOrphaned: false } }),
  })
  await start($)
  await seen.clock.settle()

  await submit($, '/mattpocock-skills:implement #3', { name: 'mattpocock-skills:implement', args: '#3' })
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()

  expect(seen.toasts).toEqual([
    '#3 正由 Codex 045b96fc 执行，本 Session 没有登记 Occupancy。',
    '#17 已改由 Codex 045b96fc 执行，没有接管。',
  ])
  expect(seen.filled).toEqual([])
  await ui.unmount()
})

// A take-over confirmed where the Execute Prompt could not follow.
const takeOverUnfollowed = async ($: Engine, on: On, options: { skills: () => Answer; draft?: string }) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => OCCUPIED, ...options })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()

  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
  expect(seen.filled).toEqual([])
  expect((await ui.find({ key: 'takeover' }))?.text).toBe('接管')
  await ui.unmount()

  return seen.toasts
}

test('without /implement in the Skill Source, a confirmed take-over leaves the Occupancy where it is and says so', async ($, on) => {
  expect(await takeOverUnfollowed($, on, { skills: () => PLUGIN_SKILLS })).toEqual([
    'Skill Source 里没有 implement 技能，没有接管 #17。',
  ])
})

test('with a draft in the prompt box, a confirmed take-over leaves the Occupancy where it is and says so', async ($, on) => {
  expect(
    await takeOverUnfollowed($, on, { skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT, draft: '先看一下 #7 的' }),
  ).toEqual(['输入框里已有草稿，没有接管 #17。清空后再接管。'])
})

test('above the prompt the take-over confirmation is the third row with its keys and the fourth saying what it does', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => OCCUPIED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })

  await focus($, 'task:17')
  await ui.press({ key: 'takeover' })
  await seen.clock.settle()

  const lines = await texts(ui)
  expect(lines.join('\n')).toContain(TAKEOVER_LINES[0])
  expect(lines).toContain(TAKEOVER_LINES[1])
  expect(await ui.find({ key: 'takeover:confirm' })).toBeDefined()
  // Two rows, not a box.
  expect((await ui.findAll({ type: 'Box' })).filter(box => box.props.borderStyle !== undefined)).toEqual([])
  await ui.unmount()
})

test('e on the Recommendation of another Session\'s Task asks to take it over first, from the next tab', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    tasks: () => OCCUPIED,
    recommendation: () => ({
      isError: false,
      structuredContent: {
        found: true,
        recommendation: { ...(RECOMMENDED.structuredContent as { recommendation: object }).recommendation, task: 17 },
      },
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await ui.press({ key: 'ask' })
  await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
  await turnEnd($, 't1')
  await seen.clock.settle()

  await ui.press({ key: 'execute' })
  await seen.clock.settle()
  expect(seen.filled).toEqual([])
  expect((await texts(ui)).join('\n')).toContain(TAKEOVER_LINES[0])

  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_occupy').map(call => call.args)).toEqual([
    { session: 'a1b2c3d4-session', task: 17, takeOver: '3f9c21d0-other' },
  ])
  expect(seen.filled.map(fill => fill.text)).toEqual([`${executedBy(17)} `])
  await ui.unmount()
})

test('a closed Task recommended has nothing to execute', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    recommendation: () => ({
      isError: false,
      structuredContent: {
        found: true,
        recommendation: { ...(RECOMMENDED.structuredContent as { recommendation: object }).recommendation, task: 15 },
      },
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await ui.press({ key: 'ask' })
  await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
  await turnEnd($, 't1')
  await seen.clock.settle()

  expect(await texts(ui)).toContain('下一个成就')
  expect(await ui.find({ key: 'execute' })).toBeUndefined()
  await ui.unmount()
})

// The calls of a tool the Mod made, by their arguments.
const callsOf = (seen: { calls: { tool: string; args?: Record<string, unknown> }[] }, tool: string) =>
  seen.calls.filter(call => call.tool === tool).map(call => call.args)

test('in a Configured Project the Session beats as it starts and every minute, and says it ended as it ends', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }])

  await seen.clock.advance(60_000)
  expect(callsOf(seen, 'deck_heartbeat')).toHaveLength(2)

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  expect(callsOf(seen, 'deck_end_session')).toEqual([{ session: 'a1b2c3d4-session' }])
  expect(seen.processes).toEqual([])
})

// As the process exits, the Deck service has gone before session.end, and a
// connection to it throws.
const EXITING = new Error('$.mcp.connect is not available in this mode: no session is bound in this process')

test('a Session exiting with the Deck service gone says it ended through a one-shot run of the kernel', async ($, on) => {
  let isExiting = false
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    connecting: () => {
      if (isExiting) throw EXITING
    },
  })
  await start($)
  await seen.clock.settle()

  isExiting = true
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  expect(callsOf(seen, 'deck_end_session')).toEqual([])
  expect(seen.processes.map(({ argv }) => argv)).toEqual([
    ['node', `${PLUGIN_ROOT}/cli/end-session.ts`, 'a1b2c3d4-session'],
  ])
  // Within the time session.end itself has (1.5 s).
  expect(seen.processes[0]!.init!.timeoutMs! < 1_500).toBe(true)
})

test('a Session whose end the Deck service could not take records it through the one-shot run', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_end_session' ? Promise.reject(new Error('MCP server disconnected')) : undefined),
  })
  await start($)
  await seen.clock.settle()

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  expect(seen.processes.map(({ argv }) => argv)).toEqual([
    ['node', `${PLUGIN_ROOT}/cli/end-session.ts`, 'a1b2c3d4-session'],
  ])
})

test('a Session exiting outside a Configured Project runs nothing on the host', async ($, on) => {
  let isExiting = false
  const seen = engine(on, {
    config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false },
    connecting: () => {
      if (isExiting) throw EXITING
    },
  })
  await start($)
  await seen.clock.settle()

  isExiting = true
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  expect(seen.processes).toEqual([])
})

test('a Session exits all the same when its one-shot run cannot start, outlasts its time or fails', async ($, on) => {
  let isExiting = false
  let runs = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    connecting: () => {
      if (isExiting) throw EXITING
    },
    run: () => {
      runs++
      if (runs === 1) throw new Error('spawn node ENOENT')
      if (runs === 2) throw new Error('timed out after 1000 ms')

      return { exitCode: 1, stdout: '', stderr: 'database is locked' }
    },
  })
  await start($)
  await seen.clock.settle()

  isExiting = true
  for (const _ of [1, 2, 3]) {
    expect(
      await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never),
    ).toEqual({ sessionId: 'a1b2c3d4-session' })
  }
  expect(seen.processes).toHaveLength(3)
})

test('outside a Configured Project the Session neither beats nor says it ended', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false } })
  await start($)
  await seen.clock.advance(60_000)

  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  expect(callsOf(seen, 'deck_heartbeat')).toEqual([])
  expect(callsOf(seen, 'deck_end_session')).toEqual([])
})

test('a /clear ends the Session it was, and the Session beats on under its new id alone', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()

  // The process goes on under a new id, and no session.start fires for it.
  seen.sessionId = '2c9f224f-cleared'
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_end_session')).toEqual([{ session: 'a1b2c3d4-session' }])
  expect(seen.processes).toEqual([])
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }, { session: '2c9f224f-cleared' }])

  // Once a minute, not twice.
  await seen.clock.advance(60_000)
  expect(callsOf(seen, 'deck_heartbeat').slice(2)).toEqual([{ session: '2c9f224f-cleared' }])
})

const ORPHANED = tasks({
  inProgress: [
    task(16, '命令行', { labels: ['ready-for-agent'], occupant: 'a1b2c3d4-session' }),
    task(4, '核对 Pane 的生命周期', { labels: ['ready-for-human'], occupant: '9043fe32-ended', isOrphaned: true }),
  ],
})

test('an Orphaned Task stays in progress with ▲ and Orphaned, and its action bar takes it over or releases it', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => ORPHANED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  expect((await ui.find({ key: 'task:4' }))?.text).toMatch(/^▲ #4 +核对 Pane 的生命周期 +Orphaned$/)
  expect((await ui.find({ type: 'Text', text: '▲' }))?.props).toEqual(expect.objectContaining({ color: 'warning' }))
  // Not this Session's Task, though nobody else runs it.
  expect((await texts(ui)).join('')).toContain('本 Session ▶ #16 命令行')
  await focus($, 'task:4')
  expect((await ui.find({ key: 'takeover' }))?.text).toBe('接管')
  expect((await ui.find({ key: 'release' }))?.text).toBe('释放')
  // Two actions: no o docked, enter drills in all the same.
  expect(await ui.find({ key: 'open' })).toBeUndefined()
  expect(await ui.find({ key: 'execute' })).toBeUndefined()
  // The detail's way back has both.
  await ui.press({ key: 'task:4' })
  await seen.clock.settle()
  const actions = (await ui.findAll({ type: 'Button' })).map(button => button.key)
  expect(actions).toEqual(expect.arrayContaining(['back', 'takeover', 'release']))
  await ui.unmount()

  const inline = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await inline.press({ key: 'back' })
  await focus($, 'task:4')
  expect((await texts(inline)).join('')).toMatch(/▲ #4  核对 Pane 的生命周期   Orphaned   ready-for-human/)
  expect((await inline.findAll({ type: 'Button' })).map(button => button.key)).toEqual(
    expect.arrayContaining(['takeover', 'release', 'open']),
  )
  await inline.unmount()
})

test('x releases an Orphaned Occupancy at once, from the Session that held it', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => ORPHANED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:4')

  await ui.press({ key: 'release' })
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_release')).toEqual([{ task: 4, session: '9043fe32-ended' }])
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('t on an Orphaned Task asks to confirm that its Session has ended, then takes it over and prefills it', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => ORPHANED,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:4')

  await ui.press({ key: 'takeover' })
  await seen.clock.settle()
  const lines = await texts(ui)
  expect(lines.join('\n')).toContain('▲ #4 的 Session 已结束')
  expect(lines).toContain('接管会把 Occupancy 转给本 Session。')
  expect(callsOf(seen, 'deck_occupy')).toEqual([])

  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_occupy')).toEqual([{ session: 'a1b2c3d4-session', task: 4, takeOver: '9043fe32-ended' }])
  expect(seen.filled.map(fill => fill.text)).toEqual([`${executedBy(4)} `])
  await ui.unmount()
})

test('after a /clear no beat names the Session it ended, though the id moves on only later', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()

  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.settle()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.advance(60_000)

  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }, { session: '2c9f224f-cleared' }])
})

test('a /clear whose end the Deck service never answers still beats on under the new id', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_end_session' ? waiting : undefined),
  })
  await start($)
  await seen.clock.settle()

  // As a call the end's short bound aborts: nothing after it in the hook runs.
  seen.sessionId = '2c9f224f-cleared'
  const ending = $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.advance(60_000)

  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }, { session: '2c9f224f-cleared' }])
  release()
  await ending
})

test('a beat due while the Deck service is told of the end does not name the Session that ends', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_end_session' ? waiting : undefined),
  })
  await start($)
  await seen.clock.settle()

  // The id moves on only once the end is through.
  const ending = $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.advance(60_000)
  release()
  await ending
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }])

  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.advance(60_000)
  expect(callsOf(seen, 'deck_heartbeat').slice(1)).toEqual([{ session: '2c9f224f-cleared' }])
})

test('a beat that waited for the Deck service while its Session ended is not sent after the end', async ($, on) => {
  const { waiting, release } = gate()
  let connecting: Promise<void> | undefined
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, connecting: () => connecting })
  await start($)
  await seen.clock.settle()

  // The beat has read the Session's id and waits to be connected.
  connecting = waiting
  await seen.clock.advance(60_000)
  connecting = undefined
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  expect(callsOf(seen, 'deck_end_session')).toEqual([{ session: 'a1b2c3d4-session' }])
  release()
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: 'a1b2c3d4-session' }])
})

// The Mod's state as a real Session keeps it, which a /clear starts over;
// the test kit's own state keeps it through a /clear.
const clearableState = (on: On) => {
  let states = new Map<string, { value: unknown; version: number }>()
  on('state.get', (_, e) => ({ value: states.get(e.key) ?? { value: undefined, version: 0 } }))
  on('state.set', (_, e) => {
    const version = states.get(e.key)?.version ?? 0
    if (e.ifVersion !== undefined && e.ifVersion !== version) {
      return { value: { isSet: false, version } }
    }
    states.set(e.key, { value: e.value, version: version + 1 })

    return { value: { isSet: true, version: version + 1 } }
  })

  return { clear: () => void (states = new Map()) }
}

for (const reason of ['clear', 'resume'] as const) {
  test(`after ${reason} the first successful read is silent, including a read left over from the old Session`, async ($, on) => {
    const state = clearableState(on)
    let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
    const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
    await start($)
    await seen.clock.settle()
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    let finish!: (answer: Answer) => void
    answer = new Promise<Answer>(resolve => { finish = resolve })
    await ui.press({ key: 'refresh' })
    await $.session.end({ reason, sessionId: seen.sessionId, resume: { id: seen.sessionId } } as never)
    if (reason === 'clear') {
      state.clear()
    } // Resume deliberately retains the old view, as a restored Session can.
    seen.sessionId = `new-${reason}-session`
    answer = tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] })
    await seen.clock.settle()
    expect(seen.toasts).toEqual([])
    finish(tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] }))
    await seen.clock.settle()
    expect(seen.toasts).toEqual([])
    answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
    await seen.clock.advance(60_000)
    expect(seen.toasts).toEqual(['◆ 成就已解锁  #17 安装'])
    await ui.unmount()
  })
}

test('a read started before the Pane was closed cannot announce or seed its reopened lifetime', async ($, on) => {
  let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  let finish!: (answer: Answer) => void
  answer = new Promise<Answer>(resolve => { finish = resolve })
  await ui.press({ key: 'refresh' })
  await $.command.run(DECK_COMMAND)
  await $.command.run(DECK_COMMAND)
  finish(tasks({ ready: [task(17, '安装')], done: [task(15, '配置技能', { isOpen: false })] }))
  await seen.clock.settle()
  expect(seen.toasts).toEqual([])
  answer = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  await ui.press({ key: 'refresh' })
  expect(seen.toasts).toEqual([])
  await ui.unmount()
})

test('after a /clear the pane shows the Tasks again, its top naming the new Session', async ($, on) => {
  const state = clearableState(on)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()

  // The Mod's state starts over, and the id moves on after the end.
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  const cleared = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(cleared)).toEqual(['正在读取项目配置…'])
  await seen.clock.settle()
  await cleared.unmount()

  // Drawn again: a write to the state above redraws no Pane in the test kit.
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE_TARGET, surface })
    expect(await ui.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /a1b2c3d4/ })).toBeUndefined()
    expect(await ui.find({ type: 'Button', text: /^◆ #/ })).toBeDefined()
    await ui.unmount()
  }
})

test('after a /clear the Tasks are read on the timer, after a turn and on r, as before, and once each', async ($, on) => {
  const state = clearableState(on)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'

  // Drawn twice, as the host draws a pane again and again: read once.
  const before = seen.calls.length
  const first = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const second = await $.ui.mount({ ...PANE_TARGET, surface: 'desktop' })
  await seen.clock.settle()
  await first.unmount()
  await second.unmount()
  const reads = () =>
    seen.calls
      .slice(before)
      .filter(call => call.tool !== 'deck_heartbeat')
      .map(call => [call.tool, call.args])
  expect(reads()).toEqual([
    ['deck_config', {}],
    ['deck_tasks', {}],
    ['deck_skills', {}],
  ])

  // One timed read a minute, not two.
  await seen.clock.advance(60_000)
  expect(reads().slice(3)).toEqual([['deck_tasks', {}]])

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await seen.clock.settle()
  expect(reads().slice(4)).toEqual([['deck_tasks', { refresh: true }]])

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'refresh' })
  expect(reads().slice(5)).toEqual([
    ['deck_tasks', { refresh: true }],
    ['deck_skills', {}],
  ])
  await ui.unmount()
})

test('a /clear whose state starts over before its id moves on is read again once the id has', async ($, on) => {
  const state = clearableState(on)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()

  // The Pane drawn between the two reads the config under the old id.
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  const between = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await seen.clock.settle()
  await between.unmount()
  seen.sessionId = '2c9f224f-cleared'
  await turnStart($, 't1')
  await seen.clock.settle()

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  expect(await ui.find({ type: 'Button', text: /^◆ #/ })).toBeDefined()
  await ui.unmount()
})

test('a /clear while the pane is closed reads the project config and the Tasks again without it', async ($, on) => {
  const state = clearableState(on)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  await $.command.run(DECK_COMMAND)

  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  const before = seen.calls.length
  await turnStart($, 't1')
  await seen.clock.settle()
  expect(seen.calls.slice(before).map(call => call.tool).filter(tool => tool !== 'deck_heartbeat')).toEqual([
    'deck_config',
    'deck_tasks',
    'deck_skills',
  ])

  // The turn's end reads the Tasks past the cache, as before the /clear.
  await turnEnd($, 't1')
  await seen.clock.settle()
  expect(seen.calls.at(-1)).toEqual({ server: SERVER, tool: 'deck_tasks', args: { refresh: true } })
})

test('a /implement sent first after a /clear while the pane is closed occupies the Task for the new Session', async ($, on) => {
  const state = clearableState(on)
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT })
  await start($)
  await seen.clock.settle()
  await $.command.run(DECK_COMMAND)

  // The state starts over after the end's own check, and no Pane is drawn.
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  await seen.clock.settle()
  state.clear()
  seen.sessionId = '2c9f224f-cleared'

  // The prompt is sent before its turn starts.
  await submit($, '/mattpocock-skills:implement #3', { name: 'mattpocock-skills:implement', args: '#3' })
  await turnStart($, 't1', '/mattpocock-skills:implement #3')
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_occupy')).toEqual([{ session: '2c9f224f-cleared', reference: '#3' }])
})

test('after a /clear without a project config the deck command answers at once while it is read, then says it is unconfigured', async ($, on) => {
  const state = clearableState(on)
  let waiting: Promise<void> | undefined
  const seen = engine(on, {
    config: { structuredContent: { configured: false, workspace: WORKSPACE }, isError: false },
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)
  const blocked = gate()
  waiting = blocked.waiting
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  const before = seen.calls.length

  // Answered with the read held: the command does not wait on it.
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  blocked.release()
  await seen.clock.settle()

  expect(seen.calls.slice(before).filter(call => call.tool === 'deck_config')).toHaveLength(1)
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(/未配置/)
  expect(seen.opened).toEqual([])
})

test("the start's read answering before the read after a /clear leaves the state and the read under way to the new Session", async ($, on) => {
  const state = clearableState(on)
  const startRead = gate()
  const afterClearRead = gate()
  const reads = [startRead, afterClearRead]
  let count = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? reads[count++]?.waiting : undefined),
  })
  await start($)
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)

  startRead.release()
  await seen.clock.settle()
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  afterClearRead.release()
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
  // The start's own read gave way: the read after the /clear did what the start does.
  expect(seen.opened).toEqual([PANE])
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: '2c9f224f-cleared' }])
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  await ui.unmount()
  expect((await $.command.run(DECK_COMMAND)).text).toBe('Matt Deck 已关闭。')
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
})

test("the read after a /clear answering before the start's read leaves the state and the read under way to the new Session", async ($, on) => {
  const state = clearableState(on)
  const startRead = gate()
  const afterClearRead = gate()
  const reads = [startRead, afterClearRead]
  let count = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? reads[count++]?.waiting : undefined),
  })
  await start($)
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)

  // Asked while neither read has answered: the Pane is not open yet, so the command answers it is read.
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect((await $.command.run(DECK_COMMAND)).text).toMatch(WAITING)
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
  afterClearRead.release()
  await seen.clock.settle()
  // The new Session's read has answered and opened the Pane; the start's own read is still held.
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
  startRead.release()
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
  // The start's own read gave way: the read after the /clear did what the start does.
  expect(seen.opened).toEqual([PANE])
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: '2c9f224f-cleared' }])
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  await ui.unmount()
  expect((await $.command.run(DECK_COMMAND)).text).toBe('Matt Deck 已关闭。')
  expect(callsOf(seen, 'deck_config')).toHaveLength(2)
})

test('a /implement sent while the project config is read waits on that read, then occupies the Task', async ($, on) => {
  const { waiting, release } = gate()
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    waitFor: tool => (tool === 'deck_config' ? waiting : undefined),
  })
  await start($)

  await submit($, '/mattpocock-skills:implement #3', { name: 'mattpocock-skills:implement', args: '#3' })
  await seen.clock.settle()
  release()
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_config')).toHaveLength(1)
  expect(callsOf(seen, 'deck_occupy')).toEqual([{ session: 'a1b2c3d4-session', reference: '#3' }])
})

const REPORT = 'mcp__plugin_matt-deck_deck__deck_report'

test('a deck_report the agent calls is sent with the id of this Session, never one the agent gave', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false } })
  await start($)
  await seen.clock.settle()
  const evidence = [{ text: '测试通过', source: 'npm test 的输出' }]

  await $.tool.call({ tool: REPORT, task: 3, result: '做完了。', evidence })
  await $.tool.call({ tool: REPORT, task: 3, result: '又做了一次。', evidence, session: 'made-up' })
  // After a /clear the Session goes on under another id.
  seen.sessionId = 'e5f6a7b8-cleared'
  await $.tool.call({ tool: REPORT, task: 3, result: '清空之后。', evidence })

  const reports = seen.tools.filter(call => call.tool === REPORT)
  expect(reports.map(call => call.session)).toEqual(['a1b2c3d4-session', 'a1b2c3d4-session', 'e5f6a7b8-cleared'])
  expect(reports[0]).toMatchObject({ task: 3, result: '做完了。', evidence })
  // Another tool goes as it came.
  await $.tool.call({ tool: 'mcp__plugin_matt-deck_deck__deck_config' })
  expect(seen.tools.at(-1)!.session).toBeUndefined()
})

// The reports of the example of a closed Task in `docs/pane-layout.md`.
const REPORTS = [
  { session: '3f9c21d0-other', sessionHost: 'claude-code', sessionShort: '3f9c21d0', reportedAt: Date.UTC(2026, 10, 11, 9, 30), result: '先做了一半。', evidence: [] },
  {
    session: '9d04c6f1-session',
    sessionHost: 'claude-code',
    sessionShort: '9d04c6f1',
    reportedAt: Date.UTC(2026, 10, 11, 14, 2),
    result: '已实现并在本仓库运行通过。',
    evidence: [{ text: '在本仓库运行配置技能，生成 .matt-deck/config.json', source: '提交 8254bd7' }],
  },
]

const EVIDENCED = tasks({
  ready: [task(3, 'Pane 布局设计', { labels: ['ready-for-human'] })],
  inProgress: [task(16, '命令行', { labels: ['ready-for-agent'], occupant: 'a1b2c3d4-session', hasEvidence: true })],
  done: [
    task(15, '配置技能', { isOpen: false, labels: ['ready-for-agent'], closedAt: '2026-11-11T14:07:00Z', hasEvidence: true }),
    task(2, '骨架', { isOpen: false, labels: ['ready-for-agent'], closedAt: '2026-11-11T05:40:00Z' }),
  ],
})

test('a Task\'s detail shows its execution records, each Session\'s with its time, result and Acceptance Evidence with where it comes from', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => EVIDENCED,
    detail: number => detailOf(number, number === 15 ? REPORTS : number === 16 ? REPORTS.slice(1) : []),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:15' })
  await seen.clock.settle()

  const lines = await texts(ui)
  const boxes = await texts(ui, 'Box')
  // Closed, and with Acceptance Evidence: each its own mark.
  expect(boxes).toContain('◆ 已解锁  ✓ 验收证据')
  expect(lines).toContain('执行记录 2')
  // Times are drawn in the local time zone.
  expect(boxes).toContainEqual(expect.stringMatching(/^Session 3f9c21d0 *11-1[12] \d\d:\d\d$/))
  expect(boxes).toContainEqual(expect.stringMatching(/^Session 9d04c6f1 *11-1[12] \d\d:\d\d$/))
  expect(lines.indexOf('先做了一半。')).toBeLessThan(lines.indexOf('已实现并在本仓库运行通过。'))
  expect(boxes).toContain('✓ 在本仓库运行配置技能，生成 .matt-deck/config.json（提交 8254bd7）')
  expect((await ui.find({ type: 'Text', text: '在本仓库运行配置技能，生成 .matt-deck/config.json（提交 8254bd7）' }))?.props.color).toBe(
    'success',
  )
  await ui.press({ key: 'back' })

  // In progress with Acceptance Evidence is not closed.
  await ui.press({ key: 'task:16' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('▶ 进行中 · 本 Session  ✓ 验收证据')
  await ui.press({ key: 'back' })

  // Closed is not having Acceptance Evidence; no report says so.
  await ui.press({ key: 'task:2' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('◆ 已解锁')
  expect(await ui.find({ type: 'Text', text: '✓ 验收证据' })).toBeUndefined()
  expect(await texts(ui)).toContain('执行记录')
  expect(await texts(ui)).toContain('还没有 Session 执行过这个 Task。')
  await ui.unmount()
})

test('an execution record a Codex Session reported names that Session by its host', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => EVIDENCED,
    detail: number =>
      detailOf(number, [
        {
          session: '019a8c3e-1f2b-7c4d-9e0f-0a1b045b96fc',
          sessionHost: 'codex',
          sessionShort: '045b96fc',
          reportedAt: Date.UTC(2026, 10, 11, 14, 2),
          result: '在 Codex 里做完了。',
          evidence: [],
        },
      ]),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:15' })
  await seen.clock.settle()

  expect(await texts(ui, 'Box')).toContainEqual(expect.stringMatching(/^Codex 045b96fc *11-1[12] \d\d:\d\d$/))
  await ui.unmount()
})

test('the action bar of a closed Task with Acceptance Evidence says so, in both placements', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => EVIDENCED })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await focus($, 'task:15')
  expect((await ui.find({ type: 'Box', text: /^#15 / }))?.text).toBe('#15 ready-for-agent  ✓ 验收证据详情')
  expect((await ui.find({ type: 'Text', text: '✓ 验收证据' }))?.props.color).toBe('success')
  await focus($, 'task:2')
  expect(await ui.find({ type: 'Text', text: '✓ 验收证据' })).toBeUndefined()
  // An open Task's bar keeps its action in that place.
  await focus($, 'task:16')
  expect(await ui.find({ type: 'Text', text: '✓ 验收证据' })).toBeUndefined()
  await ui.unmount()

  const inline = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await focus($, 'task:15')
  expect((await inline.find({ type: 'Text', text: '✓ 验收证据' }))?.props.color).toBe('success')
  await inline.unmount()
})

test('a report on a Task whose detail was read shows in it at once, read again past what was shown', async ($, on) => {
  let reports: object[] = []
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => EVIDENCED,
    detail: number => detailOf(number, number === 2 ? reports : []),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'task:2' })
  await seen.clock.settle()
  expect(await texts(ui)).toContain('还没有 Session 执行过这个 Task。')

  reports = REPORTS.slice(1)
  await $.tool.call({ tool: REPORT, task: 2, result: '已实现并在本仓库运行通过。', evidence: [] })
  await seen.clock.settle()

  expect(await texts(ui)).toContain('执行记录 1')
  // A Task whose detail was never read is not read for a report.
  await $.tool.call({ tool: REPORT, task: 3, result: '做完了。', evidence: [] })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_task').map(call => call.args)).toEqual([{ number: 2 }, { number: 2 }])
  await ui.unmount()
})

// The closeout check as this fake Deck service words it in the list: no text
// the Mod could write itself, so a Mod that prefills it took it from the list.
const CLOSEOUT = '收尾核对 Spec #1 as the Deck service words it in the list 4q7z'

const CLOSEOUT_PROJECT = tasks({
  containers: [
    spec(1, '规格：交付一个 Pane', [2, 3], { closed: 2, inProgress: 0, total: 2 }, { isPendingCloseout: true, closeoutPrompt: CLOSEOUT }),
  ],
  done: [2, 3].map(number => task(number, `Child Task ${number}`, { parent: 1, isOpen: false })),
})

test('Pending Closeout stays first outside the groups, and its list row and Map View offer k in both placements', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => CLOSEOUT_PROJECT,
  })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await ui.press({ key: 'tab:tasks' })
    await focus($, 'task:1')
    expect((await ui.find({ key: 'task:1' }))?.text).toMatch(/^◈ Spec #1/)
    expect((await ui.find({ key: 'closeout:1' }))?.props.hotkey).toBe('k')
    expect((await ui.find({ key: 'closeout:1' }))?.props.plain).toBe(true)
    expect(await texts(ui, 'Box')).toEqual(expect.arrayContaining([expect.stringContaining('待收尾核对')]))
    const buttons = await texts(ui, 'Button')
    expect(buttons.findIndex(text => text.startsWith('◈ Spec #1'))).toBeLessThan(
      buttons.findIndex(text => text.startsWith('◆ #2')),
    )
    expect(buttons).toEqual(expect.arrayContaining([expect.stringMatching(/^全部 2(?:  |$)/)]))
    expect(await ui.find({ key: 'execute' })).toBeUndefined()

    await ui.press({ key: 'map' })
    expect(await texts(ui)).toEqual(expect.arrayContaining([
      expect.stringContaining('◈ Spec #1 · 待收尾核对'),
      '2 / 2 · 100%',
      'Child Task 已全部解锁，Spec 还没关闭。',
    ]))
    expect((await ui.find({ key: 'closeout:1' }))?.props.hotkey).toBe('k')
    expect((await ui.find({ key: 'closeout:1' }))?.props.variant).toBe(target === PANE_TARGET ? 'primary' : undefined)
    expect((await ui.find({ type: 'Text', text: /^━+$/ }))?.props.color).toBe('warning')
    if (target === PANE_TARGET) {
      expect((await ui.find({ type: 'Text', text: /^ ╌+ $/ }))?.props.color).toBe('warning')
    } else {
      expect(await texts(ui)).toContain('◈')
      expect(await texts(ui)).toContain(' 2/2')
    }
    await ui.unmount()
  }
})

test('k prefills a Spec closeout check from the list and Map View, never sending it or occupying the Spec', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => CLOSEOUT_PROJECT,
  })
  await start($)
  await seen.clock.settle()

  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    await ui.press({ key: 'tab:tasks' })
    await focus($, 'task:1')
    await ui.press({ key: 'closeout:1' })
    await seen.clock.settle()
    await ui.press({ key: 'map' })
    await ui.press({ key: 'closeout:1' })
    await seen.clock.settle()
    await ui.unmount()
  }

  expect(seen.filled).toHaveLength(4)
  const prompt = seen.filled[0]!.text
  // As every prefill of the Mod, a space after it.
  expect(prompt).toBe(`${CLOSEOUT} `)
  expect(seen.filled.every(fill => fill.text === prompt && fill.mode === 'replace')).toBe(true)
  expect(seen.ran).toEqual([])
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
  // Even when the person later sends the check it is not an Execute Prompt.
  await $.prompt.submit({ text: prompt, origin: { kind: 'composer' }, wait: false })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_occupy')).toEqual([])
})

test('k preserves an existing draft and names k as the way to try again', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => CLOSEOUT_PROJECT,
    draft: '先别收尾，我还要看一下',
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:1')
  await ui.press({ key: 'closeout:1' })
  await seen.clock.settle()
  expect(seen.filled).toEqual([])
  expect(seen.copied).toEqual([])
  expect(seen.toasts).toEqual([expect.stringMatching(/^输入框里已有草稿，没有覆盖。清空后再按 k：/)])
  expect(seen.ran).toEqual([])
  await ui.unmount()
})

test('k copies the closeout check and says so when the host cannot prefill', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => CLOSEOUT_PROJECT,
    canFill: false,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await ui.press({ key: 'closeout:1' })
  await seen.clock.settle()
  expect(seen.filled).toEqual([])
  expect(seen.copied).toEqual([CLOSEOUT])
  expect(seen.toasts).toEqual([`不能预填输入框，已复制到剪贴板：${seen.copied[0]}`])
  expect(seen.ran).toEqual([])
  await ui.unmount()
})

test('a reopened Child Task removes Pending Closeout, and a closed Spec leaves the front of the list and has no closeout action', async ($, on) => {
  let answer = CLOSEOUT_PROJECT
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => answer,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  for (const isOpen of [true, false]) {
    answer = tasks({
      containers: [spec(1, '规格：交付一个 Pane', [2, 3], { closed: isOpen ? 1 : 2, inProgress: 0, total: 2 }, { isOpen })],
      ready: isOpen ? [task(3, 'Child Task 3', { parent: 1 })] : [],
      done: (isOpen ? [2] : [2, 3]).map(number => task(number, `Child Task ${number}`, { parent: 1, isOpen: false })),
    })
    await ui.press({ key: 'tab:tasks' })
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()
    await focus($, 'task:1')
    expect((await ui.find({ key: 'task:1' })) !== undefined).toBe(isOpen)
    expect(await ui.find({ key: 'closeout:1' })).toBeUndefined()
    expect(await texts(ui)).not.toContain('待收尾核对')
    await ui.press({ key: 'tab:map' })
    expect(await ui.find({ key: 'closeout:1' })).toBeUndefined()
    expect(await texts(ui)).not.toContain('◈ Spec #1 · 待收尾核对')
  }
  await ui.unmount()
})

test('a Map with all Child Tasks closed has no Pending Closeout entry', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => tasks({
      ...CLOSEOUT_PROJECT.structuredContent.groups,
      containers: [spec(1, '探索已得到决定', [2, 3], { closed: 2, inProgress: 0, total: 2 }, { kind: 'map' })],
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await focus($, 'task:1')
  expect((await ui.find({ key: 'task:1' }))?.text).toMatch(/^◇ Map #1/)
  expect(await ui.find({ key: 'closeout:1' })).toBeUndefined()
  await ui.press({ key: 'map' })
  expect(await ui.find({ key: 'closeout:1' })).toBeUndefined()
  expect(await texts(ui)).not.toContain('待收尾核对')
  await ui.unmount()
})

// The project with a Recommendation the Pane cannot execute from: a Spec, a
// Map, a Task blocked by two, one waiting on triage, one closed.
const UNEXECUTABLE = tasks({
  containers: [
    spec(1, '规格：里程碑一', [3, 5], { closed: 0, inProgress: 0, total: 2 }),
    { ...spec(40, '地图：要不要做', [], { closed: 0, inProgress: 0, total: 0 }), kind: 'map' },
  ],
  ready: [task(3, 'Pane 布局设计', { parent: 1 }), task(4, '另一个', {})],
  blocked: [task(5, '任务列表', { parent: 1, blockers: [3, 4] }), task(6, '等分诊', { labels: ['needs-triage'] })],
  done: [task(15, '配置技能', { isOpen: false, closedAt: '2026-11-11T14:07:00Z' })],
})
const recommending = (number: number) => () => ({
  isError: false,
  structuredContent: { found: true, recommendation: { task: number, nextStep: '下一步。', skill: '', reason: '理由。', blockers: '' } },
})

for (const [number, said] of [
  [1, '#1 是 Spec，不能直接执行。'],
  [40, '#40 是 Map，不能直接执行。'],
  [5, '#5 被 #3 #4 阻塞，现在不能执行。'],
  [6, '#6 在等 needs-triage，现在不能执行。'],
  [15, '#15 已关闭。'],
  [99, '任务列表里没有 #99。'],
] as const) {
  test(`a Recommendation of #${number}, which the list says cannot be executed, has no "执行这个 Task" but "${said}" in its place, in both placements${number === 1 || number === 40 ? ', with m: 地图 into its Map View' : ''}`, async ($, on) => {
    const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, tasks: () => UNEXECUTABLE, recommendation: recommending(number) })
    await start($)
    await seen.clock.settle()
    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      await ui.press({ key: 'tab:next' })
      if (target === PANE_TARGET) {
        await ui.press({ key: 'ask' })
        await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
        await turnEnd($, 't1')
        await seen.clock.settle()
      }

      expect(await ui.find({ key: 'execute' })).toBeUndefined()
      expect(await texts(ui)).toEqual(expect.arrayContaining([expect.stringContaining(said)]))
      if (number === 1 || number === 40) {
        expect((await ui.find({ key: 'recommended-map' }))?.props.hotkey).toBe('m')
        await ui.press({ key: 'recommended-map' })
        expect((await ui.find({ key: 'tab:map' }))?.children).toEqual([
          expect.objectContaining({ props: expect.objectContaining({ bold: true, underline: true }) }),
        ])
        expect(await texts(ui)).toEqual(expect.arrayContaining([expect.stringContaining(`#${number}`)]))
      } else {
        expect(await ui.find({ key: 'recommended-map' })).toBeUndefined()
      }
      await ui.unmount()
    }
  })
}

for (const how of ['being read', 'failing at their first read'] as const) {
  test(`a Recommendation while the Tasks are ${how} says the list is not read yet in place of "执行这个 Task", in both placements, and has it once they are read`, async ($, on) => {
    const { waiting, release } = gate()
    let failing = how === 'failing at their first read'
    const seen = engine(on, {
      config: { structuredContent: DIRECTORY, isError: false },
      tasks: () => (failing ? failed('offline', 'dial tcp 9z') : UNEXECUTABLE),
      waitFor: tool => (tool === 'deck_tasks' && how === 'being read' ? waiting : undefined),
      recommendation: recommending(3),
    })
    await start($)
    await seen.clock.settle()
    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      await ui.press({ key: 'tab:next' })
      if (target === PANE_TARGET) {
        await ui.press({ key: 'ask' })
        await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
        await turnEnd($, 't1')
        await seen.clock.settle()
      }

      expect(await ui.find({ key: 'execute' })).toBeUndefined()
      expect(await texts(ui)).toEqual(expect.arrayContaining([expect.stringContaining('任务列表还没读到。')]))
      expect(await texts(ui)).not.toEqual(expect.arrayContaining([expect.stringContaining('任务列表里没有')]))
      await ui.unmount()
    }

    failing = false
    release()
    if (how === 'failing at their first read') {
      const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
      await ui.press({ key: 'refresh' })
      await ui.unmount()
    }
    await seen.clock.settle()
    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      await ui.press({ key: 'tab:next' })
      expect((await ui.find({ key: 'execute' }))?.text).toBe('执行这个 Task')
      expect(await texts(ui)).not.toEqual(expect.arrayContaining([expect.stringContaining('任务列表还没读到')]))
      await ui.unmount()
    }
  })
}

test('the Recommendation\'s "执行这个 Task" goes by what the list says of the Task alone: one the list says is Executable has it, wherever it stands', async ($, on) => {
  const listed = tasks({ blocked: [task(5, '任务列表', { blockers: [3], isExecutable: true })] })
  const seen = engine(on, { config: { structuredContent: DIRECTORY, isError: false }, tasks: () => listed, recommendation: recommending(5) })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await ui.press({ key: 'ask' })
  await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
  await turnEnd($, 't1')
  await seen.clock.settle()

  expect((await ui.find({ key: 'execute' }))?.text).toBe('执行这个 Task')
  await ui.unmount()
})

for (const staleKind of ['older tasks', 'an older failure'] as const) {
  test(`a slower earlier task read resolving with ${staleKind} after a newer refresh does not overwrite the Tasks or checkedAt`, async ($, on) => {
    const initial = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
    const fresh = tasks({ ready: [task(15, '配置技能')], done: [task(17, '安装', { isOpen: false })] })
    // 59s before +60s: freshness is "刚刚" at +60s, and turns "1 分钟前" if checkedAt is overwritten at +65s.
    ;(fresh.structuredContent as { fetchedAt: number }).fetchedAt = NOW + 1_000
    let answer: Answer | Promise<Answer> = initial
    const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
    await start($)
    await seen.clock.settle()

    // At +60s, the timed read starts and waits; pressing r starts a newer refresh that answers first.
    let finishStale!: (value: Answer) => void
    answer = new Promise<Answer>(resolve => {
      finishStale = resolve
    })
    await seen.clock.advance(60_000)

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    answer = fresh
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()
    await ui.unmount()

    await seen.clock.advance(5_000)
    finishStale(
      staleKind === 'older tasks'
        ? initial
        : failed('offline', 'error connecting to api.github.com'),
    )
    await seen.clock.settle()

    const after = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    expect((await after.find({ key: 'task:17' }))?.text).toMatch(/^◆ #17 安装/)
    expect(await texts(after)).toContain('刚刚')
    expect(await texts(after)).not.toEqual(expect.arrayContaining([expect.stringContaining('连不上 GitHub')]))
    await after.unmount()
  })
}

test('a task read started before /clear resolving after /clear does not overwrite the new Session Tasks', async ($, on) => {
  const state = clearableState(on)
  let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '旧会话任务')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  // Start a timed read in the old Session that stays in flight across /clear.
  let finishBeforeClear!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishBeforeClear = resolve
  })
  await seen.clock.advance(60_000)

  let finishAfterClear!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishAfterClear = resolve
  })
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()

  // Stale response from the old Session arrives while the new Session's read is still in flight.
  finishBeforeClear(tasks({ ready: [task(99, '不该出现的旧任务')] }))
  await seen.clock.settle()

  const loading = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loading)).toContain('正在读取 Task…')
  expect(await loading.find({ key: 'task:99' })).toBeUndefined()
  await loading.unmount()

  // New Session's own read answers and renders cleanly, and later refreshes still work.
  finishAfterClear(tasks({ ready: [task(21, '新会话任务')] }))
  await seen.clock.settle()

  const fresh = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await fresh.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  expect((await fresh.find({ key: 'task:21' }))?.text).toMatch(/^◇ #21 新会话任务/)
  answer = tasks({ done: [task(21, '新会话任务', { isOpen: false })] })
  await fresh.press({ key: 'refresh' })
  await seen.clock.settle()
  await fresh.unmount()

  const updated = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect((await updated.find({ key: 'task:21' }))?.text).toMatch(/^◆ #21 新会话任务/)
  await updated.unmount()
})

test('the top does not show an Orphaned Task held by this Session as executing, in both placements, while a live one still shows', async ($, on) => {
  let answer = tasks({
    inProgress: [
      task(16, '失联任务', { occupant: 'a1b2c3d4-session', isOrphaned: true }),
    ],
  })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  const dockedOrphaned = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const dockedOrphanedText = (await texts(dockedOrphaned)).join('')
  expect(dockedOrphanedText).toContain('本 Session 没有在执行 Task')
  expect(dockedOrphanedText).not.toContain('▶ #16')
  expect((await dockedOrphaned.find({ key: 'task:16' }))?.text).toMatch(/^▲ #16 失联任务/)
  await dockedOrphaned.unmount()

  const inlineOrphaned = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect((await texts(inlineOrphaned)).join('')).not.toContain('▶ #16')
  await inlineOrphaned.unmount()

  // With a non-orphaned Task held by this Session alongside the Orphaned one, the top shows the live Task.
  answer = tasks({
    inProgress: [
      task(16, '失联任务', { occupant: 'a1b2c3d4-session', isOrphaned: true }),
      task(18, '进行中任务', { occupant: 'a1b2c3d4-session', isOrphaned: false }),
    ],
  })
  const refresher = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await refresher.press({ key: 'refresh' })
  await seen.clock.settle()
  await refresher.unmount()

  const dockedLive = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const dockedLiveText = (await texts(dockedLive)).join('')
  expect(dockedLiveText).toContain('本 Session ▶ #18 进行中任务')
  expect(dockedLiveText).not.toContain('▶ #16')
  await dockedLive.unmount()

  const inlineLive = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  const inlineLiveText = (await texts(inlineLive)).join('')
  expect(inlineLiveText).toContain('▶ #18')
  expect(inlineLiveText).not.toContain('▶ #16')
  await inlineLive.unmount()
})

test('a task read started before /clear crossing ten seconds neither marks the new Session unanswered nor clears the new Session\'s own unanswered notice', async ($, on) => {
  const state = clearableState(on)
  let answer: Answer | Promise<Answer> = tasks({ ready: [task(15, '旧会话任务')] })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  // Start a timed read in the old Session that stays in flight across /clear.
  let finishOld!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishOld = resolve
  })
  await seen.clock.advance(60_000)

  // 5s later, /clear starts a new Session whose own task read also waits.
  await seen.clock.advance(5_000)
  let finishNew!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishNew = resolve
  })
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()

  // Another 5s: the old read crosses 10s, while the new Session's read has waited only 5s.
  await seen.clock.advance(5_000)
  const mid = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(mid)).toContain('正在读取 Task…')
  expect(await texts(mid)).not.toContain(UNANSWERED[0])
  await mid.unmount()

  // Another 5s: the new Session's own read crosses 10s and shows the unanswered notice.
  await seen.clock.advance(5_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const overdueLines = await texts(overdue)
  expect(overdueLines.slice(overdueLines.indexOf(UNANSWERED[0]!))).toEqual(UNANSWERED)
  await overdue.unmount()

  // The old read finally resolves: it must neither replace the Tasks nor clear the new Session's unanswered notice.
  finishOld(tasks({ ready: [task(99, '不该出现的旧任务')] }))
  await seen.clock.settle()
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toContain(UNANSWERED[0])
  expect(await stillOverdue.find({ key: 'task:99' })).toBeUndefined()
  await stillOverdue.unmount()

  // The new Session's read resolves and clears the notice.
  finishNew(tasks({ ready: [task(21, '新会话任务')] }))
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  expect((await loaded.find({ key: 'task:21' }))?.text).toMatch(/^◇ #21 新会话任务/)
  await loaded.unmount()
})

test('a project config read started before /clear crossing ten seconds neither marks the new Session unanswered nor clears the new Session\'s own unanswered notice', async ($, on) => {
  const state = clearableState(on)
  const oldConfig = gate()
  const newConfig = gate()
  let configWait: Promise<void> | undefined = oldConfig.waiting
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : undefined),
  })
  await start($)

  // 5s into the old Session's unanswered config read, /clear starts a new Session whose config read also waits.
  await seen.clock.advance(5_000)
  configWait = newConfig.waiting
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()

  // Another 5s: the old read crosses 10s, while the new Session's config read has waited only 5s.
  await seen.clock.advance(5_000)
  const mid = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(mid)).toEqual(['正在读取项目配置…'])
  await mid.unmount()

  // Another 5s: the new Session's own config read crosses 10s.
  await seen.clock.advance(5_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toEqual(UNANSWERED)
  await overdue.unmount()

  // The old config read resolves late: the new Session stays unanswered.
  oldConfig.release()
  await seen.clock.settle()
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toEqual(UNANSWERED)
  await stillOverdue.unmount()

  // The new Session's config read resolves and renders the project.
  newConfig.release()
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).toContain('shop')
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  await loaded.unmount()
})

test('within one Session, a superseded task read crossing ten seconds neither marks the view unanswered nor clears a newer read\'s unanswered state', async ($, on) => {
  const unansweredWrites: boolean[] = []
  on('state.set', { plugin: 'matt-deck', key: 'view' }, (_, e, next) => {
    const value = (e.value as { value?: { isUnanswered?: boolean } } | undefined)?.value
    if (typeof value?.isUnanswered === 'boolean') {
      unansweredWrites.push(value.isUnanswered)
    }

    return next(e)
  })

  const initial = tasks({ ready: [task(15, '配置技能'), task(17, '安装')] })
  const refreshed = tasks({ ready: [task(15, '配置技能')], done: [task(17, '安装', { isOpen: false })] })
  const latest = tasks({ done: [task(15, '配置技能', { isOpen: false }), task(17, '安装', { isOpen: false })] })
  let answer: Answer | Promise<Answer> = initial
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => answer })
  await start($)
  await seen.clock.settle()

  // Start timed read #1 and hold it in flight.
  let finishStale!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishStale = resolve
  })
  await seen.clock.advance(60_000)

  // 5s later, refresh #2 answers first and supersedes read #1.
  await seen.clock.advance(5_000)
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  answer = refreshed
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  unansweredWrites.length = 0

  // Another 5s: superseded read #1 crosses 10s; it must not set isUnanswered.
  await seen.clock.advance(5_000)
  expect(unansweredWrites).not.toContain(true)

  // Start refresh #3, let it cross 10s so isUnanswered becomes true, then resolve stale read #1.
  let finishLatest!: (value: Answer) => void
  answer = new Promise<Answer>(resolve => {
    finishLatest = resolve
  })
  await ui.press({ key: 'refresh' })
  await seen.clock.advance(10_000)
  expect(unansweredWrites.at(-1)).toBe(true)

  const beforeStaleResolved = unansweredWrites.length
  finishStale(initial)
  await seen.clock.settle()
  expect(unansweredWrites.slice(beforeStaleResolved)).toEqual([])

  // Refresh #3 resolves, clears isUnanswered, and updates the Tasks.
  finishLatest(latest)
  await seen.clock.settle()
  expect(unansweredWrites.at(-1)).toBe(false)
  await ui.unmount()

  const after = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect((await after.find({ key: 'task:15' }))?.text).toMatch(/^◆ #15 配置技能/)
  await after.unmount()
})

test('a project config read retiring on session.end before the Session id moves neither commits nor opens the Pane', async ($, on) => {
  const state = clearableState(on)
  const oldConfig = gate()
  const newConfig = gate()
  let configWait: Promise<void> | undefined = oldConfig.waiting
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : undefined),
  })
  await start($)

  // Let the old Session's config read cross 10s, then end that Session before the id moves.
  await seen.clock.advance(10_000)
  await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  // Even if the old read resolves before the id moves, it must not open the Pane or start Tasks/heartbeat.
  oldConfig.release()
  await seen.clock.settle()
  expect(seen.opened).toEqual([])
  expect(callsOf(seen, 'deck_config')).toHaveLength(1)
  expect(callsOf(seen, 'deck_tasks')).toEqual([])
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([])

  // A subsequent Session read still owns start-of-session actions cleanly without stale unanswered state.
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  configWait = newConfig.waiting
  const loading = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loading)).toEqual(['正在读取项目配置…'])
  await loading.unmount()

  newConfig.release()
  await seen.clock.settle()
  expect(seen.opened).toEqual([PANE])
  expect(callsOf(seen, 'deck_heartbeat')).toEqual([{ session: '2c9f224f-cleared' }])
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  expect(await loaded.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  await loaded.unmount()
})

test('session.end for an old Session arriving after the new Session started reading does not retire the new Session\'s unanswered notice', async ($, on) => {
  const state = clearableState(on)
  const oldConfig = gate()
  const newConfig = gate()
  let configWait: Promise<void> | undefined = oldConfig.waiting
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : undefined),
  })
  await start($)

  // Session id flips and the new Session starts reading before session.end for the old Session arrives.
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  configWait = newConfig.waiting
  const mountNew = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await seen.clock.settle()
  await mountNew.unmount()

  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

  // The new Session's config read crosses 10s and still shows the unanswered notice.
  await seen.clock.advance(10_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toEqual(UNANSWERED)
  await overdue.unmount()

  newConfig.release()
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).toContain('shop')
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  await loaded.unmount()
})

test('an in-flight overdue state write finishing after deck_config answers does not leave the Pane stuck unanswered', async ($, on) => {
  const configGate = gate()
  const tasksGate = gate()
  const overdueStarted = gate()
  const holdOverdueWrite = gate()
  let held = false
  on('state.set', { plugin: 'matt-deck', key: 'view' }, async (_, e, next) => {
    const value = (e.value as { value?: { isUnanswered?: boolean } } | undefined)?.value
    if (!held && value?.isUnanswered === true) {
      held = true
      overdueStarted.release()
      await holdOverdueWrite.waiting
    }

    return next(e)
  })
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configGate.waiting : tool === 'deck_tasks' ? tasksGate.waiting : undefined),
  })
  await start($)

  // At 10s, the overdue callback starts writing isUnanswered: true and pauses mid-write.
  const advancing = seen.clock.advance(10_000)
  await overdueStarted.waiting

  // deck_config answers while that write is still in flight; then the write finishes.
  configGate.release()
  holdOverdueWrite.release()
  await advancing
  await seen.clock.settle()

  // With tasks still loading (< 10s), the Pane must show loading, not a stuck unanswered notice.
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(ui)).toContain('正在读取 Task…')
  expect(await texts(ui)).not.toContain(UNANSWERED[0])
  await ui.unmount()

  tasksGate.release()
  await seen.clock.settle()
})

test('when two overlapping task reads are overdue and one rejects, the Pane stays unanswered until the other answers', async ($, on) => {
  let rejectFirst!: (error: Error) => void
  let resolveSecond!: (value: Answer) => void
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => {
      calls++
      if (calls === 1) {
        return new Promise<Answer>((_, reject) => {
          rejectFirst = reject
        })
      }

      return new Promise<Answer>(resolve => {
        resolveSecond = resolve
      })
    },
  })
  await start($)

  // Read #1 started at t=0; at t=5s, turn.complete starts overlapping Read #2 while tasks are still loading.
  await seen.clock.advance(5_000)
  await turnEnd($, 't1')
  await seen.clock.settle()
  expect(calls).toBe(2)

  // Both reads cross 10s (at t=10s and t=15s).
  await seen.clock.advance(10_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toContain(UNANSWERED[0])
  await overdue.unmount()

  // Read #1 rejects while Read #2 is still overdue: the unanswered notice must stay.
  rejectFirst(new Error('transport closed'))
  await seen.clock.settle()
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toContain(UNANSWERED[0])
  await stillOverdue.unmount()

  // Read #2 answers: the notice clears and the Tasks appear.
  resolveSecond(tasks({ ready: [task(22, '并发恢复')] }))
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  expect((await loaded.find({ key: 'task:22' }))?.text).toMatch(/^◇ #22 并发恢复/)
  await loaded.unmount()
})

test('the timed poll does not read Tasks or clear the unanswered notice while project config is being read after /clear', async ($, on) => {
  const state = clearableState(on)
  let configWait: Promise<void> | undefined
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : undefined),
  })
  await start($)
  await seen.clock.settle()

  // Advance close to the 60s poll tick, then /clear while the new Session's config read waits.
  await seen.clock.advance(45_000)
  const newConfig = gate()
  configWait = newConfig.waiting
  await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  state.clear()
  seen.sessionId = '2c9f224f-cleared'
  await seen.clock.settle()
  const tasksBeforePoll = callsOf(seen, 'deck_tasks').length

  // At +10s (t=55s), the new Session's config read shows the unanswered notice.
  await seen.clock.advance(10_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toEqual(UNANSWERED)
  await overdue.unmount()

  // At +15s (t=60s), the poll timer ticks: it must not call deck_tasks or clear the notice.
  await seen.clock.advance(5_000)
  expect(callsOf(seen, 'deck_tasks')).toHaveLength(tasksBeforePoll)
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toEqual(UNANSWERED)
  await stillOverdue.unmount()

  // Once config answers, the Session loads its Tasks and subsequent poll ticks resume normally.
  newConfig.release()
  await seen.clock.settle()
  const afterConfig = callsOf(seen, 'deck_tasks').length
  expect(afterConfig).toBe(tasksBeforePoll + 1)
  await seen.clock.advance(60_000)
  expect(callsOf(seen, 'deck_tasks')).toHaveLength(afterConfig + 1)
})

test('after /resume the Pane clears a stale unanswered notice from the previous Session while the resumed Session reads config', async ($, on) => {
  clearableState(on)
  const oldConfig = gate()
  const resumedConfig = gate()
  let configWait: Promise<void> | undefined = oldConfig.waiting
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : undefined),
  })
  await start($)

  // Old Session's config read crosses 10s and marks view.isUnanswered = true.
  await seen.clock.advance(10_000)
  const beforeResume = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(beforeResume)).toEqual(UNANSWERED)
  await beforeResume.unmount()

  // /resume retains the view atom without state.clear(); the resumed Session's config read waits.
  configWait = resumedConfig.waiting
  await $.session.end({ reason: 'resume', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  seen.sessionId = '2c9f224f-resumed'
  await seen.clock.settle()

  // During the resumed Session's first 10s, the stale unanswered notice must be gone.
  await seen.clock.advance(5_000)
  const mid = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(mid)).toEqual(['正在读取项目配置…'])
  await mid.unmount()

  // After 10s of the resumed Session's own wait, the notice appears again, then clears on answer.
  await seen.clock.advance(5_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toEqual(UNANSWERED)
  await overdue.unmount()

  resumedConfig.release()
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).toContain('shop')
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  await loaded.unmount()
})

test('after /resume from an unanswered task read, the stale unanswered notice clears before the resumed Session reads again', async ($, on) => {
  clearableState(on)
  const oldTasks = gate()
  const resumedConfig = gate()
  const resumedTasks = gate()
  let configWait: Promise<void> | undefined
  let tasksWait: Promise<void> | undefined = oldTasks.waiting
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    waitFor: tool => (tool === 'deck_config' ? configWait : tool === 'deck_tasks' ? tasksWait : undefined),
  })
  await start($)

  // Old Session's first task read crosses 10s while tasks are still loading.
  await seen.clock.advance(10_000)
  const beforeResume = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(beforeResume)).toContain(UNANSWERED[0])
  await beforeResume.unmount()

  // /resume retains the view atom; the resumed Session begins reading config.
  configWait = resumedConfig.waiting
  tasksWait = resumedTasks.waiting
  await $.session.end({ reason: 'resume', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
  seen.sessionId = '2c9f224f-resumed'
  await seen.clock.settle()

  const mid = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(mid)).toContain('正在读取 Task…')
  expect(await texts(mid)).not.toContain(UNANSWERED[0])
  await mid.unmount()

  resumedConfig.release()
  resumedTasks.release()
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  expect(await loaded.find({ type: 'Text', text: /2c9f224f/ })).toBeDefined()
  await loaded.unmount()
})

// Local Markdown Task Source fixtures and behavioral Mod tests (#170).
const LOCAL_CONFIGURED = {
  configured: true,
  workspace: WORKSPACE,
  config: {
    taskSource: { type: 'local-markdown', path: '.scratch' },
    skillSource: { type: 'plugin', name: 'mattpocock-skills' },
  },
}

const localPathOf = (key: string) => {
  const [scope, item] = key.split('/')
  if (scope === 'issues') return `.scratch/issues/${item}-ticket.md`
  if (item === 'spec' || item === 'map') return `.scratch/${scope}/${item}.md`
  return `.scratch/${scope}/issues/${item}-ticket.md`
}

const localTask = (
  key: string,
  title: string,
  more: {
    path?: string
    parentKey?: string | null
    blockerKeys?: string[]
    blockedByKeys?: string[]
    occupant?: string
    [field: string]: unknown
  } = {},
) => {
  const { path, blockerKeys = [], blockedByKeys, ...rest } = more
  return {
    key,
    display: key,
    number: null,
    kind: 'task',
    location: { kind: 'workspace-path', path: path ?? localPathOf(key) },
    title,
    isOpen: true,
    labels: [] as string[],
    parent: null,
    parentKey: null as string | null,
    blockers: [] as number[],
    blockerKeys,
    blockedBy: [] as number[],
    blockedByKeys: blockedByKeys ?? blockerKeys,
    closedAt: null as string | null,
    occupant: null as string | null,
    occupantHost: more.occupant === undefined ? null : 'claude-code',
    occupantShort: more.occupant?.slice(0, 8) ?? null,
    isOrphaned: false,
    hasEvidence: false,
    ...rest,
  }
}

const localContainer = (
  key: string,
  kind: 'spec' | 'map',
  title: string,
  childKeys: string[],
  progress: { closed: number; inProgress: number; total: number },
  more: Parameters<typeof localTask>[2] = {},
) => ({
  ...localTask(key, title, more),
  kind,
  isPendingCloseout: false,
  group: 'ready',
  children: [] as number[],
  childKeys,
  progress,
  closeoutPrompt: null as string | null,
  ...more,
})

const localDetailOf = (
  key: string,
  title: string,
  more: {
    path?: string
    url?: string | null
    location?: { kind: 'workspace-path'; path: string } | { kind: 'url'; url: string }
    reports?: object[]
    [field: string]: unknown
  } = {},
): Answer => {
  const { path, reports = [], location, url = null, ...rest } = more
  return {
    isError: false,
    structuredContent: {
      ok: true,
      reports,
      task: {
        key,
        display: key,
        number: null,
        kind: key.endsWith('/spec') ? 'spec' : key.endsWith('/map') ? 'map' : 'task',
        location: location ?? { kind: 'workspace-path', path: path ?? localPathOf(key) },
        title,
        isOpen: true,
        closedAt: null,
        updatedAt: '2026-11-11T09:00:00Z',
        labels: ['ready-for-agent'],
        assignees: [],
        url,
        description: `本地任务 ${key} 的说明。`,
        acceptance: [{ text: '通过本地 Markdown 验收', isChecked: false }],
        ...rest,
      },
    },
  }
}

const LOCAL_PROJECT = tasks({
  containers: [
    localContainer('auth/spec', 'spec', '登录改造', ['auth/01', 'auth/02', 'auth/04'], { closed: 1, inProgress: 1, total: 3 }),
    localContainer('auth/map', 'map', '登录方案探索', ['auth/03'], { closed: 0, inProgress: 0, total: 1 }),
    localContainer('draft/spec', 'spec', '尚未拆票的空规格', [], { closed: 0, inProgress: 0, total: 0 }),
  ],
  ready: [
    localTask('auth/03', '调研会话过期策略', {
      parentKey: 'auth/map',
      labels: ['wayfinder:research', 'claimed'],
      path: '.scratch/auth/issues/03-session-expiry.md',
    }),
    localTask('issues/01', '根目录独立任务', {
      labels: ['ready-for-agent'],
      path: '.scratch/issues/01-standalone.md',
    }),
  ],
  inProgress: [
    localTask('auth/01', '实现登录入口', {
      parentKey: 'auth/spec',
      labels: ['ready-for-agent'],
      occupant: 'a1b2c3d4-session',
      path: '.scratch/auth/issues/01-login.md',
    }),
    localTask('billing/01', '账单对账任务', {
      labels: ['ready-for-agent'],
      ...BY_CODEX,
      path: '.scratch/billing/issues/01-reconcile.md',
    }),
  ],
  blocked: [
    localTask('auth/02', '令牌刷新机制', {
      parentKey: 'auth/spec',
      labels: ['ready-for-agent'],
      blockerKeys: ['auth/01', 'issues/01'],
      path: '.scratch/auth/issues/02-refresh.md',
    }),
  ],
  done: [
    localTask('auth/04', '初始化认证目录', {
      isOpen: false,
      parentKey: 'auth/spec',
      closedAt: null,
      labels: ['ready-for-agent'],
      path: '.scratch/auth/issues/04-init.md',
    }),
  ],
})

test('local Markdown project renders grouped Task Keys, dual containers, empty Spec, header executing mark, and labels in both placements', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => LOCAL_PROJECT,
  })
  await start($)
  await seen.clock.settle()

  expect(seen.opened).toEqual([PANE])

  // Docked view: canonical Task Keys (no `#` prefix), header executing mark, dual containers, empty Spec.
  const docked = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const dockedTexts = await texts(docked)
  expect(dockedTexts.join('')).toContain('本 Session ▶ auth/01 实现登录入口')
  expect(dockedTexts.join('')).not.toContain('#auth/')
  expect(dockedTexts.join('')).not.toContain('#null')
  expect((await docked.find({ key: 'task:auth/spec' }))?.text).toMatch(/^▶ Spec auth\/spec 登录改造 +1\/3$/)
  expect((await docked.find({ key: 'task:auth/map' }))?.text).toMatch(/^◇ Map auth\/map 登录方案探索 +0\/1$/)
  expect((await docked.find({ key: 'task:draft/spec' }))?.text).toMatch(/^◇ Spec draft\/spec 尚未拆票的空规格 +0\/0$/)
  expect((await docked.find({ key: 'task:auth/03' }))?.text).toMatch(/^◇ auth\/03 +调研会话过期策略 +可执行$/)
  expect((await docked.find({ key: 'task:issues/01' }))?.text).toMatch(/^◇ issues\/01 +根目录独立任务 +可执行$/)
  expect((await docked.find({ key: 'task:auth/01' }))?.text).toMatch(/^▶ auth\/01 +实现登录入口 +本 Session$/)
  expect((await docked.find({ key: 'task:billing/01' }))?.text).toMatch(/^◐ billing\/01 +账单对账任务 +Codex 045b96fc$/)
  expect((await docked.find({ key: 'task:auth/02' }))?.text).toMatch(/^□ auth\/02 +令… 被 auth\/01 issues\/01 阻塞$/)
  expect((await docked.find({ key: 'task:auth/04' }))?.text).toMatch(/^◆ auth\/04 +初始化认证目录 +已解锁$/)

  // Empty Spec offers map & open, never closeout or execute.
  await focus($, 'task:draft/spec')
  expect((await docked.find({ key: 'map' }))?.text).toBe('地图')
  expect((await docked.find({ key: 'open' }))?.text).toBe('详情')
  expect(await docked.find({ key: 'closeout:draft/spec' })).toBeUndefined()
  expect(await docked.find({ key: 'execute' })).toBeUndefined()

  // Wayfinder/claimed Task stays ready (does not fake Occupancy) and highlights its label in action bar.
  await focus($, 'task:auth/03')
  expect((await docked.find({ key: 'execute' }))?.text).toBe('执行')
  expect(await texts(docked)).toContain('auth/03    claimed')
  await docked.unmount()

  // Inline view: header shows ▶ auth/01 and rows show canonical Task Keys.
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  const inlineJoined = (await texts(inlineUi)).join('')
  expect(inlineJoined).toContain('▶ auth/01')
  expect(inlineJoined).not.toContain('#auth/')
  await focus($, 'task:auth/02')
  expect(await texts(inlineUi, 'Box')).toContain('□ auth/02    令牌刷新机制   被 auth/01 issues/01 阻塞   ready-for-agent')
  await inlineUi.unmount()
})

test('local Markdown Map View draws Blocking Edge trees, switches dual containers and empty Spec, and drills into detail', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => LOCAL_PROJECT,
    detail: task => localDetailOf(String(task), '令牌刷新机制', { path: '.scratch/auth/issues/02-refresh.md' }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'tab:map' })
  const boxes = await texts(ui, 'Box')
  expect(boxes).toContain('Spec auth/spec切换')
  expect(boxes).toContain('解锁进度1 / 3 · 33%')
  expect((await texts(ui, 'Button')).filter(text => /^[◇▶□◆├└│ ]/.test(text))).toEqual([
    expect.stringMatching(/^▶ auth\/01 +实现登录入口 +本 Session$/),
    '└─ □ auth/02 令牌刷新机制',
    expect.stringMatching(/^◆ auth\/04 +初始化认证目录 +已解锁$/),
  ])
  expect(await texts(ui)).toContain('     还被 issues/01 阻塞')
  // Action bar on auth/01 says it blocks auth/02.
  expect(boxes).toContain('auth/01    挡着 auth/02释放  详情')

  // Drill into a tree node and return to Map View.
  await ui.press({ key: 'task:auth/02' })
  await seen.clock.settle()
  expect(seen.calls.at(-1)).toEqual({ server: SERVER, tool: 'deck_task', args: { task: 'auth/02' } })
  expect(await texts(ui, 'Box')).toContain('返回  地图 / auth/spec / auth/02')
  await ui.press({ key: 'back' })
  expect(await texts(ui, 'Box')).toContain('auth/02    被 auth/01 issues/01 …详情')

  // Switch to dual Map container and to empty Spec.
  await ui.press({ key: 'switch' })
  expect((await ui.findAll({ type: 'Button', text: /^[▶◇] / })).map(b => b.key)).toEqual([
    'switch:auth/spec',
    'switch:auth/map',
    'switch:draft/spec',
  ])
  await ui.press({ key: 'switch:auth/map' })
  expect(await texts(ui, 'Box')).toContain('Map auth/map切换')
  expect((await ui.find({ key: 'task:auth/03' }))?.text).toMatch(/^◇ auth\/03 +调研会话过期策略 +可执行$/)

  await ui.press({ key: 'switch' })
  await ui.press({ key: 'switch:draft/spec' })
  expect(await texts(ui, 'Box')).toContain('Spec draft/spec切换')
  expect(await texts(ui, 'Box')).toContain('解锁进度0 / 0 · 0%')
  expect(await texts(ui)).toContain('还没有 Child Task。')
  expect(await ui.find({ key: 'closeout:draft/spec' })).toBeUndefined()
  await ui.unmount()
})

test('local Markdown detail displays Workspace-relative path without GitHub link, never renders file://, and reloads on string-key deck_report', async ($, on) => {
  let reports: object[] = []
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => LOCAL_PROJECT,
    detail: task =>
      task === 'auth/02'
        ? localDetailOf('auth/02', '令牌刷新机制', {
            path: '.scratch/auth/issues/02-refresh.md',
            labels: ['wayfinder:task', 'claimed'],
            reports,
          })
        : localDetailOf(String(task), `本地任务 ${task}`, {
            // Defensively test that a file:// URL is never rendered as a Link.
            location: { kind: 'url', url: 'file:///etc/hosts' },
            url: 'file:///etc/hosts',
          }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  await ui.press({ key: 'task:auth/02' })
  await seen.clock.settle()

  expect(callsOf(seen, 'deck_task')).toEqual([{ task: 'auth/02' }])
  const lines = await texts(ui)
  expect(await texts(ui, 'Box')).toContain('返回  任务 / auth/spec / auth/02')
  expect(await texts(ui, 'Box')).toContain('auth/02 令牌刷新机制')
  expect(lines).toContain('wayfinder:task · claimed · 未指派 · 更新 11-11')
  expect((await ui.find({ key: 'parent:auth/spec' }))?.text).toContain('属于 Spec auth/spec 登录改造')
  expect(lines).toContain('文件路径')
  expect(lines).toContain('.scratch/auth/issues/02-refresh.md')
  expect(lines).not.toContain('在 GitHub 打开')
  expect(await ui.find({ type: 'Link' })).toBeUndefined()

  // Agent calls deck_report with string Task Key: Mod injects session and reloads detail immediately.
  reports = [
    {
      session: 'a1b2c3d4-session',
      sessionHost: 'claude-code',
      sessionShort: 'a1b2c3d4',
      reportedAt: NOW,
      result: '完成了令牌刷新实现。',
      evidence: [{ text: '刷新测试通过', source: 'npm test' }],
    },
  ]
  await $.tool.call({ tool: REPORT, task: 'auth/02', result: '完成了令牌刷新实现。', evidence: [] } as never)
  await seen.clock.settle()
  expect(seen.tools.at(-1)).toEqual(expect.objectContaining({ task: 'auth/02', session: 'a1b2c3d4-session' }))
  expect(callsOf(seen, 'deck_task')).toEqual([{ task: 'auth/02' }, { task: 'auth/02' }])
  expect(await texts(ui)).toContain('完成了令牌刷新实现。')
  expect(await texts(ui)).toContain('刷新测试通过（npm test）')

  // Drill into a blocker (`auth/01`) and verify file:// is never rendered as a Link, then step back.
  await ui.press({ key: 'blocker:auth/01' })
  await seen.clock.settle()
  expect(await texts(ui, 'Box')).toContain('auth/01 本地任务 auth/01')
  expect(await ui.find({ type: 'Link' })).toBeUndefined()
  await ui.unmount()

  // Inline detail (96 cols) shows the full multi-step Task Key breadcrumbs, and b steps back to auth/02.
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect(await texts(inlineUi, 'Box')).toContain('返回  任务 / auth/spec / auth/02 / auth/01')
  await inlineUi.press({ key: 'back' })
  expect(await texts(inlineUi, 'Box')).toContain('返回  任务 / auth/spec / auth/02')
  await inlineUi.unmount()
})

test('local Markdown Execute Prompt prefills relative path, and submit hook handles paths, Task Keys, bare numbers, stale paths, and conflicts', async ($, on) => {
  const localPrompt =
    '/mattpocock-skills:implement ".scratch/my auth/issues/03-session-expiry.md"\n\n' +
    'When you finish, call the tool deck_report with task "auth/03": what you did, ' +
    'and the Acceptance Evidence for each acceptance criterion with where it comes from.'
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => LOCAL_PROJECT,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    execute: task =>
      task === 'auth/03'
        ? { isError: false, structuredContent: { ok: true, prompt: localPrompt } }
        : { isError: false, structuredContent: { ok: false, failure: { kind: 'not-open', message: `${task} is closed` } } },
    occupyRaw: args => {
      const ref = String(args.reference ?? '')
      if (ref.startsWith('".scratch/my auth/issues/03-session-expiry.md"') || ref.startsWith('auth/03')) {
        return { isError: false, structuredContent: { ok: true, task: 'auth/03', occupied: true, ...heldBy(String(args.session)) } }
      }
      if (ref === '01' || ref === '#01') {
        return {
          isError: false,
          structuredContent: {
            ok: false,
            failure: {
              kind: 'no-reference',
              message: `Bare task number ${JSON.stringify(ref)} is not supported for local Markdown; use an indexed Workspace-relative path or full Task Key`,
            },
          },
        }
      }
      if (ref === '.scratch/auth/issues/01-old-slug.md') {
        return {
          isError: false,
          structuredContent: {
            ok: false,
            failure: {
              kind: 'not-open',
              message: 'Path ".scratch/auth/issues/01-old-slug.md" does not match any indexed Task; refresh the Task list and try again',
            },
          },
        }
      }
      if (ref === 'billing/01') {
        return {
          isError: false,
          structuredContent: { ok: true, task: 'billing/01', occupied: false, ...BY_CODEX, isOrphaned: false },
        }
      }
      if (ref === 'auth/04') {
        return {
          isError: false,
          structuredContent: { ok: true, task: 'auth/04', occupied: false, ...heldBy('9043fe32-ended'), isOrphaned: true },
        }
      }
      return {
        isError: false,
        structuredContent: { ok: false, failure: { kind: 'no-reference', message: `${JSON.stringify(ref)} refers to no Task` } },
      }
    },
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // Pressing e prefills the local relative path prompt without occupying.
  await focus($, 'task:auth/03')
  await ui.press({ key: 'execute' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_execute')).toEqual([{ task: 'auth/03' }])
  expect(seen.filled.map(fill => fill.text)).toEqual([`${localPrompt} `])
  expect(callsOf(seen, 'deck_occupy')).toEqual([])

  // Sending the Execute Prompt (quoted relative path) and full Task Key both occupy silently.
  const promptArgs = localPrompt.slice(localPrompt.indexOf(' ') + 1)
  await submit($, localPrompt, { name: 'mattpocock-skills:implement', args: promptArgs })
  await submit($, '/mattpocock-skills:implement auth/03', { name: 'mattpocock-skills:implement', args: 'auth/03' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_occupy')).toEqual([
    { session: 'a1b2c3d4-session', reference: promptArgs },
    { session: 'a1b2c3d4-session', reference: 'auth/03' },
  ])
  expect(seen.toasts).toEqual([])

  // Bare numbers warn clearly without occupying.
  await submit($, '/mattpocock-skills:implement 01', { name: 'mattpocock-skills:implement', args: '01' })
  await submit($, '/mattpocock-skills:implement #01', { name: 'mattpocock-skills:implement', args: '#01' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual([
    '本地 Markdown 任务不支持裸编号，请使用 Workspace 相对路径或完整 Task Key（如 auth/01），没有登记 Occupancy。',
    '本地 Markdown 任务不支持裸编号，请使用 Workspace 相对路径或完整 Task Key（如 auth/01），没有登记 Occupancy。',
  ])

  // Stale path shows refresh notice mentioning r without occupying.
  seen.toasts.length = 0
  await submit($, '/mattpocock-skills:implement .scratch/auth/issues/01-old-slug.md', {
    name: 'mattpocock-skills:implement',
    args: '.scratch/auth/issues/01-old-slug.md',
  })
  await seen.clock.settle()
  expect(seen.toasts).toEqual([
    '路径 ".scratch/auth/issues/01-old-slug.md" 未匹配到当前索引的 Task（可能已过期或改名），按 r 刷新任务列表后重试，没有登记 Occupancy。',
  ])

  // Malformed path attempt warns; ordinary prose stays silent.
  seen.toasts.length = 0
  await submit($, '/mattpocock-skills:implement ../outside.md', { name: 'mattpocock-skills:implement', args: '../outside.md' })
  await submit($, '/mattpocock-skills:implement 先看看', { name: 'mattpocock-skills:implement', args: '先看看' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual([
    '无法识别本地任务引用，请使用 Workspace 相对路径或完整 Task Key（如 auth/01），没有登记 Occupancy。',
  ])

  // Another Session's or Orphaned Occupancy formats canonical Task Key without `#`.
  seen.toasts.length = 0
  await submit($, '/mattpocock-skills:implement billing/01', { name: 'mattpocock-skills:implement', args: 'billing/01' })
  await submit($, '/mattpocock-skills:implement auth/04', { name: 'mattpocock-skills:implement', args: 'auth/04' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual([
    'billing/01 正由 Codex 045b96fc 执行，本 Session 没有登记 Occupancy。',
    'auth/04 的 Session 已结束，本 Session 没有登记 Occupancy。在 Pane 里按 t 接管或 x 释放。',
  ])
  await ui.unmount()
})

test('local Markdown takeover and release pass string Task Keys and format confirmations and toasts without #', async ($, on) => {
  const localOccupied = tasks({
    inProgress: [
      localTask('auth/01', '实现登录入口', { occupant: 'a1b2c3d4-session' }),
      localTask('billing/01', '账单对账任务', { ...BY_CODEX }),
      localTask('issues/01', '失联任务', { occupant: '9043fe32-ended', isOrphaned: true }),
    ],
  })
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => localOccupied,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    execute: task => ({ isError: false, structuredContent: { ok: true, prompt: `/mattpocock-skills:implement ${localPathOf(String(task))}` } }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // Take over Codex Session's local Task.
  await focus($, 'task:billing/01')
  await ui.press({ key: 'takeover' })
  expect((await texts(ui)).join('\n')).toContain('◐ billing/01 正由 Codex 045b96fc 执行')
  await ui.press({ key: 'takeover:confirm' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_occupy')).toEqual([
    { session: 'a1b2c3d4-session', task: 'billing/01', takeOver: BY_CODEX.occupant },
  ])
  expect(callsOf(seen, 'deck_execute')).toEqual([{ task: 'billing/01' }])
  expect(seen.filled.map(fill => fill.text)).toEqual(['/mattpocock-skills:implement .scratch/billing/issues/01-ticket.md '])

  // Confirm Orphaned wording, cancel, then release both Orphaned and own local Tasks.
  await focus($, 'task:issues/01')
  await ui.press({ key: 'takeover' })
  expect((await texts(ui)).join('\n')).toContain('▲ issues/01 的 Session 已结束')
  await ui.press({ key: 'takeover:cancel' })
  await ui.press({ key: 'release' })
  await focus($, 'task:auth/01')
  await ui.press({ key: 'release' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_release')).toEqual([
    { task: 'issues/01', session: '9043fe32-ended' },
    { task: 'auth/01', session: 'a1b2c3d4-session' },
  ])
  await ui.unmount()
})

test('local Markdown Recommendation card executes string Task Keys, confirms takeover, and distinguishes kind: task from Spec/Map', async ($, on) => {
  const localWithInvalidBlocker = tasks({
    containers: [
      localContainer('auth/spec', 'spec', '登录改造', ['auth/01', 'auth/02', 'auth/04'], { closed: 1, inProgress: 1, total: 3 }),
      localContainer('auth/map', 'map', '登录方案探索', ['auth/03'], { closed: 0, inProgress: 0, total: 1 }),
    ],
    ready: [localTask('auth/03', '调研会话过期策略', { parentKey: 'auth/map' })],
    inProgress: [localTask('billing/01', '账单对账任务', { ...BY_CODEX })],
    blocked: [
      localTask('auth/02', '令牌刷新机制', { parentKey: 'auth/spec', blockerKeys: ['auth/03'] }),
      localTask('auth/05', '阻塞引用缺失', {
        parentKey: 'auth/spec',
        diagnostics: [{ code: 'missing-blocker', task: 'auth/05', message: 'Unresolved Blocked by "99" on auth/05: no matching Task found' }],
      }),
      localTask('auth/06', '自定义等分诊', {
        parentKey: 'auth/spec',
        labels: ['ready-for-agent', 'triage:needed'],
      }),
    ],
    done: [localTask('auth/04', '初始化认证目录', { isOpen: false, parentKey: 'auth/spec', closedAt: null })],
  })

  // Executable local Task: executes via string Task Key.
  let recTask: string = 'auth/03'
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => localWithInvalidBlocker,
    skills: () => PLUGIN_SKILLS_WITH_IMPLEMENT,
    execute: task => ({ isError: false, structuredContent: { ok: true, prompt: `/mattpocock-skills:implement ${localPathOf(String(task))}` } }),
    recommendation: () => ({
      isError: false,
      structuredContent: {
        found: true,
        recommendation: {
          task: recTask,
          nextStep: '先完成调研。',
          skill: '/mattpocock-skills:implement',
          reason: '它挡着 auth/02。',
          blockers: '',
        },
      },
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:next' })
  await ui.press({ key: 'ask' })
  await turnStart($, 't1', 'Matt Deck Recommendation Request request-1. 快照 1')
  await turnEnd($, 't1')
  await seen.clock.settle()

  expect((await texts(ui)).some(line => line.includes('auth/03 调研会话过期策略'))).toBe(true)
  expect((await texts(ui)).join('')).not.toContain('#auth/03')
  await ui.press({ key: 'execute' })
  await seen.clock.settle()
  expect(callsOf(seen, 'deck_execute')).toEqual([{ task: 'auth/03' }])

  // Non-executable cases (including regular Tasks with kind: 'task', never misidentified as Map!).
  const nonExecCases: [string, string, boolean][] = [
    ['auth/spec', 'auth/spec 是 Spec，不能直接执行。', true],
    ['auth/map', 'auth/map 是 Map，不能直接执行。', true],
    ['auth/02', 'auth/02 被 auth/03 阻塞，现在不能执行。', false],
    ['auth/05', 'auth/05 存在阻塞引用无效，现在不能执行。', false],
    ['auth/06', 'auth/06 在等 triage:needed，现在不能执行。', false],
    ['auth/04', 'auth/04 已关闭。', false],
    ['auth/99', '任务列表里没有 auth/99。', false],
  ]
  let turn = 1
  for (const [taskKey, expected, hasMap] of nonExecCases) {
    recTask = taskKey
    turn++
    await ui.press({ key: 'ask' })
    await turnStart($, `t${turn}`, `Matt Deck Recommendation Request request-${turn}. 快照 ${turn}`)
    await turnEnd($, `t${turn}`)
    await seen.clock.settle()
    expect(await texts(ui)).toContain(expected)
    expect(await ui.find({ key: 'execute' })).toBeUndefined()
    expect((await ui.find({ key: 'recommended-map' })) !== undefined).toBe(hasMap)
  }

  // Pressing m on Spec/Map recommendation opens its Map View; recommending another Session's local Task confirms takeover.
  recTask = 'auth/map'
  turn++
  await ui.press({ key: 'ask' })
  await turnStart($, `t${turn}`, `Matt Deck Recommendation Request request-${turn}. 快照 ${turn}`)
  await turnEnd($, `t${turn}`)
  await seen.clock.settle()
  await ui.press({ key: 'recommended-map' })
  expect(await texts(ui, 'Box')).toContain('Map auth/map切换')

  await ui.press({ key: 'tab:next' })
  recTask = 'billing/01'
  turn++
  await ui.press({ key: 'ask' })
  await turnStart($, `t${turn}`, `Matt Deck Recommendation Request request-${turn}. 快照 ${turn}`)
  await turnEnd($, `t${turn}`)
  await seen.clock.settle()
  await ui.press({ key: 'execute' })
  expect((await texts(ui)).join('\n')).toContain('◐ billing/01 正由 Codex 045b96fc 执行')
  await ui.press({ key: 'takeover:cancel' })
  await ui.unmount()

  // Inline Recommendation card also renders canonical local Task Key without `#`.
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect((await texts(inlineUi)).join('')).toContain('billing/01 账单对账任务')
  expect((await texts(inlineUi)).join('')).not.toContain('#billing/01')
  await inlineUi.unmount()
})

test('local Markdown Pending Closeout prefills closeout check with k and unlock toasts format and sort Task Keys without #', async ($, on) => {
  const closeoutCheck = '请对当前项目的 Spec auth/spec 做收尾核对（路径：.scratch/auth/spec.md）。'
  let answer = tasks({
    containers: [
      localContainer('auth/spec', 'spec', '登录改造', ['auth/01', 'auth/02', 'auth/10'], { closed: 0, inProgress: 0, total: 3 }),
    ],
    ready: [
      localTask('auth/01', '实现登录入口', { parentKey: 'auth/spec' }),
      localTask('auth/02', '令牌刷新机制', { parentKey: 'auth/spec' }),
      localTask('auth/10', '登出清理', { parentKey: 'auth/spec' }),
      localTask('billing/01', '账单任务'),
      localTask('issues/01', '独立工单'),
    ],
  })
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => answer,
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // 1. Single closed Child Task announces Task Key, title, and Spec progress.
  answer = tasks({
    containers: [
      localContainer('auth/spec', 'spec', '登录改造', ['auth/01', 'auth/02', 'auth/10'], { closed: 1, inProgress: 0, total: 3 }),
    ],
    ready: [
      localTask('auth/02', '令牌刷新机制', { parentKey: 'auth/spec' }),
      localTask('auth/10', '登出清理', { parentKey: 'auth/spec' }),
      localTask('billing/01', '账单任务'),
      localTask('issues/01', '独立工单'),
    ],
    done: [localTask('auth/01', '实现登录入口', { isOpen: false, parentKey: 'auth/spec' })],
  })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  auth/01 实现登录入口  ·  1 / 3'])

  // 2. Multiple Tasks closed in one read sort by canonical Task Key order (auth/02 before auth/10 before billing/01),
  // and auth/spec enters Pending Closeout (offering k without occupying).
  seen.toasts.length = 0
  answer = tasks({
    containers: [
      localContainer(
        'auth/spec',
        'spec',
        '登录改造',
        ['auth/01', 'auth/02', 'auth/10'],
        { closed: 3, inProgress: 0, total: 3 },
        { isPendingCloseout: true, closeoutPrompt: closeoutCheck },
      ),
    ],
    ready: [localTask('issues/01', '独立工单')],
    done: [
      localTask('billing/01', '账单任务', { isOpen: false }),
      localTask('auth/10', '登出清理', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/02', '令牌刷新机制', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/01', '实现登录入口', { isOpen: false, parentKey: 'auth/spec' }),
    ],
  })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  auth/02 auth/10 billing/01'])
  await focus($, 'task:auth/spec')
  expect((await ui.find({ key: 'closeout:auth/spec' }))?.text).toBe('收尾核对')
  await ui.press({ key: 'closeout:auth/spec' })
  await seen.clock.settle()
  expect(seen.filled.map(fill => fill.text)).toEqual([`${closeoutCheck} `])
  expect(callsOf(seen, 'deck_occupy')).toEqual([])

  // Map View Pending Closeout card uses canonical Task Key without `#`.
  await ui.press({ key: 'tab:map' })
  expect(await texts(ui)).toContain('◈ Spec auth/spec · 待收尾核对')

  // 3. Single standalone Task closed announces without progress suffix.
  seen.toasts.length = 0
  answer = tasks({
    containers: [
      localContainer(
        'auth/spec',
        'spec',
        '登录改造',
        ['auth/01', 'auth/02', 'auth/10'],
        { closed: 3, inProgress: 0, total: 3 },
        { isPendingCloseout: true, closeoutPrompt: closeoutCheck },
      ),
    ],
    done: [
      localTask('issues/01', '独立工单', { isOpen: false }),
      localTask('billing/01', '账单任务', { isOpen: false }),
      localTask('auth/10', '登出清理', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/02', '令牌刷新机制', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/01', '实现登录入口', { isOpen: false, parentKey: 'auth/spec' }),
    ],
  })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  issues/01 独立工单'])

  // 4. Closing the Spec itself announces the Spec title with its canonical Task Key.
  seen.toasts.length = 0
  answer = tasks({
    containers: [
      localContainer(
        'auth/spec',
        'spec',
        '登录改造',
        ['auth/01', 'auth/02', 'auth/10'],
        { closed: 3, inProgress: 0, total: 3 },
        { isOpen: false, group: 'done' },
      ),
    ],
    done: [
      localTask('issues/01', '独立工单', { isOpen: false }),
      localTask('billing/01', '账单任务', { isOpen: false }),
      localTask('auth/10', '登出清理', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/02', '令牌刷新机制', { isOpen: false, parentKey: 'auth/spec' }),
      localTask('auth/01', '实现登录入口', { isOpen: false, parentKey: 'auth/spec' }),
    ],
  })
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(seen.toasts).toEqual(['◆ 成就已解锁  auth/spec 登录改造'])
  await ui.unmount()
})

const LOCAL_FAILURES = [
  {
    answer: failed('broken-symlink', 'Local Markdown task directory .scratch is a broken symbolic link'),
    says: '本地 Markdown 任务目录 .scratch 是失效的符号链接。修复后按 r 重试。',
  },
  {
    answer: failed('unreadable', 'Local Markdown task directory .scratch cannot be read: permission denied'),
    says: '本地 Markdown 任务目录 .scratch 无读取权限。检查权限后按 r 重试。',
  },
  {
    answer: failed('not-directory', 'Local Markdown task path .scratch is not a directory'),
    says: '本地 Markdown 任务路径 .scratch 不是目录。检查配置后按 r 重试。',
  },
  {
    answer: failed('failed', 'unexpected disk error'),
    says: '本地 Markdown 出错：unexpected disk error。按 r 重试。',
  },
]

for (const { answer, says } of LOCAL_FAILURES) {
  test(`local Markdown Task Source failure maps to clear Chinese notice: ${says}`, async ($, on) => {
    const seen = engine(on, {
      config: { structuredContent: LOCAL_CONFIGURED, isError: false },
      tasks: () => answer,
    })
    await start($)
    await seen.clock.settle()

    for (const target of [PANE_TARGET, INLINE]) {
      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      const lines = await texts(ui)
      expect(lines).toContain('✕ 读取 Task 失败')
      expect(lines.join(' ')).toContain(says)
      expect(lines.join(' ')).not.toContain('gh 出错')
      expect(lines).not.toContain('Task Source 里还没有 Task。')
      await ui.unmount()
    }
  })
}

test('local Markdown missing root shows empty Task Source state, while diagnostics surface clearly across list, Map View, and Detail without crashing', async ($, on) => {
  // 1. Missing root directory returns an empty list with no diagnostics: shown as empty, not failed.
  let answer = tasks({})
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => answer,
    detail: task =>
      task === 'auth/02'
        ? localDetailOf('auth/02', '阻塞无效的任务', {
            diagnostics: [
              { code: 'missing-blocker', task: 'auth/02', message: 'Unresolved Blocked by "99" on auth/02: no matching Task found' },
            ],
          })
        : failed('broken-symlink', 'Local Markdown task directory .scratch is a broken symbolic link'),
  })
  await start($)
  await seen.clock.settle()
  let ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(ui)).toContain('Task Source 里还没有 Task。')
  expect(await texts(ui)).not.toContain('✕ 读取 Task 失败')
  await ui.unmount()

  // 2. Duplicate-number collision with zero valid tasks still surfaces in both placements.
  const collisionDiag = {
    code: 'duplicate-task-number',
    task: 'auth/01',
    paths: ['.scratch/auth/issues/01-a.md', '.scratch/auth/issues/01-b.md'],
    message: 'Duplicate task number for auth/01: .scratch/auth/issues/01-a.md, .scratch/auth/issues/01-b.md',
  }
  answer = tasks({ diagnostics: [collisionDiag] })
  await seen.clock.advance(60_000)
  for (const target of [PANE_TARGET, INLINE]) {
    ui = await $.ui.mount({ ...target, surface: 'terminal' })
    const joined = (await texts(ui)).join('')
    expect(joined).toContain('▲ 解析诊断（1）')
    expect(joined).toContain('编号碰撞')
    expect(joined).toContain('01-a.md')
    await ui.unmount()
  }

  // 3. Multiple diagnostics (>3) + ambiguous parent + invalid blocker surface in list, inline badge, Map View, and Detail.
  const ambiguousDiag = {
    code: 'ambiguous-parent',
    task: 'auth/05',
    paths: ['.scratch/auth/issues/05-unclear.md', '.scratch/auth/spec.md', '.scratch/auth/map.md'],
    message: 'Cannot determine whether auth/05 belongs to auth/spec or auth/map; declare Parent or Type',
  }
  const missingBlockerDiag = {
    code: 'missing-blocker',
    task: 'auth/02',
    paths: ['.scratch/auth/issues/02-broken.md'],
    message: 'Unresolved Blocked by "99" on auth/02: no matching Task found',
  }
  const symlinkDiag = {
    code: 'symlink-skipped',
    paths: ['.scratch/auth/issues/09-link.md'],
    message: 'Skipped symbolic link .scratch/auth/issues/09-link.md',
  }
  answer = tasks({
    containers: [
      localContainer('auth/spec', 'spec', '登录改造', ['auth/02'], { closed: 0, inProgress: 0, total: 1 }, {
        diagnostics: [collisionDiag, ambiguousDiag],
      }),
    ],
    ready: [localTask('auth/05', '归属不明任务', { diagnostics: [ambiguousDiag] })],
    blocked: [localTask('auth/02', '阻塞无效的任务', { parentKey: 'auth/spec', diagnostics: [missingBlockerDiag] })],
    diagnostics: [collisionDiag, ambiguousDiag, missingBlockerDiag, symlinkDiag],
  })
  await seen.clock.advance(60_000)

  ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const dockedLines = await texts(ui)
  expect(dockedLines).toContain('▲ 解析诊断（4）')
  expect(dockedLines).toContain('还有 1 条诊断')
  expect((await ui.find({ key: 'task:auth/02' }))?.text).toMatch(/^□ auth\/02 +阻塞无效的任务 +阻塞引用无效$/)

  // Map View shows the Spec's diagnostics under its card and labels invalid blocker in action bar.
  await ui.press({ key: 'tab:map' })
  expect((await texts(ui)).join('')).toContain('▲ 解析诊断（2）')
  expect((await texts(ui)).join('')).toContain('归属不明')
  expect(await texts(ui, 'Box')).toContain('auth/02   阻塞引用无效详情')

  // Detail View shows Task diagnostics in full without crashing.
  await ui.press({ key: 'task:auth/02' })
  await seen.clock.settle()
  const detailLines = await texts(ui)
  expect(detailLines).toContain('解析诊断 1')
  expect(detailLines.some(line => line.includes('阻塞引用无效') && line.includes('Unresolved Blocked by "99"'))).toBe(true)

  // Detail read failure on local Markdown shows Chinese local error, not GitHub wording.
  await ui.press({ key: 'back' })
  await ui.press({ key: 'tab:tasks' })
  await ui.press({ key: 'task:auth/05' })
  await seen.clock.settle()
  const failedDetail = await texts(ui)
  expect(failedDetail).toContain('✕ 读取 auth/05 失败')
  expect(failedDetail).toContain('本地 Markdown 任务目录 .scratch 是失效的符号链接。修复后按 r 重试。')
  await ui.unmount()

  // Inline mode shows warning badge on top row without breaking 4-row layout.
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  await inlineUi.press({ key: 'back' })
  expect((await texts(inlineUi)).join('')).toContain('▲ 4 诊断')
  await inlineUi.unmount()
})

test('bounded groups.done keeps true filter/group/fold/container counts and shows recent-window notice in 已完成 filter (docked and above the prompt)', async ($, on) => {
  const recentDone = Array.from({ length: 20 }, (_, i) => {
    const number = 175 - i
    return task(number, `已完成 ${number}`, {
      isOpen: false,
      parent: 1,
      closedAt: `2026-11-${String(20 - i).padStart(2, '0')}T12:00:00Z`,
    })
  })
  const truncated = tasks({
    containers: [
      spec(
        1,
        '历史规格',
        [2, 3, 4, ...Array.from({ length: 170 }, (_, i) => 6 + i)],
        { closed: 170, inProgress: 1, total: 173 },
      ),
    ],
    ready: [task(2, '可执行项', { parent: 1 })],
    inProgress: [task(3, '进行中项', { parent: 1, occupant: 'a1b2c3d4-session' })],
    blocked: [task(4, '阻塞项', { parent: 1, blockers: [2] })],
    done: recentDone,
    doneTotal: 175,
  })
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => truncated })
  await start($)
  await seen.clock.settle()

  // Docked: filter bar, 已完成 header, fold count, and Spec childCounts reflect true totals.
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect((await ui.find({ key: 'filter' }))?.text).toBe('全部 178  ◇ 1  ▶ 1  □ 1  ◆ 175')
  const dockedAllLines = await texts(ui)
  expect(dockedAllLines).toContain('已完成 175')
  expect((await ui.find({ key: 'more:done' }))?.text).toBe('  还有 170 个')

  // Focus on Spec #1: action bar childCounts uses progress.closed (170), not truncated done count (20).
  await focus($, 'task:1')
  expect(await ui.find({ type: 'Box', text: /◇ 1  ▶ 1  □ 1  ◆ 170/ })).toBeDefined()

  // Switch to 已完成 filter: renders recent items + non-blocking Chinese truncation notice.
  await ui.press({ key: 'more:done' })
  const dockedDoneLines = await texts(ui)
  expect(await ui.find({ key: 'task:175' })).toBeDefined()
  expect(dockedDoneLines.join(' ')).toContain('仅显示最近 20 条（共 175 条），完整历史在 Task Source 查看')
  await ui.unmount()

  // Above the prompt: top bar counts use true totals and 已完成 filter shows recent-window notice.
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect(await texts(inlineUi, 'Box')).toContainEqual(expect.stringContaining('◆ 175/178'))
  expect((await inlineUi.find({ key: 'filter' }))?.text).toBe('◆ 175')
  expect((await texts(inlineUi)).join(' ')).toContain('仅显示最近 20 条（共 175 条），完整历史在 Task Source 查看')
  await inlineUi.unmount()
})

test('untruncated groups.done (and payloads omitting doneTotal) show no recent-window notice', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => PROJECT })
  await start($)
  await seen.clock.settle()
  for (const target of [PANE_TARGET, INLINE]) {
    const ui = await $.ui.mount({ ...target, surface: 'terminal' })
    for (let i = 0; i < 4; i++) {
      await ui.press({ key: 'filter' })
    }
    expect((await texts(ui)).join(' ')).not.toContain('仅显示最近')
    // Cycle back to all for the next target.
    await ui.press({ key: 'filter' })
    await ui.unmount()
  }
})

test('Map View renders an active Spec whose childKeys are all in list with zero deck_map calls', async ($, on) => {
  const seen = engine(on, { config: { structuredContent: CONFIGURED, isError: false }, tasks: () => PROJECT })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_map')).toEqual([])
  expect(await ui.find({ key: 'task:2' })).toBeDefined()
  await ui.unmount()
})

test('Map View loads truncated GitHub Spec on demand via deck_map, caches, drills into historical Child Task, refreshes, and surfaces errors', async ($, on) => {
  const historicalChild = task(10, '历史已完成子任务', {
    isOpen: false,
    parent: 1,
    closedAt: '2026-10-01T10:00:00Z',
  })
  const recentChild = task(30, '近期已完成子任务', {
    isOpen: false,
    parent: 1,
    blockedBy: [10],
    closedAt: '2026-11-11T10:00:00Z',
  })
  const openChild = task(31, '待办子任务', { parent: 1, labels: ['ready-for-agent'] })
  const truncatedSpec = spec(1, '带历史子任务的规格', [10, 30, 31], { closed: 2, inProgress: 0, total: 3 })
  const listAnswer: Answer = tasks({
    containers: [truncatedSpec],
    ready: [openChild],
    done: [recentChild],
    doneTotal: 25,
  })
  let mapGate = gate()
  let mapAnswer: Answer = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW,
      map: {
        ...truncatedSpec,
        goal: '完整加载历史子任务。',
        wall: [
          { ...openChild, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          { ...recentChild, group: 'done', updatedAt: '2026-11-11T10:00:00Z', blocking: [], blockingKeys: [] },
          { ...historicalChild, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
        ],
      },
    },
  }
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => listAnswer,
    map: async () => {
      await mapGate.waiting
      return mapAnswer
    },
    detail: key => ({
      isError: false,
      structuredContent: {
        ok: true,
        reports: [],
        task: {
          number: Number(key),
          title: '历史已完成子任务',
          isOpen: false,
          closedAt: '2026-10-01T10:00:00Z',
          updatedAt: '2026-10-01T10:00:00Z',
          labels: ['ready-for-agent'],
          assignees: [],
          url: 'https://github.com/acme/shop/issues/10',
          description: '很久以前完成的子任务。',
          acceptance: [],
        },
      },
    }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

  // Switching to Map View triggers deck_map({ session, task: 1 }) and shows loading UI while in flight.
  await ui.press({ key: 'tab:map' })
  await Promise.resolve()
  const mapCalls = () => seen.calls.filter(call => call.tool === 'deck_map')
  expect(mapCalls()).toEqual([{ server: SERVER, tool: 'deck_map', args: { session: 'a1b2c3d4-session', task: 1 } }])
  const loadingLines = await texts(ui)
  expect(loadingLines).toContain('正在读取 Spec #1 的 Map View…')
  expect(loadingLines).not.toContain('还没有 Child Task。')

  // Resolve deck_map: historical #10 and its child #30 render in tree.
  mapGate.release()
  await seen.clock.settle()
  expect(await ui.find({ key: 'task:10' })).toBeDefined()
  expect(await ui.find({ key: 'task:30' })).toBeDefined()
  expect(await ui.find({ key: 'task:31' })).toBeDefined()
  // Card counts reflect progress.closed = 2 even though only 1 closed child was in list.groups.done.
  expect(await ui.find({ type: 'Box', text: /◇ 1  ▶ 0  □ 0  ◆ 2/ })).toBeDefined()

  // Switching away and back reuses cached map with zero extra deck_map calls.
  await ui.press({ key: 'tab:tasks' })
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  expect(mapCalls()).toHaveLength(1)

  // Drilling into historical Child Task #10 preserves status, parent link, and breadcrumbs.
  await ui.press({ key: 'task:10' })
  await seen.clock.settle()
  const detailLines = await texts(ui)
  expect(detailLines.join(' ')).toContain('地图 / #1 / #10')
  expect(detailLines.join(' ')).toContain('已解锁')
  expect(await ui.find({ key: 'parent:1' })).toBeDefined()
  await ui.press({ key: 'back' })

  // Pressing r invalidates and re-fetches map while keeping prior tree visible with refreshing indicator.
  mapGate = gate()
  const updatedHistorical = task(10, '历史子任务已刷新', {
    isOpen: false,
    parent: 1,
    closedAt: '2026-10-01T10:00:00Z',
  })
  mapAnswer = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW + 1_000,
      map: {
        ...truncatedSpec,
        goal: '完整加载历史子任务。',
        wall: [
          { ...openChild, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          { ...recentChild, group: 'done', updatedAt: '2026-11-11T10:00:00Z', blocking: [], blockingKeys: [] },
          { ...updatedHistorical, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
        ],
      },
    },
  }
  await ui.press({ key: 'refresh' })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()
  // Prior map stays rendered while refresh is in flight.
  expect(await ui.find({ key: 'task:10' })).toBeDefined()
  expect(await texts(ui)).toContain('正在刷新 Map View…')
  mapGate.release()
  await seen.clock.settle()
  expect(mapCalls()).toHaveLength(2)
  expect((await ui.find({ key: 'task:10' }))?.text).toContain('历史子任务已刷新')

  // When deck_map fails on a refresh (non-JSON preview text), shows Deck service error and keeps prior map.
  mapGate = gate()
  mapGate.release()
  mapAnswer = { isError: false, text: '<persisted-output>\nOutput too large (94 KB)...' }
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  const failedMapLines = await texts(ui)
  expect(failedMapLines).toContain('✕ 读取 Map View 失败')
  expect(failedMapLines.join(' ')).toContain('Deck 服务出错：')
  expect(failedMapLines.join(' ')).not.toContain('gh 出错')
  expect(await ui.find({ key: 'task:10' })).toBeDefined()

  // Background loadTasks while away on tasks tab invalidates stale cached map so revisiting re-fetches.
  await ui.press({ key: 'tab:tasks' })
  const countBeforePoll = mapCalls().length
  await seen.clock.advance(60_000)
  expect(mapCalls()).toHaveLength(countBeforePoll)
  mapAnswer = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW + 60_000,
      map: {
        ...truncatedSpec,
        goal: '恢复后。',
        wall: [
          { ...openChild, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          { ...recentChild, group: 'done', updatedAt: '2026-11-11T10:00:00Z', blocking: [], blockingKeys: [] },
          { ...updatedHistorical, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
        ],
      },
    },
  }
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  expect(mapCalls()).toHaveLength(countBeforePoll + 1)
  expect(await texts(ui)).not.toContain('✕ 读取 Map View 失败')
  await ui.unmount()
})

test('Map View loads truncated local Markdown Spec on demand with string Task Key and drills into historical Child Task', async ($, on) => {
  const localHistorical = localTask('auth/01', '历史本地任务', {
    isOpen: false,
    parentKey: 'auth/spec',
    closedAt: '2026-10-01T10:00:00Z',
  })
  const localOpen = localTask('auth/25', '当前本地任务', { parentKey: 'auth/spec' })
  const localSpec = localContainer('auth/spec', 'spec', '本地认证规格', ['auth/01', 'auth/25'], {
    closed: 1,
    inProgress: 0,
    total: 2,
  })
  const seen = engine(on, {
    config: { structuredContent: LOCAL_CONFIGURED, isError: false },
    tasks: () => tasks({ containers: [localSpec], ready: [localOpen], done: [], doneTotal: 25 }),
    map: () => ({
      isError: false,
      structuredContent: {
        ok: true,
        fetchedAt: NOW,
        map: {
          ...localSpec,
          goal: '本地历史。',
          wall: [
            { ...localOpen, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
            { ...localHistorical, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
          ],
        },
      },
    }),
    detail: key => localDetailOf(String(key), '历史本地任务', { isOpen: false, closedAt: '2026-10-01T10:00:00Z' }),
  })
  await start($)
  await seen.clock.settle()
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  expect(seen.calls.filter(call => call.tool === 'deck_map')).toEqual([
    { server: SERVER, tool: 'deck_map', args: { session: 'a1b2c3d4-session', task: 'auth/spec' } },
  ])
  expect(await ui.find({ key: 'task:auth/01' })).toBeDefined()
  await ui.press({ key: 'task:auth/01' })
  await seen.clock.settle()
  const detailLines = await texts(ui)
  expect(detailLines.join(' ')).toContain('地图 / auth/spec / auth/01')
  expect(detailLines.join(' ')).toContain('已解锁')
  expect(await ui.find({ key: 'parent:auth/spec' })).toBeDefined()
  await ui.unmount()
})

const BAD_MCP_REPLIES: { name: string; reply: () => Answer | Promise<Answer> }[] = [
  { name: 'persisted-output non-JSON preview', reply: () => ({ isError: false, text: '<persisted-output>\nOutput too large (94.6 KB). Full output saved to: tool-results/call_1.txt' }) },
  { name: 'empty content', reply: () => ({ isError: false, content: [] }) },
  { name: 'unexpected JSON shape', reply: () => ({ isError: false, text: '{}' }) },
  { name: 'isError true', reply: () => ({ isError: true, text: 'Deck service internal error' }) },
  { name: 'rejected MCP call', reply: () => Promise.reject(new Error('transport closed')) },
]

for (const bad of BAD_MCP_REPLIES) {
  test(`loadConfig handles ${bad.name} by opening Pane with error without hanging`, async ($, on) => {
    const seen = engine(on, { config: bad.reply })
    await start($)
    await seen.clock.settle()
    expect(seen.opened).toEqual([PANE])
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    const lines = await texts(ui)
    expect(lines).not.toContain('正在读取项目配置…')
    expect(lines.join(' ')).toContain('读取项目配置失败：')
    await ui.unmount()
  })

  for (const [sourceLabel, cfg] of [
    ['GitHub Issues', CONFIGURED],
    ['local Markdown', LOCAL_CONFIGURED],
  ] as const) {
    test(`loadTasks on ${sourceLabel} handles ${bad.name} with Deck 服务出错 and retains prior list`, async ($, on) => {
      let currentTasks: () => Answer | Promise<Answer> = bad.reply
      const seen = engine(on, {
        config: { structuredContent: cfg, isError: false },
        tasks: () => currentTasks(),
      })
      await start($)
      await seen.clock.settle()
      const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
      const initialLines = await texts(ui)
      expect(initialLines).toContain('✕ 读取 Task 失败')
      expect(initialLines.join(' ')).toContain('Deck 服务出错：')
      expect(initialLines.join(' ')).not.toContain('gh 出错')
      expect(initialLines.join(' ')).not.toContain('本地 Markdown 出错')
      expect(initialLines).not.toContain('正在读取 Task…')

      // Recover with a real list, then fail again: prior list is retained under Deck 服务出错：….
      currentTasks = () => PROJECT
      await ui.press({ key: 'refresh' })
      await seen.clock.settle()
      expect(await ui.find({ key: 'task:3' })).toBeDefined()

      currentTasks = bad.reply
      await ui.press({ key: 'refresh' })
      await seen.clock.settle()
      const afterLines = await texts(ui)
      expect(afterLines).toContain('✕ 读取 Task 失败')
      expect(afterLines.join(' ')).toContain('Deck 服务出错：')
      expect(afterLines.join(' ')).not.toContain('gh 出错')
      expect(afterLines.join(' ')).not.toContain('本地 Markdown 出错')
      expect(await ui.find({ key: 'task:3' })).toBeDefined()
      await ui.unmount()
    })
  }

  test(`all detail, skills, map, action, and recommendation MCP calls handle ${bad.name} without hanging or unhandled rejections`, async ($, on) => {
    const truncatedProject = tasks({
      containers: [spec(1, '规格', [3, 99], { closed: 1, inProgress: 0, total: 2 })],
      ready: [task(3, '可执行', { parent: 1 })],
      inProgress: [
        task(16, '本会话', { occupant: 'a1b2c3d4-session' }),
        task(17, '他会话', { occupant: '3f9c21d0-other' }),
      ],
      done: [],
      doneTotal: 25,
    })
    let skillsAnswer: () => Answer | Promise<Answer> = bad.reply
    let askAnswer: () => Answer | Promise<Answer> = bad.reply
    const seen = engine(on, {
      config: { structuredContent: DIRECTORY, isError: false },
      tasks: () => truncatedProject,
      detail: () => bad.reply(),
      skills: () => skillsAnswer(),
      skillText: () => bad.reply(),
      map: () => bad.reply(),
      execute: () => bad.reply(),
      occupyRaw: () => bad.reply(),
      release: () => bad.reply(),
      ask: () => askAnswer(),
      recommendation: () => bad.reply(),
    })
    await start($)
    await seen.clock.settle()
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })

    // loadSkills failure
    await ui.press({ key: 'tab:skills' })
    const skillsLines = await texts(ui)
    expect(skillsLines).toContain('✕ 读取技能失败')
    expect(skillsLines.join(' ')).toContain('Deck 服务出错：')

    // Recover skills so skillText / execute / takeOver / occupy can be exercised.
    skillsAnswer = () => SKILLS
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()
    await ui.press({ key: 'skill:ask-matt' })
    await seen.clock.settle()
    const skillTextLines = await texts(ui)
    expect(skillTextLines).toContain('✕ 读取 /ask-matt 失败')
    expect(skillTextLines.join(' ')).toContain('Deck 服务出错：')
    await ui.press({ key: 'back' })

    // loadMap failure
    await ui.press({ key: 'tab:map' })
    await seen.clock.settle()
    const mapLines = await texts(ui)
    expect(mapLines).toContain('✕ 读取 Map View 失败')
    expect(mapLines.join(' ')).toContain('Deck 服务出错：')

    // loadTask failure
    await ui.press({ key: 'tab:tasks' })
    await ui.press({ key: 'task:3' })
    await seen.clock.settle()
    const detailLines = await texts(ui)
    expect(detailLines).toContain('✕ 读取 #3 失败')
    expect(detailLines.join(' ')).toContain('Deck 服务出错：')
    await ui.press({ key: 'back' })

    // executeTask failure -> toast
    const toastsBefore = seen.toasts.length
    await focus($, 'task:3')
    await ui.press({ key: 'execute' })
    await seen.clock.settle()
    expect(seen.toasts[toastsBefore]).toMatch(/^不能预填执行 #3：/)

    // releaseTask failure -> toast
    await focus($, 'task:16')
    await ui.press({ key: 'release' })
    await seen.clock.settle()
    expect(seen.toasts.at(-1)).toMatch(/^#16 的 Occupancy 没有释放：/)

    // takeOverTask failure -> toast
    await focus($, 'task:17')
    await ui.press({ key: 'takeover' })
    await ui.press({ key: 'takeover:confirm' })
    await seen.clock.settle()
    expect(seen.toasts.at(-1)).toMatch(/^#17 没有接管：/)

    // occupyTask failure (prompt.submit /implement #3) -> toast
    await $.prompt.submit({ text: '/implement #3', command: { name: 'implement', args: '#3' } })
    await seen.clock.settle()
    expect(seen.toasts.at(-1)).toMatch(/没有登记 Occupancy：/)

    // sendRequest failure -> resets ask to none and toasts
    await ui.press({ key: 'tab:next' })
    await ui.press({ key: 'ask' })
    await seen.clock.settle()
    expect(seen.toasts.at(-1)).toMatch(/^“我现在该做什么”没有发出：/)
    expect(await ui.find({ key: 'ask' })).toBeDefined()

    // answerRequest failure -> falls back to showing the turn's raw text answer
    askAnswer = () => asked(1)
    await ui.press({ key: 'ask' })
    await seen.clock.settle()
    await turnStart($, 't-rec', 'Matt Deck Recommendation Request request-1. 快照')
    await turnEnd($, 't-rec', '先做 #3 即可。')
    await seen.clock.settle()
    const nextLines = await texts(ui)
    expect(nextLines).toContain('没有收到 deck_recommend 的回报。')
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('先做 #3 即可。')
    await ui.unmount()
  })
}

test('a sole overdue task read that rejects clears the unanswered notice and transitions to Deck 服务出错 instead of hanging', async ($, on) => {
  let rejectRead!: (error: Error) => void
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () =>
      new Promise<Answer>((_, reject) => {
        rejectRead = reject
      }),
  })
  await start($)
  await seen.clock.advance(10_000)

  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toContain(UNANSWERED[0])
  await overdue.unmount()

  rejectRead(new Error('transport closed'))
  await seen.clock.settle()

  const failedUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const lines = await texts(failedUi)
  expect(lines).not.toContain(UNANSWERED[0])
  expect(lines).not.toContain('正在读取 Task…')
  expect(lines).toContain('✕ 读取 Task 失败')
  expect(lines.join(' ')).toMatch(/Deck 服务出错：.+。按 r 重试。/)
  await failedUi.unmount()
})

test('when a newer task read rejects while an older overlapping read is still overdue, the Pane stays unanswered until the older read answers', async ($, on) => {
  let resolveFirst!: (value: Answer) => void
  let rejectSecond!: (error: Error) => void
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => {
      calls++
      if (calls === 1) {
        return new Promise<Answer>(resolve => {
          resolveFirst = resolve
        })
      }

      return new Promise<Answer>((_, reject) => {
        rejectSecond = reject
      })
    },
  })
  await start($)
  await seen.clock.advance(5_000)
  await turnEnd($, 't1')
  await seen.clock.settle()
  expect(calls).toBe(2)

  // At t=11s, Read #1 is overdue (>10s) while Read #2 is not yet overdue (6s).
  await seen.clock.advance(6_000)
  const overdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(overdue)).toContain(UNANSWERED[0])
  await overdue.unmount()

  // Read #2 rejects while Read #1 is still overdue: unanswered notice must stay and tasks must not fail prematurely.
  rejectSecond(new Error('transport closed'))
  await seen.clock.settle()
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toContain(UNANSWERED[0])
  expect(await texts(stillOverdue)).not.toContain('✕ 读取 Task 失败')
  await stillOverdue.unmount()

  // Read #1 resolves: notice clears and tasks appear.
  resolveFirst(tasks({ ready: [task(23, '旧读取恢复')] }))
  await seen.clock.settle()
  const loaded = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(loaded)).not.toContain(UNANSWERED[0])
  expect((await loaded.find({ key: 'task:23' }))?.text).toMatch(/^◇ #23 旧读取恢复/)
  await loaded.unmount()
})

test('when overlapping task reads both reject (newer first, then older overdue), the Pane transitions to Deck 服务出错 instead of hanging', async ($, on) => {
  let rejectFirst!: (error: Error) => void
  let rejectSecond!: (error: Error) => void
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => {
      calls++
      return new Promise<Answer>((_, reject) => {
        if (calls === 1) {
          rejectFirst = reject
        } else {
          rejectSecond = reject
        }
      })
    },
  })
  await start($)
  await seen.clock.advance(5_000)
  await turnEnd($, 't1')
  await seen.clock.settle()
  expect(calls).toBe(2)

  // Read #1 becomes overdue at t=11s.
  await seen.clock.advance(6_000)
  // Read #2 rejects first while Read #1 is still overdue: unanswered stays.
  rejectSecond(new Error('transport closed'))
  await seen.clock.settle()
  const stillOverdue = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect(await texts(stillOverdue)).toContain(UNANSWERED[0])
  await stillOverdue.unmount()

  // Read #1 rejects too: no reads remain in flight, so Pane must show Deck 服务出错 rather than hang in loading.
  rejectFirst(new Error('transport closed'))
  await seen.clock.settle()
  const failedUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  const lines = await texts(failedUi)
  expect(lines).not.toContain(UNANSWERED[0])
  expect(lines).not.toContain('正在读取 Task…')
  expect(lines).toContain('✕ 读取 Task 失败')
  expect(lines.join(' ')).toMatch(/Deck 服务出错：.+。按 r 重试。/)
  await failedUi.unmount()
})

test('an unknown SkillFailure kind from deck_skills or deck_skill is rejected as unexpected shape without crashing drawPane', async ($, on) => {
  const unknownSkillFailure: Answer = {
    isError: false,
    structuredContent: { ok: false, failure: { kind: 'future-kind', message: 'unexpected kind' } },
  }
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skills: () => unknownSkillFailure,
  })
  await start($)
  await seen.clock.settle()

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:skills' })
  const lines = await texts(ui)
  expect(lines).toContain('✕ 读取技能失败')
  expect(lines.join(' ')).toContain('Deck 服务出错：')
  await ui.unmount()
})

test('Map View treeOf renders cleanly without crashing when a newer list adds a truncated blocker missing from the stale cached map', async ($, on) => {
  const historicalChild = task(10, '旧历史子任务', {
    isOpen: false,
    parent: 1,
    closedAt: '2026-10-01T10:00:00Z',
  })
  const openChild = task(31, '原待办子任务', { parent: 1 })
  const initialSpec = spec(1, '带旧缓存的规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })

  const newMissingBlocker = task(5, '新增被截断阻塞者', {
    isOpen: false,
    parent: 1,
    closedAt: '2026-09-01T10:00:00Z',
  })
  const newlyBlockedChild = task(35, '被新增历史项阻塞', { parent: 1, blockedBy: [5] })
  const updatedSpec = spec(1, '带旧缓存的规格', [5, 10, 31, 35], { closed: 2, inProgress: 0, total: 4 })

  let currentTasks: Answer = tasks({
    containers: [initialSpec],
    ready: [openChild],
    done: [],
    doneTotal: 25,
  })
  let mapGate = gate()
  mapGate.release()
  let currentMap: Answer = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW,
      map: {
        ...initialSpec,
        goal: '旧缓存。',
        wall: [
          { ...openChild, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          { ...historicalChild, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
        ],
      },
    },
  }
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => currentTasks,
    map: async () => {
      await mapGate.waiting
      return currentMap
    },
  })
  await start($)
  await seen.clock.settle()

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  expect(await ui.find({ key: 'task:10' })).toBeDefined()

  // New list adds child #5 (missing from both bounded list and stale cached map) and child #35 blocked by #5.
  // While the refreshed deck_map is in flight (and later fails), drawPane must render #35 safely without crashing.
  currentTasks = tasks({
    containers: [updatedSpec],
    ready: [openChild, newlyBlockedChild],
    done: [],
    doneTotal: 26,
  })
  mapGate = gate()
  currentMap = { isError: true, text: 'temporary map failure' }
  await ui.press({ key: 'refresh' })
  await Promise.resolve()
  await Promise.resolve()
  await Promise.resolve()

  expect(await texts(ui)).toContain('正在刷新 Map View…')
  expect(await ui.find({ key: 'task:35' })).toBeDefined()
  expect(await ui.find({ key: 'task:10' })).toBeDefined()

  mapGate.release()
  await seen.clock.settle()
  expect(await texts(ui)).toContain('✕ 读取 Map View 失败')
  expect(await ui.find({ key: 'task:35' })).toBeDefined()

  // Once deck_map succeeds with #5 present, #35 renders cleanly under #5.
  mapGate = gate()
  mapGate.release()
  currentMap = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW + 1_000,
      map: {
        ...updatedSpec,
        goal: '刷新后完整树。',
        wall: [
          { ...openChild, group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          { ...newlyBlockedChild, group: 'ready', updatedAt: '2026-11-11T09:30:00Z', blocking: [], blockingKeys: [] },
          { ...historicalChild, group: 'done', updatedAt: '2026-10-01T10:00:00Z', blocking: [], blockingKeys: [] },
          { ...newMissingBlocker, group: 'done', updatedAt: '2026-09-01T10:00:00Z', blocking: [], blockingKeys: [] },
        ],
      },
    },
  }
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(await ui.find({ key: 'task:5' })).toBeDefined()
  expect(await ui.find({ key: 'task:35' })).toBeDefined()
  await ui.unmount()
})

test('loadMap keeps its in-flight guard until view state updates so re-renders never duplicate a failed deck_map call', async ($, on) => {
  const truncatedSpec = spec(1, '截断规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })
  const postMapSessionGate = gate()
  const reachedPostMapSession = gate()
  let shouldPauseNextSessionId = false
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => tasks({ containers: [truncatedSpec], ready: [task(31, '待办', { parent: 1 })], done: [], doneTotal: 25 }),
    map: () => {
      shouldPauseNextSessionId = true
      return { isError: true, text: 'map failed once' }
    },
    onSessionId: () => {
      if (shouldPauseNextSessionId) {
        shouldPauseNextSessionId = false
        reachedPostMapSession.release()
        return postMapSessionGate.waiting
      }
      return undefined
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:map' })
    await reachedPostMapSession.waiting
    await ui.unmount()

    // Trigger another render + scheduled ensureMap while loadMap is suspended between deck_map and update(view).
    const secondUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await seen.clock.advance(0)
    expect(seen.calls.filter(call => call.tool === 'deck_map')).toHaveLength(1)

    postMapSessionGate.release()
    await seen.clock.settle()
    expect(seen.calls.filter(call => call.tool === 'deck_map')).toHaveLength(1)
    expect(await texts(secondUi)).toContain('✕ 读取 Map View 失败')
    await secondUi.unmount()
  } finally {
    postMapSessionGate.release()
  }
})

test('loadTasks keeps a newer finished read in flight until applied so an older rejecting read never flashes failure', async ($, on) => {
  let rejectFirst!: (error: Error) => void
  let resolveSecond!: (value: Answer) => void
  let calls = 0
  const postSecondSessionGate = gate()
  const reachedPostSecondSession = gate()
  let sessionIdCallsAfterResolve = 0
  let trackSessionId = false
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => {
      calls++
      if (calls === 1) {
        return new Promise<Answer>((_, reject) => {
          rejectFirst = reject
        })
      }
      return new Promise<Answer>(resolve => {
        resolveSecond = resolve
      })
    },
    onSessionId: () => {
      if (!trackSessionId) {
        return undefined
      }
      sessionIdCallsAfterResolve++
      // 1st call is callWatched's finally stillCurrent(); 2nd call is loadTasks's post-call sessionId check before reads.applied = 2.
      if (sessionIdCallsAfterResolve === 2) {
        trackSessionId = false
        reachedPostSecondSession.release()
        return postSecondSessionGate.waiting
      }
      return undefined
    },
  })
  try {
    await start($)
    await seen.clock.advance(1_000)
    await turnEnd($, 't1')
    await seen.clock.settle()
    expect(calls).toBe(2)

    // Read #2 completes deck_tasks and pauses at loadTasks's $.session.id() before reads.applied = 2.
    trackSessionId = true
    resolveSecond(tasks({ ready: [task(88, '新列表')] }))
    await reachedPostSecondSession.waiting

    // While Read #2 is suspended before reads.applied, older Read #1 rejects: must not flash failure.
    rejectFirst(new Error('old read rejected'))
    await seen.clock.settle()
    const midUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    expect(await texts(midUi)).not.toContain('✕ 读取 Task 失败')
    await midUi.unmount()

    // Once Read #2 finishes committing, the new list renders cleanly.
    postSecondSessionGate.release()
    await seen.clock.settle()
    const loadedUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    expect((await loadedUi.find({ key: 'task:88' }))?.text).toMatch(/^◇ #88 新列表/)
    expect(await texts(loadedUi)).not.toContain('✕ 读取 Task 失败')
    await loadedUi.unmount()
  } finally {
    postSecondSessionGate.release()
  }
})

test('refresh fallback reads fresh nav after deck_tasks fails and skips retrying a Map View the user navigated away from', async ($, on) => {
  const truncatedSpec = spec(1, '截断规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })
  let tasksGate: ReturnType<typeof gate> | undefined
  let failTasks = false
  let mapAnswer: Answer = { isError: true, text: 'initial map error' }
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: async () => {
      if (tasksGate !== undefined) {
        await tasksGate.waiting
      }
      if (failTasks) {
        return { isError: true, text: 'tasks failed' }
      }
      return tasks({ containers: [truncatedSpec], ready: [task(31, '待办', { parent: 1 })], done: [], doneTotal: 25 })
    },
    map: () => mapAnswer,
  })
  await start($)
  await seen.clock.settle()

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  const mapCalls = () => seen.calls.filter(call => call.tool === 'deck_map')
  expect(mapCalls()).toHaveLength(1)
  expect(await texts(ui)).toContain('✕ 读取 Map View 失败')

  // Press refresh while on Map View, then navigate away to tasks tab before deck_tasks fails.
  tasksGate = gate()
  failTasks = true
  await ui.press({ key: 'refresh' })
  await ui.press({ key: 'tab:tasks' })
  tasksGate.release()
  tasksGate = undefined
  await seen.clock.settle()
  expect(mapCalls()).toHaveLength(1)

  // Staying on Map View when deck_tasks fails retries the currently viewed failed Spec with refresh: true.
  await ui.press({ key: 'tab:map' })
  await seen.clock.settle()
  // Returning to Map View triggers ensureMap (retryFailed: true) with refresh: false first; fail it again so refresh fallback is exercised.
  const countBeforeRefresh = mapCalls().length
  mapAnswer = {
    isError: false,
    structuredContent: {
      ok: true,
      fetchedAt: NOW + 2_000,
      map: {
        ...truncatedSpec,
        goal: '刷新恢复。',
        wall: [
          { ...task(31, '待办', { parent: 1 }), group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
          {
            ...task(10, '历史子任务', { isOpen: false, parent: 1, closedAt: '2026-10-01T10:00:00Z' }),
            group: 'done',
            updatedAt: '2026-10-01T10:00:00Z',
            blocking: [],
            blockingKeys: [],
          },
        ],
      },
    },
  }
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(mapCalls()).toHaveLength(countBeforeRefresh + 1)
  expect(mapCalls().at(-1)?.args).toEqual({ session: 'a1b2c3d4-session', task: 1, refresh: true })
  expect(await ui.find({ key: 'task:10' })).toBeDefined()
  await ui.unmount()
})

test('a superseded refresh loadTasks never triggers a fallback deck_map retry after a newer refresh settled', async ($, on) => {
  const truncatedSpec = spec(1, '截断规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })
  const listAnswer = tasks({ containers: [truncatedSpec], ready: [task(31, '待办', { parent: 1 })], done: [], doneTotal: 25 })
  let refreshCall = 0
  let firstRefreshGate: ReturnType<typeof gate> | undefined
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: async () => {
      refreshCall++
      // Call #1 is startup; Call #2 is first press of r (held until Call #3 settles).
      if (refreshCall === 2 && firstRefreshGate !== undefined) {
        await firstRefreshGate.waiting
      }
      return listAnswer
    },
    map: () => ({ isError: true, text: 'map unavailable' }),
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:map' })
    await seen.clock.settle()
    const mapCalls = () => seen.calls.filter(call => call.tool === 'deck_map')
    expect(mapCalls()).toHaveLength(1)

    // Press r twice: Refresh #1 suspends, Refresh #2 succeeds and fires its own deck_map (which fails).
    firstRefreshGate = gate()
    await ui.press({ key: 'refresh' })
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()
    expect(mapCalls()).toHaveLength(2)

    // Now Refresh #1 resolves late as superseded: must NOT trigger a 3rd fallback deck_map({ refresh: true }).
    firstRefreshGate.release()
    await seen.clock.settle()
    expect(mapCalls()).toHaveLength(2)
    await ui.unmount()
  } finally {
    firstRefreshGate?.release()
  }
})

test('ensureMap enforces the Map View tab guard even when triggered via showMap so navigating away skips deck_map', async ($, on) => {
  const truncatedSpec = spec(1, '截断规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })
  const openGate = gate()
  const reachedOpen = gate()
  let pauseNextDetailOpen = false
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => tasks({ containers: [truncatedSpec], ready: [task(31, '待办', { parent: 1 })], done: [], doneTotal: 25 }),
    onOpen: e => {
      if (pauseNextDetailOpen && e.rows === undefined) {
        pauseNextDetailOpen = false
        reachedOpen.release()
        return openGate.waiting
      }
      return undefined
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...INLINE, surface: 'terminal' })
    await focus($, 'task:1')
    // Pause showMap('1') right before it calls ensureMap; navigate back to tasks tab before releasing.
    pauseNextDetailOpen = true
    await ui.press({ key: 'map' })
    await reachedOpen.waiting
    await ui.press({ key: 'tab:tasks' })
    openGate.release()
    await seen.clock.settle()
    expect(seen.calls.filter(call => call.tool === 'deck_map')).toEqual([])
    await ui.unmount()
  } finally {
    openGate.release()
  }
})

test('all-closed truncated list with empty groups.done (doneTotal > 0) shows closed count instead of empty Task Source under 全部 filter', async ($, on) => {
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => tasks({ done: [], doneTotal: 25 }),
  })
  await start($)
  await seen.clock.settle()

  // Docked: 全部 filter shows 已完成 25 + 还有 25 个 instead of "Task Source 里还没有 Task。".
  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  expect((await ui.find({ key: 'filter' }))?.text).toBe('全部 25  ◇ 0  ▶ 0  □ 0  ◆ 25')
  const dockedAllLines = await texts(ui)
  expect(dockedAllLines).toContain('已完成 25')
  expect((await ui.find({ key: 'more:done' }))?.text).toBe('  还有 25 个')
  expect(dockedAllLines).not.toContain('Task Source 里还没有 Task。')
  await ui.press({ key: 'more:done' })
  expect((await texts(ui)).join(' ')).toContain('仅显示最近 0 条（共 25 条），完整历史在 Task Source 查看')
  await ui.press({ key: 'filter' })
  await ui.unmount()

  // Above the prompt: 全部 filter shows the recent-window notice instead of "Task Source 里还没有 Task。".
  const inlineUi = await $.ui.mount({ ...INLINE, surface: 'terminal' })
  expect((await inlineUi.find({ key: 'filter' }))?.text).toBe('全部 25')
  const inlineLines = await texts(inlineUi)
  expect(inlineLines.join(' ')).toContain('仅显示最近 0 条（共 25 条），完整历史在 Task Source 查看')
  expect(inlineLines).not.toContain('Task Source 里还没有 Task。')
  await inlineUi.unmount()
})

test('pressing r in a failed Task detail retries deck_task and recovers to the loaded detail', async ($, on) => {
  let detailAnswer: Answer = { isError: false, text: '<persisted-output>\nOutput too large...' }
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => PROJECT,
    detail: () => detailAnswer,
  })
  await start($)
  await seen.clock.settle()

  const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
  await ui.press({ key: 'task:3' })
  await seen.clock.settle()
  const detailCalls = () => seen.calls.filter(call => call.tool === 'deck_task')
  expect(detailCalls()).toHaveLength(1)
  const failedLines = await texts(ui)
  expect(failedLines).toContain('✕ 读取 #3 失败')
  expect(failedLines.join(' ')).toMatch(/Deck 服务出错：.+。按 r 重试。/)

  detailAnswer = detailOf(3)
  await ui.press({ key: 'refresh' })
  await seen.clock.settle()
  expect(detailCalls()).toHaveLength(2)
  const recoveredLines = await texts(ui)
  expect(recoveredLines).not.toContain('✕ 读取 #3 失败')
  expect(recoveredLines.join(' ')).toContain('Task 3')
  await ui.unmount()
})

test('loadTasks re-checks staleness and Session end after awaiting read(nav) before launching loadMap', async ($, on) => {
  const truncatedSpec = spec(1, '截断规格', [10, 31], { closed: 1, inProgress: 0, total: 2 })
  const completeSpec = spec(1, '完整规格', [31], { closed: 0, inProgress: 0, total: 1 })
  let currentTasks: Answer = tasks({
    containers: [truncatedSpec],
    ready: [task(31, '待办', { parent: 1 })],
    done: [],
    doneTotal: 25,
  })
  const seen = engine(on, {
    config: { structuredContent: CONFIGURED, isError: false },
    tasks: () => currentTasks,
    map: () => ({
      isError: false,
      structuredContent: {
        ok: true,
        fetchedAt: NOW,
        map: {
          ...truncatedSpec,
          goal: '初次加载。',
          wall: [
            { ...task(31, '待办', { parent: 1 }), group: 'ready', updatedAt: '2026-11-11T09:00:00Z', blocking: [], blockingKeys: [] },
            {
              ...task(10, '历史子任务', { isOpen: false, parent: 1, closedAt: '2026-10-01T10:00:00Z' }),
              group: 'done',
              updatedAt: '2026-10-01T10:00:00Z',
              blocking: [],
              blockingKeys: [],
            },
          ],
        },
      },
    }),
  })
  let armNextNavPause = false
  let pauseNextNavRead = false
  let navReadGate: ReturnType<typeof gate> | undefined
  let reachedNavRead: ReturnType<typeof gate> | undefined
  on('state.set', { plugin: 'matt-deck', key: 'view' }, async (_, e, next) => {
    const res = await next(e)
    if (armNextNavPause) {
      armNextNavPause = false
      pauseNextNavRead = true
    }

    return res
  })
  on('state.get', { plugin: 'matt-deck', key: 'nav' }, async (_, e, next) => {
    if (pauseNextNavRead) {
      pauseNextNavRead = false
      reachedNavRead?.release()
      await navReadGate?.waiting
    }

    return next(e)
  })
  try {
    await start($)
    await seen.clock.settle()
    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:map' })
    await seen.clock.settle()
    await ui.unmount()

    const mapCalls = () => seen.calls.filter(call => call.tool === 'deck_map')
    expect(mapCalls()).toHaveLength(1)

    // Case 1: a newer loadTasks lands (with an untruncated Spec) while an older loadTasks is suspended in read(nav).
    navReadGate = gate()
    reachedNavRead = gate()
    armNextNavPause = true
    await turnEnd($, 't-stale')
    await seen.clock.advance(0)
    await reachedNavRead.waiting

    currentTasks = tasks({
      containers: [completeSpec],
      ready: [task(31, '待办', { parent: 1 })],
      done: [],
      doneTotal: 0,
    })
    await turnEnd($, 't-fresh')
    await seen.clock.settle()
    expect(mapCalls()).toHaveLength(1)

    navReadGate.release()
    await seen.clock.settle()
    expect(mapCalls()).toHaveLength(1)

    // Case 2: session.end runs while loadTasks is suspended in read(nav).
    currentTasks = tasks({
      containers: [truncatedSpec],
      ready: [task(31, '待办', { parent: 1 })],
      done: [],
      doneTotal: 25,
    })
    navReadGate = gate()
    reachedNavRead = gate()
    armNextNavPause = true
    await turnEnd($, 't-before-end')
    await seen.clock.advance(0)
    await reachedNavRead.waiting

    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
    navReadGate.release()
    await seen.clock.settle()
    expect(mapCalls()).toHaveLength(1)
  } finally {
    navReadGate?.release()
  }
})

for (const [placement, target] of [
  ['docked', PANE_TARGET],
  ['above the prompt', INLINE],
] as const) {
  test(`pressing r in a failed skill view (${placement}) retries deck_skill and deck_skills across service/non-JSON and unknown-skill failures`, async ($, on) => {
    let skillsAnswer: Answer = SKILLS
    let skillAnswer: Answer = { isError: false, text: '<persisted-output>\nOutput too large...' }
    let skillGate: ReturnType<typeof gate> | undefined
    let reachedSkillCall: ReturnType<typeof gate> | undefined
    const seen = engine(on, {
      config: { structuredContent: DIRECTORY, isError: false },
      skills: () => skillsAnswer,
      skillText: async () => {
        reachedSkillCall?.release()
        if (skillGate !== undefined) {
          await skillGate.waiting
        }
        return skillAnswer
      },
    })
    try {
      await start($)
      await seen.clock.settle()

      const ui = await $.ui.mount({ ...target, surface: 'terminal' })
      await ui.press({ key: 'tab:skills' })
      await focus($, 'skill:tdd')
      await ui.press({ key: 'open' })
      await seen.clock.settle()

      const skillCalls = () => seen.calls.filter(call => call.tool === 'deck_skill')
      const skillsCalls = () => seen.calls.filter(call => call.tool === 'deck_skills')
      expect(skillCalls()).toEqual([{ server: SERVER, tool: 'deck_skill', args: { name: 'tdd' } }])
      const failedLines = await texts(ui)
      expect(failedLines).toContain('✕ 读取 /tdd 失败')
      expect(failedLines.join(' ')).toMatch(/Deck 服务出错：.+。按 r 重试。/)

      // Retry while failed: keeps the prior failure visible in flight, re-calls deck_skills and deck_skill, and recovers.
      skillAnswer = skillTextOf(SKILLS, 'tdd')
      skillGate = gate()
      reachedSkillCall = gate()
      const skillsCountBefore = skillsCalls().length
      await ui.press({ key: 'refresh' })
      await reachedSkillCall.waiting

      expect(skillCalls()).toHaveLength(2)
      expect(skillCalls().at(-1)).toEqual({ server: SERVER, tool: 'deck_skill', args: { name: 'tdd' } })
      expect(skillsCalls()).toHaveLength(skillsCountBefore + 1)
      const inFlightLines = await texts(ui)
      expect(inFlightLines).toContain('✕ 读取 /tdd 失败')
      expect(inFlightLines).not.toContain('正在读取 /tdd…')

      skillGate.release()
      skillGate = undefined
      reachedSkillCall = undefined
      await seen.clock.settle()

      const recoveredLines = await texts(ui)
      expect(recoveredLines).not.toContain('✕ 读取 /tdd 失败')
      expect(recoveredLines).toContain('~/.claude/skills/tdd/SKILL.md')
      expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n原文。\n')

      // Recover from unknown-skill as well (including disappearing from deck_skills and being restored on r).
      await ui.press({ key: 'back' })
      await focus($, 'skill:wayfinder')
      skillAnswer = {
        isError: false,
        structuredContent: { ok: false, failure: { kind: 'unknown-skill', message: 'the Skill Source has no skill named wayfinder' } },
      }
      await ui.press({ key: 'open' })
      await seen.clock.settle()

      const missingLines = await texts(ui)
      expect(missingLines).toContain('✕ 读取 /wayfinder 失败')
      expect(missingLines).toContain('Skill Source 里已经没有这个技能。按 r 重新读取。')

      // First r while still missing on disk: deck_skills drops wayfinder and deck_skill still returns unknown-skill.
      skillsAnswer = {
        isError: false,
        structuredContent: {
          ...(SKILLS.structuredContent as { ok: true; source: object; skills: { name: string }[] }),
          skills: (SKILLS.structuredContent as { skills: { name: string }[] }).skills.filter(skill => skill.name !== 'wayfinder'),
        },
      }
      await ui.press({ key: 'refresh' })
      await seen.clock.settle()
      expect(await texts(ui)).toContain('✕ 读取 wayfinder 失败')
      expect(await ui.find({ key: 'prefill' })).toBeUndefined()

      // Second r after restoring the skill on disk: both deck_skills and deck_skill recover.
      const skillsCountBeforeUnknown = skillsCalls().length
      const skillCountBeforeUnknown = skillCalls().length
      skillsAnswer = SKILLS
      skillAnswer = skillTextOf(SKILLS, 'wayfinder')
      await ui.press({ key: 'refresh' })
      await seen.clock.settle()

      expect(skillsCalls()).toHaveLength(skillsCountBeforeUnknown + 1)
      expect(skillCalls()).toHaveLength(skillCountBeforeUnknown + 1)
      expect(skillCalls().at(-1)).toEqual({ server: SERVER, tool: 'deck_skill', args: { name: 'wayfinder' } })
      const wayfinderLines = await texts(ui)
      expect(wayfinderLines).not.toContain('✕ 读取 /wayfinder 失败')
      expect(wayfinderLines).toContain('~/.claude/skills/wayfinder/SKILL.md')
      expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# wayfinder\n\n原文。\n')
      expect(await ui.find({ key: 'prefill' })).toBeDefined()
      await ui.unmount()
    } finally {
      skillGate?.release()
    }
  })
}

test('pressing r in a loaded skill view reloads changed text while keeping prior text visible in flight, and r on the skills list skips deck_skill', async ($, on) => {
  const tddWithText = (text: string): Answer => ({
    isError: false,
    structuredContent: {
      ok: true,
      skill: {
        ...SKILL('tdd', '先写测试，再写实现。'),
        text,
      },
    },
  })
  let skillAnswer: Answer = tddWithText('# tdd\n\n旧原文。\n')
  let reloadGate: ReturnType<typeof gate> | undefined
  let reachedReload: ReturnType<typeof gate> | undefined
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skillText: async () => {
      reachedReload?.release()
      if (reloadGate !== undefined) {
        await reloadGate.waiting
      }
      return skillAnswer
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    await focus($, 'skill:tdd')
    await ui.press({ key: 'open' })
    await seen.clock.settle()

    const skillCalls = () => seen.calls.filter(call => call.tool === 'deck_skill')
    const skillsCalls = () => seen.calls.filter(call => call.tool === 'deck_skills')
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n旧原文。\n')

    // Press r after disk content changes: prior text remains shown while deck_skill is in flight.
    skillAnswer = tddWithText('# tdd\n\n新原文。\n')
    reloadGate = gate()
    reachedReload = gate()
    await ui.press({ key: 'refresh' })
    await reachedReload.waiting

    expect(skillCalls()).toHaveLength(2)
    expect(skillCalls().at(-1)).toEqual({ server: SERVER, tool: 'deck_skill', args: { name: 'tdd' } })
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n旧原文。\n')
    expect(await texts(ui)).not.toContain('正在读取 /tdd…')

    reloadGate.release()
    reloadGate = undefined
    reachedReload = undefined
    await seen.clock.settle()

    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n新原文。\n')

    // Returning to the skills list and pressing r reloads deck_skills without calling deck_skill.
    await ui.press({ key: 'back' })
    const skillCountOnList = skillCalls().length
    const skillsCountOnList = skillsCalls().length
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()

    expect(skillsCalls()).toHaveLength(skillsCountOnList + 1)
    expect(skillCalls()).toHaveLength(skillCountOnList)
    await ui.unmount()
  } finally {
    reloadGate?.release()
  }
})

test('loadSkillText drops an older slow failure after a newer fast success and keeps ordering bucketed per skill name', async ($, on) => {
  const slowFailGate = gate()
  const reachedSlowFail = gate()
  const wayfinderFirstGate = gate()
  const reachedWayfinderFirst = gate()
  const wayfinderSecondGate = gate()
  const reachedWayfinderSecond = gate()
  let tddCalls = 0
  let wayfinderCalls = 0
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skillText: async name => {
      if (name === 'tdd') {
        tddCalls++
        if (tddCalls === 1) {
          reachedSlowFail.release()
          await slowFailGate.waiting
          return { isError: true, text: 'slow stale failure' }
        }
        return {
          isError: false,
          structuredContent: { ok: true, skill: { ...SKILL('tdd', '先写测试，再写实现。'), text: '# tdd\n\n快成功原文。\n' } },
        }
      }
      if (name === 'wayfinder') {
        wayfinderCalls++
        if (wayfinderCalls === 1) {
          reachedWayfinderFirst.release()
          await wayfinderFirstGate.waiting
          return {
            isError: false,
            structuredContent: { ok: true, skill: { ...SKILL('wayfinder', '为不清晰的大工作建立 Map。'), text: '# wayfinder\n\n独立桶原文。\n' } },
          }
        }
        reachedWayfinderSecond.release()
        await wayfinderSecondGate.waiting
        return {
          isError: false,
          structuredContent: { ok: true, skill: { ...SKILL('wayfinder', '为不清晰的大工作建立 Map。'), text: '# wayfinder\n\n第二次原文。\n' } },
        }
      }
      return skillTextOf(SKILLS, name)
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    await focus($, 'skill:tdd')
    await ui.press({ key: 'open' })
    await reachedSlowFail.waiting
    expect(await texts(ui)).toContain('正在读取 /tdd…')

    // Press r while first deck_skill is still in flight: second read resolves quickly and renders.
    await ui.press({ key: 'refresh' })
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n快成功原文。\n')

    // Older slow read now fails: must not overwrite the newer loaded text.
    slowFailGate.release()
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n快成功原文。\n')
    expect(await texts(ui)).not.toContain('✕ 读取 /tdd 失败')

    // Different skills use independent buckets: ask-matt completing does not suppress wayfinder's in-flight read.
    await ui.press({ key: 'back' })
    await focus($, 'skill:wayfinder')
    await ui.press({ key: 'open' })
    await reachedWayfinderFirst.waiting

    await ui.press({ key: 'back' })
    await focus($, 'skill:ask-matt')
    await ui.press({ key: 'open' })
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# ask-matt\n\n原文。\n')

    wayfinderFirstGate.release()
    await seen.clock.settle()

    // Re-opening wayfinder while its second read is paused shows the cached first read instead of loading.
    await ui.press({ key: 'back' })
    await focus($, 'skill:wayfinder')
    await ui.press({ key: 'open' })
    await reachedWayfinderSecond.waiting
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# wayfinder\n\n独立桶原文。\n')
    expect(await texts(ui)).not.toContain('正在读取 /wayfinder…')

    wayfinderSecondGate.release()
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# wayfinder\n\n第二次原文。\n')
    await ui.unmount()
  } finally {
    slowFailGate.release()
    wayfinderFirstGate.release()
    wayfinderSecondGate.release()
  }
})

test('loadSkillText discards an in-flight response when the Session ends', async ($, on) => {
  const endGate = gate()
  const reachedSecondCall = gate()
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skillText: async () => {
      calls++
      if (calls === 1) {
        return {
          isError: false,
          structuredContent: { ok: true, skill: { ...SKILL('tdd', '先写测试，再写实现。'), text: '# tdd\n\n结束前原文。\n' } },
        }
      }
      reachedSecondCall.release()
      await endGate.waiting
      return { isError: true, text: 'late error after session end' }
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    await focus($, 'skill:tdd')
    await ui.press({ key: 'open' })
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n结束前原文。\n')

    await ui.press({ key: 'refresh' })
    await reachedSecondCall.waiting
    await $.session.end({ reason: 'prompt_input_exit', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)

    endGate.release()
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n结束前原文。\n')
    expect(await texts(ui)).not.toContain('✕ 读取 /tdd 失败')
    await ui.unmount()
  } finally {
    endGate.release()
  }
})

test('loadSkillText discards an in-flight response across /clear without leaking old Session skill text', async ($, on) => {
  const state = clearableState(on)
  const oldSessionGate = gate()
  const reachedOldCall = gate()
  const newSessionGate = gate()
  const reachedNewCall = gate()
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skillText: async () => {
      calls++
      if (calls === 1) {
        reachedOldCall.release()
        await oldSessionGate.waiting
        return {
          isError: false,
          structuredContent: { ok: true, skill: { ...SKILL('tdd', '先写测试，再写实现。'), text: '# tdd\n\n旧会话原文。\n' } },
        }
      }
      reachedNewCall.release()
      await newSessionGate.waiting
      return {
        isError: false,
        structuredContent: { ok: true, skill: { ...SKILL('tdd', '先写测试，再写实现。'), text: '# tdd\n\n新会话原文。\n' } },
      }
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    await ui.unmount()

    const skillsUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await skillsUi.press({ key: 'skill:tdd' })
    await reachedOldCall.waiting
    await skillsUi.unmount()

    await $.session.end({ reason: 'clear', sessionId: 'a1b2c3d4-session', resume: { id: 'a1b2c3d4-session' } } as never)
    state.clear()
    seen.sessionId = '2c9f224f-cleared'
    await seen.clock.settle()

    // Old Session's in-flight response resolves after /clear: must be discarded.
    oldSessionGate.release()
    await seen.clock.settle()

    const clearedUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await clearedUi.press({ key: 'tab:skills' })
    await clearedUi.unmount()

    const clearedSkillsUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await clearedSkillsUi.press({ key: 'skill:tdd' })
    await reachedNewCall.waiting
    await clearedSkillsUi.unmount()

    const loadingUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    expect(await texts(loadingUi)).toContain('正在读取 /tdd…')
    expect(await loadingUi.find({ type: 'Markdown' })).toBeUndefined()
    await loadingUi.unmount()

    newSessionGate.release()
    await seen.clock.settle()
    const loadedUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    expect((await loadedUi.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n新会话原文。\n')
    await loadedUi.unmount()
  } finally {
    oldSessionGate.release()
    newSessionGate.release()
  }
})

test('loadSkillText discards an in-flight response when $.session.id() switches mid-flight without session.end', async ($, on) => {
  const switchGate = gate()
  const reachedSecondCall = gate()
  let calls = 0
  const seen = engine(on, {
    config: { structuredContent: DIRECTORY, isError: false },
    skillText: async () => {
      calls++
      if (calls === 1) {
        return {
          isError: false,
          structuredContent: { ok: true, skill: { ...SKILL('tdd', '先写测试，再写实现。'), text: '# tdd\n\n原会话原文。\n' } },
        }
      }
      reachedSecondCall.release()
      await switchGate.waiting
      return { isError: true, text: 'cross-session error' }
    },
  })
  try {
    await start($)
    await seen.clock.settle()

    const ui = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await ui.press({ key: 'tab:skills' })
    await focus($, 'skill:tdd')
    await ui.press({ key: 'open' })
    await seen.clock.settle()
    expect((await ui.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n原会话原文。\n')

    await ui.press({ key: 'refresh' })
    await reachedSecondCall.waiting
    await ui.unmount()

    // Switch session id directly without session.end or readSession, then let the in-flight response land.
    seen.sessionId = '2c9f224f-switched'
    switchGate.release()
    await seen.clock.settle()

    const afterUi = await $.ui.mount({ ...PANE_TARGET, surface: 'terminal' })
    await seen.clock.settle()
    expect((await afterUi.find({ type: 'Markdown' }))?.props.text).toBe('# tdd\n\n原会话原文。\n')
    expect(await texts(afterUi)).not.toContain('✕ 读取 /tdd 失败')
    await afterUi.unmount()
  } finally {
    switchGate.release()
  }
})
