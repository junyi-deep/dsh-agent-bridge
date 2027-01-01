import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

export const name = 'bridge-downstream-probe'
export const inject = ['llm']
class Model extends LlmAdapter {
  async listModels(provider) {
    return [{ provider, id: 'fixture', name: 'Fixture model' }]
  }
  async *stream({ messages, purpose }) {
    // macOS cannot nest the host command sandbox inside check-web's sandbox-exec.
    // These fixed commands still require manual-mode approval in the test UI.
    const permission = {
      sandbox_permissions: 'danger-full-access',
      justification: 'Print hardcoded probe value inside isolated profile',
    }
    const text = 'PROOF42'
    const msg = messages.findLast((m) => m.role === 'user' && /host-|no-tool/.test(JSON.stringify(m.content)))
    const input = JSON.stringify(msg?.content || '')
    const latest = messages.slice(messages.lastIndexOf(msg) + 1)
    let tool
    if (!purpose && !latest.some((m) => m.role === 'tool')) {
      if (input.includes('host-ok')) tool = ['bash', { ...permission, command: 'printf PROOF42' }]
      if (input.includes('host-fail')) tool = ['bash', { ...permission, command: 'printf PROOF42; exit 7' }]
    }
    const block = tool
      ? { type: 'tool-call', id: randomUUID(), name: tool[0], arguments: JSON.stringify(tool[1]) }
      : { type: 'text', text }
    yield { type: 'block-start', index: 0, blockType: block.type }
    yield tool
      ? { type: 'tool-call-delta', index: 0, id: block.id, name: block.name, argumentsDelta: block.arguments }
      : { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block }
    yield { type: 'finish', reason: { kind: tool ? 'tool-calls' : 'stop' } }
  }
}
export function apply(ctx) {
  ctx.on('session/event', (s, e) => {
    if (e.type === 'job/settled' || e.type === 'tool/result')
      appendFileSync(
        join(process.env.DSH_HOME, 'probe.jsonl'),
        JSON.stringify({
          sessionId: s.id,
          seq: e.seq,
          type: e.type,
          start: e.data.startedAt,
          end: e.data.finishedAt,
          error: e.data.message?.isError,
        }) + '\n',
      )
  })
  ctx.llm.registerAdapter(['fixture'], new Model())
}
