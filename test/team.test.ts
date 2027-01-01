import { test } from 'node:test'
import assert from 'node:assert/strict'
import { freshSession } from './fixtures/session.ts'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { Threads } from '../src/host/threads.ts'
import type { NativeHost } from '../src/host/runtime.ts'
import { threadsRequest, threadsResult } from '../src/shared/threads.ts'

const route = { provider: 'acp-ko', model: 'alpha' }
function team(session?: Awaited<ReturnType<typeof freshSession>>) {
  const calls: { agentOptions: typeof route; prompt: { text: string }[] }[] = []
  const controller = new AbortController()
  const agent = {
    id: 'root',
    session: session ?? { header: {}, snapshotEvents: () => [] },
    model: { current: () => route },
  } as unknown as Agent
  const config = {
    enabled: true,
    board: [] as { ownerId: string; subject: string; status: string }[],
    access: {} as { sandbox?: string; mode?: string },
    account: 'home',
    models: ['alpha', 'beta'],
    run: async (_id: string) => ({ stopReason: 'completed' }),
    result: async (id: string) => ({ status: 'completed', text: 'answer ' + id }),
    stopped: [] as string[],
  }
  const lookup = (provider: string) => ({
    ...route,
    id: provider,
    provider,
    kernel: 'codex',
    account: config.account,
    accountProvider: 'isolated',
    label: 'Work',
    available: true,
  })
  const ctx = {
    get: (name: string) =>
      name === 'agentBridgePermissions'
        ? { request: async () => ({ requested: config.access }) }
        : name === 'agentTeams'
          ? {
              isEnabled: () => config.enabled,
              listTasks: () => {
                if (!config.enabled) throw Error('TEAM_DISABLED')
                return config.board
              },
            }
          : name === 'bridgeProfiles'
            ? { lookup, manager: { verifyRecipient: async (id: string) => lookup(id) } }
            : undefined,
    agents: { get: () => agent },
    workspaceRegistry: { archivedSessionIds: [], list: () => [{ id: 'work', sessionIds: ['root'] }] },
    subagents: {
      listDescendants: async () => [{ kind: 'child', mode: 'continuable', id: 'worker' }],
      getProvider: () => ({
        name: 'spawn',
        capabilities: { agentOptions: true },
        inheritsParentContext: false,
      }),
      async startActivation(options: (typeof calls)[number]) {
        calls.push(options)
        const id = 'child-' + calls.length
        return {
          childId: id,
          messageId: 'msg',
          result: config.run(id),
          dispose: async () => {
            config.stopped.push(id)
          },
        }
      },
    },
    sessionQuery: { readSession: async () => ({ events: [] }) },
  } as unknown as Context
  const host = {
    agent: async () => agent,
    catalog: async () => ({
      sessions: [{ id: 'root', wid: 'work', ...route }],
      workspaces: [{ id: 'work', title: 'Workspace' }],
    }),
    models: async () => config.models,
    result: (id: string) => config.result(id),
  } as unknown as NativeHost
  const threads = new Threads(ctx, host, controller.signal, { get: () => undefined, put: async () => {} })
  const request = async (q: object) =>
    threadsResult.parse(await threads.run(threadsRequest.parse({ sid: 'root', ...q })))
  const pick = async (model = 'alpha', provider = route.provider, more = {}) => {
    const r = await request({ action: 'delegate', provider, model, ...more })
    assert.ok(r.token, r.note)
    return r.token
  }
  const send = (markers: string, rpcId = 'rpc') =>
    threads.prepare(
      agent,
      {
        source: { kind: 'user', rpcId },
        content: [{ type: 'text', text: markers + ' review' }],
      } as unknown as UserMessage,
      controller.signal,
      route,
    )
  return { config, controller, request, calls, pick, send }
}

test('two chips for the same account and model launch one DSH activation with only this task', async () => {
  const t = team()
  const first = await t.pick()
  const both = first + (await t.pick('alpha', 'acp-ko-2'))
  await t.send(both)
  assert.equal(t.calls.length, 1)
  assert.deepEqual(t.calls[0]?.prompt, [{ type: 'text', text: 'review' }])
  assert.deepEqual(t.calls[0]?.agentOptions, route)
  await assert.rejects(t.send(first))
})

