import assert from 'node:assert/strict'
import { test } from 'node:test'
import { forLanguage } from '../src/client/i18n.tsx'
import {
  scanHealth,
  connectionAction,
  diagnostics,
  type Health,
  type HealthAdapter,
  agentRows,
  kernelName,
  kernelChoices,
  needsHandoff,
  menuGroups,
  missingKernel,
  routeFor,
  modelChoices,
  groupedModels,
  providerOption,
} from '../src/client/kernels.ts'

test('sign-in diagnostics follow the detected CLI even for a renamed Claude profile', () => {
  const agent: Health = { id: 'claude', name: 'Custom', version: null, state: 'auth-required', probe: {} }
  assert.doesNotMatch(diagnostics(agent).join(' '), /claude auth login/)
  const id = 'p-5d3edd6d-b742-4559-a8dc-208bdcd6cc11'
  assert.match(
    diagnostics({ ...agent, id, local: { id, cli: 'claude', found: true } }).join(' '),
    /claude auth login.*API.*登录后重试/,
  )
})

const groups = [
  { id: 'account', name: 'Account', models: [{ id: 'native', name: 'Native' }] },
  {
    id: 'acp-custom',
    name: 'Local',
    models: [
      { id: 'one', name: 'One', reasoning: { defaultEffort: 'high', efforts: [] } },
      { id: 'two', name: 'Two' },
    ],
  },
]

test('kernel selection respects opaque provider ids, saved models and provider effort', () => {
  assert.equal(kernelName('account', 'Account'), 'DSH · Account')
  assert.equal(kernelName('acp-custom', 'Local'), 'Local')
  assert.equal(kernelName('acp-codex'), '外部内核')
  assert.equal(routeFor(groups, 'missing'), undefined)
  assert.equal(routeFor(groups, 'acp-custom', { provider: 'account', model: 'native' }), undefined)
  assert.equal(routeFor(groups, 'acp-custom', { provider: 'acp-custom', model: 'missing' }), undefined)
  const follow = { id: 'dsh-acp:current-config', name: 'Follow' }
  assert.deepEqual(routeFor([{ ...groups[1]!, models: [...groups[1]!.models, follow] }], 'acp-custom'), {
    provider: 'acp-custom',
    model: follow.id,
  })
  assert.equal(routeFor(groups, 'acp-custom', { provider: 'acp-custom', model: 'two' })?.model, 'two')
})

test('kernel picker omits failed and empty ACP routes but keeps native errors and reconnected agents', () => {
  const missing = { id: 'acp-opencode', name: 'OpenCode', message: 'not found on PATH' }
  const offline = { id: 'acp-custom', name: 'Local', message: 'disconnected' }
  const failures = [missing, offline, { id: 'api', name: 'API', message: 'disconnected' }]
  const rows = kernelChoices(
    [groups[0]!, { id: 'acp-pi', name: 'Pi', models: [] }, { id: 'empty', name: 'Empty', models: [] }],
    failures,
  )
  assert.deepEqual(
    rows.map((row) => row.provider),
    ['account', 'empty', 'api'],
  )
  assert.deepEqual(kernelChoices([], [missing, offline]), [])
  assert.deepEqual(
    kernelChoices(groups, [missing]).map((row) => row.provider),
    ['account', 'acp-custom', 'acp-custom'],
  )
  assert.deepEqual(
    failures.map((f) => f.id),
    ['acp-opencode', 'acp-custom', 'api'],
  )
})

test('kernel menus localize known descriptions without rewriting ids or private provider labels', () => {
  const rows = modelChoices([
    {
      id: 'acp-claude',
      name: 'Claude Code',
      models: [
        { id: 'opus', name: 'kimi (opus)', description: 'Custom Opus model' },
        { id: 'profile', name: 'Workspace', description: 'Local routing policy' },
      ],
    },
    {
      id: 'acp-codex',
      name: 'Codex',
      models: [
        { id: 'native-id', name: 'Sol', description: 'Fast, go-to model for coding and everyday work.' },
      ],
    },
  ])
  assert.deepEqual(
    rows.map((r) => [r.model, r.detail]),
    [
      ['opus', '自定义 Opus 模型'],
      ['profile', 'Local routing policy'],
      ['native-id', '适合日常编程，响应快'],
    ],
  )
})

