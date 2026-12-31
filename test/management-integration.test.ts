import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { marketBridge } from '../src/client/market.ts'
import { ToolTimeline } from '../src/host/tool-activity.ts'
import { BridgeResources } from '../src/host/bridge-resources.ts'
import { ContextBudgets, aboveBudget } from '../src/host/context-budget.ts'
import { attachProfile, parseLaunch, profileFor, resolvedProfile } from '../src/host/managed-profiles.ts'
import { launchAgent } from '../src/host/acp-defaults.ts'
import { profileId } from '../src/shared/profiles.ts'
import type { ManagerRow } from '../src/shared/manager.ts'
import { sessionRequest, sessionResources } from '../src/shared/bridge-session.ts'
import type { BridgeRuntimeView } from '../src/host/bridge-runtime.ts'

const row: ManagerRow = {
  kernel: 'codex',
  revision: 'initial',
  auth: 'unknown',
  route: 'native',
  active: 'default',
  accounts: [{ id: 'default', label: 'Local', provider: 'default' }],
  network: 'unknown',
  installation: 'external',
}
const account = '00112233-4455-4677-8899-aabbccddeeff'

test('attach respects custom profiles, account identity, protocol and explicit PATH', () => {
  const legacy = { ...row, route: 'acp' as const }
  const base = profileFor(legacy)
  assert.equal(profileId(legacy), 'codex')
  const existing = { agents: { codex: base } }
  assert.equal(attachProfile(existing, legacy), existing)
  for (const custom of [{ env: { CODEX_HOME: 'custom' } }, { runtime: 'claude' }, { args: ['--extra'] }]) {
    assert.throws(() => attachProfile({ agents: { codex: { ...base, ...custom } } }, legacy))
  }
  const newRow = {
    ...row,
    active: account,
    accounts: [...row.accounts, { id: account, label: 'Test', provider: 'isolated' as const }],
  }
  const id = profileId(newRow)
  assert.equal(id, 'codex-native-account-' + account)
  const attached = attachProfile(existing, newRow)
  assert.deepEqual(Object.keys(attached.agents as object), ['codex', id])
  const native = { env: {}, args: [] as readonly string[], ...profileFor(row) }
  assert.equal(resolvedProfile('codex-native', native), native)
  assert.notEqual(resolvedProfile(id, native).command, native.command)
  assert.notEqual(resolvedProfile('claude-native', native).command, native.command)
  assert.notEqual(resolvedProfile('codex', native).command, native.command)
  assert.deepEqual(parseLaunch(native.args), { route: 'native', account: 'default' })
  for (const bad of [['--dsh-bridge=native:../../other'], ['--dsh-bridge=native:default', 'other']])
    assert.throws(() => parseLaunch(bad))
  for (const command of ['claude-agent-acp', 'codex-acp', 'pi-acp']) {
    const launch = launchAgent({ args: [], env: { PATH: '' }, command })
    assert.equal(Reflect.get(launch.env, 'DSH_BRIDGE_EXPLICIT_PATH'), '1')
    assert.equal(
      Reflect.get(launchAgent({ args: [], env: {}, command }).env, 'DSH_BRIDGE_EXPLICIT_PATH'),
      undefined,
    )
  }
  assert.deepEqual(profileFor({ ...row, kernel: 'agy' }), {
    name: 'Antigravity',
    command: 'agy',
    args: ['acp', '--stdio'],
    runtime: 'antigravity',
  })
})

test('Market exposes only allowlisted status, propagates a failed scan and opens the selected page', async () => {
  const log: string[] = []
  let ok = true
  const api = marketBridge(
    {
      async manage(request) {
        assert.deepEqual(request, { action: 'list' })
        return {
          ok: true as const,
          value: { rows: [{ ...row, detail: 'private', busy: 'status' as const }] },
        }
      },
      async scanAgents() {
        if (!ok) throw Error('offline')
        return { ok: true as const, value: [] }
      },
    },
    { open: (page) => log.push(page) },
    () => log.push('refresh'),
  )
  assert.deepEqual(await api.status(), [
    { kernel: 'codex', installation: 'external', route: 'native', auth: 'unknown', busy: true },
  ])
  api.open()
  api.open('history')
  await api.refresh()
  ok = false
  await assert.rejects(api.refresh())
  assert.deepEqual(log, ['settings', 'history', 'refresh'])
})

