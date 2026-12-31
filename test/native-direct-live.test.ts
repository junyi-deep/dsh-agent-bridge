// Run explicitly with DSH_TEST_CLAUDE_BIN and/or DSH_TEST_CODEX_BIN.
// Invoke the built package exactly as a managed native profile would.
// The CLI process receives no parent environment except executable search
// paths and Windows system roots. All model traffic targets this fixture.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, type ServerResponse } from 'node:http'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { Readable, Writable } from 'node:stream'
import { once } from 'node:events'
import {
  client,
  ndJsonStream,
  type SessionNotification,
  type NewSessionResponse,
  type PromptResponse,
  type ForkSessionResponse,
} from '@agentclientprotocol/sdk/unstable'

const entry = fileURLToPath(new URL('../dist/agent-bridge/lib/host/acp-run.js', import.meta.url))
function message(res: ServerResponse, claude: boolean, invoke = false) {
  const id = 'msg_' + randomUUID()
  const text = 'bridge-local-answer'
  let sequence = 0
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const emit = (type: string, payload: object = {}) => {
    const data = { type, ...(!claude && { sequence_number: sequence++ }), ...payload }
    res.write('event: ' + type + '\ndata: ' + JSON.stringify(data) + '\n\n')
  }
  if (claude) {
    const start = {
      type: 'message',
      id,
      model: 'claude-sonnet-4-6',
      role: 'assistant',
      usage: { input_tokens: 8, output_tokens: 1 },
      content: [],
      stop_reason: null,
      stop_sequence: null,
    }
    emit('message_start', { message: start })
    emit('content_block_start', {
      index: 0,
      content_block: invoke
        ? { type: 'tool_use', id: 'toolu_fixture', name: 'mcp__dshteam_fixture__only_here', input: {} }
        : { type: 'text', text: '' },
    })
    emit('content_block_delta', {
      index: 0,
      delta: invoke ? { type: 'input_json_delta', partial_json: '{}' } : { type: 'text_delta', text },
    })
    emit('content_block_stop', { index: 0 })
    emit('message_delta', {
      delta: { stop_reason: invoke ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 2 },
    })
    emit('message_stop')
  } else {
    const response = {
      id: 'resp_' + randomUUID(),
      object: 'response',
      model: 'gpt-5.4',
      created_at: Math.floor(Date.now() / 1000),
    }
    const item = invoke
      ? {
          id: 'fc_fixture',
          type: 'function_call',
          namespace: 'mcp__dshteam_fixture',
          name: 'only_here',
          arguments: '{}',
          call_id: 'call_fixture',
          status: 'completed',
        }
      : {
          id,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text, annotations: [] }],
        }
    emit('response.created', { response: { ...response, status: 'in_progress', output: [] } })
    emit('response.output_item.added', {
      output_index: 0,
      item: { ...item, status: 'in_progress', ...(invoke ? { arguments: '' } : { content: [] }) },
    })
    if (invoke)
      emit('response.function_call_arguments.delta', { item_id: item.id, output_index: 0, delta: '{}' })
    else emit('response.output_text.delta', { item_id: id, output_index: 0, content_index: 0, delta: text })
    emit('response.output_item.done', { output_index: 0, item })
    emit('response.completed', {
      response: {
        ...response,
        status: 'completed',
        output: [item],
        usage: { input_tokens: 20, output_tokens: 1, total_tokens: 21 },
      },
    })
  }
  res.end()
}