test('settings distinguish unavailable, unconfigured and unknown agents and prefer the handshake version', () => {
  const rows = agentRows(
    groups,
    [
      {
        id: 'custom',
        name: 'Local',
        state: 'auth-required',
        version: 'cli',
        probe: { agentInfo: { version: '1.2.3' } },
      },
      { id: 'pi', name: 'Pi', state: 'unavailable', version: null, probe: {} },
    ],
    true,
    '0.3.0-rc.1',
  )
  assert.equal(rows[0]?.version, '0.3.0-rc.1')
  assert.equal(rows.find((r) => r.id === 'acp-custom')?.version, '1.2.3')
  assert.equal(rows.find((r) => r.id === 'acp-custom')?.status, '需要登录')
  assert.equal(rows.find((r) => r.id === 'acp-pi')?.status, '不可用')
  assert.ok(!rows.some((r) => r.id === 'acp-codex'))
  assert.equal(agentRows(groups, undefined, false, '—')[1]?.status, '内核服务未连接')
  assert.equal(agentRows(groups, undefined, true, '—')[1]?.status, '状态未知')
})

test('model menu preserves exact provider/model pairs, provider badges and reasoning levels', () => {
  const rows = modelChoices([
    ...groups,
    {
      id: 'acp-pi',
      name: 'Pi',
      models: [
        {
          id: 'kimi/k2',
          name: 'K2',
          description: 'vision',
          badge: { tone: 'success', text: 'new' },
          reasoning: { efforts: [{ id: 'hi', name: 'High' }] },
        },
      ],
    },
  ])
  assert.deepEqual(
    rows.map((r) => r.model),
    ['native', 'one', 'two', 'kimi/k2'],
  )
  assert.equal(rows[3]?.provider, 'acp-pi')
  assert.equal(rows[3]?.caption, 'K2')
  assert.equal(rows[3]?.detail, 'kimi · new · 推理 · High · vision')
  assert.equal(rows[0]?.detail, 'Account · 未声明额外能力')
  assert.equal(providerOption({ id: 'acp-pi', name: 'Pi' }).caption, '')
})

test('re-scan never launches a process and prevents a retry after CLI removal', async () => {
  const row: Health = {
    id: 'codex',
    name: 'Codex',
    state: 'ready',
    executable: true,
    version: 'node',
    probe: { agentInfo: { version: 'old' } },
  }
  const acp: HealthAdapter = {
    async health(request) {
      assert.deepEqual(request, { recheck: false })
      return { ok: true, value: { providers: [row] } }
    },
  }
  for (const target of [undefined, 'codex']) {
    const { agents } = await scanHealth(
      acp,
      async () => [{ id: 'codex', cli: 'codex', found: false }],
      target,
    )
    const missing = agentRows([], agents, true, '—').find((a) => a.id === 'acp-codex')
    assert.equal(missing?.status, '未找到 codex')
    assert.equal(missing?.action, undefined)
    assert.equal(missing?.version, '—')
  }
})

test('only the selected agent gets a fresh handshake and other rows survive', async () => {
  const codex: Health = {
    id: 'work',
    name: 'Work',
    state: 'unavailable',
    executable: true,
    version: 'node',
    probe: {},
  }
  const pi: Health = { ...codex, id: 'pi', name: 'Pi', state: 'ready' }
  const calls: unknown[] = []
  const acp: HealthAdapter = {
    async health(request) {
      calls.push(request)
      return {
        ok: true,
        value: {
          providers: request.recheck
            ? [{ ...codex, state: 'ready', probe: { agentInfo: { version: '2' } } }]
            : [pi, codex],
        },
      }
    },
  }
  const scan = async () => [{ id: 'work', cli: 'codex', found: true }]
  const before = await scanHealth(acp, scan)
  assert.equal(connectionAction(before.agents[1]!), '尝试重连')
  assert.equal(agentRows([], before.agents, true, '—').find((r) => r.id === 'acp-work')?.version, '—')
  const after = await scanHealth(acp, scan, 'work')
  assert.deepEqual(calls, [{ recheck: false }, { recheck: false }, { recheck: true, agentId: 'work' }])
  assert.deepEqual(
    after.agents.map((a) => a.id),
    ['pi', 'work'],
  )
  assert.equal(after.connected, true)
  assert.equal(after.agents[1]?.probe.agentInfo?.version, '2')
})

test('retry decisions respect login, compatibility, in-flight checks and failures', async () => {
  const agent: Health = {
    id: 'a',
    name: 'A',
    state: 'saved-unverified',
    executable: true,
    version: null,
    probe: {},
  }
  assert.equal(connectionAction(agent), '尝试连接')
  assert.equal(connectionAction({ ...agent, state: 'auth-required' }), '登录后重试')
  for (const blocked of [
    { checking: true },
    { executable: false },
    { unavailableReason: 'agent-retired' },
    { state: 'incompatible' },
  ] as const)
    assert.equal(connectionAction({ ...agent, ...blocked }), undefined)
  const result = await scanHealth(
    {
      async health(request) {
        if (request.recheck) throw new Error('Disconnected')
        return { ok: true, value: { providers: [agent] } }
      },
    },
    async () => [],
    'a',
  )
  assert.equal(result.agents[0]?.state, 'saved-unverified')
  assert.match(result.note!.zh, /无法完成/)
})

