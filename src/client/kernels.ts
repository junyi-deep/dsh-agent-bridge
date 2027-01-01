import { chinese, localized } from './i18n.tsx'
import { incompleteModel } from '../shared/model-catalog.ts'
import type {
  ModelCatalogFailure,
  ModelCatalogModel,
  ModelCatalogSelection,
  ModelProviderGroup,
} from '@deepseek-ai/dsh-api-settings-controller/types'
import { probeQueue } from '../shared/probes.ts'
import { chineseEffortName } from './effort-labels.ts'
import type { LocalAgent } from '../shared/bridge-remote.ts'
import { acpRouteId, acpAgentIdFromRoute } from '../../vendor/acp/src/contract/agent-config.ts'
import { profiles, isBridgeProvider, selectable } from './profile-directory.ts'
import { type Engine } from '../shared/schema.ts'

export interface Health {
  id: string
  name: string
  version: string | null
  checking?: boolean
  command?: string
  executable?: boolean
  unavailableReason?: string
  local?: LocalAgent
  state: 'saved-unverified' | 'ready' | 'auth-required' | 'unavailable' | 'incompatible'
  probe: {
    message?: string
    phase?: string | null
    failureKind?: string
    agentInfo?: { version: string } | null
  }
}

type Reply<T> = { ok: true; value: T } | { ok: false; error?: { message: string } }
export type Adapter = HealthAdapter & {
  selectBlankSessionModel: (id: string, target: ModelCatalogSelection) => Promise<Reply<void>>
}

export interface HealthAdapter {
  health(
    request: { recheck: false } | { recheck: true; agentId: string },
  ): Promise<{ ok: true; value: { providers: Health[] } } | { ok: false }>
}

const states = {
  'saved-unverified': '未验证',
  ready: '可用',
  'auth-required': '需要登录',
  unavailable: '不可用',
  incompatible: '版本不兼容',
} as const

export function kernelName(id: string, name?: string, tr = chinese) {
  if (!isBridgeProvider(id)) return name ? 'DSH · ' + name : 'DSH'
  return name || profiles.read()?.get(id)?.label || tr('外部内核')
}

// ACP routing identities delegate selection to the agent. They need not
// appear among the agent's selectable model ids.
export function agentModelLabel(provider: string, model: string, tr = chinese) {
  if (!isBridgeProvider(provider)) return
  return delegatedModelLabel(model, tr)
}

export function delegatedModelLabel(model: string, tr = chinese) {
  if (model === 'dsh-acp:current-config') return tr('跟随内核默认')
  if (model === 'dsh-acp:agent-managed') return tr('跟随内核默认')
}

type Profiles = ReturnType<typeof profiles.read>

export function missingKernel(groups: readonly ModelProviderGroup[], known: Profiles) {
  if (!known) return false
  for (const [id, profile] of known) {
    if (
      profile.label &&
      !profile.inactive &&
      !groups.some((g) => g.id === id && g.models.length && !g.models.some(incompleteModel))
    )
      return true
  }
  return false
}

type ModelOption = ModelCatalogModel & { provider?: string; caption?: string }
type DisplayGroup = Omit<ModelProviderGroup, 'models'> & { models: readonly ModelOption[] }

