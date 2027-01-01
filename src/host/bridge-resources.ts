import { notice } from './language.ts'
import type { Context } from '@deepseek-ai/cordis'
import { scopeTarget, type Scoped } from '@deepseek-ai/dsh-scope'
import { ToolTimeline, type ToolScope, type ToolEvent } from './tool-activity.ts'
import type { SessionResources } from '../shared/bridge-session.ts'

import type { NativeEvidence } from '#bridge-acp'
import { quotaReport, type ManagerRow } from '../shared/manager.ts'
import { z } from 'zod'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { approval, toolRecord, toolTrace, type ToolTrace } from '../shared/tool-trace.ts'

const consumptionRecord = 'plugin:dsh-agent-bridge/consumption'
const tokens = z.int().nonnegative()
const measurement = z.strictObject({ turn: tokens, step: tokens, tokens })
declare module '@deepseek-ai/dsh-session' {
  interface PluginRecordMap {
    [toolRecord]: ToolTrace
    [consumptionRecord]: z.infer<typeof measurement>
  }
}

type Entry = {
  scope?: ToolScope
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
    entry.scope = scope
    delete entry.data.consumption
    entry.tools ??= new ToolTimeline()
    this.retain(sessionId, entry)
    return {
      ...this.record(scope, entry.tools),
      child: (taskId: string, cycle: number, parentTaskId?: string) =>
        this.record({ ...scope, taskId, cycle, ...(parentTaskId && { parentTaskId }) }, new ToolTimeline()),
    }
  }
  private record(scope: ToolScope, timeline: ToolTimeline) {
    const { sessionId } = scope
    const agent = this.ctx?.get('agents', false)?.get(sessionId as never)
    const receiver = scopeTarget({}, agent)
    const pending = new Map<string, ToolTrace>()
    const requests = new Map<string, symbol>()
    const saved = new Set<string>()
    let warned = false
    const persist = (trace: ToolTrace) => {
      if (agent?.session.id !== sessionId) return
      try {
        appendPluginRecord(agent.session, toolRecord, trace)
        saved.add('bridge:' + trace.callId)
      } catch {
        if (!warned) this.ctx?.logger.warn(notice(this.ctx, '无法保存工具轨迹。'))
        warned = true
      }
    }
    const tools = timeline.prompt(scope, (event, row, update) => {
      if (scope.turn !== undefined) {
        const durationMs = (update.rawOutput as { durationMs?: unknown } | null)?.durationMs
        const prior = pending.get(event.callId)
        const trace = toolTrace.safeParse({
          ...prior,
          callId: event.callId,
          turn: scope.turn,
          ...(scope.step !== undefined && { step: scope.step }),
          ...(scope.taskId && { taskId: scope.taskId, cycle: scope.cycle }),
          ...(scope.parentTaskId && { parentTaskId: scope.parentTaskId }),
          origin: event.origin,
          ...(event.hostResult && { hostResult: event.hostResult }),
          name: row.name,
          kind: event.kind,
          state: event.state,
          started: row.started,
          ...(Number.isSafeInteger(durationMs) && Number(durationMs) >= 0 && { durationMs }),
          ...(row.exit !== undefined && { exit: row.exit }),
        }).data
        if (trace) {
          persist(trace)
          if (
            trace.state === 'pending' ||
            trace.state === 'in_progress' ||
            trace.state === 'unknown' ||
            trace.approval?.decision === 'waiting'
          )
            pending.set(event.callId, trace)
          else pending.delete(event.callId)
        }
      }
      try {
        this.ctx?.emit(receiver, 'dsh-agent-bridge/tool-activity', event)
      } catch {
        // Observation cannot block a tool, change its result, or trigger a retry.
        this.ctx?.logger.warn(notice(this.ctx, '工具活动监听器出错。'))
      }
    })
    return {
      ...tools,
      settle() {
        tools.settle()
        for (const callId of requests.keys()) {
          const current = pending.get(callId)
          if (!current) continue
          const unresolved = { ...current, approval: approval.parse({ decision: 'unknown', via: 'unknown' }) }
          persist(unresolved)
          pending.set(callId, unresolved)
        }
        requests.clear()
      },
      link(id: string) {
        const ref = tools.link(id)
        return ref && saved.has(ref) ? ref : undefined
      },
      approval(call: Record<string, unknown>) {
        if (typeof call.toolCallId !== 'string') return
        if (!tools.link(call.toolCallId))
          tools.observe({ ...call, sessionUpdate: 'tool_call', status: 'pending' })
        const callId = tools.link(call.toolCallId)?.slice('bridge:'.length)
        if (!callId) return
        const row = pending.get(callId)
        if (!row) return
        const started = Date.now()
        const request = Symbol()
        requests.set(callId, request)
        const waiting = approval.parse({ decision: 'waiting', via: 'unknown' })
        const asked = { ...row, approval: waiting }
        pending.set(callId, asked)
        persist(asked)
        return (decision: string, via?: string) => {
          const current = pending.get(callId)
          if (!current || requests.get(callId) !== request) return
          requests.delete(callId)
          const decided = {
            ...current,
            approval: approval.parse({ decision, via, waitMs: Math.max(0, Date.now() - started) }),
          }
          pending.set(callId, decided)
          persist(decided)
        }
      },
    }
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
    const scope = entry?.runtime.deref() === runtime && entry.provider === provider ? entry.scope : undefined
    if (
      scope &&
      !scope.taskId &&
      scope.protocol !== 'acp' &&
      scope.turn !== undefined &&
      scope.step !== undefined &&
      current() &&
      item.consumption &&
      !data.consumption
    ) {
      const value = z
        .strictObject({
          turn: tokens.optional(),
          thread: tokens.optional(),
          reportedUsd: z.number().nonnegative().optional(),
        })
        .safeParse(item.consumption).data
      const agent = this.ctx?.get('agents', false)?.get(sid as never)
      if (value && agent?.session.id === sid) {
        data.consumption = value
        if (value.turn !== undefined) {
          try {
            appendPluginRecord(agent.session, consumptionRecord, {
              turn: scope.turn,
              step: scope.step,
              tokens: value.turn,
            })
          } catch {
            this.ctx?.logger.warn(notice(this.ctx, '本轮用量未能保存。'))
          }
        }
      }
    }
    const effort = item.effort as Record<string, unknown> | undefined
    if (valid(effort?.model) && valid(effort.requested))
      data.effort = {
        model: effort.model,
        requested: effort.requested,
        ...(valid(effort.confirmed) && { confirmed: effort.confirmed }),
      }
    if (typeof item.status === 'object' && item.status) {
      for (const key of ['skills', 'hooks', 'mcp', 'agents'] as const) {
        const state = (item.status as Record<string, unknown>)[key]
        if (state !== 'loading' && state !== 'partial' && state !== 'ready' && state !== 'unavailable')
          continue
        data.status = { ...data.status, [key]: state }
        if (state === 'unavailable' || state === 'loading') delete data[key]
      }
    }
    if (commands && !data.status?.skills) {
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
        .map((m) => ({
          name: String(m.name),
          status: states.has(m.status) ? String(m.status) : 'unknown',
          ...(Array.isArray(m.tools) && { tools: names(m.tools) }),
        }))
    this.retain(sid, { provider, runtime: new WeakRef(runtime), current, data, tools, scope })
  }
  quota(provider: string) {
    let identity: string | undefined
    let latest: ManagerRow['quota']
    const now = Date.now()
    for (const entry of this.entries.values()) {
      if (entry.provider !== provider || !entry.current() || !entry.scope || entry.scope.protocol === 'acp')
        continue
      const runtime = entry.runtime.deref() as
        { nativeAccess?(): { read(): NativeEvidence } | undefined } | undefined
      try {
        const report = runtime?.nativeAccess?.()?.read()
        if (!report?.identity || (identity && report.identity !== identity)) return
        identity = report.identity
        const quota = quotaReport.safeParse(report.quota).data
        if (quota && quota.at <= now && now - quota.at < 300000 && (!latest || quota.at > latest.at))
          latest = quota
      } catch {
        return
      }
    }
    if (!latest) return
    const windows = latest.windows.filter((w) => !w.reset || w.reset > now)
    if (windows.length) return { at: latest.at, windows }
  }
  read(sid: string, provider: string): SessionResources {
    const entry = this.entries.get(sid)
    const live = entry?.provider === provider && entry.runtime.deref() && entry.current()
    if (entry?.provider === provider && !live) this.entries.delete(sid)
    const result: SessionResources = live
      ? { ...entry.data, ...(entry.tools && { tools: entry.tools.list() }) }
      : {}
    const session = this.ctx?.get('agents', false)?.get(sid as never)?.session
    if (session?.id === sid) {
      const rows = new Map<string, number>()
      const latest = new Map<number, number>()
      for (const event of session.snapshotEvents()) {
        const record = pluginRecordOf(event)
        if (record?.type !== consumptionRecord) continue
        const value = measurement.safeParse(record.data).data
        if (!value) continue
        rows.set(value.turn + '/' + value.step, value.tokens)
        if (live && value.turn === entry.scope?.turn) latest.set(value.step, value.tokens)
      }
      const sum = (values: Map<string | number, number>) => [...values.values()].reduce((a, b) => a + b)
      if (rows.size && Number.isSafeInteger(sum(rows)))
        result.consumption = {
          ...result.consumption,
          ...(latest.size && { turn: sum(latest) }),
          session: sum(rows),
        }
    }
    return result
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
