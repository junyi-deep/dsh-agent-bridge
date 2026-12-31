import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ManagerRow } from '../shared/manager.ts'
import type { BridgeNavigation } from './client-state.ts'

type Status = Pick<ManagerRow, 'kernel' | 'installation' | 'route' | 'auth'> & { busy: boolean }

export interface MarketBridge {
  readonly version: 1
  status(): Promise<readonly Status[]>
  open(page?: 'settings' | 'history'): void
  refresh(): Promise<void>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeMarketV1: MarketBridge
  }
}

export function marketBridge(
  remote: Pick<BridgeRemote, 'manage' | 'scanAgents'>,
  navigation: BridgeNavigation,
  refresh: () => void,
): MarketBridge {
  return {
    version: 1,
    async status() {
      const result = await remote.manage({ action: 'list' })
      if (!result.ok || result.value.error) throw Error('Bridge status unavailable')
      return result.value.rows.map(({ kernel, installation, route, auth, busy }) => ({
        kernel,
        installation,
        route,
        auth,
        busy: !!busy,
      }))
    },
    open(page = 'settings') {
      navigation.open(page)
    },
    async refresh() {
      const result = await remote.scanAgents({})
      if (!result.ok) throw Error('Bridge refresh unavailable')
      refresh()
    },
  }
}
