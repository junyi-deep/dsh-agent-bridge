// Installed as an independent DSH plugin only in the disposable Web profile.
// Whitelist correlation data. Never record message contents, inputs or results.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
export const name = 'bridge-web-observer'
export function apply(ctx) {
  const record = (type, fields) =>
    appendFileSync(join(process.env.DSH_HOME, 'events.jsonl'), JSON.stringify({ type, ...fields }) + '\n')
  ctx.on('session/event', (session, event) => {
    if (
      ['turn/start', 'turn/end', 'user/message', 'assistant/message', 'tool/call', 'tool/result'].includes(
        event.type,
      )
    )
      record(event.type, { sessionId: session.id, turn: event.data.turn })
  })
  ctx.on('tools/result', ({ callId }) => record('tools/result', { callId }))
  ctx.on('dsh-agent-bridge/tool-activity', ({ sessionId, protocol, turn, callId, origin, state }) => {
    record('activity', { sessionId, protocol, turn, callId, origin, state })
  })
}
