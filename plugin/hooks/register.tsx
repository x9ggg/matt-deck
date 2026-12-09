// The Claude Code host adapter: the Pane and its command. Everything about
// the project comes from the Deck service. The one thing judged here is which
// Tasks closed between two of this Pane's own reads, because only the Pane
// knows what it has already seen.
import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type {
  Ask,
  ConfigView,
  ContainerMapView,
  DeckAskAnswer,
  DeckExecuteAnswer,
  DeckMapAnswer,
  DeckOccupyAnswer,
  DeckRecommendationAnswer,
  DeckReleaseAnswer,
  DeckSkillAnswer,
  DeckSkillsAnswer,
  DeckTaskAnswer,
  DeckTasksAnswer,
  DetailView,
  Filter,
  Nav,
  SkillsView,
  SkillTextView,
  Tab,
  TaskFailure,
  TaskKey,
  TaskList,
  TasksView,
  View,
} from '../types'
import {
  errorMessage,
  isAskAnswer,
  isConfigAnswer,
  isExecuteAnswer,
  isMapAnswer,
  isOccupyAnswer,
  isRecommendationAnswer,
  isReleaseAnswer,
  isSkillAnswer,
  isSkillsAnswer,
  isTaskAnswer,
  isTasksAnswer,
  parseMcpJson,
} from './mcp.ts'
import type { DeckCallOutcome, McpToolReply, Validator, WatchedDeckCallOutcome } from './mcp.ts'
import {
  compareTaskKeys,
  containerNeedsMap,
  displayTaskKey,
  drawPane,
  formatTaskFailure,
  normalizeTaskKey,
  numericTaskKey,
  parentKeyOf,
  selectedContainer,
  sessionName,
  taskArg,
  taskDisplayOf,
  taskKeyOf,
} from './pane.tsx'

const PANE = 'matt-deck'
const TITLE = 'Matt Deck'
// Above the prompt the pane is four rows, and as tall as it may be while it
// shows a detail or the map tab.
const LIST_OPEN = { id: PANE, title: TITLE, columns: 42, rows: 4 }
const DETAIL_OPEN = { id: PANE, title: TITLE, columns: 42 }
const COMMAND = 'deck'

// How often the Pane reads the Tasks by itself. The Deck service caches a
// read for less than this, so each timed read reaches the Task Source.
const POLL_MS = 60_000

// How often the Session tells the Deck service it runs. The Deck service
// holds a Session's Occupancies Orphaned after three minutes without one.
const HEARTBEAT_MS = 60_000

// The Deck service's tools as the agent calls them: after any of them the
// Pane reads the Tasks again.
const DECK_TOOL = /^mcp__plugin_matt-deck_deck__deck_/

// The Deck service's tool the agent reports a Task executed with: the agent
// does not know the id of its Session, which the Mod gives it.
const REPORT_TOOL = 'mcp__plugin_matt-deck_deck__deck_report'

const FILTERS: Filter[] = ['all', 'ready', 'inProgress', 'blocked', 'done']

// The skill an Execute Prompt runs, called as the Skill Source calls it.
const IMPLEMENT = 'implement'

const view = atom(
  { plugin: 'matt-deck', key: 'view' } as const,
  {
    sessionId: '',
    config: { status: 'loading' },
    tasks: { status: 'loading' },
    details: {},
    maps: {},
    skills: { status: 'loading' },
    skillTexts: {},
    checkedAt: 0,
    isUnanswered: false,
  } as View,
  { shape: 'view-8' },
)

const nav = atom({ plugin: 'matt-deck', key: 'nav' } as const, { tab: 'tasks', filter: 'all', page: 0 } as Nav, {
  shape: 'nav-3',
})

const ask = atom({ plugin: 'matt-deck', key: 'ask' } as const, { isBusy: false, status: 'none' } as Ask, {
  shape: 'ask-1',
})

// How long after the end of a turn a held request is sent. The engine refuses
// a command run from the hook of a turn's end, so the request goes after it
// (sent 0.1 s on, it ran 0.2 s after the turn in the prototype).
const HELD_SEND_MS = 100

// How long a read may go unanswered before the Pane says what it may be
// waiting on.
const UNANSWERED_MS = 10_000

type OverdueCall = { isCurrent: () => boolean; stillCurrent: () => Promise<boolean> }
const overdueWatched = new Set<OverdueCall>()

const hasOtherOverdue = async (self?: OverdueCall) => {
  for (const entry of [...overdueWatched]) {
    if (entry === self) {
      continue
    }
    if ((await entry.stillCurrent()) && overdueWatched.has(entry)) {
      return true
    }
    if (!entry.isCurrent()) {
      overdueWatched.delete(entry)
    }
  }

  return false
}

// Calls a tool of the Deck service to read the project config or the Tasks.
// The host puts a call no permission rule allows through the Session's
// permission hooks first, and a hook waiting for the person keeps the call
// waiting with it: the Pane is told of a call not answered after
// UNANSWERED_MS, until it answers, so long as the call is still current.
const callWatched = async (
  $: EngineInterface,
  server: string,
  tool: string,
  args: Record<string, unknown>,
  isCurrent: () => boolean,
  expectedSession: Promise<string> | string,
) => {
  let isDone = false
  const stillCurrent = async () => isCurrent() && (await $.session.id()) === (await expectedSession)
  const entry: OverdueCall = { isCurrent, stillCurrent }
  let marking: Promise<void> | undefined
  const overdue = $.clock.after(UNANSWERED_MS, () => {
    marking = (async () => {
      if (isDone || !(await stillCurrent()) || isDone) {
        return
      }
      overdueWatched.add(entry)
      await update($, view, current =>
        isDone || !isCurrent() || current.isUnanswered ? current : { ...current, isUnanswered: true },
      )
    })().catch(() => undefined)
  })
  let isAnswered = false
  try {
    const result = await $.mcp.call(server, tool, args)
    isAnswered = true

    return result
  } finally {
    isDone = true
    overdue.cancel()
    await marking
    overdueWatched.delete(entry)
    if ((await stillCurrent()) && (isAnswered || !(await hasOtherOverdue(entry)))) {
      await update($, view, current =>
        isCurrent() && current.isUnanswered ? { ...current, isUnanswered: false } : current,
      )
    }
  }
}

