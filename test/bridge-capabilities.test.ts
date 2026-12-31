import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { setImmediate as tick } from 'node:timers/promises'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { NativeHost } from '../src/host/runtime.ts'
import { engine } from '../src/shared/schema.ts'
import { registerBridgeCapabilities } from '../src/host/bridge-capabilities.ts'
import { profileEngine } from '../src/host/local-agents.ts'

test('custom profiles never implicitly claim the DSH execution route', () => {
  assert.equal(engine('acp-dsh'), 'external')
  assert.equal(engine('acp-unknown'), 'external')
  assert.equal(profileEngine('custom', { command: 'something' }), 'external')
  assert.equal(profileEngine('codex', { command: 'something' }), 'external')
  assert.equal(profileEngine('claude', { command: 'codex-acp' }), 'codex')
  assert.equal(profileEngine('custom', { command: 'something', runtime: 'codex' }), 'codex')
  assert.equal(profileEngine('custom', { command: '/opt/opencode' }), 'opencode')
  assert.equal(profileEngine('custom', { command: 'pi-acp' }), 'pi')
})

test('optional capability lifetime, dispatch guard and exact permission receipts on a live Cordis scope', async (t) => {
  const ctx = new Context()
  const provider = 'acp-dev'
  const events = [
    { type: 'user/message', time: 15, data: { id: 'message' } },
    { type: 'assistant/message', time: 19, data: { message: { content: [{ type: 'text', text: 'ok' }] } } },
    { type: 'turn/end', time: 24, data: { reason: { kind: 'completed' } } },
  ] as unknown as SessionEvent[]
  const session = { requestHeader: () => ({ config: { provider } }), snapshotEvents: () => events }
  const host = new NativeHost(ctx, new AbortController().signal)
  const services = {
    llm: { listProviders: () => [{ id: provider }] },
    sessions: { get: () => session },
    bridgeProfiles: { kind: () => 'codex' },
    sessionController: {
      list: async () => ({
        items: [
          {
            sessionId: 'sid',
            projections: { values: { modelSelection: { next: { provider, model: 'a' } } } },
          },
        ],
      }),
    },
    workspaceRegistry: {
      environments: {
        mainDirectory: (id: string) => {
          assert.equal(id, 'env')
          return '/work'
        },
      },
      list: () => [{ id: 'w', defaultEnvironmentId: 'env', sessionIds: ['sid'] }],
      archivedSessionIds: [],
    },
  }
  for (const [key, value] of Object.entries(services)) ctx.provide(key as never, value as never)
  let allowed = true,
    bound = provider,
    healthy = true,
    calls = 0
  const adapter = {
    name: 'fixture',
    apply(c: Context) {
      c.provide(
        'bridgeAcp' as never,
        {
          backendOf: async () => ({ state: 'established', provider: bound, acpBinding: true }),
          recoverySnapshot: async (dshSessionId: string) => ({
            dshSessionId,
            kind: healthy ? 'healthy' : 'outcome-unknown',
            provider: bound,
          }),
          auditTimeline: async (sessionId: string) => ({
            sessionId,
            snapshotHead: 1,
            entries: allowed ? [] : [{ kind: 'permission', status: 'deny', time: 20 }],
            hasMore: false,
          }),
        } as never,
      )
    },
  }
  const bridge = ctx.plugin({
    name: 'bridge-fixture',
    apply(c: Context) {
      registerBridgeCapabilities(c, {
        sync: async () => {
          calls++
        },
      })
    },
  })
  await bridge
  t.after(async () => {
    await bridge.dispose()
  })
  assert.equal(await host.canDispatch(provider, 'sid'), false)
  assert.equal(await host.canDispatch('account', 'sid'), true)
  assert.match((await host.catalog()).sessions[0]!.unavailable!, /Agent Bridge/)
  assert.equal((await host.result('sid', events, 'message', provider)).status, 'unknown')
  const adapterScope = ctx.plugin(adapter)
  await adapterScope
  await tick()
  const service = ctx.agentBridgeV1
  assert.equal((await host.catalog()).sessions[0]!.engine, 'codex')
  assert.equal(await host.canDispatch(provider, 'sid'), true)
  assert.equal(host.resolveSelection(provider, ['a', 'b']), 'dsh-acp:current-config')
  assert.equal(host.resolveSelection(provider, ['a', 'b'], 'missing'), undefined)
  assert.equal((await host.result('sid', events, 'message', provider)).status, 'completed')
  await service.syncChildren('sid')
  assert.equal(calls, 1)
  allowed = false
  assert.equal((await host.result('sid', events, 'message', provider)).status, 'failed')
  healthy = false
  assert.equal(await host.canDispatch(provider, 'sid'), false)
  assert.equal((await host.result('sid', events, 'message', provider)).status, 'unknown')
  healthy = true
  bound = 'acp-other'
  assert.equal(await host.canDispatch(provider, 'sid'), false)
  assert.equal((await host.result('sid', events, 'message', provider)).status, 'unknown')
  await adapterScope.dispose()
  await tick()
  assert.equal(await host.canDispatch(provider, 'sid'), false)
  assert.equal(service.describe(provider), undefined)
  bound = provider
  const restored = ctx.plugin(adapter)
  await restored
  await tick()
  assert.equal(await host.canDispatch(provider, 'sid'), true)
  await restored.dispose()
})

test('Bridge can wake a new ACP member through its own declared DSH services, then verify its first receipt', async () => {
  const { inject } = await import('../src/host/bridge.ts')
  const ctx = new Context()
  let awake = false
  let bound = false
  const provider = 'acp-claude'
  const events = [
    { type: 'user/message', time: 8, data: { id: 'first' } },
    { type: 'assistant/message', time: 9, data: { message: { content: [{ type: 'text', text: 'OK' }] } } },
    { type: 'turn/end', time: 10, data: { reason: { kind: 'completed' } } },
  ] as unknown as SessionEvent[]
  const session = {
    requestHeader: () => (bound ? { config: { provider } } : undefined),
    snapshotEvents: () => events,
  }
  const services: Record<string, unknown> = {
    llm: { listProviders: () => [{ id: provider }] },
    sessions: { get: () => (awake ? session : undefined) },
    workspaceRegistry: { archivedSessionIds: [] },
    sessionController: {
      resolveAgent: async () => {
        awake = true
        return { agent: { session } }
      },
    },
  }
  for (const key of inject) ctx.provide(key as never, (services[key] ?? {}) as never)
  ctx.provide(
    'bridgeAcp' as never,
    {
      backendOf: async () =>
        bound ? { state: 'established', provider, acpBinding: true } : { state: 'blank' },
      recoverySnapshot: async (dshSessionId: string) => ({ dshSessionId, kind: 'healthy', provider }),
      auditTimeline: async (sessionId: string) => ({
        sessionId,
        entries: [],
        snapshotHead: 1,
        hasMore: false,
        unreadableRecords: 0,
      }),
    } as never,
  )
  registerBridgeCapabilities(ctx, { sync: async () => {} })
  await tick()
  const host = new NativeHost(ctx, new AbortController().signal)
  assert.equal(await host.canDispatch(provider, 'new'), true)
  assert.equal(awake, true)
  assert.equal((await host.result('new', events, 'first', provider)).status, 'unknown')
  bound = true
  assert.equal((await host.result('new', events, 'first', provider)).status, 'completed')
})
