import type { Account, KernelId, ManagerRow } from './manager.ts'

export interface ProfileIdentity {
  id: string
  provider: string
  kernel: KernelId
  account: string
  route: 'native' | 'acp'
  label?: string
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

export function parseLaunch(args: readonly string[]) {
  if (!args[0]?.startsWith('--dsh-bridge=')) return
  const match = /^--dsh-bridge=(acp|native):(default|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(
    args[0],
  )
  if (!match || args.length !== 1) throw Error('Invalid Agent Bridge launch profile')
  return { route: match[1] as 'acp' | 'native', account: match[2]! }
}

export function accountAlias(rows: ManagerRow[], a: { kernel: string; account: string }) {
  return (
    rows.find((r) => r.kernel === a.kernel)?.accounts.find((item) => item.id === a.account)?.label ||
    '账号 ' + a.account.slice(-8)
  )
}