const executeDeckCall = async <T,>(
  $: EngineInterface,
  tool: string,
  validate: Validator<T>,
  invoke: (server: string) => Promise<McpToolReply>,
  isCurrent?: () => boolean,
): Promise<WatchedDeckCallOutcome<T>> => {
  const isStale = () => isCurrent !== undefined && !isCurrent()
  let deck: Awaited<ReturnType<EngineInterface['mcp']['connect']>>
  try {
    deck = await $.mcp.connect('deck')
  } catch (error) {
    return isStale()
      ? { status: 'stale' }
      : {
          status: 'service-error',
          message: errorMessage(error, `Failed to connect to Deck service for ${tool}`),
          isRejected: true,
        }
  }
  if (isStale()) {
    return { status: 'stale' }
  }
  if (!deck.isConnected) {
    return { status: 'unreachable', message: deck.message }
  }
  let reply: McpToolReply
  try {
    reply = await invoke(deck.server)
  } catch (error) {
    return isStale()
      ? { status: 'stale' }
      : { status: 'service-error', message: errorMessage(error, `${tool} call failed`), isRejected: true }
  }
  if (isStale()) {
    return { status: 'stale' }
  }
  const parsed = parseMcpJson(tool, reply, validate)
  if (!parsed.ok) {
    return { status: 'service-error', message: parsed.message, isRejected: false }
  }

  return { status: 'ok', value: parsed.value }
}

const callDeckTool = <T,>(
  $: EngineInterface,
  tool: string,
  args: Record<string, unknown>,
  validate: Validator<T>,
): Promise<DeckCallOutcome<T>> =>
  executeDeckCall($, tool, validate, server => $.mcp.call(server, tool, args)) as Promise<DeckCallOutcome<T>>

const callWatchedDeckTool = <T,>(
  $: EngineInterface,
  tool: string,
  validate: Validator<T>,
  options: {
    call: (server: string) => Promise<McpToolReply>
    isCurrent: () => boolean
  },
): Promise<WatchedDeckCallOutcome<T>> => executeDeckCall($, tool, validate, options.call, options.isCurrent)

const callDeckAnswer = async <T, K extends 'service' | 'failed'>(
  $: EngineInterface,
  tool: string,
  args: Record<string, unknown>,
  validate: Validator<T>,
  serviceFailureKind: K,
): Promise<T | { ok: false; failure: { kind: 'unreachable' | K; message: string } }> => {
  const outcome = await callDeckTool($, tool, args, validate)
  if (outcome.status === 'ok') {
    return outcome.value
  }

  return {
    ok: false,
    failure: {
      kind: outcome.status === 'unreachable' ? 'unreachable' : serviceFailureKind,
      message: outcome.message,
    },
  }
}

// Only this Pane's current lifetime remembers its reads and announcements.
// Kept out of reactive/persisted state so a restored Session never replays
// closures. Replacing the object also retires reads still in flight.
const freshUnlocks = () => ({
  previous: undefined as TaskList | undefined,
  announced: new Set<TaskKey>(),
  started: 0,
  applied: 0,
})
let unlocks = freshUnlocks()
let isPaneOpen = false

// The order of task reads within the current Session lifetime: a slower read
// started earlier never overwrites the Tasks or checkedAt of a newer read,
// and replacing the object on session end or /clear retires reads from the
// previous Session.
const freshTaskReads = () => ({ started: 0, applied: 0, inFlight: new Set<number>() })
let taskReads = freshTaskReads()

const hasNewerTaskReadInFlight = (reads: ReturnType<typeof freshTaskReads>, order: number) => {
  for (const active of reads.inFlight) {
    if (active > order) {
      return true
    }
  }

  return false
}

// Ordering and in-flight deduplication for on-demand single-container Map View
// reads within the current Session lifetime; `listGen` advances whenever a
// newer `deck_tasks` list lands so stale in-flight map reads are ignored.
const freshMapReads = () => ({
  listGen: 0,
  started: 0,
  applied: new Map<TaskKey, number>(),
  inFlight: new Map<TaskKey, number>(),
})
let mapReads = freshMapReads()

// Ordering for on-demand single-skill text reads within the current Session
// lifetime, bucketed by skill name: a slower read started earlier never
// overwrites a newer read's result, and replacing the object on session end
// or /clear retires reads from the previous Session.
const freshSkillTextReads = () => ({
  started: new Map<string, number>(),
  applied: new Map<string, number>(),
})
let skillTextReads = freshSkillTextReads()

const resetSessionReads = () => {
  taskReads = freshTaskReads()
  mapReads = freshMapReads()
  skillTextReads = freshSkillTextReads()
}

const allTasks = (list: TaskList) => [...list.containers, ...Object.values(list.groups).flat()]

const announceClosed = async ($: EngineInterface, list: TaskList, watching: typeof unlocks, order: number) => {
  // An unasked open on a narrow terminal stays undrawn until it widens,
  // without another ui.open event. Start observing only when it is placed.
  const isPlaced = (await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)
  if (watching !== unlocks || !isPaneOpen || order <= watching.applied) {
    return
  }
  watching.applied = order
  // Undrawn before any baseline: keep waiting for the first placed read.
  if (!isPlaced && watching.previous === undefined) {
    return
  }
  const before = watching.previous
  watching.previous = list
  // A closure read while the Pane is undrawn is recorded, never announced later.
  if (before === undefined || !isPlaced) {
    return
  }
  const wasOpen = new Set(allTasks(before).filter(task => task.isOpen).map(taskKeyOf))
  const closed = allTasks(list)
    .filter(task => !task.isOpen && wasOpen.has(taskKeyOf(task)) && !watching.announced.has(taskKeyOf(task)))
    .sort((a, b) => compareTaskKeys(taskKeyOf(a), taskKeyOf(b)))
  if (closed.length === 0) {
    return
  }
  for (const task of closed) {
    watching.announced.add(taskKeyOf(task))
  }
  // A newer toast can replace this Mod's previous one: one read, one toast.
  if (closed.length > 1) {
    $.ui.toast(`◆ 成就已解锁  ${closed.map(taskDisplayOf).join(' ')}`)
    return
  }
  const task = closed[0]!
  const parentKey = parentKeyOf(task)
  const parent = parentKey === null ? undefined : list.containers.find(container => taskKeyOf(container) === parentKey)
  const progress = parent === undefined ? '' : `  ·  ${parent.progress.closed} / ${parent.progress.total}`
  $.ui.toast(`◆ 成就已解锁  ${taskDisplayOf(task)} ${task.title}${progress}`)
}

const loadConfig = async (
  $: EngineInterface,
  isCurrent: () => boolean,
  expectedSession: string,
): Promise<ConfigView | undefined> => {
  // The host relays the tool's result as text, not as structuredContent.
  const outcome = await callWatchedDeckTool($, 'deck_config', isConfigAnswer, {
    call: server => callWatched($, server, 'deck_config', {}, isCurrent, expectedSession),
    isCurrent,
  })
  if (outcome.status === 'stale') {
    return undefined
  }
  if (outcome.status === 'unreachable') {
    return { status: 'unreachable', message: outcome.message }
  }
  if (outcome.status === 'service-error') {
    return { status: 'error', message: outcome.message }
  }
  const result = outcome.value

  return result.configured
    ? { status: 'configured', workspace: result.workspace, config: result.config }
    : { status: 'unconfigured', workspace: result.workspace }
}

