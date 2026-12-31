import { Readable, Writable } from 'node:stream'
import {
  agent,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type AgentContext,
  type ClientCapabilities,
  type McpServer,
} from '@agentclientprotocol/sdk/unstable'
import { ClaudeSession } from './claude.ts'
import { CodexSession } from './codex.ts'
import { failed, invalid, uuid } from './transport.ts'
import type { NativeSession } from './session.ts'

type Kernel = 'claude' | 'codex'
type Params = { cwd: string; mcpServers?: McpServer[]; sessionId?: string; cursorId?: string | null }

// ACP ends here. Only the DSH-facing connection speaks ACP. Each active
// native session owns its own CLI, MCP lease, callbacks and writer lock.
export function nativeAgent(kernel: Kernel, cli: string) {
  const active = new Map<string, NativeSession>()
  const pending = new Set<NativeSession>()
  let capabilities: ClientCapabilities = {}
  let closed = false
  function session(id: string) {
    const found = active.get(id)
    if (!found) throw invalid()
    return found
  }
  async function prepare(client: AgentContext, params: Params, action: 'new' | 'resume' | 'fork' | 'load') {
    const source = params.sessionId
    if (closed || (action !== 'new' && !uuid(source)) || (source && active.has(source) && action !== 'fork'))
      throw invalid()
    const Driver = kernel === 'claude' ? ClaudeSession : CodexSession
    const driver = new Driver({
      cli,
      client,
      capabilities,
      source,
      cwd: params.cwd,
      servers: params.mcpServers ?? [],
      fork: action === 'fork',
      replay: action === 'load',
      cursor: params.cursorId ?? undefined,
    })
    pending.add(driver)
    try {
      await driver.ready()
      if (closed || !driver.id || active.has(driver.id)) throw failed()
      active.set(driver.id, driver)
      return { sessionId: driver.id, configOptions: driver.configOptions }
    } catch (error) {
      await driver.close()
      throw error instanceof RequestError ? error : failed()
    } finally {
      pending.delete(driver)
    }
  }
  const app = agent()
    .onConnect((connection) => {
      connection.signal.addEventListener(
        'abort',
        () => {
          closed = true
          for (const driver of [...active.values(), ...pending]) void driver.close()
          active.clear()
        },
        { once: true },
      )
    })
    .onRequest('initialize', ({ params }) => {
      capabilities = params.clientCapabilities ?? {}
      return {
        protocolVersion: PROTOCOL_VERSION,
        agentInfo: {
          name: 'dsh-agent-bridge-' + kernel,
          version: '1.0.0',
          title: kernel === 'claude' ? 'Claude Code · Stream JSON' : 'Codex · App Server',
        },
        agentCapabilities: {
          loadSession: kernel === 'codex',
          promptCapabilities: { image: true, embeddedContext: true },
          mcpCapabilities: { http: true },
          sessionCapabilities: { resume: {}, close: {}, fork: {} },
        },
        authMethods: [],
      }
    })
    .onRequest('session/new', ({ client, params }) => prepare(client, params, 'new'))
    .onRequest('session/fork', ({ client, params }) => prepare(client, params, 'fork'))
    .onRequest('session/resume', async ({ client, params }) => {
      const { configOptions } = await prepare(client, params, 'resume')
      return { configOptions }
    })
    .onRequest('session/close', async ({ params }) => {
      await active.get(params.sessionId)?.close()
      active.delete(params.sessionId)
      return {}
    })
    .onRequest('session/set_config_option', ({ params }) =>
      session(params.sessionId).configure(params.configId, params.value),
    )
    .onRequest('session/prompt', ({ params }) => session(params.sessionId).prompt(params.prompt))
    .onNotification('session/cancel', ({ params }) => {
      const owners = [...active.values()].filter((driver) => driver.owns(params.sessionId))
      const driver = owners.length === 1 ? owners[0] : undefined
      if (driver) void driver.cancel(params.sessionId).catch(() => driver.close())
    })
  if (kernel === 'codex')
    app.onRequest('session/load', async ({ client, params }) => {
      const { configOptions } = await prepare(client, params, 'load')
      return { configOptions }
    })
  return app
}

export async function runNative(kernel: Kernel, cli: string) {
  const stream = ndJsonStream(
    Writable.toWeb(process.stdout),
    Readable.toWeb(process.stdin) as unknown as ReadableStream<Uint8Array>,
  )
  await nativeAgent(kernel, cli).connect(stream).closed
}
