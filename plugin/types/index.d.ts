// What the Deck service answers, as the Mod reads it. Mirrors the kernel's
// types; the Mod runs apart from the kernel and cannot import it.
export type SkillSource = { type: 'directory'; path: string } | { type: 'plugin'; name: string }

export type TaskSourceConfig = { type: 'github-issues' } | { type: 'local-markdown'; path: string }

export type ProjectConfig = {
  taskSource: TaskSourceConfig
  skillSource: SkillSource
}

// What `deck_config` answers when it succeeds.
export type DeckConfigAnswer =
  | { configured: false; workspace: string }
  | { configured: true; workspace: string; config: ProjectConfig }

// The host a Session runs in, as the Deck service names it.
export type Host = 'claude-code' | 'codex'

export type Group = 'ready' | 'inProgress' | 'blocked' | 'done'

export type TriageRole = 'needs-triage' | 'needs-info' | 'ready-for-agent' | 'ready-for-human' | 'wontfix'

export type WaitingTriageRole = 'needs-triage' | 'needs-info'

// Stable unique identifier of a Task within its Task Source (GLOSSARY.md:
// Task Key; ADR-0007): canonical decimal string ("12") on GitHub Issues, or
// scoped key ("auth/01", "auth/spec", "auth/map", "issues/01") on local
// Markdown.
export type TaskKey = string

export type TaskKind = 'task' | 'spec' | 'map'

export type TaskLocation =
  | { kind: 'url'; url: string }
  | { kind: 'workspace-path'; path: string }

export type TaskDiagnostic = {
  code: string
  message: string
  task?: TaskKey
  paths?: string[]
}

// A Task as `deck_tasks` lists it: `key` is its stable Task Key and `display`
// how it is shown (`#12` on GitHub Issues, `auth/01` on local Markdown).
// `number`, `parent`, `blockers` and `blockedBy` keep the GitHub integer fields
// for backward compatibility while `parentKey`, `blockerKeys` and
// `blockedByKeys` carry canonical Task Keys across every Task Source; optional
// fields allow reading older Deck service payloads gracefully. `occupant` is
// the Session whose Occupancy holds it, or null, `occupantHost` and
// `occupantShort` its host and its id cut short, and `isOrphaned` whether that
// Session has ended while the Task is open; `hasEvidence` whether a report gave
// Acceptance Evidence for it.
export type Task = {
  key?: TaskKey
  display?: string
  number: number | null
  kind?: TaskKind
  location?: TaskLocation
  title: string
  isOpen: boolean
  labels: string[]
  parent: number | null
  parentKey?: TaskKey | null
  blockers: number[]
  blockerKeys?: TaskKey[]
  blockedBy: number[]
  blockedByKeys?: TaskKey[]
  closedAt: string | null
  occupant: string | null
  occupantHost: Host | null
  occupantShort: string | null
  isOrphaned: boolean
  hasEvidence: boolean
  // Executable: a Task, not a Spec or Map, ready or in progress.
  isExecutable: boolean
  diagnostics?: TaskDiagnostic[]
}

// A Spec or a Map, in no group.
export type Container = Task & {
  kind: 'spec' | 'map'
  isPendingCloseout: boolean
  group: Group
  children: number[]
  childKeys?: TaskKey[]
  progress: { closed: number; inProgress: number; total: number }
  // The closeout check to prefill, Pending Closeout; else null.
  closeoutPrompt: string | null
}

export type TaskList = {
  ok: true
  fetchedAt: number
  containers: Container[]
  groups: Record<Group, Task[]>
  // Exact pre-truncation count of closed Tasks; optional for older Deck services.
  doneTotal?: number
  diagnostics?: TaskDiagnostic[]
}

// Why the Tasks could not be read: the kernel's reasons, or the Deck service
// itself failing (tool error, transport rejection, or unreadable response).
export type TaskFailure = {
  kind:
    | 'gh-missing'
    | 'unauthenticated'
    | 'offline'
    | 'no-repository'
    | 'broken-symlink'
    | 'unreadable'
    | 'not-directory'
    | 'failed'
    | 'service'
    | 'unreachable'
  message: string
}

// What `deck_tasks` answers.
export type DeckTasksAnswer = TaskList | { ok: false; failure: TaskFailure }

// A Child Task on a Map View's wall, as `deck_map` returns it.
export type WallCard = Task & {
  group: Group
  updatedAt: string
  blocking: number[]
  blockingKeys?: TaskKey[]
}