// Only the projection is grouped. Every choice retains one concrete provider,
// including its own effort options. Never infer shared identity from a name.
export function menuGroups(
  groups: readonly ModelProviderGroup[],
  known: Profiles,
  current?: string,
  usedModel?: string,
  tr = chinese,
): readonly DisplayGroup[] {
  if (!known?.size) return groups
  const buckets = new Map<string, ModelProviderGroup[]>()
  for (const group of groups) {
    const profile = known.get(group.id)
    if (profile?.inactive) continue
    const key = profile?.account ? JSON.stringify([profile.engine, profile.account]) : group.id
    if (!buckets.has(key)) buckets.set(key, [])
    buckets.get(key)!.push(group)
  }
  const rank = (id: string) => (id === current ? 0 : known.get(id)?.preferred ? 1 : 2)
  return Array.from(buckets.values(), (bucket) => {
    bucket.sort((a, b) => rank(a.id) - rank(b.id))
    const primary = bucket[0]!
    if (!known.has(primary.id)) return primary
    const unique = new Map<string, ModelOption>()
    for (const group of bucket) {
      for (const model of group.models) {
        if (unique.has(model.id)) continue
        const source = known.get(group.id)
        let caption =
          delegatedModelLabel(model.id, tr) ??
          (model.id === 'default' && /^default( \(recommended\))?$/i.test(model.name)
            ? tr('默认')
            : model.name)
        if (source?.configuredModel && /^(default|opus|sonnet|haiku|fable)$/i.test(model.id))
          caption = tr('{0}（配置 · {1}）', source.configuredModel, caption)
        if (usedModel && current === group.id && model.id !== usedModel && source?.switchable === false)
          caption += tr(' · 需另开会话')
        if (incompleteModel(model)) caption += tr(' · 目录不完整')
        const reasoning =
          tr.zh && model.reasoning
            ? {
                ...model.reasoning,
                efforts: model.reasoning.efforts.map((level) => ({
                  ...level,
                  name: chineseEffortName(level.id, level.name),
                })),
              }
            : model.reasoning
        unique.set(model.id, {
          ...model,
          ...(reasoning && { reasoning }),
          provider: group.id,
          caption,
          name: primary.name + ' · ' + caption,
        })
      }
    }
    return { ...primary, models: Array.from(unique.values()) }
  })
}

export function menuTarget(groups: readonly DisplayGroup[], target: ModelCatalogSelection) {
  const option = groups.find((g) => g.id === target.provider)?.models.find((m) => m.id === target.model)
  return option?.provider ? { ...target, provider: option.provider } : target
}

export function needsHandoff(current: string, target: string) {
  return !!current && current !== target && (isBridgeProvider(current) || isBridgeProvider(target))
}

export function routeFor(
  groups: readonly ModelProviderGroup[],
  provider: string,
  preferred?: ModelCatalogSelection,
) {
  const group = groups.find((g) => g.id === provider)
  const saved = preferred?.provider === provider && group?.models.find((m) => m.id === preferred.model)
  if (saved) return preferred
  if (preferred?.provider === provider) return
  const model = group?.models.find((item) => agentModelLabel(provider, item.id))
  if (!model) return
  const reasoningEffort = model.reasoning?.defaultEffort
  return { provider, model: model.id, ...(reasoningEffort ? { reasoningEffort } : {}) }
}

export function connectionAction(agent: Health, tr = chinese) {
  if (agent.checking || !agent.executable || agent.local?.found === false || agent.unavailableReason) return
  switch (agent.state) {
    case 'saved-unverified':
      return tr('尝试连接')
    case 'unavailable':
      return tr('尝试重连')
    case 'auth-required':
      return tr('登录后重试')
    case 'ready':
      return tr('重新验证')
  }
}

export function healthStatus(agent: Health, tr = chinese) {
  if (agent.checking) return tr('检查中')
  if (agent.unavailableReason === 'agent-retired') return tr('已停用')
  if (agent.state === 'incompatible') return tr(states.incompatible)
  if (agent.local?.found === false) return tr('未找到 {0}', agent.local.cli)
  if (agent.executable === false)
    return agent.command === 'opencode' ? tr('未找到 opencode') : tr('未找到启动命令')
  if (agent.state === 'saved-unverified' && agent.executable) return tr('已检测到，待连接')
  if (agent.state === 'unavailable' && agent.executable) return tr('连接失败')
  return tr(states[agent.state])
}