test('explicit batch scan retries detected agents with two workers, retains failures and skips unusable rows', async () => {
  const base: Health = {
    id: 'pi',
    name: 'Pi',
    version: null,
    executable: true,
    state: 'saved-unverified',
    probe: {},
  }
  const providers: Health[] = [
    base,
    { ...base, id: 'codex', state: 'unavailable' },
    { ...base, id: 'opencode', command: 'opencode' },
    { ...base, id: 'auth', state: 'auth-required' },
    { ...base, id: 'missing' },
    { ...base, id: 'busy', checking: true },
    { ...base, id: 'retired', unavailableReason: 'agent-retired' },
    { ...base, id: 'custom', command: 'third-party' },
    { ...base, id: 'bad', state: 'incompatible' },
  ]
  const calls: string[] = []
  let running = 0,
    peak = 0
  const result = await scanHealth(
    {
      async health(request) {
        if (!request.recheck) return { ok: true, value: { providers } }
        calls.push(request.agentId)
        peak = Math.max(++running, peak)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running--
        if (request.agentId === 'codex') throw Error('disconnect')
        return { ok: true, value: { providers: [{ ...base, id: request.agentId, state: 'ready' }] } }
      },
    },
    async () =>
      providers.filter((a) => a.id !== 'custom').map(({ id }) => ({ id, cli: id, found: id !== 'missing' })),
    true,
  )
  assert.deepEqual(calls, ['pi', 'codex', 'opencode', 'auth'])
  assert.equal(peak, 2)
  assert.equal(result.agents.length, providers.length)
  assert.equal(result.agents[1]?.state, 'unavailable')
  assert.equal(result.agents[2]?.state, 'ready')
  assert.match(result.note!.zh, /3 个可用/)
  assert.equal(result.note!.en, 'Kernels checked · 4. Available · 3. Missing results · 1.')
})

test('a detached adapter cannot launch queued checks', async () => {
  const row: Health = {
    id: 'pi',
    name: 'Pi',
    state: 'saved-unverified',
    executable: true,
    command: 'pi-acp',
    probe: {},
    version: null,
  }
  let calls = 0
  await scanHealth(
    {
      async health() {
        calls++
        return { ok: true, value: { providers: [row] } }
      },
    },
    async () => [],
    true,
    undefined,
    () => false,
  )
  assert.equal(calls, 1)
})

test('Agent groups open independently and search reveals matches without selecting a model', () => {
  const choices = modelChoices([
    ...groups,
    { id: 'other', name: 'Other', models: [{ id: 'one', name: 'One' }] },
  ])
  const selected = choices[1]!.id
  const closed = groupedModels(choices, selected, '', new Set())
  assert.deepEqual(
    closed.map((g) => [g.label, g.expanded, g.count]),
    [
      ['DSH', false, 2],
      ['Local', false, 2],
    ],
  )
  assert.equal(closed[1]?.current, choices[1]?.caption)
  const opened = groupedModels(choices, selected, '', new Set([closed[1]!.id]))
  assert.deepEqual(
    opened.map((g) => g.expanded),
    [false, true],
  )
  const matches = groupedModels(choices, selected, 'one', new Set())
  assert.ok(matches.every((g) => g.expanded))
  assert.deepEqual(
    matches.flatMap((g) => g.children.map((c) => JSON.parse(c.id))),
    [
      ['other', 'one'],
      ['acp-custom', 'one'],
    ],
  )
  assert.deepEqual(groupedModels(choices, selected, 'zzz', new Set()), [])
})

test('long provider prefixes leave the distinct model names visible', () => {
  const rows = modelChoices([
    {
      id: 'acp-opencode',
      name: 'OpenCode',
      models: [
        { id: 'srv/code', name: 'Long Service/Code' },
        { id: 'srv/fast', name: 'Long Service/Code Fast' },
      ],
    },
  ])
  assert.deepEqual(
    rows.map((r) => r.caption),
    ['Code', 'Code Fast'],
  )
  assert.ok(rows.every((r) => r.detail.startsWith('Long Service · ')))
})

