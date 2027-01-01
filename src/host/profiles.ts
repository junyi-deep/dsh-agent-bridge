import { notice } from './language.ts'
import { Context } from '@deepseek-ai/cordis'
import { resolvedProfile, scanProfiles } from './managed-profiles.ts'
import { selected } from './kernel-config.ts'
import { KernelManager } from './manager.ts'
import type { ManagerRow } from '../shared/manager.ts'
import { probeQueue } from '../shared/probes.ts'
import { profileEngine } from './local-agents.ts'
import { commandScope } from './acp-defaults.ts'
import type { BridgeConfig } from './acp.ts'

export function createProfiles(ctx: Context, config: BridgeConfig) {
  const entry = ctx.fiber.entry
  const read = () => {
    const raw = entry?.options.config
    const kernels = config.kernels?.get()
    return {
      ...(entry ? (raw ?? {}) : { agents: config.agents.get() }),
      ...(kernels === undefined ? {} : { kernels }),
    }
  }
  function owns(provider: string) {
    return ctx.get('agentBridgeReload', false)?.ownsProvider(provider) === true
  }
  const manager = new KernelManager(undefined, undefined, {
    read,
    async edit(change) {
      const editor = ctx.get('configEditor', false)
      if (!entry || !editor) throw Error('DSH configuration editor unavailable')
      await editor.edit(entry, change)
    },
  })
  let active = true
  let started = false
  manager.onReady = (provider) => {
    if (active && owns(provider)) void ctx.llm.listModels(provider).catch(() => undefined)
  }
  ctx.effect(() => () => {
    active = false
  })
  return {
    manager,
    historySources() {
      return (['claude', 'codex'] as const).flatMap((agent) => {
        const state = selected(read(), agent)
        return state.accounts.map(({ id: account, label, provider }) => {
          let directory: string | undefined
          if (provider !== 'default' && provider !== 'cc-switch') {
            try {
              const env = manager.runtime(agent, account).env
              directory = agent === 'claude' ? env.CLAUDE_CONFIG_DIR : env.CODEX_HOME
            } catch {}
          }
          return { agent, account, label, directory, active: state.active === account }
        })
      })
    },
    lookup: manager.lookup.bind(manager),
    preferred: (kernel: ManagerRow['kernel']) => selected(read(), kernel).route,
    target(...args: Parameters<typeof manager.target>) {
      const target = manager.target(...args)
      return target && owns(target.provider) ? target : undefined
    },
    agents: {
      get: (): ReturnType<BridgeConfig['agents']['get']> => {
        const settings = read()
        return Object.fromEntries(
          Object.entries(config.agents.get()).flatMap(([id, agent]) => {
            const launch = resolvedProfile(manager, settings, id, agent)
            return launch ? [[id, launch]] : []
          }),
        )
      },
    },
    activate: (row: ManagerRow) => manager.activate(row),
    scan: () => scanProfiles(manager, config.agents.get()),
    commandScope: (id: string) => {
      const profiles = config.agents.get()
      if (!Object.hasOwn(profiles, id)) return
      const identity = manager.lookup('acp-' + id)
      return commandScope(id, profiles[id]!, process.env, identity)
    },
    kind: (id: string) => {
      const profiles = config.agents.get()
      if (Object.hasOwn(profiles, id))
        return manager.lookup('acp-' + id)?.kernel ?? profileEngine(id, profiles[id]!)
    },
    warmup() {
      if (started) return
      started = true
      void ctx[Context.root].loader
        .await()
        .then(async () => {
          if (!active) return
          if (entry) void manager.discover()
          if (!active) return
          const local = await scanProfiles(manager, config.agents.get())
          await probeQueue(
            local.filter((row) => row.found && row.standard),
            async ({ id }) => {
              const provider = 'acp-' + id
              if (!owns(provider)) return
              await ctx.llm.listModels(provider).catch(() => undefined)
            },
            () => active,
          )
        })
        .catch(() => {
          if (active) ctx.logger.warn(notice(ctx, '外部内核自动检查失败，请检查配置写入权限并重新扫描。'))
        })
    },
  }
}