// A mount reads the startup probes. Only a user rescan or a per-row retry
// invalidates the upstream cache. Never launch arbitrary custom profiles in bulk.
export async function scanHealth(
  acp: HealthAdapter,
  scan: () => Promise<LocalAgent[]>,
  target?: string | true,
  progress?: (rows: Health[]) => void,
  active = () => true,
) {
  const [health, local] = await Promise.all([acp.health({ recheck: false }), scan()])
  if (!health.ok) throw new Error('无法读取内核状态')
  const agents: Health[] = health.value.providers.map((agent) => ({
    ...agent,
    local: local.find((row) => row.id === agent.id),
  }))
  if (!target) return { agents }
  const selected = agents.filter((agent) => {
    if (!connectionAction(agent)) return false
    if (target !== true) return agent.id === target
    return (
      agent.local?.found ||
      ['codex-acp', 'claude-agent-acp', 'pi-acp', 'opencode', 'agy'].includes(agent.command ?? '')
    )
  })
  if (!selected.length && target === true && agents.some((a) => a.checking))
    return { agents, note: localized((tr) => tr('正在进行连接检查，结果将自动更新。')) }
  if (!selected.length)
    return {
      agents,
      note: localized((tr) =>
        target === true
          ? tr('扫描完成。没有可检查的内核，请查看内核是否已安装并启用。')
          : tr('状态已变化，未启动连接。请查看最新检测结果。'),
      ),
    }
  let failed = 0
  let connected = 0
  await probeQueue(
    selected,
    async (current) => {
      const i = agents.indexOf(current)
      agents[i] = { ...current, checking: true }
      progress?.([...agents])
      const checked = await acp.health({ recheck: true, agentId: current.id }).catch(() => undefined)
      const row = checked?.ok && checked.value.providers.find((p) => p.id === current.id)
      if (!row) failed++
      if (row && row.state === 'ready') connected++
      agents[i] = row ? { ...row, local: current.local } : current
      progress?.([...agents])
    },
    active,
  )
  const result = agents.find((agent) => agent.id === target)
  const note = localized((tr) =>
    target === true
      ? tr('已检查 {0} 个内核，{1} 个可用。', selected.length, connected) +
        (failed ? tr('{0} 个未能获取结果。', failed) : '')
      : failed || !result
        ? tr('无法完成连接检查，请确认宿主连接和设置权限后重试。')
        : result.name + ' · ' + healthStatus(result, tr),
  )
  return { agents, note, connected: connected > 0 }
}

export function diagnostics(agent: Health, tr = chinese) {
  const lines = []
  // Share only known facts. Probe messages and command paths may contain
  // private arguments, usernames, server responses or credentials.
  if (agent.local?.found) lines.push(tr('已在宿主找到可执行文件。'))
  if (agent.local?.found === false) {
    lines.push(tr('未找到可执行文件，请确认宿主已安装命令行程序或配置绝对路径。'))
  } else if (agent.state === 'auth-required') {
    lines.push(
      agent.local?.cli === 'claude' || agent.command === 'claude-agent-acp'
        ? tr('运行 claude auth login 或配置 Claude Code 的 API，再点击「登录后重试」。')
        : tr('请先在宿主终端登录，再点击「登录后重试」。'),
    )
  } else if (agent.state === 'unavailable' || agent.state === 'incompatible') {
    const kind = agent.probe.failureKind
    if (agent.executable === false || kind === 'spawn-failure')
      lines.push(tr('请检查内核启动命令和宿主 PATH。'))
    else if (agent.state === 'incompatible') lines.push(tr('连接版本不兼容，请核对程序版本后重试。'))
    else if (kind === 'timeout') lines.push(tr('连接超时，请检查宿主网络后重试。'))
    else if (kind === 'resource-exhausted') lines.push(tr('服务商资源不足，请核对账号额度后重试。'))
    else if (agent.probe.phase === 'session') lines.push(tr('未能建立会话，请检查登录状态后重试。'))
    else lines.push(tr('内核未能连接，请检查命令和网络后重试。'))
  }
  return lines
}

