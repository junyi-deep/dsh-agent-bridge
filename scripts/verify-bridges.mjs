import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'

// Exercise the shipped launcher and negotiated capabilities without credentials,
// network access or an installed CLI. Node runs the app-server fixture as a script.
export async function verifyBridge(root, name, version) {
  const cwd = await mkdtemp(join(tmpdir(), 'bridge-stdio-'))
  try {
    const claude = name === 'claude-agent-acp'
    if (!claude)
      await writeFile(
        join(cwd, 'app-server'),
        `
      require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
        const { id, method } = JSON.parse(line)
        if (id === undefined) return
        const result = method === 'initialize' ? { codexHome: process.cwd() } : { data: [], nextCursor: null }
        console.log(JSON.stringify({ jsonrpc: '2.0', id, result }))
      })
    `,
      )
    // On Windows the production Claude launcher accepts only native executables.
    // Invoke the bundle directly for the SDK's JavaScript fixture.
    const argv = claude
      ? [join(root, 'lib/bridges/claude-agent-acp.js')]
      : [join(root, 'lib/host/acp-run.js'), name]
    const child = spawn(process.execPath, argv, {
      cwd,
      env: {
        HOME: cwd,
        USERPROFILE: cwd,
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        CLAUDE_CODE_EXECUTABLE: fileURLToPath(new URL('../test/fixtures/claude-acp.js', import.meta.url)),
        ANTHROPIC_API_KEY: 'test-only',
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
        CODEX_PATH: process.execPath,
      },
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 15000,
      killSignal: 'SIGKILL',
    })
    const closed = once(child, 'close')
    const lines = createInterface({ input: child.stdout })
    try {
      let id = 0
      const resources = []
      const stream = lines[Symbol.asyncIterator]()
      async function request(method, params) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
        while (true) {
          const { done, value } = await stream.next()
          if (done) assert.fail(name + ' closed during ' + method)
          const response = JSON.parse(value)
          const labels = response.params?.update?._meta?.['dsh/resources']
          if (labels) resources.push(labels)
          if (response.id === id && !response.method) return response
        }
      }
      const { result } = await request('initialize', { protocolVersion: 1, clientCapabilities: {} })
      assert.equal(result?.agentInfo.version, version)
      assert.deepEqual(result._meta.steering, { supported: true, idleBehavior: 'promptRequired' })
      if (claude) {
        const session = await request('session/new', { cwd, mcpServers: [] })
        const sessionId = session.result?.sessionId
        assert.ok(sessionId)
        const prompt = [{ type: 'text', text: 'test' }]
        const idle = await request('_session/steering', {
          sessionId,
          prompt,
          _meta: { steering: { idleBehavior: 'promptRequired' } },
        })
        assert.deepEqual(idle.result, { outcome: 'promptRequired', reason: 'noRunningTurn' })
        const reply = await request('session/prompt', { sessionId, prompt })
        assert.match(reply.error?.message, /413.*MCP.*64/)
        assert.deepEqual(resources, [
          {
            agents: ['qa'],
            skills: ['test'],
            mcp: [
              { name: 'git', status: 'connected' },
              { name: 'redacted', status: 'unknown' },
            ],
          },
          { hookEvent: 'Stop' },
        ])
      }
    } finally {
      child.stdin.end()
      await closed
    }
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 4 })
  }
}
