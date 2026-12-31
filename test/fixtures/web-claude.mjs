// Synthetic Stream JSON peer. No shell invocation or model connection.
// Exercise one real, read-only DSH tool over the current prompt's MCP lease.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

const args = process.argv.slice(2)
if (args[0] === '--version') {
  console.log('2.1.358 (Claude Code)')
  process.exit(0)
}
if (args[0] === '--help') {
  console.log(
    '--input-format --output-format stream-json --include-partial-messages --permission-prompt-tool',
  )
  process.exit(0)
}
if (args[0] === 'auth' && args[1] === 'status') {
  console.log(JSON.stringify({ loggedIn: true }))
  process.exit(0)
}
if (!args.includes('--print')) process.exit(1)
const emit = (value) => console.log(JSON.stringify(value))
let servers
for await (const line of createInterface({ input: process.stdin })) {
  const { type, request_id, request, session_id } = JSON.parse(line)
  if (type === 'control_request') {
    if (request.subtype === 'mcp_set_servers') servers = request.servers
    emit({ type: 'control_response', response: { subtype: 'success', request_id, response: {} } })
  } else if (type === 'user') {
    appendFileSync(new URL('./claude-turns.jsonl', import.meta.url), '1\n')
    assert.equal(
      process.cwd(),
      fileURLToPath(new URL('./Documents/deepseek-harness/default-workspace', import.meta.url)),
    )
    const send = (type, block, extra) =>
      emit({ type, session_id, message: { role: type, content: [block] }, ...extra })
    send('assistant', { type: 'tool_use', name: 'Bash', id: 'shell', input: { command: 'false' } })
    send('user', { type: 'tool_result', tool_use_id: 'shell', is_error: true, content: 'exit 1' })

    const [server, { url }] = Object.entries(servers)[0]
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//)
    const client = new Client({ name: 'web-peer', version: '1' })
    try {
      await client.connect(new StreamableHTTPClientTransport(new URL(url)))
      const name = 'get_goal'
      assert((await client.listTools()).tools.some((tool) => tool.name === name))
      send('assistant', { type: 'tool_use', name: 'mcp__' + server + '__' + name, id: 'goal', input: {} })
      const result = await client.callTool({ name, arguments: {} })
      assert(!result.isError)
      send(
        'user',
        { type: 'tool_result', tool_use_id: 'goal', content: result.content },
        { tool_use_result: result },
      )
    } finally {
      await client.close()
    }
    emit({ type: 'result', session_id, subtype: 'success', result: 'Web Stream JSON reply' })
  }
}
