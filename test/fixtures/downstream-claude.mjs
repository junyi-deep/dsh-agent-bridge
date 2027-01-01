// Called by the Web fixture only after verifying the disposable workspace path.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, writeFileSync } from 'node:fs'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

export async function exercise({ send, emit, message, session_id, servers }) {
  const task = JSON.stringify(message.content).match(/kernel-(ok|fail|write)/)?.[1]
  const begin = (name, id, input) => send('assistant', { type: 'tool_use', name, id, input })
  if (task === 'write') {
    const file_path = 'kernel.txt'
    begin('Write', 'write', { file_path, content: 'after' })
    writeFileSync(file_path, 'after')
    send('user', { type: 'tool_result', tool_use_id: 'write', content: 'written' })
    const [server, { url }] = Object.entries(servers)[0]
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//)
    const client = new Client({ name: 'downstream-peer', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      for (const name of ['read', 'write']) {
        const input = { file_path: 'host.txt', ...(name === 'write' && { content: 'after' }) }
        const id = 'host-' + name
        begin('mcp__' + server + '__' + name, id, input)
        const result = await client.callTool({ name, arguments: input })
        assert(!result.isError)
        send(
          'user',
          { type: 'tool_result', tool_use_id: id, content: result.content },
          { tool_use_result: result },
        )
      }
    } finally {
      await client.close()
    }
  } else if (task) {
    const command = task === 'ok' ? 'printf PROOF42' : 'printf PROOF42; exit 7'
    begin('Bash', 'shell', { command })
    const { status, stdout } = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
    appendFileSync(new URL('./outcomes', import.meta.url), JSON.stringify({ status, stdout }) + '\n')
    send('user', { type: 'tool_result', tool_use_id: 'shell', is_error: status !== 0, content: stdout })
  }
  // All three review cases get identical assistant text, even without a command.
  const text = task === 'write' ? 'Writes complete' : 'PROOF42'
  emit({
    type: 'assistant',
    session_id,
    message: { id: 'answer', content: [{ type: 'text', text }] },
  })
  emit({ type: 'result', session_id, subtype: 'success', result: text })
}
