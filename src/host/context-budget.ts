import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { randomUUID } from 'node:crypto'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { BridgeRuntimeView } from './bridge-runtime.ts'
import { draftToken } from '../shared/native-command.ts'

type Table = { get(key: string): number | undefined; put(key: string, threshold: number): Promise<void> }
const key = (sid: string, provider: string) => JSON.stringify([sid, provider])

export function aboveBudget(runtime: BridgeRuntimeView | null | undefined, threshold: number) {
  if (
    !threshold ||
    !runtime?.usage ||
    runtime.sample?.source !== 'reported' ||
    !runtime.compact ||
    runtime.turn !== 'finished' ||
    runtime.compaction ||
    !['none', 'injected'].includes(runtime.followup)
  )
    return false
  const { used, size } = runtime.usage
  return (
    Number.isSafeInteger(used) && Number.isSafeInteger(size) && size > 0 && used >= (size * threshold) / 100
  )
}

// Consent is scoped to one DSH session and provider. Send through the normal
// command admission and permission flow, never replaying a user prompt.
export class ContextBudgets {
  private latched = new WeakMap<Agent, Set<string>>()
  constructor(
    private ctx: Context,
    private table: Table,
    private signal: AbortSignal,
  ) {}
  read(sid: string, provider: string) {
    return this.table.get(key(sid, provider)) ?? 0
  }
  set(sid: string, provider: string, value: number) {
    return this.table.put(key(sid, provider), value)
  }
  async idle(agent: Agent) {
    const { id: sid, session } = agent
    const selected = agent.model.current()
    if (!selected?.provider.startsWith('acp-') || session.header.origin === 'subagent') return
    const { provider } = selected
    const read = () => this.ctx.get('agentBridgeRuntime', false)?.read(sid, provider)
    const threshold = this.read(sid, provider)
    if (!threshold) return
    const runtime = read()
    if (!runtime?.usage || runtime.sample?.source !== 'reported' || runtime.sample.model !== selected.model)
      return
    const seq = session.seq
    const events = session.snapshotEvents()
    const end = events.findLast((e) => e.type === 'turn/end')
    if (runtime.sample.turn !== end?.data.turn) return
    let locks = this.latched.get(agent)
    if (!locks) this.latched.set(agent, (locks = new Set()))
    if (runtime.usage.size > 0 && runtime.usage.used < (runtime.usage.size * threshold) / 100)
      locks.delete(provider)
    if (locks.has(provider) || !aboveBudget(runtime, threshold)) return
    const last = events.findLast((e) => e.type === 'user/message')?.data.source
    if (
      end?.data.reason.kind !== 'completed' ||
      last?.kind !== 'user' ||
      !('rpcId' in last) ||
      (last.principal && last.principal.kind !== 'owner') ||
      String(last.rpcId).startsWith('bridge-command-')
    )
      return
    const children = await this.ctx.get('agentBridgeChildren', false)?.list(sid)
    if (children?.some((c) => ['waiting', 'running', 'cancelling'].includes(c.state))) return
    const registry = this.ctx.workspaceRegistry
    const journal = this.ctx.get('agentBridgeV1', false)
    if (!(await journal?.canDispatch(provider, sid))) return
    const latest = read()
    if (
      latest?.sample?.turn !== end.data.turn ||
      latest.sample.model !== selected.model ||
      !latest.directory ||
      latest.directory !== runtime.directory ||
      agent.model.current()?.model !== selected.model ||
      this.signal.aborted ||
      agent.status !== 'idle' ||
      agent.inbox.nextTurn.length ||
      agent.inbox.nextStep.length ||
      this.ctx.agents.get(sid) !== agent ||
      session.seq !== seq ||
      agent.model.current()?.provider !== provider ||
      registry.archivedSessionIds.includes(sid) ||
      !registry.list().some((w) => w.sessionIds.includes(sid)) ||
      locks.has(provider) ||
      this.read(sid, provider) !== threshold ||
      !aboveBudget(latest, threshold)
    )
      return
    locks.add(provider)
    agent.followup(
      createUserMessage({
        content: [{ type: 'text', text: draftToken('compact') }],
        source: {
          kind: 'user',
          rpcId: 'bridge-command-' + randomUUID() + '.' + latest.directory,
        } as Parameters<typeof createUserMessage>[0]['source'],
      }),
    )
  }
}