// Reads one Spec's or Map's full Map View on demand when its direct Child
// Tasks are not all present in the bounded `deck_tasks` list. Keeps any
// previously loaded map in sight while refreshing or on failure.
const loadMap = async ($: EngineInterface, task: TaskKey, refresh = false) => {
  const reads = mapReads
  const listGen = reads.listGen
  const readOrder = ++reads.started
  const isCurrent = () => reads === mapReads && reads.listGen === listGen
  reads.inFlight.set(task, readOrder)
  try {
    const startedSession = await $.session.id()
    if (!isCurrent()) {
      return
    }
    await update($, view, current => {
      if (!isCurrent()) {
        return current
      }
      const before = current.maps?.[task]?.map

      return {
        ...current,
        maps: {
          ...(current.maps ?? {}),
          [task]: { status: 'loading', ...(before === undefined ? {} : { map: before }) },
        },
      }
    })
    if (!isCurrent()) {
      return
    }
    const answer: DeckMapAnswer = await callDeckAnswer(
      $,
      'deck_map',
      { session: startedSession, task: taskArg(task), ...(refresh ? { refresh: true } : {}) },
      isMapAnswer,
      'service',
    )
    const sessionId = await $.session.id()
    if (!isCurrent() || readOrder <= (reads.applied.get(task) ?? 0) || sessionId !== startedSession) {
      return
    }
    reads.applied.set(task, readOrder)

    await update($, view, current => {
      if (!isCurrent() || readOrder < (reads.applied.get(task) ?? 0)) {
        return current
      }
      const before = current.maps?.[task]?.map
      const next: ContainerMapView = answer.ok
        ? { status: 'loaded', map: answer.map }
        : { status: 'failed', failure: answer.failure, ...(before === undefined ? {} : { map: before }) }

      return { ...current, maps: { ...(current.maps ?? {}), [task]: next } }
    })
  } finally {
    if (reads.inFlight.get(task) === readOrder) {
      reads.inFlight.delete(task)
    }
  }
}

// The Task Key of the Spec or Map currently shown in the Map View if it needs
// an on-demand `deck_map` fetch (at least one direct Child Task missing from
// `list`); undefined when not viewing a truncated Spec/Map.
const activeTruncatedMapKey = (list: TaskList, currentNav: Nav): TaskKey | undefined => {
  if (currentNav.tab !== 'map' || currentNav.switching === true || currentNav.detail !== undefined) {
    return undefined
  }
  const container = selectedContainer(list, currentNav.map)
  if (container === undefined || !containerNeedsMap(list, container)) {
    return undefined
  }

  return taskKeyOf(container)
}

// Fetches the selected Spec's or Map's Map View on demand only when at least
// one of its direct Child Tasks is missing from `list` and the cached map is
// absent, stale, orphaned in `loading`, or explicitly retried.
const ensureMap = async (
  $: EngineInterface,
  { retryFailed = false, refresh = false }: { retryFailed?: boolean; refresh?: boolean } = {},
) => {
  const currentView = await read($, view)
  if (currentView.config.status !== 'configured') {
    return
  }
  const list = currentView.tasks.status === 'loading' ? undefined : currentView.tasks.list
  if (list === undefined) {
    return
  }
  const currentNav = await read($, nav)
  const key = activeTruncatedMapKey(list, currentNav)
  if (key === undefined || mapReads.inFlight.has(key)) {
    return
  }
  const existing = currentView.maps?.[key]
  const shouldLoad =
    existing === undefined ||
    existing.stale === true ||
    existing.status === 'loading' ||
    (retryFailed && existing.status === 'failed')
  if (!shouldLoad) {
    return
  }
  await loadMap($, key, refresh)
}

type TaskLoadOutcome = 'loaded' | 'failed' | 'superseded'

// Reads the Tasks from the Deck service; `refresh` reads past its cache. A
// failed read keeps the Tasks read before it.
const loadTasks = async ($: EngineInterface, refresh: boolean): Promise<TaskLoadOutcome> => {
  const watching = unlocks
  const order = ++watching.started
  const reads = taskReads
  const readOrder = ++reads.started
  reads.inFlight.add(readOrder)
  const startedSession = $.session.id()
  const isCurrent = () => reads === taskReads && readOrder > reads.applied
  let answer: DeckTasksAnswer
  let checkedAt: number
  let sessionId: string
  try {
    const outcome = await callWatchedDeckTool($, 'deck_tasks', isTasksAnswer, {
      call: server =>
        callWatched($, server, 'deck_tasks', refresh ? { refresh: true } : {}, isCurrent, startedSession),
      isCurrent,
    })
    if (outcome.status === 'stale') {
      return 'superseded'
    }
    const isRejected = outcome.status === 'service-error' && outcome.isRejected
    answer =
      outcome.status === 'ok'
        ? outcome.value
        : outcome.status === 'unreachable'
          ? { ok: false, failure: { kind: 'unreachable', message: outcome.message } }
          : { ok: false, failure: { kind: 'service', message: outcome.message } }
    checkedAt = await $.clock.now()
    sessionId = await $.session.id()
    const expectedSession = await startedSession
    if (reads !== taskReads || readOrder <= reads.applied || sessionId !== expectedSession) {
      return 'superseded'
    }
    if (isRejected && (hasNewerTaskReadInFlight(reads, readOrder) || (await hasOtherOverdue()))) {
      return 'superseded'
    }
    if (reads !== taskReads || readOrder <= reads.applied || (isRejected && hasNewerTaskReadInFlight(reads, readOrder))) {
      return 'superseded'
    }
    reads.applied = readOrder
    if (answer.ok) {
      mapReads.listGen++
      mapReads.inFlight.clear()
    }
  } finally {
    reads.inFlight.delete(readOrder)
  }

  await update($, view, current => {
    if (reads !== taskReads || readOrder < reads.applied) {
      return current
    }
    const before = current.tasks.status === 'loading' ? undefined : current.tasks.list
    const tasks: TasksView = answer.ok
      ? { status: 'loaded', list: answer }
      : { status: 'failed', failure: answer.failure, ...(before === undefined ? {} : { list: before }) }
    let maps = current.maps ?? {}
    if (answer.ok) {
      const retained: Record<TaskKey, ContainerMapView> = {}
      for (const [key, entry] of Object.entries(maps)) {
        const container = answer.containers.find(each => taskKeyOf(each) === key)
        if (container !== undefined && containerNeedsMap(answer, container) && entry.map !== undefined) {
          retained[key] = { ...entry, stale: true }
        }
      }
      maps = retained
    }

    return { ...current, tasks, maps, checkedAt, isUnanswered: false }
  })
  if (reads !== taskReads || readOrder < reads.applied) {
    return 'superseded'
  }
  if (answer.ok && sessionId !== endedSession) {
    const currentNav = await read($, nav)
    if (reads !== taskReads || readOrder < reads.applied) {
      return 'superseded'
    }
    if (sessionId !== endedSession) {
      const mapKey = activeTruncatedMapKey(answer, currentNav)
      if (mapKey !== undefined && !mapReads.inFlight.has(mapKey)) {
        void loadMap($, mapKey, false)
      }
      await announceClosed($, answer, watching, order)
    }
  }

  return answer.ok ? 'loaded' : 'failed'
}

