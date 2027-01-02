// Synthetic Stream JSON peer. No model connection. The default Web run uses no shell.
// Exercise one real, read-only DSH tool over the current prompt's MCP lease.
import assert from 'node:assert/strict'
import { appendFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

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
let effort = 'medium',
  mode = 'default'
for await (const line of createInterface({ input: process.stdin })) {
  const { type, request_id, request, session_id, message } = JSON.parse(line)
  if (type === 'control_request') {
    if (request.subtype === 'mcp_set_servers') servers = request.servers
    if (request.subtype === 'apply_flag_settings') effort = request.settings.effortLevel
    if (request.subtype === 'set_permission_mode') mode = request.mode
    const response =
      request.subtype === 'initialize'
        ? {
            current_permission_mode: mode,
            commands: [{ name: 'fixture-help', description: 'Web command directory fixture' }],
            models: [
              {
                value: 'default',
                displayName: 'Claude test',
                supportsEffort: true,
                supportedEffortLevels: ['medium', 'high'],
              },
            ],
          }
        : request.subtype === 'get_settings'
          ? { applied: { effort } }
          : { mode }
    emit({ type: 'control_response', response: { subtype: 'success', request_id, response } })
  } else if (type === 'user') {
    appendFileSync(new URL('./claude-mode.jsonl', import.meta.url), JSON.stringify(mode) + '\n')
    appendFileSync(new URL('./claude-turns.jsonl', import.meta.url), '1\n')
    appendFileSync(new URL('./effort.jsonl', import.meta.url), JSON.stringify(effort) + '\n')
    assert.equal(
      process.cwd(),
      fileURLToPath(new URL('./Documents/deepseek-harness/default-workspace', import.meta.url)),
    )
    const send = (type, block, extra) =>
      emit({ type, session_id, message: { role: type, content: [block] }, ...extra })
    if (args.includes('--downstream-probe')) {
      const { exercise } = await import('./downstream-claude.mjs')
      await exercise({ send, emit, message, session_id, servers })
      continue
    }
    send('assistant', { type: 'tool_use', name: 'Bash', id: 'shell', input: { command: 'false' } })
    send('user', { type: 'tool_result', tool_use_id: 'shell', is_error: true, content: 'exit 1' })

    const [server, { url }] = Object.entries(servers)[0]
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\//)
    // Discovery, auth and model probes never use MCP. Keep setup independent
    // of the time it takes a cold test machine to load the SDK.
    const { Client } = await import('@modelcontextprotocol/sdk/client/index.js')
    const { StreamableHTTPClientTransport } =
      await import('@modelcontextprotocol/sdk/client/streamableHttp.js')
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
    emit({
      type: 'assistant',
      session_id,
      message: {
        id: 'answer',
        content: [{ type: 'text', text: 'Web Stream JSON reply' }],
        usage: { input_tokens: 15000, cache_read_input_tokens: 500, cache_creation_input_tokens: 0, output_tokens: 100 },
      },
    })
    emit({
      type: 'result',
      session_id,
      subtype: 'success',
      result: 'Web Stream JSON reply',
      modelUsage: { claude: { contextWindow: 200000 } },
    })
  }
}