test('explicit copies cost separate activations but never overlap in the shared directory', async () => {
  const t = team()
  const first = Promise.withResolvers<{ stopReason: string }>()
  const started = Promise.withResolvers<void>()
  t.config.run = async (id) => {
    if (id === 'child-1') {
      started.resolve()
      return first.promise
    }
    return { stopReason: 'completed' }
  }
  const pending = t.send((await t.pick('alpha', route.provider, { copies: 2 })) + (await t.pick('beta')))
  await started.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(t.calls.length, 1)
  first.resolve({ stopReason: 'completed' })
  await pending
  assert.deepEqual(
    t.calls.map((x) => x.agentOptions.model),
    ['alpha', 'alpha', 'beta'],
  )
})

test('one lost activation receipt pauses the rest, without replay or a false failure', async () => {
  const t = team()
  t.config.run = async () => {
    throw Error('disconnect')
  }
  const receipt = await t.send((await t.pick()) + (await t.pick('beta')))
  assert.equal(t.calls.length, 1)
  assert.match(JSON.stringify(receipt.extra), /unknown/)
  assert.match(JSON.stringify(receipt.extra), /paused/)
})

test('receiver identity is pinned at choice and rechecked before every activation', async () => {
  const t = team()
  const [candidate] = (await t.request({ action: 'recipients', targets: [route] })).recipients!
  assert.match(candidate!.label, /Work/)
  const first = await t.pick()
  t.config.account = 'other'
  const changed = await t.request({ action: 'delegate', ...route, recipient: candidate!.key })
  assert.equal(changed.ok, false)
  await assert.rejects(t.send(first), /重新选择/)
  assert.equal(t.calls.length, 0)
  const next = await t.pick()
  t.config.models = []
  await assert.rejects(t.send(next), /重新选择/)
  assert.equal(t.calls.length, 0)
})

test('delegation history retains the verified account and a localizable kernel default', async (t) => {
  const session = await freshSession(t, new Context(), 'root')
  const fixture = team(session)
  fixture.config.models.push('dsh-acp:current-config')
  await fixture.send(await fixture.pick('dsh-acp:current-config'))
  const history = await team(session).request({ action: 'delegations' })
  const receipt = history.delegations?.[0]?.items[0]
  assert.match(receipt!.name, /Work/)
  assert.equal(receipt!.automaticModel, true)
})

test('parent history preserves separate execution and verification outcomes, truncation and child links', async (t) => {
  const session = await freshSession(t, new Context(), 'root')
  const fixture = team(session)
  fixture.config.result = async (id) =>
    id === 'child-1'
      ? { status: 'completed', text: 'Z'.repeat(5500) }
      : { status: 'failed', text: 'withheld' }
  const result = await fixture.send((await fixture.pick()) + (await fixture.pick('beta')))
  const history = await team(session).request({ action: 'delegations' })
  const batch = history.delegations?.[0]
  assert.ok(batch)
  assert.deepEqual(
    batch.items.map((x) => [x.child, x.execution, x.status, x.body]),
    [
      ['child-1', 'completed', 'completed', 'truncated'],
      ['child-2', 'completed', 'failed', 'withheld'],
    ],
  )
  assert.equal(batch.summary, 'unsent')
  assert.doesNotMatch(JSON.stringify(result.extra), /ZZZZZ{5000}|"text":"withheld"/)
  assert.match(JSON.stringify(result.extra), /truncated/)
})

