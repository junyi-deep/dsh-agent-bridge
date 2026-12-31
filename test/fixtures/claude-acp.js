#!/usr/bin/env node
if (process.argv[2] === 'auth') {
  console.log(JSON.stringify({ loggedIn: true, authMethod: 'api_key' }))
  process.exit(0)
}
import readline from 'node:readline'
const send = (message) => console.log(JSON.stringify(message))
const emit = (message) => send({ session_id: 'test', uuid: crypto.randomUUID(), ...message })
const fallback =
  'Request too large (max 32MB). Accumulated images and attachments in the conversation pushed the request over the limit. Remove older images or compact the conversation.'
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  if (message.type === 'control_request') {
    send({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: message.request_id,
        response: {
          models: [{ value: 'model', displayName: 'example' }],
          commands: [],
          account: { apiKeySource: 'user' },
        },
      },
    })
  }
  if (message.type === 'user') {
    emit({
      type: 'system',
      subtype: 'init',
      agents: ['qa'],
      skills: ['test'],
      mcp_servers: [
        { name: 'git', status: 'connected', url: 'private-label' },
        { name: 'redacted', status: { env: 'sensitive' } },
        { name: { token: 'sensitive' }, status: 'connected' },
      ],
    })
    emit({ type: 'system', subtype: 'hook_started', hook_event: 'Stop', hook_name: 'private-label' })
    emit({
      type: 'assistant',
      error: 'invalid_request',
      message: { id: 'test', role: 'assistant', content: [{ type: 'text', text: fallback }] },
    })
    emit({ type: 'result', subtype: 'success', is_error: true, result: fallback, usage: {}, num_turns: 1 })
  }
})
