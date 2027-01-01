import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { Context, type Events } from '@deepseek-ai/cordis'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import * as bridge from '../src/host/bridge.ts'
import * as bridgeRpc from '../src/shared/bridge-remote.ts'
import { mention } from '../src/shared/threads.ts'
import { snapshot } from '../src/shared/schema.ts'

type Plugin = 'bridge'
// storage, model activity and native subagents entirely inside the fixture.
async function fixture(t: TestContext, order: Plugin[]) {
  const ctx = new Context()
  let preference = 'en'
  ctx.provide(
    'settings' as never,
    {
      configure: () => () => {},
      describe: () => [{ ns: 'locale', value: { preference } }],
    } as never,
  )
  const domains = new Set<string>()
  const tools = new Set<string>()
  const registrations = new Set<string>()
  const signal = new AbortController().signal
  const model = { provider: 'dsh', model: 'test' }
  const items = ['lead', 'source'].map((sessionId) => ({
    sessionId,
    cwd: '/work',
    running: false,
    blank: false,
    projections: { values: { modelSelection: { next: model } } },
  }))
  let owner = true
  let childCount = 0
  ctx.accessor('invocation', {
    get: () => (owner ? { peer: { principal: { kind: 'owner' }, signal } } : undefined),
  })
  const fakes: Record<string, unknown> = {
    typert: {
      register({ package: id }: { package: string }) {
        assert.ok(!registrations.has(id))
        registrations.add(id)
        return () => {
          registrations.delete(id)
        }
      },
    },
    tools: {
      register({ name }: { name: string }) {
        assert.ok(!tools.has(name))
        tools.add(name)
      },
    },
    storageDomain: {
      open: async ({ name }: { name: string }) => {
        assert.ok(!domains.has(name))
        domains.add(name)
        const rows = new Map<string, unknown>()
        return {
          table: () => ({
            get: (key: string) => rows.get(key),
            put: async (key: string, data: unknown) => {
              rows.set(key, data)
            },
          }),
          close: async () => {
            domains.delete(name)
          },
        }
      },
    },
    sessionController: { list: async () => ({ items }) },
    subagents: {
      getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true } }),
      startActivation: async () => {
        childCount++
        return { childId: 'child', result: Promise.resolve({ stopReason: 'cancelled' }) }
      },
    },
    workspaceRegistry: {
      environments: {
        mainDirectory: (id: string) => {
          assert.equal(id, 'env')
          return '/work'
        },
      },
      list: () => [
        { id: 'work', defaultEnvironmentId: 'env', title: 'Work', sessionIds: items.map((i) => i.sessionId) },
      ],
      archivedSessionIds: [],
    },
    llm: {
      listProviders: () => [{ id: 'dsh' }, { id: 'acp-claude' }],
      listModels: async () => [{ id: 'test' }],
    },
    agentDefaultModel: { currentSelection: () => model },
    agents: { get: () => undefined },
  }
  const entries = { bridge }
  const keys = new Set(order.flatMap((id) => entries[id].inject))
  for (const key of keys) ctx.provide(key as never, (fakes[key] ?? {}) as never)
  ctx.provide('sessionReferenceResolver' as never, {} as never)
  if (order.includes('bridge')) ctx.provide('bridgeAcp' as never, {} as never)
  const closers = new Map<Plugin, () => Promise<void>>()
  t.after(async () => {
    for (const close of closers.values()) await close()
  })
  for (const id of order) {
    const fiber = ctx.plugin(entries[id], {
      agents: { claude: { name: 'Claude Code', command: 'claude-agent-acp' } },
    })
    await fiber
    closers.set(id, async () => {
      closers.delete(id)
      await fiber.dispose()
    })
  }

  type Input = Parameters<Events['agent/pre-step']>[0]
  async function enter(
    text: string,
    rpcId = 'test-id',
    options: { provider?: string; previous?: string; resolved?: boolean; step?: number; merged?: boolean } = {},
  ) {
    const messages: UserMessage[] = [
      createUserMessage({
        content: [{ type: 'text', text }],
        source: { kind: 'user', rpcId } as UserMessage['source'],
      }),
    ]
    if (options.merged)
      messages.unshift(createUserMessage({
        content: [{ type: 'text', text: 'prior input' }],
        source: { kind: 'user', rpcId: 'other' } as UserMessage['source'],
      }))
    if (options.resolved)
      messages.push({ source: { kind: 'session-reference' }, content: [] } as unknown as UserMessage)
    const payload = {
      agent: {
        id: 'source',
        session: {
          requestHeader: () => (options.previous ? { config: { provider: options.previous } } : undefined),
          header: {},
          snapshotEvents: () => [],
        },
      },
      signal,
      messages,
      step: options.step ?? 1,
      turn: 1,
      modelSelection: { ...model, provider: options.provider ?? model.provider },
    } as unknown as Input
    const out = await ctx.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages }))
    return out.kind === 'enter' ? out.messages : []
  }
  return {
    ctx,
    tools,
    domains,
    registrations,
    enter,
    disableOwner: () => {
      owner = false
    },
    stop: (id: Plugin) => closers.get(id)!(),
    setLanguage: (language: string) => {
      preference = language
    },
    childCount: () => childCount,
  }
}