// A Spec or Map with its goal and complete direct Child Task wall.
export type MapView = Container & {
  goal: string | null
  wall: WallCard[]
}

// What `deck_map` answers when called for a single Spec or Map (`task`).
export type DeckMapAnswer =
  | { ok: true; fetchedAt: number; map: MapView }
  | { ok: false; failure: TaskFailure }

// A Task as `deck_task` reads it: the body split into the description and
// the acceptance criteria, the body's checklist items.
export type TaskDetail = {
  key?: TaskKey
  display?: string
  number: number | null
  kind?: TaskKind
  location?: TaskLocation
  title: string
  isOpen: boolean
  closedAt: string | null
  updatedAt: string
  labels: string[]
  assignees: string[]
  url: string | null
  description: string
  acceptance: { text: string; isChecked: boolean }[]
  diagnostics?: TaskDiagnostic[]
}

// One report `deck_report` kept of a Task: the Session reporting it, with its
// host and its id cut short, when, in milliseconds since the epoch, its
// result and its Acceptance Evidence, each with where it comes from.
export type Report = {
  session: string
  sessionHost: Host
  sessionShort: string
  reportedAt: number
  result: string
  evidence: { text: string; source: string }[]
}

// What `deck_task` answers, with the Task's reports, the first first.
export type DeckTaskAnswer = { ok: true; task: TaskDetail; reports: Report[] } | { ok: false; failure: TaskFailure }

// What `deck_occupy` answers: whether the Session's Occupancy was recorded,
// and the Session holding the Task now, with its host and its id cut short,
// and, when another Session holds it, whether that Occupancy is Orphaned; or
// why the Task cannot be occupied.
// Given a reference, it names as `task` the Task it read; one referring to
// none answers kind no-reference.
export type DeckOccupyAnswer = { task?: number | TaskKey } & (
  | { ok: true; occupied: true; occupant: string; occupantHost: Host; occupantShort: string }
  | { ok: true; occupied: false; occupant: string; occupantHost: Host; occupantShort: string; isOrphaned: boolean }
  | { ok: false; failure: { kind: TaskFailure['kind'] | 'not-open' | 'no-reference'; message: string } }
)

// What `deck_release` answers: whether the Session held an Occupancy of the
// Task to release.
export type DeckReleaseAnswer = { ok: true; released: boolean } | { ok: false; failure: TaskFailure }

// What `deck_execute` answers: the Execute Prompt of a Task, or why the
// Skill Source or Task Source gives none.
export type DeckExecuteAnswer =
  | { ok: true; prompt: string }
  | { ok: false; failure: SkillFailure | TaskFailure | { kind: 'not-open'; message: string } }

// A skill of the Skill Source as `deck_skills` lists it: `call` is how this
// Session invokes it, `path` its file.
export type Skill = { name: string; call: string; description: string; path: string }

// Why the skills could not be read: the kernel's reasons, or the Deck
// service itself failing.
export type SkillFailure = {
  kind: 'missing' | 'unknown-skill' | 'failed' | 'unreachable'
  message: string
}

// What `deck_skills` answers.
export type DeckSkillsAnswer = { ok: true; source: SkillSource; skills: Skill[] } | { ok: false; failure: SkillFailure }

// A skill with the text of its file, as `deck_skill` reads it.
export type SkillText = Skill & { text: string }

// What `deck_skill` answers.
export type DeckSkillAnswer = { ok: true; skill: SkillText } | { ok: false; failure: SkillFailure }

// What `deck_ask` answers: a Recommendation Request made as it is sent, the
// command that runs /ask-matt and its arguments; or why none could be made.
export type DeckAskAnswer =
  | { ok: true; requestId: string; command: string; args: string }
  | { ok: false; failure: TaskFailure | SkillFailure }

// What the agent reported through `deck_recommend`: the Task to do next by
// GitHub issue number or canonical string Task Key, or null; each text ""
// where there was nothing to say.
export type Recommendation = {
  task: number | TaskKey | null
  nextStep: string
  skill: string
  reason: string
  blockers: string
}

// What `deck_recommendation` answers for a request.
export type DeckRecommendationAnswer = { found: true; recommendation: Recommendation } | { found: false }