test('a profile label and opaque route stay distinct from the kernel identity in model pickers', () => {
  const route = 'acp-p-ee97d621-0023-4fb1-b376-6d609bff379d'
  const rows = modelChoices([
    { id: route, name: 'Codex · Work · App Server', models: [{ id: 'sol', name: 'Sol' }] },
  ])
  assert.equal(rows[0]?.group.label, 'Codex · Work · App Server')
  assert.equal(rows[0]?.provider, route)
  assert.equal(agentRows([], [], true, '1.0').length, 1)
  assert.equal(kernelName('acp-claude', 'Custom agent'), 'Custom agent')
})

test('only a change of kernel on an established conversation needs handoff', () => {
  assert.equal(needsHandoff('account', 'another-dsh-provider'), false)
  assert.equal(needsHandoff('acp-custom', 'acp-custom'), false)
  assert.equal(needsHandoff('acp-custom', 'acp-other'), true)
  assert.equal(needsHandoff('', 'acp-other'), false)
  assert.equal(needsHandoff('account', 'acp-other'), true)
  assert.equal(needsHandoff('acp-other', 'account'), true)
})

test('the native model menu excludes parked accounts without changing shared selections', () => {
  const known = new Map([
    ['acp-custom', { engine: 'claude' as const, label: 'Claude Code' }],
    ['acp-parked', { engine: 'codex' as const, label: 'Old', inactive: true }],
    ['acp-history', { engine: 'external' as const }],
  ])
  const models = [
    { id: 'default', name: 'Default (recommended)' },
    { id: 'm', name: 'Custom' },
  ]
  const catalog = [
    groups[0]!,
    { id: 'acp-custom', name: 'Claude Code', models },
    { id: 'acp-parked', name: 'Hidden', models },
  ]
  const visible = menuGroups(catalog, known)
  assert.equal(visible[0], catalog[0])
  assert.equal(visible[1]?.models[0]?.name, 'Claude Code · 默认')
  assert.equal(visible[1]?.models[1]?.name, 'Claude Code · Custom')
  assert.equal(visible.length, 2)
  assert.equal(catalog.length, 3)
  assert.equal(models[0]?.name, 'Default (recommended)')
  assert.equal(missingKernel(visible, known), false)
  assert.equal(missingKernel(visible.slice(0, 1), known), true)
  assert.equal(menuGroups(groups, undefined), groups)
})

test('provider captions keep user-chosen text and never append an internal transport', async () => {
  const { profileDisplayName } = await import('../vendor/acp/src/contract/agent-config.ts')
  const launch = { command: 'example', env: {}, args: [] }
  for (const [name, nativeKernel] of [
    ['Claude Code', 'claude'],
    ['Codex', 'codex'],
    ['Team ACP', undefined],
  ] as const)
    assert.equal(profileDisplayName({ ...launch, name, nativeKernel }), name)
})

test('the composer merges only managed connections and keeps each selectable model on its actual route', () => {
  const known = new Map([
    ['acp-primary', { engine: 'codex' as const, account: 'default', preferred: true }],
    ['acp-alt', { engine: 'codex' as const, account: 'default' }],
    ['acp-team', { engine: 'codex' as const, label: 'Team ACP' }],
  ])
  const catalog = [
    {
      id: 'acp-alt',
      name: 'Codex',
      models: [
        { id: 'shared', name: 'Shared' },
        { id: 'alt', name: 'Plus' },
      ],
    },
    {
      id: 'acp-primary',
      name: 'Codex',
      models: [
        { id: 'shared', name: 'Shared' },
        { id: 'fast', name: 'Fast' },
      ],
    },
    { id: 'acp-team', name: 'Team ACP', models: [{ id: 'fast', name: 'Fast' }] },
  ]
  for (const [selected, first] of [
    [undefined, 'acp-primary'],
    ['acp-alt', 'acp-alt'],
  ] as const) {
    const view = menuGroups(catalog, known, selected)
    assert.deepEqual(
      view.map((g) => g.name),
      ['Codex', 'Team ACP'],
    )
    const choices = view[0]!.models.map((m) => [m.name, m.provider]).sort()
    assert.deepEqual(choices, [
      ['Codex · Fast', 'acp-primary'],
      ['Codex · Plus', 'acp-alt'],
      ['Codex · Shared', first],
    ])
    assert.equal(view[1]?.models[0]?.name, 'Team ACP · Fast')
  }
})

