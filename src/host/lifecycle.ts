import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { KernelManager } from './manager.ts'
import type { ManagerView } from '../shared/manager.ts'

// An owner may stop only the work just displayed. Never infer ownership from
// a provider prefix, or follow a replaced agent or job under the same ID.
export function lifecycle(ctx: Context, manager: KernelManager) {
  const ids = new WeakMap<object, string>()
  const key = (item: object) => {
    if (!ids.has(item)) ids.set(item, randomUUID())
    return ids.get(item)
  }
  return (stop?: string): ManagerView => {
    const routes = ctx.get('agentBridgeReload', false)
    const owned = ctx.agents.list().filter((agent) => {
      const provider = agent.model.current()?.provider
      const last = agent.session.requestHeader()?.config.provider
      return provider && routes?.ownsProvider(provider) && (!last || routes.ownsProvider(last))
    })
    const tasks = owned.filter((agent) => agent.status === 'running')
    const jobs = manager.activeJobs()
    const revision = createHash('sha256')
      .update(
        JSON.stringify([tasks.map((agent) => [key(agent), agent.session.seq]), jobs.map((job) => key(job))]),
      )
      .digest('hex')
    const activity = {
      revision,
      running: tasks.length,
      queued: owned.reduce(
        (sum, agent) => sum + agent.inbox.nextTurn.length + agent.inbox.nextStep.length,
        0,
      ),
      jobs: jobs.length,
      members: ctx.get('agentBridgeChildren', false)?.activeCount?.() ?? 0,
    }
    if (stop) {
      if (revision !== stop) return { rows: [], activity, error: '任务已变化，请重新核对。' }
      for (const task of tasks) task.cancel({ kind: 'user' }, { keepInbox: true })
      for (const job of jobs) job.abort()
    }
    return { rows: [], activity }
  }
}
