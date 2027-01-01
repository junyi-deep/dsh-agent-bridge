import { Context } from '@deepseek-ai/cordis'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export async function verifyLifecycle(bridge) {
  const root = await mkdtemp(join(tmpdir(), 'bridge-test-'))
  const ctx = new Context()
  const registry = ctx.plugin(TypertRegistry)
  await registry
  const providers = new Set(['acp-lab'])
  let preference = 'zh-CN'
  const services = {
    settings: { describe: () => [{ ns: 'locale', value: { preference } }] },
    sessionProjections: {
      register() {
        return () => {}
      },
    },
    agents: { list: () => [] },
    tools: { register: () => () => {} },
    storageDomain: {
      open: async () => ({
        table() {
          return {}
        },
        close() {},
      }),
    },
    llm: {
      listProviders: () => Array.from(providers, (id) => ({ id })),
      registerAdapter([id]) {
        if (providers.has(id)) throw new Error('provider already registered')
        providers.add(id)
        return Object.assign(() => providers.delete(id), { replace() {} })
      },
    },
    subprocess: {},
    attachments: {},
    loader: { await: async () => {} },
    dshHomePath: (name) => join(root, name),
  }
  for (const id of new Set([...bridge.inject, ...Object.keys(services)]))
    if (id !== 'typert') ctx.provide(id, services[id] ?? {})
  ctx.accessor('invocation', {
    get: () => ({ peer: { principal: { kind: 'owner' }, signal: new AbortController().signal } }),
  })
  const env = { ...process.env }
  Object.assign(process.env, { HOME: root, USERPROFILE: root, LOCALAPPDATA: root, PATH: '' })
  try {
    for (let n = 0; n < 2; n++) {
      preference = n === 0 ? 'zh-CN' : 'en'
      const fiber = ctx.plugin(bridge, {
        kernels: { pi: { active: 'missing-account' } },
        agents: {
          'p-5c2abfba-4b51-46b6-8db7-1e5812236323': { name: 'Pi', command: 'pi-acp' },
          lab: { name: 'Conflicting', command: 'custom' },
          brokenEntry: { name: 'broken', command: 42, env: { TOKEN: 'never-log-me' } },
          backup: { name: 'Other', command: 'custom' },
        },
      })
      try {
        await fiber
        for (let i = 0; i < 30 && !providers.has('acp-backup'); i++) await delay(20)
        assert.deepEqual([...providers], ['acp-lab', 'acp-backup'])
        assert.ok(ctx.typert.local.get('agentBridge/manage'))
        assert.ok(ctx.typert.local.get('bridgeAcp/health'))
        const status = await ctx.agentBridgeRemote.manage({ action: 'list' })
        const detail = status.rows.find((row) => row.kernel === 'pi').detail
        if (preference === 'zh-CN') {
          assert.match(detail, /配置异常/)
          assert.match(status.error, /Conflicting.*占用/)
          assert.match(status.error, /配置无效/)
        } else {
          assert.match(detail, /Invalid kernel account settings/)
          assert.match(status.error, /Conflicting.*already in use/)
          assert.match(status.error, /1 invalid configuration paused/)
        }
        assert.doesNotMatch(status.error, /never-log-me|acp-lab|brokenEntry/i)
      } finally {
        await fiber.dispose()
      }
      assert.deepEqual(ctx.typert.local.list(), [])
      assert.deepEqual([...providers], ['acp-lab'])
    }
  } finally {
    for (const key of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'PATH']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
    await registry.dispose()
    await rm(root, { recursive: true, force: true })
  }
}