// Reads one Task's detail from the Deck service. A detail read before stays
// in sight until the new read answers.
const loadTask = async ($: EngineInterface, task: TaskKey) => {
  await update($, view, current =>
    current.details[task] === undefined
      ? { ...current, details: { ...current.details, [task]: { status: 'loading' } as DetailView } }
      : current,
  )
  const num = numericTaskKey(task)
  const answer: DeckTaskAnswer = await callDeckAnswer(
    $,
    'deck_task',
    num !== null ? { number: num } : { task },
    isTaskAnswer,
    'service',
  )

  const detail: DetailView = answer.ok
    ? { status: 'loaded', task: answer.task, reports: answer.reports }
    : { status: 'failed', failure: answer.failure }
  await update($, view, current => ({ ...current, details: { ...current.details, [task]: detail } }))
}

// Reads the skills of the Skill Source from the Deck service.
const loadSkills = async ($: EngineInterface) => {
  const answer: DeckSkillsAnswer = await callDeckAnswer($, 'deck_skills', {}, isSkillsAnswer, 'failed')
  const skills: SkillsView = answer.ok
    ? { status: 'loaded', skills: answer.skills }
    : { status: 'failed', failure: answer.failure }
  await update($, view, current => ({ ...current, skills }))
}

// Reads one skill's text from the Deck service. A text read before stays in
// sight until the new read answers.
const loadSkillText = async ($: EngineInterface, name: string) => {
  const reads = skillTextReads
  const readOrder = (reads.started.get(name) ?? 0) + 1
  reads.started.set(name, readOrder)
  const isCurrent = () => reads === skillTextReads
  const isStale = () => !isCurrent() || readOrder <= (reads.applied.get(name) ?? 0)

  const startedSession = await $.session.id()
  if (isStale() || startedSession === endedSession) {
    return
  }
  await update($, view, current =>
    isStale() || current.skillTexts[name] !== undefined
      ? current
      : { ...current, skillTexts: { ...current.skillTexts, [name]: { status: 'loading' } as SkillTextView } },
  )
  if (isStale()) {
    return
  }
  const answer: DeckSkillAnswer = await callDeckAnswer($, 'deck_skill', { name }, isSkillAnswer, 'failed')
  const sessionId = await $.session.id()
  if (isStale() || sessionId !== startedSession || sessionId === endedSession) {
    return
  }
  reads.applied.set(name, readOrder)

  const text: SkillTextView = answer.ok
    ? { status: 'loaded', skill: answer.skill }
    : { status: 'failed', failure: answer.failure }
  await update($, view, current =>
    !isCurrent() || readOrder < (reads.applied.get(name) ?? 0)
      ? current
      : { ...current, skillTexts: { ...current.skillTexts, [name]: text } },
  )
}

// Puts `text` in the prompt box for the person to send. A draft there is
// never overwritten: the person is told instead. Where the host cannot fill
// the box, the text goes on the clipboard.
const prefill = async ($: EngineInterface, text: string, surface: RenderSurface, key = 'e') => {
  if ((await $.prompt.read()).text.trim() !== '') {
    $.ui.toast(`输入框里已有草稿，没有覆盖。清空后再按 ${key}：${text}`)
    return
  }
  if ((await $.prompt.fill({ text: `${text} ` })).isFilled) {
    return
  }
  const copied = await $.ui.copy({ text, surface })
  $.ui.toast(copied.isCopied ? `不能预填输入框，已复制到剪贴板：${text}` : `不能预填输入框，也没能复制：${text}`)
}

// The call of the Skill Source's /implement, as last read, if it holds one.
const implementCall = async ($: EngineInterface) => {
  const { skills } = await read($, view)

  return skills.status === 'loaded' ? skills.skills.find(skill => skill.name === IMPLEMENT)?.call : undefined
}

// Formats local Markdown directory errors in Chinese for toast notices while
// keeping other failure messages verbatim.
const localFailureMessage = (failure: { kind: string; message: string }, config: ConfigView) => {
  if (failure.kind === 'broken-symlink' || failure.kind === 'unreadable' || failure.kind === 'not-directory') {
    return formatTaskFailure(
      failure as TaskFailure,
      config.status === 'configured' ? config.config.taskSource : undefined,
    )
  }

  return failure.message
}

// Whether the first token of a local Markdown `/implement` call looks like a
// path or Task Key attempt (so `no-reference` should warn the person instead
// of staying silent as it does for ordinary prose).
const looksLikeLocalRefAttempt = (reference: string) => {
  const first = reference.trimStart()
  if (first === '') {
    return false
  }
  const quote = first[0] === '"' || first[0] === "'" ? first[0] : undefined
  const token =
    quote !== undefined
      ? first.slice(1, first.indexOf(quote, 1) === -1 ? first.length : first.indexOf(quote, 1))
      : first.slice(0, first.search(/\s|$/))

  return token !== '' && /[\\/]|^\.|^~|^#|\.md$/i.test(token)
}

// Puts the Execute Prompt of the Task `task` in the prompt box, as the Deck
// service writes it: the Skill Source's /implement on the Task, and the ask
// to report the result and its Acceptance Evidence through deck_report.
const executeTask = async ($: EngineInterface, task: TaskKey, surface: RenderSurface) => {
  const display = displayTaskKey(task)
  const answer: DeckExecuteAnswer = await callDeckAnswer($, 'deck_execute', { task: taskArg(task) }, isExecuteAnswer, 'service')
  if (!answer.ok) {
    const { config } = await read($, view)
    $.ui.toast(
      answer.failure.kind === 'unknown-skill'
        ? `Skill Source 里没有 ${IMPLEMENT} 技能，不能预填执行 ${display}。`
        : `不能预填执行 ${display}：${localFailureMessage(answer.failure, config)}`,
    )
    return
  }
  await prefill($, answer.prompt, surface)
}

// Puts the closeout check of the Spec `task` in the prompt box, as the
// Deck service gives it with the list: a check for the person to decide on,
// never a request to close the Spec.
const closeoutSpec = async ($: EngineInterface, task: TaskKey, surface: RenderSurface) => {
  const { tasks } = await read($, view)
  const spec = tasks.status === 'loading' ? undefined : tasks.list?.containers.find(each => taskKeyOf(each) === task)
  if (spec?.closeoutPrompt == null) {
    $.ui.toast(`${displayTaskKey(task)} 当前不处于待收尾核对状态。`)
    return
  }
  await prefill($, spec.closeoutPrompt, surface, 'k')
}