// Where this Session's Recommendation Request is. held: pressed while the
// Session was busy, kept by the Pane and not sent yet; sent: handed to the
// Session; running: its turn has started; answered: its turn has ended;
// cancelled: given up while held.
export type RequestStatus = 'none' | 'held' | 'sent' | 'running' | 'answered' | 'cancelled'

// The Session's one Recommendation Request, and whether a turn of its main
// loop is running. `requestId` is the request's once it is sent, `turnId`
// its turn once it runs; `answer` what its turn left: the Recommendation, or
// the turn's answer where none was reported. `wasHeld` says the Pane held it
// before it was sent.
export type Ask = {
  isBusy: boolean
  status: RequestStatus
  wasHeld?: boolean
  requestId?: string
  turnId?: string
  answer?: { recommendation: Recommendation } | { text: string }
}

// The skills as last read, and one skill's text as last read.
export type SkillsView =
  | { status: 'loading' }
  | { status: 'loaded'; skills: Skill[] }
  | { status: 'failed'; failure: SkillFailure }

export type SkillTextView =
  | { status: 'loading' }
  | { status: 'loaded'; skill: SkillText }
  | { status: 'failed'; failure: SkillFailure }

// One Task's detail as last read: still asking, read, or why not.
export type DetailView =
  | { status: 'loading' }
  | { status: 'loaded'; task: TaskDetail; reports: Report[] }
  | { status: 'failed'; failure: TaskFailure }

// One Spec's or Map's on-demand Map View load state: still asking, loaded, or
// why not. Keeps any previously loaded map until a refresh replaces it; `stale`
// marks a cached map from an earlier task list that should be refreshed when
// viewed again.
export type ContainerMapView =
  | { status: 'loading'; map?: MapView; stale?: boolean }
  | { status: 'loaded'; map: MapView; stale?: boolean }
  | { status: 'failed'; failure: TaskFailure; map?: MapView; stale?: boolean }

// What the Mod knows of the project config: still asking, the Deck service
// out of reach, the service's answer, or why the config could not be read.
export type ConfigView =
  | { status: 'loading' }
  | { status: 'unreachable'; message: string }
  | { status: 'unconfigured'; workspace: string }
  | { status: 'configured'; workspace: string; config: ProjectConfig }
  | { status: 'error'; message: string }

// The Tasks as last read. A failed read keeps the list read before it, if
// any, to draw under the reason.
export type TasksView =
  | { status: 'loading' }
  | { status: 'loaded'; list: TaskList }
  | { status: 'failed'; failure: TaskFailure; list?: TaskList }

export type View = {
  sessionId: string
  config: ConfigView
  tasks: TasksView
  // Each Task's detail as last read, by Task Key.
  details: Record<TaskKey, DetailView>
  // On-demand single-container Map Views for truncated Specs/Maps, by Task Key.
  maps: Record<TaskKey, ContainerMapView>
  skills: SkillsView
  // Each skill's text as last read, by name.
  skillTexts: Record<string, SkillTextView>
  // When the Tasks were last asked for: how old they are is told from it.
  checkedAt: number
  // A read of the project config or the Tasks has gone unanswered for a
  // while, and still is.
  isUnanswered: boolean
}

export type Tab = 'next' | 'tasks' | 'map' | 'skills'

export type Filter = 'all' | Group

// Where the person is in the pane. `focus` is the key of the row the action
// bar is about, the last one the focus was on. `detail` is the Task the tab
// `from` drilled into, after the Tasks drilled through on the way, the last
// one shown. `page` is the tasks tab's page; `map` the Spec or Map the map
// tab shows, `switching` whether it lists them to switch, `mapPage` the page
// of what it shows. `skill` is the skill the skills tab drilled into, and
// `skillsPage` that tab's page. `isAnswerShown`: above the prompt, the
// next tab shows the whole answer of the request. `takeover` is the Task
// another Session holds that the person is asked to confirm taking over.
export type Nav = {
  takeover?: TaskKey
  isAnswerShown?: boolean
  tab: Tab
  filter: Filter
  page: number
  focus?: string
  detail?: { from: Tab; path: TaskKey[] }
  map?: TaskKey
  switching?: boolean
  mapPage?: number
  skill?: string
  skillsPage?: number
}

declare module 'claude-code' {
  interface PluginState {
    'matt-deck': { view: Shaped<View>; nav: Shaped<Nav>; ask: Shaped<Ask> }
  }
}
