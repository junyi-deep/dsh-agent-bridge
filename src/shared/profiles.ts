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