// Takes the Task `task` over from the Session `from`, as the person
// confirmed, and puts its Execute Prompt in the prompt box. Where the prompt
// could not follow, no /implement to call or a draft in the box, the
// Occupancy stays where it is; so does one a third Session holds by now.
const takeOverTask = async ($: EngineInterface, task: TaskKey, from: string, surface: RenderSurface) => {
  const display = displayTaskKey(task)
  if ((await implementCall($)) === undefined) {
    $.ui.toast(`Skill Source 里没有 ${IMPLEMENT} 技能，没有接管 ${display}。`)
    return
  }
  if ((await $.prompt.read()).text.trim() !== '') {
    $.ui.toast(`输入框里已有草稿，没有接管 ${display}。清空后再接管。`)
    return
  }
  const { sessionId, config } = await read($, view)
  const answer: DeckOccupyAnswer = await callDeckAnswer(
    $,
    'deck_occupy',
    { session: sessionId, task: taskArg(task), takeOver: from },
    isOccupyAnswer,
    'service',
  )
  if (!answer.ok) {
    $.ui.toast(`${display} 没有接管：${localFailureMessage(answer.failure, config)}`)
  } else if (!answer.occupied) {
    $.ui.toast(`${display} 已改由 ${sessionName(answer.occupantHost, answer.occupantShort, true)} 执行，没有接管。`)
  } else {
    await executeTask($, task, surface)
  }
  await loadTasks($, false)
}

// Releases the Occupancy `session` holds of the Task `task`, this
// Session's or an Orphaned one's, so that another Session can take it. One
// that passed to another Session since stays.
const releaseTask = async ($: EngineInterface, task: TaskKey, session: string) => {
  const display = displayTaskKey(task)
  const { config } = await read($, view)
  const answer: DeckReleaseAnswer = await callDeckAnswer($, 'deck_release', { task: taskArg(task), session }, isReleaseAnswer, 'service')
  if (!answer.ok) {
    $.ui.toast(`${display} 的 Occupancy 没有释放：${localFailureMessage(answer.failure, config)}`)
  } else if (!answer.released) {
    $.ui.toast(`${display} 的 Occupancy 已转给别的 Session，没有释放。`)
  }
  await loadTasks($, false)
}

// Records this Session's Occupancy of the Task the arguments of a sent
// /implement, `reference`, refer to, and shows it: the Deck service reads
// the reference, and occupies nothing where it refers to no Task, or to one
// in a repository that is not the Task Source's. On local Markdown, bare
// numbers, stale paths and malformed path/key attempts warn clearly without
// occupying. A Task another Session holds stays with it, an Orphaned one too:
// the person is told.
const occupyTask = async ($: EngineInterface, reference: string) => {
  const { sessionId, config } = await read($, view)
  const isLocal = config.status === 'configured' && config.config.taskSource.type === 'local-markdown'
  const answer: DeckOccupyAnswer = await callDeckAnswer($, 'deck_occupy', { session: sessionId, reference }, isOccupyAnswer, 'service')
  const taskKey = normalizeTaskKey(answer.task)
  const display = taskKey === undefined ? undefined : displayTaskKey(taskKey)
  const prefix = display === undefined ? '' : `${display} `
  if (!answer.ok && answer.failure.kind === 'no-reference') {
    if (/^Bare task number\b/i.test(answer.failure.message)) {
      $.ui.toast('本地 Markdown 任务不支持裸编号，请使用 Workspace 相对路径或完整 Task Key（如 auth/01），没有登记 Occupancy。')
    } else if (isLocal && looksLikeLocalRefAttempt(reference)) {
      $.ui.toast('无法识别本地任务引用，请使用 Workspace 相对路径或完整 Task Key（如 auth/01），没有登记 Occupancy。')
    }
    // Otherwise a /implement on no Task: nothing to say.
  } else if (!answer.ok) {
    const stalePath =
      answer.failure.kind === 'not-open'
        ? /^Path ("[^"]+") does not match any indexed Task\b/i.exec(answer.failure.message)
        : null
    if (stalePath !== null) {
      $.ui.toast(`路径 ${stalePath[1]} 未匹配到当前索引的 Task（可能已过期或改名），按 r 刷新任务列表后重试，没有登记 Occupancy。`)
    } else {
      $.ui.toast(`${prefix}没有登记 Occupancy：${localFailureMessage(answer.failure, config)}`)
    }
  } else if (!answer.occupied) {
    const target = display ?? '该 Task'
    $.ui.toast(
      answer.isOrphaned
        ? `${target} 的 Session 已结束，本 Session 没有登记 Occupancy。在 Pane 里按 t 接管或 x 释放。`
        : `${target} 正由 ${sessionName(answer.occupantHost, answer.occupantShort, true)} 执行，本 Session 没有登记 Occupancy。`,
    )
  }
  await loadTasks($, false)
}

// Sends the Recommendation Request the Pane marked as sent: the Deck service
// makes it now, with the Task Snapshot as it is now, and the Session runs it.
// A turn begun while it was being made holds it again, to be made anew.
const sendRequest = async ($: EngineInterface) => {
  const { config } = await read($, view)
  const answer: DeckAskAnswer = await callDeckAnswer($, 'deck_ask', {}, isAskAnswer, 'service')
  const notSent = async (message: string) => {
    await update($, ask, current => ({ ...current, status: 'none' as const }))
    $.ui.toast(`“我现在该做什么”没有发出：${message}`)
  }
  if (!answer.ok) {
    await notSent(localFailureMessage(answer.failure, config))
    return
  }
  const { requestId, command, args } = answer
  const now = await update($, ask, current =>
    current.isBusy ? { ...current, status: 'held' as const, wasHeld: true } : { ...current, requestId },
  )
  if (now.status === 'held') {
    return
  }
  try {
    await $.command.run({ command, args })
  } catch (error) {
    await notSent(String(error))
  }
}

// The press of n: a request, unless one is held, sent or running. While the
// Session is busy the Pane holds it, rather than the host queueing it.
const askNow = async ($: EngineInterface) => {
  let isNew = false
  const after = await update($, ask, current => {
    // `update` runs this again when another write got in first: a second
    // press then finds the first one's request, and is not a new one.
    isNew = current.status !== 'held' && current.status !== 'sent' && current.status !== 'running'
    if (!isNew) {
      return current
    }

    return {
      isBusy: current.isBusy,
      status: current.isBusy ? ('held' as const) : ('sent' as const),
      wasHeld: current.isBusy,
    }
  })
  if (isNew && after.status === 'sent') {
    await sendRequest($)
  }
}

// The end of the request's turn: the Recommendation the agent reported for
// it, or else the turn's answer.
const answerRequest = async ($: EngineInterface, requestId: string, text: string) => {
  const outcome = await callDeckTool($, 'deck_recommendation', { requestId }, isRecommendationAnswer)
  const answer: DeckRecommendationAnswer = outcome.status === 'ok' ? outcome.value : { found: false }
  await update($, ask, current =>
    current.requestId === requestId
      ? {
          ...current,
          status: 'answered' as const,
          answer: answer.found ? { recommendation: answer.recommendation } : { text },
        }
      : current,
  )
}