test('activity joins partial updates, limits memory and excludes command arguments, secrets, paths and diffs', () => {
  const timeline = new ToolTimeline()
  const call = {
    sessionUpdate: 'tool_call',
    toolCallId: 'private',
    kind: 'edit',
    title: 'Edit',
    status: 'in_progress',
    rawInput: {
      command: 'git diff private',
      changes: [{ path: '/private/index.js', diff: '@@\n-old\n+private\n+new' }],
    },
    locations: [{ path: 'C:\\private\\.env' }, { path: 'https://private' }],
  }
  timeline.observe(call, 10)
  timeline.observe(
    {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'private',
      status: 'completed',
      rawOutput: { exitCode: 0, result: 'private' },
    },
    29,
  )
  timeline.observe(call, 30)
  assert.deepEqual(timeline.list(), [
    {
      order: 1,
      started: 10,
      kind: 'edit',
      name: 'Edit',
      state: 'completed',
      targets: ['index.js'],
      count: 2,
      program: 'git',
      duration: 19,
      exit: 0,
      added: 2,
      removed: 1,
    },
  ])
  for (let n = 0; n < 70; n++) timeline.observe({ ...call, toolCallId: String(n) })
  assert.equal(timeline.list().length, 64)
  const resources = new BridgeResources()
  let live = true
  const runtime = {}
  resources.observe('sid', 'acp-a', runtime, () => live, call)
  assert.equal(sessionResources.parse(resources.read('sid', 'acp-a')).tools?.length, 1)
  assert.deepEqual(resources.read('sid', 'acp-b'), {})
  live = false
  assert.deepEqual(resources.read('sid', 'acp-a'), {})
})

test('auto compaction is per-session opt-in, owner-only, once per crossing, and rechecks a stale turn', async () => {
  const state: BridgeRuntimeView = {
    turn: 'finished',
    compact: true,
    steering: false,
    followup: 'none',
    usage: { used: 80, size: 100 },
  }
  for (const patch of [
    { compact: false },
    { turn: 'stopping' as const },
    { usage: undefined },
    { compaction: 'running' as const },
    { followup: 'promptRequired' as const },
  ]) {
    assert.equal(aboveBudget({ ...state, ...patch }, 80), false)
  }
  const provider = 'acp-codex-native'
  assert.equal(
    sessionRequest.safeParse({ action: 'budget', threshold: 72, provider, sid: 's' }).success,
    false,
  )
  const saved = new Map<string, number>()
  const sent: unknown[] = []
  const principal = { kind: 'owner' }
  const session = {
    header: { origin: 'web' },
    seq: 12,
    snapshotEvents: () => [
      { type: 'user/message', data: { source: { kind: 'user', rpcId: 'rpc', principal } } },
      { type: 'turn/end', data: { reason: { kind: 'completed' } } },
    ],
  }
  const agent = {
    id: 's',
    status: 'idle',
    model: { current: () => ({ provider }) },
    inbox: { nextStep: [], nextTurn: [] },
    session,
    followup: (m: unknown) => sent.push(m),
  } as unknown as Agent
  let running = true
  const services: Record<string, object> = {
    agentBridgeRuntime: { read: () => state },
    agentBridgeV1: { canDispatch: async () => true },
    agentBridgeChildren: { list: async () => (running ? [{ state: 'running' }] : []) },
  }
  const ctx = {
    get: (name: string) => services[name],
    agents: { get: () => agent },
    workspaceRegistry: { archivedSessionIds: [], list: () => [{ sessionIds: ['s'] }] },
  } as unknown as Context
  const stop = new AbortController()
  const budgets = new ContextBudgets(
    ctx,
    {
      get: (k) => saved.get(k),
      put: async (k, v) => {
        saved.set(k, v)
      },
    },
    stop.signal,
  )
  await budgets.idle(agent)
  await budgets.set('s', provider, 80)
  assert.equal(budgets.read('s', 'acp-codex'), 0)
  await budgets.idle(agent)
  running = false
  principal.kind = 'guest'
  await budgets.idle(agent)
  principal.kind = 'owner'
  const pending = budgets.idle(agent)
  session.seq++
  await pending
  assert.equal(sent.length, 0)
  await Promise.all([budgets.idle(agent), budgets.idle(agent)])
  assert.equal(sent.length, 1)
  assert.match(JSON.stringify(sent), /acp-codex-native:compact/)
  await budgets.idle(agent)
  assert.equal(sent.length, 1)
  state.usage!.used = 60
  await budgets.idle(agent)
  state.usage!.used = 91
  await budgets.idle(agent)
  assert.equal(sent.length, 2)
  state.usage!.used = 0
  await budgets.idle(agent)
  stop.abort()
  state.usage!.used = 90
  await budgets.idle(agent)
  assert.equal(sent.length, 2)
})