test('merged input and later steps cannot leak unresolved references to a kernel', async (t) => {
  const { enter } = await fixture(t, ['bridge'])
  const marker = '[[bridge-reference:00112233-4455-4677-8899-aabbccddeeff]]'
  for (const options of [{ step: 2 }, { merged: true }]) {
    await assert.rejects(enter(marker, 'reference', options), /fixed quote/)
    assert.ok((await enter('ordinary message', 'plain', options)).length)
  }
})

test('Bridge owns the command, history, delegation and session binding paths', async (t) => {
  const { ctx, tools, domains, registrations, enter, disableOwner } = await fixture(t, ['bridge'])
  assert.deepEqual([...registrations], [bridgeRpc.bundleName])
  assert.deepEqual([...tools], ['agent_bridge_history'])
  assert.deepEqual(
    [...domains],
    ['agent_bridge_permissions', 'agent_bridge_context', 'agent_bridge_threads', 'agent_bridge_delivery'],
  )
  const api = ctx.agentBridgeRemote
  const info = await api.snapshot()
  snapshot.parse(info)
  assert.deepEqual(Object.keys(info).sort(), ['pluginVersion', 'providers', 'sessions', 'workspaces'])
  assert.equal((await api.threads({ sid: 'source', action: 'find', query: '' })).rows?.[0]?.id, 'lead')
  assert.equal((await enter('编排：创建前后端成员')).length, 1)
  const read = { action: 'read', sid: 'lead', provider: 'acp-codex' } as const
  const cancel = { ...read, action: 'cancel', child: 'opaque' } as const
  assert.equal(await api.session(read), null)
  const revoked = new Set<string>()
  ctx.provide('agentBridgeChildren', {
    list: async () => [],
    cancel: async (sid, child) => {
      revoked.add(sid + child)
      return true
    },
  })
  const get = ctx.agents.get
  let origin = 'user'
  ctx.agents.get = (() => ({
    model: { current: () => ({ provider: read.provider, model: 'test' }) },
    session: {
      header: {
        get origin() {
          return origin
        },
      },
      requestHeader: () => ({ config: { provider: read.provider } }),
    },
  })) as unknown as typeof get
  try {
    assert.equal(await api.session({ ...cancel, provider: 'acp-claude' }), null)
    assert.equal(await api.session({ ...cancel, sid: 'missing' }), null)
    origin = 'subagent'
    assert.equal(await api.session(cancel), null)
    origin = 'user'
    assert.equal(revoked.size, 0)
    assert.equal((await api.session(cancel))?.sent, true)
    assert.deepEqual([...revoked], ['leadopaque'])
  } finally {
    ctx.agents.get = get
  }
  disableOwner()
  await assert.rejects(api.session(read), /owner required/)
  await assert.rejects(api.session(cancel), /owner required/)
  await assert.rejects(api.snapshot(), /owner required/)
  await assert.rejects(api.manage({ action: 'list' }), /owner required/)
  await assert.rejects(api.manage({ action: 'uninstall', kernel: 'codex' }), /owner required/)
  await assert.rejects(api.scanAgents(), /owner required/)
  await assert.rejects(api.live({ action: 'find', sid: 'source', query: '' }), /owner required/)
  await assert.rejects(api.live({ action: 'read', sid: 'source' }), /owner required/)
  await assert.rejects(api.threads({ sid: 'source', action: 'find', query: '' }), /owner required/)
})

