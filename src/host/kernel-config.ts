import { parseLaunch } from '../shared/profiles.ts'
import { z } from 'zod'
import { account, type Account } from '../shared/manager.ts'
import { randomUUID } from 'node:crypto'
import type { KernelId, ManagerRow, ManagerRequest } from '../shared/manager.ts'
import { names } from '../shared/schema.ts'
import { ManagerError } from './manager-store.ts'

export type Settings = Record<string, unknown>
export interface ProfileConfig {
  read(): Settings
  edit(change: (settings: Settings) => Settings): Promise<void>
}

export function records(value: unknown): Settings {
  if (value === undefined) return {}
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ManagerError('内核配置无法读取。请修复原配置后重试。')
  return value as Settings
}

type Choice = Pick<ManagerRow, 'kernel' | 'active' | 'route' | 'accounts'>
export function profileFor({ kernel, route, active, accounts }: Choice) {
  const account = accounts.find((a) => a.id === active)
  if (!account) throw new ManagerError('找不到内核账号。')
  const name = names[kernel]
  switch (kernel) {
    case 'agy':
      return { name, command: 'agy', args: ['acp', '--stdio'], runtime: 'antigravity' }
    case 'opencode':
      return { name, command: 'opencode', args: ['acp'] }
    case 'pi':
      return { name, command: 'pi-acp', args: [] }
    default:
      return {
        name: active === 'default' ? name : name + ' · ' + account.label,
        command: kernel === 'claude' ? 'claude-agent-acp' : 'codex-acp',
        args: ['--dsh-bridge=' + route + ':' + active],
      }
  }
}

export function selectedId(settings: Settings, choice: Choice) {
  return Object.entries(records(settings.agents)).find(([id, value]) => {
    const managed = managedChoice(id, value)
    return (
      managed?.kernel === choice.kernel && managed.route === choice.route && managed.account === choice.active
    )
  })?.[0]
}

export function addProfile(settings: Settings, choice: Choice) {
  const existing = selectedId(settings, choice)
  if (existing) return settings
  return { ...settings, agents: { ...records(settings.agents), ['p-' + randomUUID()]: profileFor(choice) } }
}

export function initialChoice(kernel: KernelId): Choice {
  return {
    kernel,
    route: 'acp',
    active: 'default',
    accounts: [{ id: 'default', label: '本机默认', provider: 'default' }],
  }
}

const selection = z.strictObject({
  active: z.union([z.literal('default'), z.uuid()]),
  accounts: z.array(account).min(1).max(32),
  route: z.enum(['native', 'acp']),
  revision: z.uuid().optional(),
  disabled: z.boolean().optional(),
  recipients: z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/)).optional(),
  excluded: z
    .array(
      z.strictObject({
        account: z.union([z.literal('default'), z.uuid()]),
        route: z.enum(['native', 'acp']),
      }),
    )
    .max(64)
    .optional(),
})
export type Selection = z.infer<typeof selection>

export function selected(settings: Settings, kernel: KernelId): Selection {
  const value = records(settings.kernels)[kernel]
  if (value === undefined) {
    const { accounts, active, route } = initialChoice(kernel)
    return { accounts, active, route }
  }
  const parsed = selection.safeParse(value)
  if (!parsed.success) throw new ManagerError('内核账号配置异常，已保留原数据。')
  const state = parsed.data
  const ids = new Set(state.accounts.map((a) => a.id))
  if (
    ids.size !== state.accounts.length ||
    !ids.has(state.active) ||
    !ids.has('default') ||
    (kernel !== 'codex' && kernel !== 'claude' && (state.route !== 'acp' || ids.size !== 1)) ||
    state.accounts.some(
      (a) =>
        (a.id === 'default') !== (a.provider === 'default') ||
        (a.provider === 'kimi' || a.provider === 'kimi-global'
          ? !a.model || !a.keyEnv
          : !!a.model || !!a.keyEnv),
    )
  )
    throw new ManagerError('内核账号配置异常，已保留原数据。')
  return state
}

export function configuredProfiles(settings: Settings, kernel: KernelId) {
  return Object.entries(records(settings.agents)).flatMap(([id, value]) => {
    const mode = managedChoice(id, value)
    if (mode?.kernel !== kernel) return []
    return [{ id, route: mode.route, account: mode.account, disabled: !!records(value).disabled }]
  })
}

export function excludeProfile(settings: Settings, kernel: KernelId, id: string, remove: boolean) {
  const agents = { ...records(settings.agents) }
  const mode = managedChoice(id, agents[id])
  if (mode?.kernel !== kernel) throw new ManagerError('配置已变更，请刷新后重试。')
  const current = selected(settings, kernel)
  if (remove) {
    delete agents[id]
    const excluded = current.excluded ?? []
    if (!excluded.some((item) => item.account === mode.account && item.route === mode.route))
      current.excluded = [...excluded, { account: mode.account, route: mode.route }]
  } else {
    current.disabled = true
    for (const profile of configuredProfiles(settings, kernel))
      agents[profile.id] = { ...records(agents[profile.id]), disabled: true }
  }
  return {
    ...settings,
    agents,
    kernels: { ...records(settings.kernels), [kernel]: { ...current, revision: randomUUID() } },
  }
}

export function saveAccounts(settings: Settings, kernel: KernelId, choice: Selection) {
  return {
    ...settings,
    kernels: { ...records(settings.kernels), [kernel]: { ...choice, revision: randomUUID() } },
  }
}

