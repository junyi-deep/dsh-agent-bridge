import { randomUUID } from 'node:crypto'
import type { ToolActivity } from '../shared/bridge-session.ts'
type RecordValue = Record<string, unknown>
function object(value: unknown): RecordValue {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : {}
}
function token(v: unknown, limit: number) {
  return typeof v === 'string' &&
    v.length <= limit &&
    /^[\p{L}\p{N}_.:-]+$/u.test(v) &&
    !/(?:sk-|gh[pousr]_|AKIA|eyJ[\w-]+\.|[a-z0-9]{30}|password|token|\.env\b|credentials|id_rsa)/i.test(v)
    ? v
    : undefined
}
function integer(n: unknown) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : undefined
}
const outcomes = ['completed', 'failed', 'cancelled', 'rejected', 'unknown']
const states = new Set(['pending', 'in_progress', ...outcomes])
const kinds = new Set([
  'read',
  'edit',
  'delete',
  'move',
  'search',
  'execute',
  'think',
  'fetch',
  'switch_mode',
  'other',
])
const terminal = (state: string) => outcomes.includes(state)
function correction(previous: string, status: unknown) {
  return previous === 'unknown' && typeof status === 'string' && status !== 'unknown' && terminal(status)
}
const commands = new Set([
  'ls',
  'pwd',
  'rg',
  'grep',
  'find',
  'cat',
  'git',
  'pnpm',
  'npm',
  'cargo',
  'node',
  'python',
  'python3',
  'go',
  'make',
  'curl',
  'bash',
  'pwsh',
  'sh',
  'zsh',
])
const files = (list: unknown) => (Array.isArray(list) ? list.slice(0, 64).map((v) => object(v).path) : [])

// Publish a bounded summary of the current connection. Never persist or return
// opaque service IDs, shell arguments, URLs, private paths, diffs or raw output.
export class ToolTimeline {
  private rows = new Map<string, ToolActivity>()
  private seq = 0
  prompt(scope: ToolScope, publish: (event: ToolEvent, row: ToolActivity, update: RecordValue) => void) {
    const calls = new Map<string, ToolEvent>()
    // Keep the bounded summary of open calls until their own receipt arrives.
    // The connection preview can evict a row while it is still running.
    const active = new Map<string, ToolActivity>()
    let settled = false
    const observe = (update: RecordValue, mcp?: Pick<ToolEvent, 'hostCallId' | 'hostResult'>) => {
      const id = update.toolCallId
      if (typeof id !== 'string' || !id || id.length > 512) return
      const prior = calls.get(id)
      if (settled && (!prior || !correction(prior.state, update.status))) return
      const hostCallId = mcp?.hostCallId ?? prior?.hostCallId
      const hostResult = mcp?.hostResult ?? prior?.hostResult
      const origin = hostCallId ? 'dsh' : mcp ? 'mcp' : (prior?.origin ?? 'kernel')
      if (
        prior &&
        terminal(prior.state) &&
        prior.origin === origin &&
        !correction(prior.state, update.status)
      )
        return
      const callId = prior?.callId ?? randomUUID()
      const row = this.observe({ ...update, toolCallId: callId }, Date.now(), origin, active.get(id))
      if (!row || (prior?.state === row.state && prior.kind === row.kind && prior.origin === origin)) return
      const event = Object.freeze({
        ...scope,
        callId,
        kind: row.kind,
        state: row.state,
        origin,
        ...(hostCallId && { hostCallId }),
        ...(hostResult && { hostResult }),
      })
      if (!terminal(row.state) || row.state === 'unknown') active.set(id, row)
      else active.delete(id)
      calls.set(id, event)
      publish(event, row, update)
    }
    return {
      observe,
      link(id: string) {
        const call = calls.get(id)
        return call?.turn ? 'bridge:' + call.callId : undefined
      },
      settle() {
        for (const [toolCallId, item] of calls) {
          if (!terminal(item.state))
            observe({ sessionUpdate: 'tool_call', toolCallId, kind: item.kind, status: 'unknown' })
        }
        settled = true
        for (const [id, call] of calls) if (call.state !== 'unknown') calls.delete(id)
      },
    }
  }
  observe(update: RecordValue, now = Date.now(), origin?: ToolEvent['origin'], pending?: ToolActivity) {
    const id = update.toolCallId
    if (typeof id !== 'string' || !id || id.length > 512) return
    const previous = this.rows.get(id) ?? pending
    if (previous && terminal(previous.state) && !correction(previous.state, update.status)) {
      if (origin && previous.origin !== origin) {
        const row = { ...previous, origin }
        this.rows.set(id, row)
        return row
      }
      return
    }
    if (!previous && update.sessionUpdate !== 'tool_call') return
    const input = object(update.rawInput),
      output = object(update.rawOutput)
    const kind =
      typeof update.kind === 'string' && kinds.has(update.kind) ? update.kind : (previous?.kind ?? 'other')
    const state =
      typeof update.status === 'string' && states.has(update.status)
        ? update.status
        : (previous?.state ?? 'pending')
    const program = typeof input.command === 'string' ? input.command.trim().split(/\s/, 1)[0] : undefined
    const paths = new Set(
      [
        input.file_path,
        input.path,
        ...files(update.locations),
        ...files(input.changes),
        ...files(update.content),
      ].filter((x): x is string => typeof x === 'string' && x.length <= 1024 && !x.includes('://')),
    )
    const targets = [...paths]
      .map((p) => token(p.split(/[\\/]/).pop(), 70))
      .filter((x): x is string => !!x)
      .slice(0, 3)
    const fields = Array.isArray(input.changes) ? input.changes.slice(0, 32) : []
    let added = 0,
      removed = 0
    for (const item of fields) {
      const diff = object(item).diff
      if (typeof diff !== 'string' || diff.length > 64000) continue
      for (const line of diff.split('\n')) {
        if (line.startsWith('+') && !line.startsWith('+++')) added++
        if (line.startsWith('-') && !line.startsWith('---')) removed++
      }
    }
    const code = integer(output.exitCode)
    const title = token(update.title, 60)
    const row: ToolActivity = {
      ...previous,
      ...(origin && { origin }),
      order: previous?.order ?? ++this.seq,
      kind,
      state,
      name: token(update.name, 80) ?? previous?.name ?? (title?.toLowerCase() === kind ? title : ''),
      started: previous?.started ?? now,
      ...(terminal(state) && {
        duration: integer(output.durationMs) ?? Math.max(0, now - (previous?.started ?? now)),
      }),
      ...(paths.size && { count: paths.size, targets }),
      ...(program && commands.has(program) && { program }),
      ...(added + removed > 0 && { added, removed }),
      ...(code !== undefined && { exit: code }),
    }
    if (!this.rows.has(id) && this.rows.size >= 64) this.rows.delete(this.rows.keys().next().value!)
    this.rows.set(id, row)
    return row
  }
  list() {
    return [...this.rows.values()].reverse()
  }
}

export type ToolScope = {
  sessionId: string
  provider: string
  protocol: 'acp' | 'stream-json' | 'app-server'
  turn?: number
  step?: number
  taskId?: string
  parentTaskId?: string
  cycle?: number
}
export type ToolEvent = Readonly<
  ToolScope & {
    callId: string
    origin: 'kernel' | 'mcp' | 'dsh'
    kind: string
    state: string
    hostCallId?: string
    hostResult?: 'completed' | 'failed'
  }
>
