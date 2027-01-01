import { Context } from '@deepseek-ai/cordis'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { BridgeResources } from '../src/host/bridge-resources.ts'
import { sessionRequest, sessionResources } from '../src/shared/bridge-session.ts'
const { claudeResources, codexResources } = await import(
  new URL('../scripts/acp-resources.mjs', import.meta.url).href
)

test('only resource labels leave the native adapters, never launch settings or hook commands', () => {
  const original = {
    agents: ['Explore', 'qa'],
    skills: ['work'],
    mcp_servers: [{ name: 'git', status: 'connected', env: { irrelevant: 'private' } }],
    tools: ['private'],
  }
  assert.deepEqual(claudeResources(original), {
    agents: ['Explore', 'qa'],
    skills: ['work'],
    mcp: [{ name: 'git', status: 'connected' }],
  })
  assert.deepEqual(claudeResources({ subtype: 'hook_started', hook_event: 'Stop', hook_name: 'private' }), {
    hookEvent: 'Stop',
  })
  assert.deepEqual(
    codexResources('servers', [{ name: 'git', runtimeStatus: 'ready', tools: { private: {} } }]),
    { mcp: [{ name: 'git', status: 'ready' }] },
  )
  assert.deepEqual(
    codexResources('hooks', { data: [{ hooks: [{ eventName: 'PreToolUse', command: 'private' }] }] }),
    { hooks: ['PreToolUse'] },
  )
  assert.deepEqual(
    codexResources('agents', { config: { agents: { max_depth: 5, editor: { description: 'private' } } } }),
    { agents: ['editor'] },
  )
})

test('live resources are bounded, isolated by provider, and discarded when their runtime is retired', () => {
  const catalog = new BridgeResources(),
    rt = {},
    sid = 'alpha',
    provider = 'acp-codex'
  let current = true
  const observe = (data: unknown) =>
    catalog.observe(sid, provider, rt, () => current, { _meta: { 'dsh/resources': data } })
  observe({
    hooks: ['Write', 'Write', 'https://invalid', 'line\nbreak'],
    mcp: [{ name: 'git', status: 'private', path: '/secret' }, null],
    env: 'private',
  })
  catalog.observe(sid, provider, rt, () => current, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [{ name: '$qa' }, { name: 'help' }],
  })
  observe({ hookEvent: 'Stop', permissionIssue: 'unsupported' })
  assert.deepEqual(sessionResources.parse(catalog.read(sid, provider)), {
    skills: ['qa'],
    mcp: [{ name: 'git', status: 'unknown' }],
    hooks: ['Write'],
    observed: ['Stop'],
    permissionIssue: 'unsupported',
  })
  assert.deepEqual(catalog.read('other', provider), {})
  assert.deepEqual(catalog.read(sid, 'acp-claude'), {})
  current = false
  assert.deepEqual(catalog.read(sid, provider), {})
  current = true
  assert.deepEqual(catalog.read(sid, provider), {})
  observe({ agents: ['first'] })
  catalog.observe(sid, provider, {}, () => true, { _meta: { 'dsh/resources': { agents: ['second'] } } })
  assert.deepEqual(catalog.read(sid, provider), { agents: ['second'] })
  assert.equal(
    sessionRequest.safeParse({ sid, provider, action: 'cancel', child: 'x', path: '/secret' }).success,
    false,
  )
})

test('Codex command refresh clears removed skills only on the bound Codex profile', () => {
  const provider = 'acp-p-6d81495f-8792-4f67-b53e-097320ff290a'
  const ctx = new Context()
  ctx.provide('bridgeProfiles', {
    lookup: (route: string) => (route === provider ? { kernel: 'codex', available: true } : undefined),
  } as never)
  const catalog = new BridgeResources(ctx)
  for (const route of [provider, 'acp-codex']) {
    const runtime = {}
    catalog.observe('s', route, runtime, () => true, { _meta: { 'dsh/resources': { skills: ['qa'] } } })
    catalog.observe('s', route, runtime, () => true, {
      sessionUpdate: 'available_commands_update',
      availableCommands: [{ name: 'help' }],
    })
    assert.deepEqual(catalog.read('s', route).skills, route === provider ? [] : ['qa'])
  }
})

