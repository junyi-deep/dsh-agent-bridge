import type { Context } from '@deepseek-ai/cordis'
import { scopeTarget, type Scoped } from '@deepseek-ai/dsh-scope'
import { ToolTimeline, type ToolScope, type ToolEvent } from './tool-activity.ts'
import type { SessionResources } from '../shared/bridge-session.ts'

type Entry = {
  tools?: ToolTimeline
  runtime: WeakRef<object>
  provider: string
  current: () => boolean
  data: SessionResources
}
function valid(x: unknown): x is string {
  return (
    typeof x === 'string' &&
    x.length <= 160 &&
    !x.includes('//') &&
    !/^(?:sk-|gh[pousr]_|AKIA|eyJ[\w-]+\.)/i.test(x) &&
    /^[\p{L}\p{N}_@.($:][\p{L}\p{M}\p{N}_.:@+ /()$-]*$/u.test(x)
  )
}
const names = (list: unknown[]) => [...new Set(list.slice(0, 512).filter(valid))].sort()
const states = new Set([
  'connected',
  'failed',
  'needs-auth',
  'disabled',
  'pending',
  'ready',
  'starting',
  'cancelled',
  'authenticationRequired',
  'unknown',
])

// Nothing here is used to authorize an action. Keep only the visible names,
// never the original notification, recursively nested metadata or tool args.
export class BridgeResources {
  constructor(private ctx?: Context) {}
  private entries = new Map<string, Entry>()
  prompt(scope: ToolScope, runtime: object, current: () => boolean) {
    const { sessionId, provider } = scope
    const existing = this.entries.get(sessionId)
    const entry: Entry =
      existing?.runtime.deref() === runtime && existing.provider === provider
        ? existing
        : { runtime: new WeakRef(runtime), current, provider, data: {} }
    entry.tools ??= new ToolTimeline()
    this.retain(sessionId, entry)
    const agent = this.ctx?.get('agents', false)?.get(sessionId as never)
    const receiver = scopeTarget({}, agent)
    return entry.tools.prompt(scope, (event) => {
      try {
        this.ctx?.emit(receiver, 'dsh-agent-bridge/tool-activity', event)
      } catch {
        // Observation cannot block a tool, change its result, or trigger a retry.
        this.ctx?.logger.warn('工具活动监听器出错。')
      }
    })
  }
  private retain(sid: string, entry: Entry) {
    this.entries.delete(sid)
    if (this.entries.size >= 128) this.entries.delete(this.entries.keys().next().value!)
    this.entries.set(sid, entry)
  }
  observe(
    sid: string,
    provider: string,
    runtime: object,
    current: () => boolean,
    update: {
      [key: string]: unknown
      _meta?: Record<string, unknown>
      sessionUpdate?: string
      availableCommands?: { name: string }[]
    },
  ) {
    const raw = update._meta?.['dsh/resources']
    const commands =
      update.sessionUpdate === 'available_commands_update' && Array.isArray(update.availableCommands)
        ? update.availableCommands
        : undefined
    const tool = update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update'
    if (!tool && !commands && (!raw || typeof raw !== 'object')) return
    const entry = this.entries.get(sid)
    const data: SessionResources =
      entry?.runtime.deref() === runtime && entry.provider === provider ? { ...entry.data } : {}
    let tools = entry?.runtime.deref() === runtime && entry.provider === provider ? entry.tools : undefined
    if (tool) {
      tools ??= new ToolTimeline()
      tools.observe(update)
    }
    const item = (raw ?? {}) as Record<string, unknown>
    if (commands) {
      const skillNames = commands
        .map((x) => x?.name)
        .filter((x) => typeof x === 'string' && /^(\$|skill:)/.test(x))
      if (skillNames.length || this.ctx?.get('bridgeProfiles', false)?.lookup(provider)?.kernel === 'codex')
        data.skills = names(skillNames.map((s) => s.replace(/^(\$|skill:)/, '')))
    }
    for (const key of ['agents', 'hooks', 'skills'] as const) {
      if (Array.isArray(item[key])) data[key] = names(item[key])
    }
    if (item.permissionIssue === 'unsupported') data.permissionIssue = 'unsupported'
    if (valid(item.hookEvent)) data.observed = names([item.hookEvent, ...(data.observed ?? [])])
    if (Array.isArray(item.mcp))
      data.mcp = item.mcp
        .slice(0, 256)
        .filter((m) => valid(m?.name))
        .map((m) => ({ name: String(m.name), status: states.has(m.status) ? String(m.status) : 'unknown' }))
    this.retain(sid, { provider, runtime: new WeakRef(runtime), current, data, tools })
  }
  read(sid: string, provider: string): SessionResources {
    const entry = this.entries.get(sid)
    if (!entry || entry.provider !== provider) return {}
    if (entry.runtime.deref() && entry.current())
      return entry.tools ? { ...entry.data, tools: entry.tools.list() } : entry.data
    this.entries.delete(sid)
    return {}
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'dsh-agent-bridge/tool-activity'(this: Scoped<object>, event: ToolEvent): void
  }
  interface Context {
    agentBridgeResources: BridgeResources
  }
}
