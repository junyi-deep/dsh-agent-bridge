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
  prompt(scope: ToolScope, publish: (event: ToolEvent) => void) {
    const calls = new Map<string, ToolEvent>()
    const observe = (update: RecordValue, mcp?: { hostCallId?: string }) => {
      const id = update.toolCallId
      if (typeof id !== 'string' || !id || id.length > 512) return
      const prior = calls.get(id)
      const hostCallId = mcp?.hostCallId ?? prior?.hostCallId
      const origin = hostCallId ? 'dsh' : mcp ? 'mcp' : (prior?.origin ?? 'kernel')
      if (prior && terminal(prior.state) && prior.origin === origin) return
      const callId = prior?.callId ?? randomUUID()
      const row = this.observe({ ...update, toolCallId: callId }, Date.now(), origin)
      if (!row || (prior?.state === row.state && prior.kind === row.kind && prior.origin === origin)) return
      const event = Object.freeze({
        ...scope,
        callId,
        kind: row.kind,
        state: row.state,
        origin,
        ...(hostCallId && { hostCallId }),
      })
      calls.set(id, event)
      publish(event)
    }
    return {
      observe,
      settle() {
        for (const [toolCallId, item] of calls) {
          if (!terminal(item.state))
            observe({ sessionUpdate: 'tool_call', toolCallId, kind: item.kind, status: 'unknown' })
        }
        calls.clear()
      },
    }
  }
  observe(update: RecordValue, now = Date.now(), origin?: ToolEvent['origin']) {
    const id = update.toolCallId
    if (typeof id !== 'string' || !id || id.length > 512) return
    const previous = this.rows.get(id)
    if (previous && terminal(previous.state)) {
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
    if (kind === 'think') return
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
    const row: ToolActivity = {
      ...previous,
      ...(origin && { origin }),
      order: previous?.order ?? ++this.seq,
      kind,
      state,
      name: token(update.name, 80) ?? previous?.name ?? token(update.title, 60) ?? '',
      started: previous?.started ?? now,
      ...(terminal(state) && {
        duration: integer(output.durationMs) ?? Math.max(0, now - (previous?.started ?? now)),
      }),
      ...(paths.size && { count: paths.size, targets }),
      ...(program && commands.has(program) && { program }),
      ...(added + removed > 0 && { added, removed }),
      ...(code !== undefined && { exit: code }),
    }
    if (!previous && this.rows.size >= 64) this.rows.delete(this.rows.keys().next().value!)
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
}
export type ToolEvent = Readonly<
  ToolScope & {
    callId: string
    origin: 'kernel' | 'mcp' | 'dsh'
    kind: string
    state: string
    hostCallId?: string
  }
>