test('known account aliases name the configured model and tier without claiming an execution receipt', () => {
  const known = new Map([
    [
      'acp-managed',
      {
        engine: 'claude' as const,
        account: 'work',
        configuredModel: 'kimi-k2',
        switchable: false,
      },
    ],
  ])
  const view = menuGroups(
    [
      {
        id: 'acp-managed',
        name: 'Claude Code',
        models: [
          { id: 'opus', name: 'Opus' },
          { id: 'sonnet', name: 'Sonnet' },
          { id: 'private', name: 'Workspace' },
        ],
      },
    ],
    known,
    'acp-managed',
    'opus',
  )
  assert.deepEqual(
    view[0]?.models.map((m) => m.caption),
    ['kimi-k2（配置 · Opus）', 'kimi-k2（配置 · Sonnet） · 需另开会话', 'Workspace · 需另开会话'],
  )
})

test('a route with an incomplete inventory still needs a refresh even when its current model is known', () => {
  const known = new Map([['acp-codex', { engine: 'codex' as const, label: 'Codex' }]])
  const groups = [
    {
      id: 'acp-codex',
      name: 'Codex',
      models: [
        {
          id: 'only',
          name: 'Only',
          badge: { tone: 'warning' as const, text: { zh: '目录不完整', en: 'Incomplete model list' } },
        },
      ],
    },
  ]
  assert.equal(missingKernel(groups, known), true)
  assert.match(menuGroups(groups, known)[0]!.models[0]!.caption!, /目录不完整/)
})

test('ambiguous resumes expose only eligible threads and an exact saved model takes precedence', async () => {
  const { resumeChoices } = await import('../src/client/kernels.ts')
  const target = { provider: 'a', model: 'shared' }
  const other = { provider: 'b', model: 'old' }
  const routes = [
    { id: 'a', name: 'K', models: [{ id: 'shared', name: 'Shared' }] },
    { id: 'b', name: 'K', models: [{ id: 'shared', name: 'Shared' }] },
  ]
  assert.deepEqual(resumeChoices(routes, target, [other, target]), [target])
  assert.deepEqual(resumeChoices(routes, target, [other]), [other])
  assert.equal(resumeChoices(routes, target, [other, { ...target, model: 'old' }]).length, 2)
  assert.deepEqual(resumeChoices(routes, target, [{ provider: 'unknown', model: 'shared' }]), [])
})

test('recovery, team and model selection guidance stays transport-free in both locales', async () => {
  const { zh, en } = await import('../vendor/acp/src/client/ui/locales.ts')
  for (const copy of [zh, en]) {
    for (const [name, message] of Object.entries(copy)) {
      if (/^(audit|probe|editor|setupAdd)/.test(name)) continue
      assert.doesNotMatch(message, /\bACP\b|App Server|Stream JSON/, name)
    }
  }
})

test('DSH switches effort labels without translating profile or model names or changing the route', () => {
  const catalog = [
    {
      id: 'acp-work',
      name: '编辑 {1}',
      models: [
        {
          id: 'opaque',
          name: '保存',
          reasoning: {
            efforts: [
              { id: 'high', name: 'High' },
              { id: 'custom', name: 'High' },
            ],
          },
        },
      ],
    },
  ]
  const known = new Map([['acp-work', { engine: 'external' as const, label: '编辑 {1}' }]])
  const menu = menuGroups(catalog, known)
  assert.equal(menu[0]?.models[0]?.name, '编辑 {1} · 保存')
  assert.deepEqual(menu[0]?.models[0]?.reasoning?.efforts, [
    { id: 'high', name: '高' },
    { id: 'custom', name: 'High' },
  ])
  assert.equal(catalog[0]?.models[0]?.reasoning.efforts[0]?.name, 'High')
})

test('shareable kernel diagnostics explain recovery without disclosing paths, credentials or raw errors', () => {
  const agent: Health = {
    name: 'Editor',
    id: 'custom-private',
    version: null,
    state: 'unavailable',
    local: { id: 'custom-private', cli: 'codex', found: true, path: '/Users/alice/bin/codex' },
    probe: { phase: 'initialize', failureKind: 'private', message: 'Authorization: Bearer secret' },
  }
  const detail = diagnostics(agent).join(' ')
  assert.doesNotMatch(detail, /alice|private|secret|Authorization|initialize/)
  assert.match(detail, /重试/)
})

test('a provider keeps its given name while its unavailability notice follows the client language', () => {
  const provider = { id: 'acp-local', name: '保存', unavailable: '请启用 Agent Bridge 并检查内核配置' }
  const english = providerOption(provider, undefined, forLanguage('fr'))
  assert.equal(english.label, provider.name)
  assert.equal(english.detail, 'Enable Agent Bridge and check kernel settings.')
  const chinese = providerOption({ ...provider, unavailable: english.detail }, undefined, forLanguage('zh'))
  assert.equal(chinese.detail, provider.unavailable)
})
