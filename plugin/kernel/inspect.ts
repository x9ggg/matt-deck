// One read-only diagnostic snapshot, shared by the CLI and Deck service.
import { readProjectConfig } from './config.ts'
import type { ProjectConfig } from './config.ts'
import { numericTaskKey } from './keys.ts'
import { readOccupancies } from './occupancy.ts'
import type { NameSession } from './occupancy.ts'
import { evidencedTasks } from './reports.ts'
import { statePath } from './state.ts'
import { listTasks, selectTaskSource, TaskSourceError } from './tasks.ts'

const inspectTasks = async (
  workspace: string,
  taskSource: ProjectConfig['taskSource'],
  home: string,
  nameSession: NameSession,
) => {
  const selected = await selectTaskSource(workspace, taskSource)
  const fetchedAt = Date.now()
  const source = await selected.source.read()
  if (source.identity === null) {
    return {
      tasks: listTasks(source, fetchedAt, new Map(), new Set(), nameSession),
      occupancies: [],
    }
  }
  const occupants = readOccupancies(home, source.identity, Date.now())
  const open = new Set(source.tasks.filter(task => task.isOpen).map(task => task.key))
  const closed = new Set(source.tasks.filter(task => !task.isOpen).map(task => task.key))
  const occupancies = [...occupants]
    .filter(([task]) => (selected.settleMode === 'closed-only' ? !closed.has(task) : open.has(task)))
    .map(([task, { session, host, isOrphaned }]) => {
      const named = nameSession(session, host)
      return { task: numericTaskKey(task) ?? task, session, sessionHost: named.host, sessionShort: named.short, isOrphaned }
    })

  return {
    tasks: listTasks(source, fetchedAt, occupants, evidencedTasks(home, source.identity), nameSession),
    occupancies,
  }
}

// The Sessions of its Occupancies named by `nameSession`.
export const inspectProject = async (workspace: string, home: string, nameSession: NameSession) => {
  const project = await readProjectConfig(workspace)
  const context = { ...project, stateFile: statePath(home) }
  if (!project.configured) {
    return {
      ...context,
      ok: false,
      failure: {
        kind: 'not-configured',
        message: 'This workspace is not a Configured Project: .matt-deck/config.json does not exist',
      },
    }
  }
  try {
    return { ...context, ok: true, ...(await inspectTasks(workspace, project.config.taskSource, home, nameSession)) }
  } catch (error) {
    if (!(error instanceof TaskSourceError)) throw error
    return { ...context, ok: false, failure: { kind: error.kind, message: error.message } }
  }
}