export function saveChoice(
  settings: Settings,
  { kernel, active, route, accounts }: Choice,
  activate = false,
) {
  const current = selected(settings, kernel)
  const excluded = current.excluded?.filter(
    (item) => !activate || item.account !== active || item.route !== route,
  )

  delete current.excluded
  const kernels = {
    ...records(settings.kernels),
    [kernel]: {
      ...current,
      active,
      route,
      accounts,
      revision: randomUUID(),
      ...(excluded?.length ? { excluded } : {}),
    },
  }
  if (current.disabled && !activate) return { ...settings, kernels }
  const routes = new Set([route])
  for (const previous of configuredProfiles(settings, kernel))
    if (!previous.disabled) routes.add(previous.route)
  let next: Settings = { ...settings, kernels }
  for (const protocol of routes) {
    if (excluded?.some((item) => item.account === active && item.route === protocol)) continue
    next = addProfile(next, { kernel, active, route: protocol, accounts })
  }
  return next
}

export function managedChoice(id: string, value: unknown) {
  if (!id.startsWith('p-') || !z.uuid().safeParse(id.slice(2)).success || !value || typeof value !== 'object')
    return
  const agent = value as Settings
  if (
    typeof agent.name !== 'string' ||
    !agent.name.trim() ||
    (agent.env !== undefined &&
      (!agent.env ||
        typeof agent.env !== 'object' ||
        Array.isArray(agent.env) ||
        Object.keys(agent.env).length))
  )
    return
  const args = agent.args ?? []
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) return
  if (agent.command === 'codex-acp' || agent.command === 'claude-agent-acp') {
    if (agent.runtime !== undefined) return
    const kernel: KernelId = agent.command === 'codex-acp' ? 'codex' : 'claude'
    try {
      const mode = parseLaunch(args)
      if (mode) return { kernel, ...mode }
    } catch {}
    return
  }
  for (const kernel of ['opencode', 'pi', 'agy'] as const) {
    const spec = profileFor(initialChoice(kernel))
    if (
      agent.command === spec.command &&
      agent.runtime === spec.runtime &&
      JSON.stringify(args) === JSON.stringify(spec.args)
    )
      return { kernel, route: 'acp' as const, account: 'default' }
  }
}

// Metadata changes must never enable a disabled route or reconstruct a removed one.
export function updateAccount(
  settings: Settings,
  request: Extract<ManagerRequest, { action: 'rename' | 'deleteAccount' }>,
) {
  const { kernel, id } = request
  const choice = selected(settings, kernel)
  const account = choice.accounts.find((a) => a.id === id)
  if (!account) throw new ManagerError('账号已移除，请刷新后重试。')
  if (request.action === 'deleteAccount') {
    if (choice.active === id) throw new ManagerError('请先选择其他默认账号。')
    if (choice.recipients) delete choice.recipients[id]
    choice.accounts = choice.accounts.filter((a) => a.id !== id)
    if (choice.excluded) choice.excluded = choice.excluded.filter((item) => item.account !== id)
  } else {
    if (choice.accounts.some((a) => a.id !== id && a.label === request.label))
      throw new ManagerError('账号名称重复。')
    account.label = request.label
  }
  const agents = { ...records(settings.agents) }
  for (const profile of configuredProfiles(settings, kernel)) {
    if (profile.account !== id) continue
    if (request.action === 'deleteAccount') delete agents[profile.id]
    else
      agents[profile.id] = {
        ...records(agents[profile.id]),
        name: profileFor({ ...choice, kernel, active: id, route: profile.route }).name,
      }
  }
  return {
    ...settings,
    agents,
    kernels: { ...records(settings.kernels), [kernel]: { ...choice, revision: randomUUID() } },
  }
}

// Retire both launch IDs together. The old session origin remains in the
// kernel switch store, so history and approvals cannot follow the new login.
export function changeRecipient(settings: Settings, kernel: KernelId, id: string, digest?: string) {
  const choice = selected(settings, kernel)
  if (!choice.accounts.some((a) => a.id === id)) throw new ManagerError('账号已移除，请刷新后重试。')
  const previous = choice.recipients?.[id]
  if (digest && previous === digest) return settings
  const agents = { ...records(settings.agents) }
  if (previous || !digest) {
    for (const profile of configuredProfiles(settings, kernel)) {
      if (profile.account !== id) continue
      agents['p-' + randomUUID()] = agents[profile.id]
      delete agents[profile.id]
    }
  }
  choice.recipients ??= {}
  if (digest) choice.recipients[id] = digest
  else delete choice.recipients[id]
  return saveAccounts({ ...settings, agents }, kernel, choice)
}

export function replaceSource(settings: Settings, kernel: KernelId, id: string, next: Account) {
  const state = selected(settings, kernel)
  const agents = { ...records(settings.agents) }
  state.accounts = state.accounts.map((a) => (a.id === id ? next : a))
  if (state.active === id) state.active = next.id
  if (state.recipients) delete state.recipients[id]
  for (const exclusion of state.excluded ?? []) if (exclusion.account === id) exclusion.account = next.id
  for (const profile of configuredProfiles(settings, kernel)) {
    if (profile.account !== id) continue
    agents['p-' + randomUUID()] = {
      ...profileFor({ ...state, kernel, route: profile.route, active: next.id }),
      disabled: profile.disabled,
    }
    delete agents[profile.id]
  }
  return saveAccounts({ ...settings, agents }, kernel, state)
}