const isConfigured = async ($: EngineInterface) => (await read($, view)).config.status === 'configured'

// The Session's heartbeat, from the start of a Session in a Configured
// Project; kept here, not in the Session's state, which a /clear starts
// over. Each beat names the Session's id as it is then, but never
// `endedSession`, the id the Session last ended under: a beat would hold its
// Occupancies again. A beat asks that last, once the Deck service is
// connected: one that waited for it while the Session ended is not sent
// after the end.
let heartbeat: { cancel: () => void } | undefined
let endedSession: string | undefined
const startHeartbeat = ($: EngineInterface) => {
  heartbeat?.cancel()
  const beat = () =>
    void (async () => {
      const session = await $.session.id()
      const deck = await $.mcp.connect('deck')
      if (deck.isConnected && session !== endedSession) {
        await $.mcp.call(deck.server, 'deck_heartbeat', { session })
      }
    })()
  $.clock.after(0, beat)
  heartbeat = $.clock.every(HEARTBEAT_MS, beat)
}

// The read of the project config under way, with the Session it reads for;
// whether what the start of a Session does is still to be done; and the
// timer of the timed reads: kept here, not in the Session's state, which a
// /clear starts over.
let reading: { sessionId: string; done: Promise<void>; isEnded: boolean } | undefined
let isStartDue = false
let poll: { cancel: () => void } | undefined

// Reads the project config for the Session `sessionId`, then, in a Configured
// Project, the Tasks and the skills, off the caller so it does not wait on
// gh. The read at the start of a Session runs off the event. A read that
// answers once the Session goes on under another id leaves the state, and
// the read under way, to the Session running. The timed reads start once
// and go on across a /clear. The first read to land after the start of a
// Session, the start's own or one after a /clear while it was under way,
// does what the start does: the Pane opens where a project config exists, a
// malformed one to say why, before the Tasks are read, the first read being
// the baseline of the unlocks; and the heartbeat starts.
const readSession = ($: EngineInterface, sessionId: string, isStart = false) => {
  const under = { sessionId, done: Promise.resolve(), isEnded: false }
  const isCurrent = () => !under.isEnded && reading === under
  reading = under
  under.done = (async () => {
    if (isStart) {
      isStartDue = true
      await new Promise<void>(resolve => $.clock.after(0, resolve))
    }
    unlocks = freshUnlocks()
    try {
      if (isCurrent()) {
        await update($, view, current =>
          isCurrent() && current.isUnanswered ? { ...current, isUnanswered: false } : current,
        )
      }
      const config = await loadConfig($, isCurrent, sessionId)
      if (config === undefined || !isCurrent() || (await $.session.id()) !== sessionId) {
        return
      }
      resetSessionReads()
      await update($, view, current =>
        !isCurrent()
          ? current
          : { ...current, sessionId, config, ...(current.sessionId === sessionId ? {} : { maps: {} }), isUnanswered: false },
      )
      if (!isCurrent()) {
        return
      }
      const isFirst = isStartDue
      isStartDue = false
      if (isFirst && (config.status === 'configured' || config.status === 'error')) {
        await $.ui.open(LIST_OPEN)
        // The engine does not pass this Mod's own open through its ui.open.
        isPaneOpen = true
      }
      if (config.status === 'configured') {
        $.clock.after(0, () => void loadTasks($, false))
        $.clock.after(0, () => void loadSkills($))
        poll ??= $.clock.every(POLL_MS, () => {
          void (async () => {
            if (reading !== undefined && !reading.isEnded) {
              return
            }
            const currentSession = await $.session.id()
            const { sessionId: shown, config: shownConfig } = await read($, view)
            if (
              (reading === undefined || reading.isEnded) &&
              currentSession !== endedSession &&
              shown === currentSession &&
              shownConfig.status === 'configured'
            ) {
              await loadTasks($, false)
            }
          })()
        })
        if (isFirst) {
          startHeartbeat($)
        }
      }
    } finally {
      if (reading === under) {
        reading = undefined
      }
    }
  })()

  return under.done
}

// After a /clear or a resume the process goes on under another id, with no
// session.start, and its state starts over, the id and the state each at a
// moment of their own: the project config and the Tasks are read again
// wherever the state names another Session than the one running, and not
// while a read is under way.
const ensureSession = async ($: EngineInterface) => {
  const sessionId = await $.session.id()
  if (reading?.sessionId === sessionId) {
    return
  }
  const { sessionId: shown } = await read($, view)
  if (reading?.sessionId === sessionId || shown === sessionId) {
    return
  }
  await readSession($, sessionId)
}