test('native commands and one-shot delegation', async (t) => {
  const { ctx, enter, childCount, setLanguage } = await fixture(t, ['bridge'])
  setLanguage('zh-CN')
  const directory = crypto.randomUUID()
  const request = 'bridge-command-' + crypto.randomUUID() + '.' + directory
  ctx.provide('agentBridgeRuntime', { read: () => ({ directory, commands: ['run'] }) } as never)
  await assert.rejects(enter('/kernel:run', 'bridge-command-id', { provider: 'acp-claude' }), /重新选择/)
  const native = await enter('/kernel:run 编排：仅编队', request, { provider: 'acp-claude' })
  assert.equal(native.length, 1)
  assert.deepEqual(native[0]?.content, [{ type: 'text', text: '/run 编排：仅编队' }])
  await assert.rejects(enter('/acp-codex:run', request, { provider: 'acp-claude' }), /重新选择/)
  await assert.rejects(enter('@review hello', 'wrong-route', { previous: 'acp-codex' }), /队列已暂停/)
  await enter('@review 普通引用', 'citation', { resolved: true })
  await enter(mention('lead', 'review') + ' 核对')
  const { token } = await ctx.agentBridgeRemote.threads({
    action: 'delegate',
    sid: 'source',
    provider: 'dsh',
    model: 'test',
  })
  assert.ok(token)
  const delegated = await enter('编排：创建团队 ' + token, 'delegate')
  assert.equal(childCount(), 1)
  assert.deepEqual(
    delegated.map((m) => m.source.kind),
    ['user', 'agent-bridge-transfer'],
  )
  await assert.rejects(enter('编排：创建团队 ' + token, 'duplicate'), /委派已过期/)
  assert.equal(childCount(), 1)
})
test('wire descriptor names, namespaces and service keys cannot overlap', () => {
  const ids = new Set<string>()
  for (const api of [bridgeRpc]) {
    for (const d of api.contribution.descriptors) {
      assert.equal(d.service, api.serviceKey)
      assert.equal(d.namespace, api.namespace)
      assert.equal(d.id, api.bundleName + '#' + api.namespace + '/' + d.method)
      assert.ok(!ids.has(d.id))
      ids.add(d.id)
    }
  }
  const methods = (api: typeof bridgeRpc) => api.contribution.descriptors.map((d) => d.method).sort()
  assert.deepEqual(methods(bridgeRpc), [
    'claudeUsage',
    'commandPreview',
    'history',
    'hostVersion',
    'live',
    'manage',
    'permissions',
    'scanAgents',
    'session',
    'setDefault',
    'snapshot',
    'threads',
  ])
})

test('owner can stage a restriction on a blank session, a branch follows its own policy and a pending change stops the task without discarding the queue', async (t) => {
  const { ctx, disableOwner } = await fixture(t, ['bridge'])
  const provider = 'acp-codex'
  let stopped = 0
  const pending = createUserMessage({
    content: [{ type: 'text', text: 'review after stop' }],
    source: { kind: 'user', rpcId: 'pending-review' } as UserMessage['source'],
  })
  const nextTurn = [pending]
  let status = 'idle'
  ctx.agents.get = (() => ({
    get status() {
      return status
    },
    inbox: { nextTurn },
    cancel(_cause: object, options?: { keepInbox?: boolean }) {
      stopped++
      if (!options?.keepInbox) nextTurn.length = 0
    },
    model: { current: () => ({ provider }) },
    session: { header: { cwd: '/work' } },
  })) as unknown as typeof ctx.agents.get
  ctx.bridgeProfiles.lookup = () => ({
    id: 'codex',
    provider,
    kernel: 'codex',
    route: 'native',
    account: 'default',
    available: true,
    accountProvider: 'default',
    persistent: false,
  })
  const api = ctx.agentBridgeRemote
  const request = { sid: 'lead', provider }
  const initial = await api.permissions(request)
  assert.ok(initial)
  const change = {
    scope: 'session',
    choice: { approval: 'untrusted', sandbox: 'readOnly' },
    revision: initial.revision,
  } as const
  const saved = await api.permissions({ ...request, change })
  assert.deepEqual(saved?.requested, change.choice)
  assert.deepEqual((await api.permissions({ ...request, sid: 'source' }))?.requested, {})
  status = 'running'
  const delivery = () => api.threads({ action: 'delivery', sid: request.sid })
  assert.deepEqual((await delivery()).waiting, [pending.id])
  await api.permissions({ ...request, change: { ...change, revision: saved!.revision, stop: true } })
  assert.equal(stopped, 1)
  assert.deepEqual((await delivery()).waiting, [pending.id])
  disableOwner()
  await assert.rejects(api.permissions(request), /owner required/)
})

