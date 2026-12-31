import { Context } from '@deepseek-ai/cordis'
import { attachProfile, resolvedProfile, scanProfiles } from './managed-profiles.ts'
import { KernelManager } from './manager.ts'
import type { ManagerRow } from '../shared/manager.ts'
import { probeQueue } from '../shared/probes.ts'
import { profileEngine } from './local-agents.ts'
import { commandScope, launchAgent, seedAgents } from './acp-defaults.ts'
import type { BridgeConfig } from './acp.ts'

export function createProfiles(ctx: Context, config: BridgeConfig) {
  const entry = ctx.fiber.entry
  const manager = new KernelManager()
  let active = true
  ctx.effect(() => () => {
    active = false
  })
  return {
    manager,
    agents: {
      get: (): ReturnType<BridgeConfig['agents']['get']> =>
        Object.fromEntries(
          Object.entries(config.agents.get()).map(([id, agent]) => [
            id,
            launchAgent(resolvedProfile(id, agent)),
          ]),
        ),
    },
    async activate(row: ManagerRow) {
      const editor = ctx.get('configEditor', false)
      if (!entry || !editor) throw Error('DSH configuration editor unavailable')
      await editor.edit(entry, (current) => attachProfile(current, row))
      ctx.get('agentBridgeReload', false)?.refresh()
    },
    scan: () => scanProfiles(config.agents.get()),
    commandScope: (id: string) => {
      const profiles = config.agents.get()
      return Object.hasOwn(profiles, id) ? commandScope(id, profiles[id]!) : undefined
    },
    kind: (id: string) => {
      const profiles = config.agents.get()
      return Object.hasOwn(profiles, id) ? profileEngine(id, profiles[id]!) : undefined
    },
    warmup() {
      const ready = ctx[Context.root].loader.await()
      void ready
        .then(async () => {
          if (!active) return
          if (entry && !Object.hasOwn(entry.options.config ?? {}, 'agents')) {
            await ctx.configEditor.edit(entry, seedAgents)
          }
          const local = await scanProfiles(config.agents.get())
          await probeQueue(
            local.filter((row) => row.found),
            async ({ id }) => {
              const provider = 'acp-' + id
              if (!ctx.get('agentBridgeReload', false)?.ownsProvider(provider)) return
              await ctx.llm.listModels(provider).catch(() => undefined)
            },
            () => active,
          )
        })
        .catch(() => {
          if (active) ctx.logger.warn('外部内核自动检查失败，可在设置中重新扫描。')
        })
    },
  }
}
