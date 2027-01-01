import { parseLaunch } from '../shared/profiles.ts'
import { profileID } from '../shared/manager.ts'
import type { Context } from '@deepseek-ai/cordis'
import { acpAgentIdFromRoute } from '../../vendor/acp/src/contract/agent-config.ts'
import { bundleName } from '../shared/bridge-remote.ts'
import { profileEngine } from '../shared/kernel-engine.ts'
import type { Engine } from '../shared/schema.ts'
import { clientValue } from './client-state.ts'

type Profile = {
  engine: Engine
  label?: string
  inactive?: boolean
  account?: string
  preferred?: boolean
  configuredModel?: string
  switchable?: boolean
}
type Launch = { command: string; name: string; runtime?: string; args?: string[] }
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeRouteOwnership: {
      subscribe(listener: () => void): () => void
      getSnapshot(): { providers: string[]; historicalProviders: string[]; switchableProviders?: string[] }
    }
  }
}

// Use the same accepted settings and live ownership ledger as the composer.
// Keep only public labels and product names. Identity never comes from labels.
export const profiles = clientValue<ReadonlyMap<string, Profile> | undefined>(undefined)
type Form = {
  agents?: Record<string, Launch>
  kernels?: Record<
    string,
    { active?: string; route?: string; accounts?: Array<{ id: string; provider: string; model?: string }> }
  >
}

// A parked account remains addressable for history and in-flight operations.
// Do not offer it as a separate kernel when starting or handing off a chat.
function profile(id: string, launch: Launch, kernels: Form['kernels']): Profile {
  const engine = profileEngine(id, launch)
  const info: Profile = { engine, label: launch.name }
  if ((engine !== 'claude' && engine !== 'codex') || !profileID.safeParse(id).success) return info
  try {
    const mode = parseLaunch(launch.args ?? [])
    if (!mode) return info
    const choice = kernels?.[engine]
    const account = choice?.accounts?.find((item) => item.id === mode.account)
    return {
      ...(engine === 'claude' && account?.provider.startsWith('kimi') && { configuredModel: account.model }),
      ...info,
      account: mode.account,
      preferred: mode.route === choice?.route,
      inactive: mode.account !== (choice?.active ?? 'default'),
    }
  } catch {
    return info
  }
}

export function selectable(provider: string) {
  return !profiles.read()?.get(provider)?.inactive
}

export function followProfiles(ctx: Context) {
  ctx.inject(['configForms', 'agentBridgeRouteOwnership'], (scope) => {
    const form = scope.configForms.get<Form>(bundleName)
    const routes = scope.agentBridgeRouteOwnership
    const sync = () => {
      const { agents, kernels } = form.getSnapshot().value ?? {}
      const { providers, historicalProviders, switchableProviders } = routes.getSnapshot()
      const next = new Map<string, Profile>()
      for (const provider of historicalProviders) next.set(provider, { engine: 'external' })
      for (const provider of providers) {
        const id = acpAgentIdFromRoute(provider)
        const launch = id && agents?.[id]
        next.set(provider, {
          ...(id && launch ? profile(id, launch, kernels) : { engine: 'external' as const }),
          switchable: switchableProviders?.includes(provider),
        })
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
