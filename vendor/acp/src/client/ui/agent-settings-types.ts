import type { AccountTarget } from './account-query.ts'
import type { AcpLocaleKey } from './locales.ts'
import { type AcpAccountUsageView } from '../../contract/account-usage.ts'

export type AcpTranslate = (key: AcpLocaleKey, params?: Record<string, string | number>) => string

export interface AcpSectionWire {
  accountUsage(
    target: AccountTarget,
    refresh: boolean,
    peek?: boolean,
    automatic?: boolean,
  ): Promise<AcpAccountUsageView>
}