test(
  'a cancelled parent retains late results once and an explicit summary retry does not redispatch',
  { timeout: 5000 },
  async (t) => {
    const session = await freshSession(t, new Context(), 'root')
    const fixture = team(session)
    const deferred = Promise.withResolvers<{ stopReason: string }>()
    const started = Promise.withResolvers<void>()
    fixture.config.run = async (id) => {
      if (id === 'child-1') return { stopReason: 'completed' }
      started.resolve()
      return deferred.promise
    }
    const pending = fixture.send((await fixture.pick()) + (await fixture.pick('beta')))
    await started.promise
    fixture.controller.abort()
    await assert.rejects(pending)
    const intermediate = await fixture.request({ action: 'delegations' })
    assert.equal(intermediate.delegations?.[0]?.items[1]?.stopRequested, true)
    deferred.resolve({ stopReason: 'completed' })
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(fixture.config.stopped, ['child-2'])
    const reopened = team(session)
    const history = await reopened.request({ action: 'delegations' })
    const batch = history.delegations![0]!
    assert.equal(batch.items[1]?.stopRequested, true)
    assert.deepEqual(
      batch.items.map((x) => x.status),
      ['completed', 'completed'],
    )
    const retry = await reopened.request({ action: 'summarize', batch: batch.id })
    assert.ok(retry.token)
    const result = await reopened.send('', retry.token)
    assert.match(JSON.stringify(result.extra), /answer child-1/)
    assert.match(JSON.stringify(result.extra), /answer child-2/)
    assert.equal(reopened.calls.length, 0)
    await assert.rejects(reopened.send('', retry.token))
  },
)

test('only unfinished shared tasks without a verifiable continuable owner are flagged', async () => {
  const t = team()
  t.config.board = ['root', 'gone', 'worker', 'done'].map((ownerId) => ({
    ownerId,
    subject: ownerId + ' task',
    status: ownerId === 'done' ? 'completed' : 'pending',
  }))
  const view = await t.request({ action: 'delegations' })
  assert.deepEqual(view.orphans, ['gone task'])
  assert.equal(t.calls.length, 0)
})

test('disabling the DSH board keeps manual delegation and the receipt timeline available', async (t) => {
  const fixture = team(await freshSession(t, new Context(), 'root'))
  fixture.config.enabled = false
  await fixture.send(await fixture.pick())
  const result = await fixture.request({ action: 'delegations' })
  assert.equal(result.delegations?.length, 1)
})

test('if the target disappears mid-batch, later sends are withheld', async () => {
  const fixture = team()
  fixture.config.run = async () => {
    fixture.config.models = []
    return { stopReason: 'completed' }
  }
  const response = await fixture.send((await fixture.pick()) + (await fixture.pick('beta')))
  assert.equal(fixture.calls.length, 1)
  assert.match(JSON.stringify(response.extra), /blocked/)
})

test('a copied or stale raw receipt cannot authorize a new delegation', async () => {
  const t = team()
  const token = await t.pick()
  await assert.rejects(team().send(token), /重新选择/)
  await assert.rejects(t.send(token + token), /重新选择/)
  assert.equal(t.calls.length, 0)
})

test('explicit parent limits block handoff to an unverified writable kernel', async () => {
  const fixture = team()
  for (const access of [{ sandbox: 'readOnly' }, { mode: 'plan' }]) {
    fixture.config.access = access
    const selected = await fixture.request({ action: 'delegate', provider: 'acp-other', model: 'alpha' })
    assert.equal(selected.ok, false)
    assert.match(selected.note ?? '', /只读|规划/)
  }
  assert.equal(fixture.calls.length, 0)
})

test('a released subagent still needs its exact log, provider, binding and permission audit before delivery', async () => {
  const { registerBridgeCapabilities } = await import('../src/host/bridge-capabilities.ts')
  let provider = route.provider
  let owner = 'child'
  let origin = 'subagent'
  let allowed = true
  let service!: Context['agentBridgeV1']
  const ctx = {
    inject: (_: unknown, install: (scope: Context) => void) => install(ctx),
    effect: () => {},
    provide: (_: string, instance: typeof service) => {
      service = instance
    },
    sessions: { get: () => undefined },
    llm: { listProviders: () => [{ id: route.provider }] },
    sessionQuery: {
      readSession: async () => ({
        session: { id: owner, origin },
        events: [
          { type: 'user/message', time: 10, data: { id: 'start' } },
          { type: 'request/header', time: 11, data: { header: { config: { provider } } } },
          { type: 'turn/end', time: 20 },
        ],
      }),
    },
    get: (key: string) =>
      key === 'bridgeAcp'
        ? {
            backendOf: async () => ({ state: 'established', provider: route.provider, acpBinding: true }),
            recoverySnapshot: async () => ({ dshSessionId: 'child', kind: 'healthy' }),
            auditTimeline: async () => ({
              sessionId: 'child',
              entries: allowed ? [] : [{ kind: 'permission', status: 'reject_once', time: 15 }],
              snapshotHead: 1,
              hasMore: false,
            }),
          }
        : undefined,
  } as unknown as Context
  registerBridgeCapabilities(ctx, { sync: async () => {} })
  const verify = () => service.verifyTurn('child', 'start', route.provider)
  assert.equal(await verify(), 'verified')
  allowed = false
  assert.equal(await verify(), 'failed')
  allowed = true
  origin = 'user'
  assert.equal(await verify(), 'unknown')
  origin = 'subagent'
  owner = 'sibling'
  assert.equal(await verify(), 'unknown')
  owner = 'child'
  provider = 'other'
  assert.equal(await verify(), 'unknown')
})

