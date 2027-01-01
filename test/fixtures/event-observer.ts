import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-tools'

// Only public subscriptions. Never collect arguments, results or credentials.
export function eventObserver() {
  const events: { type: string; callId: string }[] = []
  const activity: {
    sessionId: string
    provider: string
    protocol: string
    turn?: number
    callId: string
    kind: string
    state: string
    origin: string
    hostCallId?: string
    hostResult?: string
  }[] = []
  const plugin = {
    name: 'bridge-test-event-observer',
    apply(ctx: Context) {
      ctx.on('dsh-agent-bridge/tool-activity', (event) => {
        activity.push(event)
      })
      ctx.on('tools/pre-execute', (exec, next) => {
        events.push({ type: 'tools/pre-execute', callId: exec.callId })
        return next()
      })
      ctx.on('tools/execute', (exec, next) => {
        events.push({ type: 'tools/execute', callId: exec.callId })
        return next()
      })
      ctx.on('tools/post-execute', (exec, _result, next) => {
        events.push({ type: 'tools/post-execute', callId: exec.callId })
        return next()
      })
      ctx.on('tools/result', (exec) => {
        events.push({ type: 'tools/result', callId: exec.callId })
      })
      ctx.on('session/event', (_session, event) => {
        if (event.type === 'tool/call') events.push({ type: event.type, callId: event.data.callId })
        if (event.type === 'tool/result')
          events.push({ type: event.type, callId: event.data.message.source.callId })
      })
    },
  }
  return { plugin, events, activity }
}
