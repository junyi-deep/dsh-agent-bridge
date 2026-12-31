import type { Account, KernelId, ManagerRow } from './manager.ts'

export interface ProfileIdentity {
  id: string
  provider: string
  kernel: KernelId
  account: string
  route: 'native' | 'acp'
  accountProvider: Account['provider']
  available: boolean
  persistent: boolean
}

export function profileId(row: Pick<ManagerRow, 'profileId'>) {
  return row.profileId
}

export const providers = [
  { id: 'isolated', label: '独立登录' },
  { id: 'kimi', label: 'Kimi Code · 国内' },
  { id: 'kimi-global', label: 'Kimi Code · 国际' },
  { id: 'cc-switch', label: 'CC Switch · 跟随本机' },
] as const

export function providerLabel(provider: string) {
  return provider === 'default'
    ? '本机登录'
    : (providers.find((p) => p.id === provider)?.label ?? '其他服务商')
}
export function protocolLabel(kernel: string, route: string) {
  return route === 'acp' ? 'ACP' : kernel === 'claude' ? 'Stream JSON' : 'App Server'
}