for (const kernel of ['claude', 'codex'] as const) {
  const claude = kernel === 'claude'
  const executable = process.env[claude ? 'DSH_TEST_CLAUDE_BIN' : 'DSH_TEST_CODEX_BIN']
  if (!executable) continue
  test(
    kernel + ' built native route with isolated CLI, loopback model, restore and branch',
    { timeout: 90000 },
    async (t) => {
      assert.ok(isAbsolute(executable))
      const home = await mkdtemp(join(tmpdir(), 'dsh-bridge-direct-'))
      const cwd = join(home, 'project')
      const config = join(home, 'config')
      await Promise.all([mkdir(config), mkdir(cwd)])
      t.after(() => rm(home, { recursive: true, force: true, maxRetries: 5 }))
      const submitted: string[] = []
      const catalog: boolean[] = []
      let advertised = 0,
        approvals = 0,
        invoked = 0
      const server = createServer(async (req, res) => {
        if (req.method !== 'POST') {
          res.writeHead(405).end()
          return
        }
        const parts: Buffer[] = []
        try {
          for await (const part of req) parts.push(part)
        } catch (error) {
          if (req.destroyed) return
          throw error
        }
        const payload = JSON.parse(Buffer.concat(parts).toString())
        if (req.url === '/mcp') {
          if (!('id' in payload)) {
            res.writeHead(202).end()
            return
          }
          if (payload.method === 'tools/list') advertised++
          if (payload.method === 'tools/call') invoked++
          const result =
            payload.method === 'initialize'
              ? {
                  protocolVersion: payload.params.protocolVersion,
                  capabilities: { tools: {} },
                  serverInfo: { name: 'fixture', version: '1' },
                }
              : payload.method === 'tools/call'
                ? { content: [{ type: 'text', text: 'tool-license' }] }
                : {
                    tools: [
                      {
                        name: 'only_here',
                        description: 'Fixture',
                        inputSchema: { type: 'object', properties: {} },
                      },
                    ],
                  }
          res
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }))
          return
        }
        if (!req.url?.startsWith(claude ? '/v1/messages' : '/v1/responses')) {
          res.writeHead(404).end()
          return
        }
        const messages = claude ? payload.messages : payload.input
        const latest = messages?.findLast((m: { role: string }) => m.role === 'user')
        const text = JSON.stringify(latest?.content ?? '')
        const label = ['continue', 'first', 'branch', 'revoked'].find((s) =>
          text.includes('native-test-' + s),
        )
        const continuation = !claude && messages?.at(-1)?.type === 'function_call_output'
        if (label && !continuation) {
          submitted.push(label)
          catalog.push(JSON.stringify(payload.tools ?? []).includes('only_here'))
        }

        if (claude && !payload.stream) {
          res.writeHead(200, { 'content-type': 'application/json' }).end(
            JSON.stringify({
              type: 'message',
              id: 'msg_' + randomUUID(),
              model: 'claude-sonnet-4-6',
              role: 'assistant',
              usage: { input_tokens: 1, output_tokens: 1 },
              content: [{ type: 'text', text: 'title' }],
              stop_reason: 'end_turn',
              stop_sequence: null,
            }),
          )
        } else message(res, claude, !continuation && label === 'branch' && !text.includes('tool_result'))
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      t.after(() => {
        server.closeAllConnections()
        server.close()
      })
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      const base = 'http://127.0.0.1:' + address.port
      if (!claude)
        await writeFile(
          join(config, 'config.toml'),
          [
            'model="gpt-5.4"',
            'model_provider="fixture"',
            '[model_providers.fixture]',
            'name="Local fixture"',
            'base_url="' + base + '/v1"',
            'wire_api="responses"',
            '[projects.' + JSON.stringify(cwd) + ']',
            'trust_level="trusted"',
            '',
          ].join('\n'),
        )
      const env = {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        COMSPEC: process.env.COMSPEC,
        HOME: home,
        USERPROFILE: home,
        TMPDIR: home,
        TEMP: home,
        TMP: home,
        CLAUDE_CONFIG_DIR: config,
        CODEX_HOME: config,
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        ENABLE_TOOL_SEARCH: 'false',
        ...(claude
          ? { CLAUDE_CODE_EXECUTABLE: executable, ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: 'test-only' }
          : { CODEX_PATH: executable, OPENAI_BASE_URL: base + '/v1', OPENAI_API_KEY: 'test-only' }),
      }
      const proc = spawn(
        process.execPath,
        [entry, claude ? 'claude-agent-acp' : 'codex-acp', '--dsh-bridge=native:default'],
        { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] },
      )
      const exited = once(proc, 'close')
      const notices: SessionNotification[] = []
      const rpc = client()
        .onNotification('session/update', ({ params }) => {
          notices.push(params)
        })
        .onRequest('session/request_permission', ({ params }) => {
          if (params.toolCall.name === (claude ? 'mcp__dshteam_fixture__only_here' : 'only_here')) {
            approvals++
            return { outcome: { outcome: 'selected', optionId: 'yes' } }
          }
          return { outcome: { outcome: 'cancelled' } }
        })
        .connect(
          ndJsonStream(
            Writable.toWeb(proc.stdin),
            Readable.toWeb(proc.stdout) as unknown as ReadableStream<Uint8Array>,
          ),
        )
      t.after(async () => {
        proc.stdin.end()
        const force = setTimeout(() => proc.kill('SIGKILL'), 5000)
        await exited
        clearTimeout(force)
        rpc.close()
      })
      const agent = rpc.agent
      const init = await agent.request('initialize', {
        protocolVersion: 1,
        clientCapabilities: { session: { cursors: {}, compaction: {} }, subagents: {} },
      })
      assert.equal(init.agentInfo?.name, 'dsh-agent-bridge-' + kernel)
      const opts = {
        cwd,
        mcpServers: [{ type: 'http' as const, name: 'dshteam_fixture', url: base + '/mcp', headers: [] }],
      }
      const initial = await agent.request<NewSessionResponse>('session/new', { cwd, mcpServers: [] })
      const sessionId = initial.sessionId
      const ask = async (sid: string, label: string) => {
        notices.length = 0
        const result = await agent.request<PromptResponse>('session/prompt', {
          sessionId: sid,
          prompt: [{ type: 'text', text: 'native-test-' + label }],
        })
        assert.equal(result.stopReason, 'end_turn')
        const answer = notices
          .flatMap((n) =>
            n.sessionId === sid &&
            n.update.sessionUpdate === 'agent_message_chunk' &&
            n.update.content.type === 'text'
              ? [n.update.content.text]
              : [],
          )
          .join('')
        assert.equal(answer, 'bridge-local-answer')
        return notices.map((n) => n.update).find((u) => u.sessionUpdate === 'cursor_update')?.cursorId
      }
      const cursorId = await ask(sessionId, 'first')
      assert.ok(cursorId)
      await agent.request('session/close', { sessionId })
      await agent.request('session/resume', { ...opts, sessionId })
      await ask(sessionId, 'continue')
      await agent.request('session/close', { sessionId })
      const fork = await agent.request<ForkSessionResponse>('session/fork', { ...opts, sessionId, cursorId })
      assert.notEqual(fork.sessionId, sessionId)
      await ask(fork.sessionId, 'branch')
      await agent.request('session/close', { sessionId: fork.sessionId })
      {
        assert.equal(approvals, 1, 'One approval for the fixture tool')
        assert.equal(invoked, 1, 'One authorized MCP call')
        assert.ok(
          notices.some(
            (n) => n.update.sessionUpdate === 'tool_call_update' && n.update.status === 'completed',
          ),
        )
      }
      assert.ok(advertised > 0, 'The native CLI must query the session MCP lease')
      await agent.request('session/resume', { cwd, mcpServers: [], sessionId: fork.sessionId })
      await ask(fork.sessionId, 'revoked')
      await agent.request('session/close', { sessionId: fork.sessionId })
      assert.deepEqual(submitted, ['first', 'continue', 'branch', 'revoked'])
      assert.deepEqual(catalog, [false, true, true, false])
    },
  )
}