test('a command-only preview never confirms an empty skill directory or grant', () => {
  const ctx = new Context()
  ctx.provide('bridgeProfiles', { lookup: () => ({ kernel: 'codex' }) } as never)
  const catalog = new BridgeResources(ctx)
  const runtime = {}
  const observe = (raw: unknown) =>
    catalog.observe('s', 'acp-codex', runtime, () => true, { _meta: { 'dsh/resources': raw } })
  const read = () => sessionResources.parse(catalog.read('s', 'acp-codex'))
  observe({ status: { skills: 'loading', mcp: 'loading' } })
  catalog.observe('s', 'acp-codex', runtime, () => true, {
    sessionUpdate: 'available_commands_update',
    availableCommands: [{ name: 'compact' }],
  })
  assert.equal(read().skills, undefined)
  observe({
    status: { mcp: 'partial' },
    mcp: [{ name: 'repo', status: 'ready', tools: ['list', 'https://private'], authorized: true }],
  })
  assert.deepEqual(read().mcp, [{ name: 'repo', status: 'ready', tools: ['list'] }])
  assert.deepEqual(read().status, { skills: 'loading', mcp: 'partial' })
  observe({ status: { skills: 'ready' }, skills: [] })
  assert.deepEqual(read().skills, [])
})

test('verified DSH consumption survives eviction and never adds the pre-import thread total or a duplicate', async (t) => {
  const { freshSession } = await import('./fixtures/session.ts')
  const ctx = new Context()
  const session = await freshSession(t, ctx, 'consumption')
  ctx.provide('agents', { get: () => ({ session }) } as never)
  let catalog = new BridgeResources(ctx)
  const runtime = {}
  const provider = 'acp-codex'
  const read = () => catalog.read(session.id, provider).consumption
  for (const turn of [1, 2]) {
    const prompt = catalog.prompt(
      { sessionId: session.id, provider, protocol: 'app-server', turn, step: 1 },
      runtime,
      () => true,
    )
    const measure = () =>
      catalog.observe(session.id, provider, runtime, () => true, {
        _meta: { 'dsh/resources': { consumption: { turn: 20, thread: 1000 + 20 * turn } } },
      })
    measure()
    measure()
    prompt.settle()
  }
  assert.deepEqual(read(), { turn: 20, thread: 1040, session: 40 })
  catalog = new BridgeResources(ctx)
  assert.deepEqual(read(), { session: 40 })
  catalog.prompt({ sessionId: session.id, provider, protocol: 'acp', turn: 3, step: 1 }, runtime, () => true)
  catalog.observe(session.id, provider, runtime, () => true, {
    _meta: { 'dsh/resources': { consumption: { turn: 9000 } } },
  })
  assert.deepEqual(read(), { session: 40 })
})

test('account details omit stale windows, unrelated routes and conflicting live identities', () => {
  const catalog = new BridgeResources()
  const provider = 'acp-codex'
  const at = Date.now()
  const windows = [
    { minutes: 300, remaining: 15 },
    { minutes: 10080, remaining: 80, reset: at - 1000 },
  ]
  const publish = (sessionId: string, identity: string) =>
    catalog.prompt(
      { sessionId, provider, protocol: 'app-server' },
      { nativeAccess: () => ({ read: () => ({ identity, quota: { at, windows } }) }) },
      () => true,
    )
  publish('one', 'a')
  assert.deepEqual(catalog.quota(provider), { at, windows: [windows[0]] })
  assert.equal(catalog.quota('acp-other'), undefined)
  publish('two', 'b')
  assert.equal(catalog.quota(provider), undefined)
})