export const register: Register = on => {
  on('ui.open', { id: PANE }, async ($, e, next) => {
    const opened = await next(e)
    if (opened.value !== undefined) {
      if (!isPaneOpen) {
        unlocks = freshUnlocks()
      }
      isPaneOpen = true
    }

    return opened
  })

  on('ui.close', { id: PANE }, async ($, e, next) => {
    const closed = await next(e)
    if (closed.deny === undefined) {
      isPaneOpen = false
      unlocks = freshUnlocks()
    }

    return closed
  })

  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await $.command.register({ name: COMMAND, description: '打开或关闭 Matt Deck 的 Pane' })

    // Read off the event: a permission hook waiting for the person keeps the
    // read waiting with it, and the Session's prompts wait on this event.
    // Marked as under way now, so a /deck before it begins does not read too.
    void readSession($, await $.session.id(), true)

    return started
  })

  // A turn of this Session's main loop: the Session is busy, and the turn of
  // a request sent is the one whose prompt carries the request.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      $.clock.after(0, () => void ensureSession($))
      await update($, ask, current =>
        current.status === 'sent' && current.requestId !== undefined && e.text.includes(current.requestId)
          ? { ...current, isBusy: true, status: 'running' as const, turnId: e.turnId }
          : { ...current, isBusy: true },
      )
    }

    return next(e)
  })

  // The end of a turn of this Session's main loop: the Session is idle, the
  // request's turn has its answer, and a held request goes. The turn, and
  // every call of a Deck tool, may also have changed the Tasks a moment ago:
  // they are read again, off the event and past the Deck service's cache.
  on('turn.complete', async ($, e, next) => {
    const completed = await next(e)
    if (e.agentId !== undefined) {
      return completed
    }
    const ended = await update($, ask, current => ({ ...current, isBusy: false }))
    if (ended.status === 'running' && ended.turnId === e.turnId) {
      $.clock.after(0, () => void answerRequest($, ended.requestId!, e.answer))
    }
    if (ended.status === 'held') {
      $.clock.after(HELD_SEND_MS, () =>
        void (async () => {
          let isSent = false
          await update($, ask, current => {
            // As in `askNow`: run again, this may find the request cancelled.
            isSent = current.status === 'held' && !current.isBusy

            return isSent ? { ...current, status: 'sent' as const } : current
          })
          if (isSent) {
            await sendRequest($)
          }
        })(),
      )
    }
    if (await isConfigured($)) {
      $.clock.after(0, () => void loadTasks($, true))
    }

    return completed
  })

  // A prompt sent that runs /implement on a Task starts executing it: the
  // Execute Prompt, or the same typed by hand. The Occupancy is recorded
  // once the prompt has entered, never for one stopped on the way. The
  // first prompt after a /clear is sent before its turn starts, so the state
  // may still be the one started over: the project config and the skills
  // are read for the Session running before /implement is looked up, the
  // read under way for it waited on rather than another begun.
  on('prompt.submit', async ($, e, next) => {
    const entered = await next(e)
    if (entered.drop !== undefined || e.command === undefined) {
      return entered
    }
    // Only /implement's arguments go to the Deck service, which reads which
    // Task they refer to.
    const { args } = e.command
    const sent = `/${e.command.name}`
    $.clock.after(
      0,
      () =>
        void (async () => {
          const sessionId = await $.session.id()
          if ((await read($, view)).sessionId !== sessionId) {
            await (reading?.sessionId === sessionId ? reading.done : readSession($, sessionId))
          }
          const { config, skills } = await read($, view)
          if (config.status === 'configured' && skills.status === 'loading') {
            await loadSkills($)
          }
          if ((await implementCall($)) === sent) {
            await occupyTask($, args)
          }
        })(),
    )

    return entered
  })

  // The Session ends: no beat names it from here on, said before anything
  // waits, as the heartbeat may be due while the Deck service is told. Told,
  // the Deck service holds its Occupancies Orphaned; not heard, once its
  // last heartbeat is too old. A /clear ends the conversation the held
  // request was for: it is dropped. After a /clear or a resume the process
  // goes on under another id, with no session.start: the heartbeat starts
  // again, under that one.
  on('session.end', async ($, e, next) => {
    endedSession = e.sessionId
    if (reading?.sessionId === e.sessionId) {
      reading.isEnded = true
    }
    unlocks = freshUnlocks()
    resetSessionReads()
    if (e.reason === 'clear') {
      await update($, ask, current => (current.status === 'held' ? { ...current, status: 'none' as const } : current))
    }
    if ((e.reason === 'clear' || e.reason === 'resume') && (reading === undefined || reading.sessionId === e.sessionId)) {
      await update($, view, current =>
        current.isUnanswered && (current.sessionId === '' || current.sessionId === e.sessionId)
          ? { ...current, isUnanswered: false }
          : current,
      )
    }
    if (heartbeat !== undefined) {
      // As the process exits the Deck service has gone first, and connecting
      // throws: a one-shot run of the kernel records the end instead (ADR-0005),
      // within the time session.end has. Not recorded, the heartbeat expires.
      const deck = await $.mcp.connect('deck').catch(() => undefined)
      const isTold =
        deck?.isConnected === true &&
        (await $.mcp.call(deck.server, 'deck_end_session', { session: e.sessionId }).then(
          () => true,
          () => false,
        ))
      if (!isTold) {
        await $.process
          .hookEnv()
          .then(env =>
            $.process.run(['node', `${env.CLAUDE_PLUGIN_ROOT}/cli/end-session.ts`, e.sessionId], { timeoutMs: 1_000 }),
          )
          .catch(() => undefined)
      }
    }
    const ended = await next(e)
    if (e.reason === 'clear' || e.reason === 'resume') {
      if (heartbeat !== undefined) {
        startHeartbeat($)
      }
      $.clock.after(0, () => void ensureSession($))
    }

    return ended
  })

  // A report names the Session that made it: this one, under its id as it is
  // now, whatever the agent gave. A Task whose detail was read shows it at
  // once: its detail is read again, off the event.
  on('tool.call', { tool: REPORT_TOOL }, async ($, e, next) => {
    const called = await next({ ...e, session: await $.session.id() })
    const task = normalizeTaskKey(e.task)
    if (task !== undefined && (await read($, view)).details[task] !== undefined) {
      $.clock.after(0, () => void loadTask($, task))
    }

    return called
  })

  on('tool.call', { tool: DECK_TOOL }, async ($, e, next) => {
    const called = await next(e)
    if (await isConfigured($)) {
      $.clock.after(0, () => void loadTasks($, true))
    }

    return called
  })

  on('command.run', { command: COMMAND }, async $ => {
    // A drawn pane closes, whatever the project config is.
    if ((await $.ui.panes()).some(pane => pane.id === PANE && pane.isPlaced)) {
      await $.ui.close({ id: PANE })

      return { text: 'Matt Deck 已关闭。' }
    }

    // The Pane appears only where a project config exists: elsewhere the
    // command answers in text, and so while it is read, which may wait on a
    // permission hook. After a /clear the read starts off the command.
    const sessionId = await $.session.id()
    const { sessionId: shown, config } = await read($, view)
    if (reading?.sessionId === sessionId || shown !== sessionId) {
      $.clock.after(0, () => void ensureSession($))

      return { text: 'Matt Deck 还在读取项目配置，这次读取可能在等权限批准。读到之后再运行一次 /deck。' }
    }
    if (config.status === 'unconfigured') {
      return {
        text: `Matt Deck 未配置：${config.workspace}/.matt-deck/config.json 不存在。运行 /matt-deck:configure 配置之后新开一个 Session，Pane 会自动出现。`,
      }
    }
    if (config.status === 'unreachable') {
      return { text: `Matt Deck 不可用，Deck 服务未连接：${config.message}` }
    }

    // Opens a closed pane, and draws one a narrow terminal left open but
    // undrawn when it opened unasked.
    const opened = await $.ui.open(LIST_OPEN)

    return { text: opened.isPlaced ? 'Matt Deck 已打开。' : `Matt Deck 暂未显示：${opened.reason}` }
  })

  // The action bar is about the row the focus is on; it keeps the last row
  // while the focus is elsewhere.
  on('ui.focus', { component: 'Pane', requestId: PANE }, async ($, e, next) => {
    const moved = await next(e)
    if (moved.deny === undefined && (e.element?.startsWith('task:') || e.element?.startsWith('skill:'))) {
      await update($, nav, current => ({ ...current, focus: e.element }))
    }

    return moved
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    // A drawing may not write the state: the check goes after it.
    $.clock.after(0, () => void ensureSession($))
    $.clock.after(0, () => void ensureMap($))
    const isInline = e.props.placement === 'inline'
    const moveFocus = async (key: string | undefined) => {
      if (key !== undefined) {
        await $.ui.focus({ requestId: PANE, key }).catch(() => undefined)
      }
    }
    // Leaving a detail for the list: above the prompt the pane goes back to
    // four rows, unless the list is the map tab's, and the focus back onto
    // the row it was on.
    const toList = async (tab: Tab, focus: string | undefined) => {
      if (isInline && tab !== 'map') {
        await $.ui.open(LIST_OPEN)
      }
      await moveFocus(focus)
    }
    // Back onto the row of the tasks tab's or the Map View's list the focus
    // was on; in a detail onto the way back, and on the Recommendation onto
    // executing it.
    const backToRow = async (at: Nav) => {
      await moveFocus(at.detail?.from === at.tab ? 'back' : at.tab === 'next' ? 'execute' : at.focus)
    }
    const showTab = async (tab: Tab) => {
      const before = await read($, nav)
      // A tab left from a detail, or from the list to switch the Map View,
      // shows its list when it is shown again.
      const left = await update($, nav, current => ({
        ...current,
        tab,
        detail: undefined,
        skill: undefined,
        switching: false,
        mapPage: 0,
        isAnswerShown: false,
        takeover: undefined,
      }))
      // Above the prompt the map tab is as tall as a detail.
      const wasTall =
        before.detail !== undefined || before.skill !== undefined || before.tab === 'map' || before.isAnswerShown === true
      if (isInline && wasTall !== (tab === 'map')) {
        await $.ui.open(tab === 'map' ? DETAIL_OPEN : LIST_OPEN)
      }
      if ((before.detail !== undefined && tab === before.detail.from) || (before.skill !== undefined && tab === 'skills')) {
        await moveFocus(left.focus)
      }
      if (tab === 'map') {
        void ensureMap($, { retryFailed: true })
      }
    }

    return drawPane($.ui.resolve(e), e.props, await read($, view), await read($, nav), await read($, ask), {
      // A new request leaves the whole answer shown before it.
      ask: () =>
        void (async () => {
          if ((await read($, nav)).isAnswerShown === true) {
            await update($, nav, current => ({ ...current, isAnswerShown: false }))
            await $.ui.open(LIST_OPEN)
          }
          await askNow($)
        })(),
      cancelAsk: () =>
        void update($, ask, current => (current.status === 'held' ? { ...current, status: 'cancelled' as const } : current)),
      // Above the prompt: the whole answer grows the pane, and b gives back
      // the four rows.
      showAnswer: isShown =>
        void (async () => {
          await update($, nav, current => ({ ...current, isAnswerShown: isShown }))
          await $.ui.open(isShown ? DETAIL_OPEN : LIST_OPEN)
        })(),
      refresh: () => {
        const tasksDone = loadTasks($, true)
        void loadSkills($)
        void (async () => {
          const currentNav = await read($, nav)
          if (currentNav.detail?.from === currentNav.tab) {
            void loadTask($, currentNav.detail.path.at(-1)!)
          } else if (currentNav.tab === 'skills' && currentNav.skill !== undefined) {
            void loadSkillText($, currentNav.skill)
          }
          const outcome = await tasksDone
          if (outcome === 'failed') {
            await ensureMap($, { retryFailed: true, refresh: true })
          }
        })()
      },
      showTab: tab => void showTab(tab),
      // Drills into a Task: from the list's row, which the focus goes back
      // to, or on from the detail shown.
      openTask: task =>
        void (async () => {
          await update($, nav, current => ({
            ...current,
            ...(current.detail === undefined ? { focus: `task:${task}` } : {}),
            detail: { from: current.detail?.from ?? current.tab, path: [...(current.detail?.path ?? []), task] },
          }))
          if (isInline) {
            await $.ui.open(DETAIL_OPEN)
          }
          await loadTask($, task)
        })(),
      // One step back: to the Task drilled through before, or to the list.
      back: () =>
        void (async () => {
          const after = await update($, nav, current => {
            const path = current.detail?.path.slice(0, -1) ?? []

            return { ...current, takeover: undefined, detail: path.length === 0 ? undefined : { from: current.detail!.from, path } }
          })
          if (after.detail === undefined) {
            await toList(after.tab, after.focus)
            if (after.tab === 'map') {
              void ensureMap($)
            }
          }
        })(),
      // Drills into a skill's text from its row, which the focus goes back to.
      openSkill: name =>
        void (async () => {
          await update($, nav, current => ({ ...current, focus: `skill:${name}`, skill: name }))
          if (isInline) {
            await $.ui.open(DETAIL_OPEN)
          }
          await loadSkillText($, name)
        })(),
      closeSkill: () =>
        void (async () => {
          const after = await update($, nav, current => ({ ...current, skill: undefined }))
          await toList('skills', after.focus)
        })(),
      prefill: text => void prefill($, text, e.surface),
      execute: task => void executeTask($, task, e.surface),
      closeout: task => void closeoutSpec($, task, e.surface),
      // Asking to take over, the focus goes onto cancelling, so that enter
      // does not take it over; once it is answered, back onto the list's row.
      askTakeOver: task =>
        void (async () => {
          await update($, nav, current => ({ ...current, takeover: task }))
          await moveFocus('takeover:cancel')
        })(),
      takeOver: (task, from) =>
        void (async () => {
          const after = await update($, nav, current => ({ ...current, takeover: undefined }))
          await takeOverTask($, task, from, e.surface)
          await backToRow(after)
        })(),
      cancelTakeOver: () =>
        void (async () => {
          await backToRow(await update($, nav, current => ({ ...current, takeover: undefined })))
        })(),
      release: (task, session) => void releaseTask($, task, session),
      cycleFilter: () =>
        void update($, nav, current => ({
          ...current,
          filter: FILTERS[(FILTERS.indexOf(current.filter) + 1) % FILTERS.length]!,
          page: 0,
        })),
      showGroup: group => void update($, nav, current => ({ ...current, filter: group, page: 0 })),
      // The engine leaves the focus on the page button; it is moved onto a
      // row of the new page, which the Mod's own `ui.focus` hook does not see,
      // so the action bar is told here. A focus that cannot be moved leaves
      // the page turned all the same.
      turnPage: (page, key) =>
        void (async () => {
          await update($, nav, current => ({
            ...current,
            ...(current.tab === 'map' ? { mapPage: page } : current.tab === 'skills' ? { skillsPage: page } : { page }),
            ...(key === undefined || key.startsWith('switch:') ? {} : { focus: key }),
          }))
          await moveFocus(key)
        })(),
      showMap: task =>
        void (async () => {
          const before = await read($, nav)
          await update($, nav, current => ({
            ...current,
            tab: 'map' as const,
            map: task,
            switching: false,
            mapPage: 0,
            detail: undefined,
          }))
          if (isInline && before.tab !== 'map') {
            await $.ui.open(DETAIL_OPEN)
          }
          void ensureMap($, { retryFailed: true })
        })(),
      // The focus goes onto the Spec or Map shown, and back onto the node it
      // was on.
      openSwitch: current =>
        void (async () => {
          await update($, nav, now => ({ ...now, switching: true, mapPage: 0 }))
          await moveFocus(`switch:${current}`)
        })(),
      closeSwitch: () =>
        void (async () => {
          const after = await update($, nav, current => ({ ...current, switching: false, mapPage: 0 }))
          await moveFocus(after.focus)
          void ensureMap($)
        })(),
    })
  })
}