export function agentRows(
  groups: readonly ModelProviderGroup[],
  health: readonly Health[] | undefined,
  installed: boolean,
  version: string,
  tr = chinese,
) {
  const native = groups.some((g) => !isBridgeProvider(g.id) && g.models.length)
  const ids = new Set([
    ...(health ?? []).map((p) => p.id),
    ...groups.filter((g) => isBridgeProvider(g.id)).map((g) => acpAgentIdFromRoute(g.id)!),
  ])
  return [
    {
      id: 'dsh',
      name: 'DSH',
      status: native ? tr('有可选模型') : tr('无可选模型'),
      version,
      action: undefined,
    },
    ...Array.from(ids, (id) => {
      const agent = health?.find((p) => p.id === id)
      const provider = acpRouteId(id)
      const group = groups.find((g) => g.id === provider)
      const status = agent
        ? healthStatus(agent, tr)
        : !installed
          ? tr('内核服务未连接')
          : health && !group
            ? tr('未配置')
            : tr('状态未知')
      return {
        id: provider,
        name: kernelName(provider, agent?.name || group?.name, tr),
        status,
        action: agent && connectionAction(agent, tr),
        // The executable for an embedded bridge is Node, not the agent.
        version:
          agent?.local?.found === false || agent?.executable === false
            ? '—'
            : agent?.probe.agentInfo?.version || (!agent?.local && agent?.version) || '—',
      }
    }),
  ]
}

export function providerOption(
  provider: { id: string; name: string; engine?: Engine; unavailable?: string },
  groups?: readonly ModelProviderGroup[],
  tr = chinese,
) {
  const label = kernelName(provider.id, provider.name, tr)
  const models = groups?.find((g) => g.id === provider.id)?.models
  return {
    id: provider.id,
    provider: provider.id,
    engine: provider.engine,
    disabled: !!provider.unavailable,
    label,
    detail:
      tr.message(provider.unavailable) ||
      (models?.length ? tr('{0} 个模型 · {1}', models.length, models[0]!.name) : undefined),
    caption: isBridgeProvider(provider.id) ? '' : provider.name,
  }
}

// Only localize known descriptions. Never change provider model ids, aliases,
// technical capability fields or unrecognised provider-defined text.
const modelCaptions = new Map([
  ['Our most capable and intuitive model.', '综合能力最强，适合复杂任务'],
  [
    'Previous generation model for complex coding and professional work.',
    '上一代模型，适合复杂编程和专业工作',
  ],
  ['Fast, go-to model for coding and everyday work.', '适合日常编程，响应快'],
  ['Efficient model that excels at visual understanding and computer use.', '擅长图像理解和电脑操作'],
  ['Previous generation model for coding and everyday work.', '上一代日常编程模型'],
  ['Legacy model for coding and everyday work.', '早期日常编程模型'],
  ['Fast and affordable model for easier tasks.', '适合简单任务，响应快、费用低'],
  ['Legacy fast model for simpler tasks.', '早期快速模型，适合简单任务'],
])
function modelCaption(text?: string) {
  if (!text) return
  const custom = /^Custom (Opus|Fable|Sonnet|Haiku) model\.?$/i.exec(text)
  return custom ? '自定义 ' + custom[1] + ' 模型' : (modelCaptions.get(text) ?? text)
}

export function modelDetail(model: ModelProviderGroup['models'][number], tr = chinese) {
  const text = model.badge?.text
  const badge = typeof text === 'string' ? text : tr.zh ? text?.zh || text?.en : text?.en
  const levels = model.reasoning?.efforts
    .map((e) => (tr.zh ? chineseEffortName(e.id, e.name || e.id) : e.name || e.id))
    .join(' / ')
  return (
    [
      badge,
      levels ? tr('推理 · {0}', levels) : model.reasoning ? tr('推理') : undefined,
      model.description !== model.name
        ? tr.zh
          ? modelCaption(model.description)
          : model.description
        : undefined,
    ]
      .filter(Boolean)
      .join(' · ') || tr('未声明额外能力')
  )
}

