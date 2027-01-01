// Installed as an independent DSH plugin only in the disposable Web profile.
// Whitelist correlation data. Never record message contents, inputs or results.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
export const name = 'bridge-web-observer'
export function apply(ctx) {
  const record = (type, fields) =>
    appendFileSync(join(process.env.DSH_HOME, 'events.jsonl'), JSON.stringify({ type, ...fields }) + '\n')
  ctx.on('session/event', (session, event) => {
    if (event.type === 'agent/inbox/spliced' && event.data.target === 'next-turn') {
      const entry = {
        sessionId: session.id,
        added: event.data.inserted.length,
        removed: event.data.removedCount ?? 0,
        canceled: event.data.outcome === 'canceled',
      }
      appendFileSync(join(process.env.DSH_HOME, 'inbox.jsonl'), JSON.stringify(entry) + '\n')
    }
    if (
      [
        'turn/start',
        'turn/end',
        'user/message',
        'assistant/message',
        'tool/call',
        'tool/result',
        'plugin:dsh-agent-bridge/history',
      ].includes(event.type)
    )
      record(event.type, { sessionId: session.id, turn: event.data.turn })
  })
  for (const type of ['tools/pre-execute', 'tools/execute'])
    ctx.on(type, ({ callId }, next) => {
      record(type, { callId })
      return next()
    })
  ctx.on('tools/post-execute', ({ callId }, _result, next) => {
    record('tools/post-execute', { callId })
    return next()
  })
  ctx.on('tools/result', ({ callId }) => record('tools/result', { callId }))
  ctx.on(
    'dsh-agent-bridge/tool-activity',
    ({ sessionId, protocol, turn, callId, origin, state, hostCallId }) => {
      record('activity', { sessionId, protocol, turn, callId, origin, state, hostCallId })
    },
  )
}
