import type { Context } from '@deepseek-ai/cordis'
import { acpAgentIdFromRoute } from '../../vendor/acp/src/contract/agent-config.ts'
import { bundleName } from '../shared/bridge-remote.ts'
import { profileEngine } from '../shared/kernel-engine.ts'
import type { Engine } from '../shared/schema.ts'
import { clientValue } from './client-state.ts'

type Profile = { engine: Engine; label?: string }
type Launch = { command: string; name: string; runtime?: string }
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeRouteOwnership: {
      subscribe(listener: () => void): () => void
      getSnapshot(): { providers: string[]; historicalProviders: string[] }
    }
  }
}

// Use the same accepted settings and live ownership ledger as the composer.
// Keep only public labels and product names. Identity never comes from labels.
export const profiles = clientValue<ReadonlyMap<string, Profile> | undefined>(undefined)
export function followProfiles(ctx: Context) {
  ctx.inject(['configForms', 'agentBridgeRouteOwnership'], (scope) => {
    const form = scope.configForms.get<{ agents?: Record<string, Launch> }>(bundleName)
    const routes = scope.agentBridgeRouteOwnership
    const sync = () => {
      const agents = form.getSnapshot().value?.agents
      const { providers, historicalProviders } = routes.getSnapshot()
      const next = new Map<string, Profile>()
      for (const provider of historicalProviders) next.set(provider, { engine: 'external' })
      for (const provider of providers) {
        const id = acpAgentIdFromRoute(provider)
        const launch = id && agents?.[id]
        next.set(
          provider,
          id && launch ? { label: launch.name, engine: profileEngine(id, launch) } : { engine: 'external' },
        )
      }
      profiles.publish(next)
    }
    scope.effect(() => {
      const offSettings = form.subscribe(sync)
      const offRoutes = routes.subscribe(sync)
      sync()
      return () => {
        offSettings()
        offRoutes()
        profiles.publish(undefined)
      }
    })
  })
}
export function isBridgeProvider(provider: string) {
  return profiles.read()?.has(provider) ?? !!acpAgentIdFromRoute(provider)
}
export function engine(provider: string): Engine {
  return profiles.read()?.get(provider)?.engine ?? (isBridgeProvider(provider) ? 'external' : 'dsh')
}
