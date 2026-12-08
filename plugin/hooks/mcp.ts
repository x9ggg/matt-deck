// Pure MCP tool response parsing and wire-shape validators for the Claude Code Mod.
// Never interprets host-private spill wrappers (e.g. `<persisted-output>`).
import type {
  DeckAskAnswer,
  DeckConfigAnswer,
  DeckExecuteAnswer,
  DeckMapAnswer,
  DeckOccupyAnswer,
  DeckRecommendationAnswer,
  DeckReleaseAnswer,
  DeckSkillAnswer,
  DeckSkillsAnswer,
  DeckTaskAnswer,
  DeckTasksAnswer,
  SkillFailure,
} from '../types'

export type McpToolReply = { content?: { type?: string; text?: string }[]; isError?: boolean }

export type ParsedMcpJson<T> = { ok: true; value: T } | { ok: false; message: string }

export type DeckCallOutcome<T> =
  | { status: 'ok'; value: T }
  | { status: 'unreachable'; message: string }
  | { status: 'service-error'; message: string; isRejected: boolean }

export type WatchedDeckCallOutcome<T> = DeckCallOutcome<T> | { status: 'stale' }

export type Validator<T> = (value: Record<string, unknown>) => value is T & Record<string, unknown>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const textOf = (answer: McpToolReply) =>
  Array.isArray(answer.content) ? answer.content.map(block => block?.text ?? '').join('\n') : ''

export const errorMessage = (error: unknown, fallback: string) => {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message.trim()
  }
  if (typeof error === 'string' && error.trim() !== '') {
    return error.trim()
  }

  return fallback
}

// Safely parses a Deck MCP tool's text reply into a validated JSON object.
export const parseMcpJson = <T,>(
  tool: string,
  reply: McpToolReply | undefined,
  validate: Validator<T>,
): ParsedMcpJson<T> => {
  if (reply === undefined || !isRecord(reply)) {
    return { ok: false, message: `${tool} returned an invalid MCP response` }
  }
  const text = textOf(reply).trim()
  if (reply.isError === true) {
    return { ok: false, message: text === '' ? `${tool} returned an error` : text }
  }
  if (!Array.isArray(reply.content) || reply.content.length === 0) {
    return { ok: false, message: `${tool} returned an empty response` }
  }
  const firstText = reply.content[0]?.text
  if (typeof firstText !== 'string' || firstText.trim() === '') {
    return { ok: false, message: `${tool} returned an empty response` }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(firstText)
  } catch {
    return { ok: false, message: `${tool} returned non-JSON text (response may have exceeded the host inline limit)` }
  }
  if (!isRecord(parsed) || !validate(parsed)) {
    return { ok: false, message: `${tool} returned an unexpected response shape` }
  }

  return { ok: true, value: parsed }
}

const SKILL_FAILURE_KIND: Record<SkillFailure['kind'], true> = {
  missing: true,
  'unknown-skill': true,
  failed: true,
  unreachable: true,
}

const isFailureAnswer = (value: Record<string, unknown>) =>
  value.ok === false &&
  isRecord(value.failure) &&
  typeof value.failure.kind === 'string' &&
  typeof value.failure.message === 'string'

const isSkillFailureAnswer = (value: Record<string, unknown>) =>
  isFailureAnswer(value) && Object.hasOwn(SKILL_FAILURE_KIND, (value.failure as { kind: string }).kind)

export const isConfigAnswer = (value: Record<string, unknown>): value is DeckConfigAnswer & Record<string, unknown> =>
  typeof value.configured === 'boolean' &&
  typeof value.workspace === 'string' &&
  (!value.configured || (isRecord(value.config) && isRecord(value.config.taskSource) && isRecord(value.config.skillSource)))

export const isTasksAnswer = (value: Record<string, unknown>): value is DeckTasksAnswer & Record<string, unknown> =>
  isFailureAnswer(value) ||
  (value.ok === true &&
    typeof value.fetchedAt === 'number' &&
    Array.isArray(value.containers) &&
    isRecord(value.groups) &&
    Array.isArray(value.groups.ready) &&
    Array.isArray(value.groups.inProgress) &&
    Array.isArray(value.groups.blocked) &&
    Array.isArray(value.groups.done) &&
    (value.doneTotal === undefined ||
      (typeof value.doneTotal === 'number' && Number.isSafeInteger(value.doneTotal) && value.doneTotal >= 0)))

export const isMapAnswer = (value: Record<string, unknown>): value is DeckMapAnswer & Record<string, unknown> =>
  isFailureAnswer(value) ||
  (value.ok === true && typeof value.fetchedAt === 'number' && isRecord(value.map) && Array.isArray(value.map.wall))

export const isTaskAnswer = (value: Record<string, unknown>): value is DeckTaskAnswer & Record<string, unknown> =>
  isFailureAnswer(value) || (value.ok === true && isRecord(value.task) && Array.isArray(value.reports))

export const isSkillsAnswer = (value: Record<string, unknown>): value is DeckSkillsAnswer & Record<string, unknown> =>
  isSkillFailureAnswer(value) || (value.ok === true && Array.isArray(value.skills))

export const isSkillAnswer = (value: Record<string, unknown>): value is DeckSkillAnswer & Record<string, unknown> =>
  isSkillFailureAnswer(value) || (value.ok === true && isRecord(value.skill) && typeof value.skill.text === 'string')

export const isExecuteAnswer = (value: Record<string, unknown>): value is DeckExecuteAnswer & Record<string, unknown> =>
  isFailureAnswer(value) || (value.ok === true && typeof value.prompt === 'string')

export const isOccupyAnswer = (value: Record<string, unknown>): value is DeckOccupyAnswer & Record<string, unknown> =>
  isFailureAnswer(value) ||
  (value.ok === true &&
    typeof value.occupied === 'boolean' &&
    typeof value.occupant === 'string' &&
    typeof value.occupantHost === 'string' &&
    typeof value.occupantShort === 'string')

export const isReleaseAnswer = (value: Record<string, unknown>): value is DeckReleaseAnswer & Record<string, unknown> =>
  isFailureAnswer(value) || (value.ok === true && typeof value.released === 'boolean')

export const isAskAnswer = (value: Record<string, unknown>): value is DeckAskAnswer & Record<string, unknown> =>
  isFailureAnswer(value) ||
  (value.ok === true &&
    typeof value.requestId === 'string' &&
    typeof value.command === 'string' &&
    typeof value.args === 'string')

export const isRecommendationAnswer = (
  value: Record<string, unknown>,
): value is DeckRecommendationAnswer & Record<string, unknown> =>
  value.found === false ||
  (value.found === true &&
    isRecord(value.recommendation) &&
    typeof value.recommendation.nextStep === 'string' &&
    typeof value.recommendation.skill === 'string' &&
    typeof value.recommendation.reason === 'string' &&
    typeof value.recommendation.blockers === 'string')