test('team management distinguishes a natural completion, an interrupted member and an unreadable outcome', async () => {
  const { createTeamManagement } = await import(
    new URL('../lib/acp/lib/host/teams/management.js', import.meta.url).href
  )
  const lead = { id: 'parent' }
  const reads: string[] = []
  const services: Record<string, unknown> = {
    agents: { get: (id: string) => (id === lead.id ? lead : undefined) },
    subagents: {
      rootOf: () => lead,
      listDescendants: async () =>
        ['completed', 'aborted', 'unavailable', 'denied'].map((id) => ({
          id,
          kind: 'child',
          mode: 'continuable',
          parentId: lead.id,
        })),
    },
    sessionQuery: {
      readSession: async (id: string) => {
        reads.push(id)
        if (id === 'unavailable') throw Error()
        return {
          session: { id, origin: 'subagent', parentSession: lead.id },
          events: [{ type: 'turn/end', data: { reason: { kind: id } } }],
        }
      },
    },
  }
  const service = createTeamManagement(
    { get: (key: string) => services[key] },
    () => true,
    async () => route.provider,
  )
  const members = await service.members(lead.id, (id: string) => id !== 'denied')
  assert.deepEqual(
    members.map((m: { settlement: string }) => m.settlement),
    ['completed', 'aborted', 'unknown'],
  )
  assert.deepEqual(reads, ['completed', 'aborted', 'unavailable'])
})

test('admission checks the combined copy count and binds a queued delegation to one DSH request', async (t) => {
  const fixture = team()
  const reserve = (tokens: string[], rpcId = 'queue-one') =>
    fixture.request({
      action: 'reserve',
      rpcId,
      tokens: tokens.map((s) => s.slice('[[bridge-delegate:'.length, -2)),
    })
  const four = await fixture.pick('alpha', route.provider, { copies: 4 })
  const other = await fixture.pick('beta')
  assert.equal((await reserve([four, other])).ok, false)
  assert.equal((await reserve([other])).ok, true)
  await assert.rejects(fixture.send(other, 'queue-two'))
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  t.mock.timers.tick(31 * 60_000)
  await fixture.send(other, 'queue-one')
  assert.equal(fixture.calls.length, 1)
  await assert.rejects(fixture.send(other, 'queue-one'))
})

test('a completed parent turn without a visible reply can retry the summary only', async (t) => {
  const session = await freshSession(t, new Context(), 'root')
  const fixture = team(session)
  const first = await fixture.send(await fixture.pick())
  session.append('user/message', first.extra[0]!, { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  const batch = (await fixture.request({ action: 'delegations' })).delegations![0]!
  assert.equal(batch.summary, 'empty')
  const retry = await fixture.request({ action: 'summarize', batch: batch.id })
  assert.ok(retry.token)
  const again = await fixture.send('', retry.token)
  session.append('user/message', again.extra[0]!, { surfaceOp: 'append' })
  session.append(
    'assistant/message',
    {
      turn: 2,
      step: 1,
      stream: [],
      message: createAssistantMessage({
        source: route,
        content: [{ type: 'text', text: 'Here is the answer' }],
      }),
    },
    { surfaceOp: 'append' },
  )
  session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })
  assert.equal((await fixture.request({ action: 'delegations' })).delegations?.[0]?.summary, 'completed')
  assert.equal(fixture.calls.length, 1)
})