test('preparing to disable reports only owned tasks, fences stale stop requests and preserves the inbox', async (t) => {
  const { ctx, disableOwner } = await fixture(t, ['bridge'])
  const stopped: string[] = []
  const task = (id: string, provider: string) => ({
    id,
    status: 'running',
    session: { seq: 2, requestHeader: () => ({ config: { provider } }) },
    model: { current: () => ({ provider }) },
    inbox: { nextStep: [], nextTurn: [{}] },
    cancel(_cause: object, options: { keepInbox: boolean }) {
      assert.equal(options.keepInbox, true)
      stopped.push(id)
    },
  })
  let work = task('lead', 'acp-claude')
  const other = task('source', 'acp-foreign')
  ctx.provide('agentBridgeReload', {
    ownsProvider: (id) => id === 'acp-claude',
    refresh() {},
    conflicts: () => [],
  })
  ctx.agents.list = (() => [work, other]) as never
  const api = ctx.agentBridgeRemote
  const state = await api.manage({ action: 'activity' })
  assert.equal(state.activity?.running, 1)
  assert.equal(state.activity?.queued, 1)
  assert.deepEqual(stopped, [])
  work = task('lead', 'acp-claude')
  const stale = await api.manage({ action: 'activity', stop: state.activity!.revision })
  assert.ok(stale.error)
  assert.deepEqual(stopped, [])
  await api.manage({ action: 'activity', stop: stale.activity!.revision })
  assert.deepEqual(stopped, ['lead'])
  disableOwner()
  await assert.rejects(api.manage({ action: 'activity' }), /owner required/)
})

test('default model feedback follows the current DSH language and falls back to English', async (t) => {
  const { ctx, setLanguage } = await fixture(t, ['bridge'])
  const request = { provider: 'dsh', model: 'missing' }
  const save = () => ctx.agentBridgeRemote.setDefault(request)
  assert.match((await save()).note, /model is no longer available/i)
  setLanguage('zh-Hans')
  assert.match((await save()).note, /模型已不可用/)
  setLanguage('de-DE')
  assert.match((await save()).note, /model is no longer available/i)
})

test('chat and queue feedback can switch languages without replaying the message or changing its text', async (t) => {
  const { ctx, enter } = await fixture(t, ['bridge'])
  const userText = '队列已暂停，请核对接收账号、所选模型和权限。'
  const input = createUserMessage({
    content: [{ type: 'text', text: userText }],
    source: { kind: 'user', rpcId: 'ticket' } as UserMessage['source'],
  })
  ctx.agents.get = (() => ({
    status: 'running',
    session: { header: {} },
    model: { current: () => ({ provider: 'dsh' }) },
    inbox: { nextTurn: [input] },
  })) as never
  const state = () => ctx.agentBridgeRemote.threads({ action: 'delivery', sid: 'lead' })
  const waiting = await state()
  assert.deepEqual(waiting.waiting, [input.id])
  assert.match(waiting.note!, /waiting.*kernel.*queued.*1/i)
  await assert.rejects(enter(userText, 'wrong-route', { previous: 'acp-codex' }), /queue paused/i)
  assert.deepEqual((await enter(userText))[0]?.content, input.content)
  const { feedback } = await import('../src/shared/feedback.ts')
  assert.match(feedback(waiting.note!, true), /等待内核确认.*已排队.*1/)
})