export function modelChoices(groups: readonly ModelProviderGroup[], tr = chinese) {
  return menuGroups(groups, profiles.read(), undefined, undefined, tr)
    .filter((group) => selectable(group.id))
    .flatMap((group) =>
      group.models.map((option) => {
        const provider = option.provider ?? group.id
        const model = option.caption ? { ...option, name: option.caption } : option
        const agent = providerOption(group, undefined, tr)
        // OpenCode and Pi often return “service/model”. Put the distinguishing
        // model first so a long service name cannot hide every option on mobile.
        const separator = model.name.lastIndexOf('/')
        const split = model.id.includes('/') && separator > 0 && separator < model.name.length - 1
        const caption =
          agentModelLabel(group.id, model.id, tr) ??
          (split
            ? model.name.slice(separator + 1)
            : model.id === 'default'
              ? model.name.replace(/^Default \(recommended\)$/i, tr('默认（推荐）'))
              : model.name)
        const service = split
          ? model.name.slice(0, separator)
          : model.id.includes('/')
            ? model.id.split('/')[0]
            : agent.caption
        const detail = [service && !caption.includes(service) ? service : undefined, modelDetail(model, tr)]
          .filter(Boolean)
          .join(' · ')
        return {
          id: JSON.stringify([provider, model.id]),
          provider,
          model: model.id,
          group: modelGroup(group, tr),
          caption,
          detail,
          label: [
            ...new Set([
              agent.label,
              model.name,
              ...(agentModelLabel(group.id, model.id, tr) ? [] : [model.id]),
              detail,
            ]),
          ].join(' · '),
        }
      }),
    )
}

// Keep diagnostics in Settings. Native providers retain their disabled rows.
export function kernelChoices(
  groups: readonly ModelProviderGroup[],
  failures: readonly ModelCatalogFailure[],
  tr = chinese,
) {
  return [
    ...modelChoices(groups, tr),
    ...groups
      .filter((g) => !g.models.length && !isBridgeProvider(g.id))
      .map((g) => ({
        id: g.id + '-empty',
        disabled: true,
        provider: g.id,
        group: modelGroup(g, tr),
        caption: tr('暂无可用模型'),
        label: tr('{0} · 暂无可用模型', kernelName(g.id, g.name, tr)),
      })),
    ...failures
      .filter((g) => !isBridgeProvider(g.id))
      .map((g) => ({
        id: g.id + '-failed',
        group: modelGroup(g, tr),
        provider: g.id,
        caption: tr('不可用'),
        detail: g.message,
        disabled: true,
        label: tr('{0}（不可用）', kernelName(g.id, g.name, tr)),
      })),
  ]
}

export function modelGroup(provider: { id: string; name: string }, tr = chinese) {
  return isBridgeProvider(provider.id)
    ? { id: provider.id, label: kernelName(provider.id, provider.name, tr) }
    : { id: 'dsh', label: 'DSH' }
}

type ModelItem = {
  id: string
  label: string
  caption?: string
  group?: ReturnType<typeof modelGroup>
  disabled?: boolean
}
export function groupedModels<T extends ModelItem>(
  items: T[],
  selected: string | undefined,
  term: string,
  toggled: ReadonlySet<string>,
) {
  const groups = new Map<string, { label: string; items: T[] }>()
  for (const item of items) {
    if (!item.group) continue
    const { id, label } = item.group
    if (!groups.has(id)) groups.set(id, { label, items: [] })
    groups.get(id)!.items.push(item)
  }
  return Array.from(groups, ([provider, group]) => {
    const id = 'group:' + provider
    const current = group.items.find((x) => x.id === selected)
    const children = term
      ? group.items.filter((x) => [group.label, x.caption, x.label].join(' ').toLowerCase().includes(term))
      : group.items
    const expanded = Boolean(term) || toggled.has(id)
    return {
      id,
      provider,
      label: group.label,
      expanded,
      current: current?.caption,
      children,
      count: children.filter((x) => !x.disabled).length,
    }
  }).filter((g) => g.children.length)
}

// Candidates are already scoped to one managed kernel and account by the caller.
// A single exact model is stronger evidence than the display group's primary id.
export function resumeChoices<T extends { provider: string; model: string }>(
  candidates: readonly ModelProviderGroup[],
  target: ModelCatalogSelection,
  parked: readonly T[],
) {
  const eligible = parked.filter((row) =>
    candidates.some(
      (group) =>
        group.id === row.provider &&
        group.models.some((model) => model.id === target.model && !incompleteModel(model)),
    ),
  )
  const exact = eligible.filter((row) => row.model === target.model)
  return exact.length ? exact : eligible
}