test('kernel management explains a stale action and only renders the known diagnostic fields', async (t) => {
  const { ctx } = await fixture(t, ['bridge'])
  ctx.agents.list = () => []
  const stale = await ctx.agentBridgeRemote.manage({ action: 'activity', stop: 'a'.repeat(64) })
  assert.match(stale.error!, /task changed/i)
  const { feedback } = await import('../src/shared/feedback.ts')
  const en = feedback(
    'api.kimi.ai 可达，HTTP 200。仅检查网络，未发送凭据。请设置 KIMI_WORK_API_KEY 或在账户目录中放置 kimi.key。',
    false,
  )
  assert.match(en, /api.kimi.ai.*200.*credentials.*KIMI_WORK_API_KEY.*kimi.key/)
  assert.match(feedback(en, true), /可达.*200.*未发送凭据.*KIMI_WORK_API_KEY/)
  assert.match(
    feedback('团队 1 的注册名已被占用。请重新创建冲突的配置或停用占用该名称的插件。', false),
    /团队 1.*already/i,
  )
  for (const unsafe of [
    'token=EXAMPLE',
    'api.kimi.ai returned HTTP 401. EXAMPLE',
    'Error: /Users/EXAMPLE/keys',
  ]) {
    assert.doesNotMatch(feedback(unsafe, true), /EXAMPLE/)
    assert.doesNotMatch(feedback(unsafe, false), /EXAMPLE/)
  }
})

test('history, catalog and live delivery failures share localized recovery text', async (t) => {
  const { ctx } = await fixture(t, ['bridge'])
  const api = ctx.agentBridgeRemote
  const history = await api.history({ action: 'skip', sid: 'missing' })
  assert.equal(history.kind, 'error')
  assert.match(history.note, /refresh.*preview/i)
  const live = await api.live({ action: 'send', sid: 'lead', pin: crypto.randomUUID(), text: '我的提问' })
  assert.equal(live.kind, 'error')
  assert.match(live.note, /not sent.*@/i)
  ctx.llm.listProviders = (() => [{ id: 'acp-missing', name: '自定义内核' }]) as never
  const catalog = await api.snapshot()
  assert.equal(catalog.providers[0]?.name, '自定义内核')
  assert.match(catalog.providers[0]!.unavailable!, /enable Agent Bridge/i)
  const { feedback } = await import('../src/shared/feedback.ts')
  const source = feedback('本机 · 部分记录不完整或超出读取上限 · claude · 甲组 来源不可用', false)
  assert.match(source, /local.*incomplete.*Claude.*甲组.*unavailable/i)
  assert.match(feedback(source, true), /本机.*不完整.*甲组 来源不可用/)
})

test('recipient choices distinguish kernel defaults from identical model text', async (t) => {
  const { ctx } = await fixture(t, ['bridge'])
  const response = await ctx.agentBridgeRemote.threads({
    action: 'recipients',
    sid: 'lead',
    targets: [
      { provider: 'acp-missing', model: 'dsh-acp:current-config' },
      { provider: 'acp-missing', model: '跟随内核默认' },
    ],
  })
  const [managed, custom] = response.recipients!
  assert.equal(managed!.external, true)
  assert.equal(managed!.automaticModel, true)
  assert.equal(custom!.automaticModel, undefined)
  assert.equal(custom!.label, managed!.label)
})

test('a failing dependency cannot leak credentials or internal identifiers through a Bridge call', async (t) => {
  const { ctx } = await fixture(t, ['bridge'])
  ctx.sessionController.list = async () => {
    throw Error('authorization: Bearer private-key /Users/private/log acp-p-012345')
  }
  await assert.rejects(ctx.agentBridgeRemote.snapshot(), (e: Error) => {
    assert.match(e.message, /list.*refresh/i)
    assert.doesNotMatch(String(e) + JSON.stringify(e), /private|Bearer|acp-p-/)
    return true
  })
})
