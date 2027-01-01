import type { KernelManager } from './manager.ts'
import { managedChoice, records, selected, type Settings } from './kernel-config.ts'
import { bridges, scanAgents } from './local-agents.ts'
import { launchAgent } from './acp-defaults.ts'

type Agent = {
  command: string
  args: readonly string[]
  env: Readonly<Record<string, string>>
}

// The child receives the selected account metadata, never a key. Keep the
// display label out of the launch identity so renames preserve live bindings.
export function resolvedProfile<T extends Agent>(
  manager: KernelManager,
  settings: Settings,
  id: string,
  agent: T,
) {
  try {
    if (records(records(settings.agents)[id]).disabled) return
    const identity = manager.lookup('acp-' + id)
    if (!identity) {
      if ('nativeKernel' in agent || 'acpKernel' in agent) return
      if (managedChoice(id, agent) || agent.args.some((arg) => arg.startsWith('--dsh-bridge='))) return
      return launchAgent(agent)
    }
    if (!identity.available) return
    const { kernel, account } = identity
    const runtime = manager.runtime(kernel, account)
    if (kernel === 'agy' || kernel === 'opencode')
      return { ...agent, command: runtime.executable ?? manager.executable(kernel) ?? agent.command }
    // Keep the validated executable even when a host variable names another
    // installation. A staged repair must also run without using the broken CLI.
    const variable = bridges.get(agent.command)?.variable
    if (runtime.executable && variable && identity.route === 'acp')
      agent = { ...agent, env: { ...agent.env, [variable]: runtime.executable, DISABLE_AUTOUPDATER: '1' } }
    if (kernel === 'pi') return launchAgent(agent)
    if (identity.route === 'acp' && account === 'default') return launchAgent({ ...agent, acpKernel: kernel })
    const record = selected(settings, kernel).accounts.find((a) => a.id === account)
    if (!record) return
    const env = {
      ...agent.env,
      ...runtime.env,
      DSH_BRIDGE_ACCOUNT_OPTIONS: JSON.stringify({ ...record, label: 'Bridge' }),
    }
    if (identity.route === 'native') {
      const command = runtime.executable ?? manager.executable(kernel)
      if (!command) return
      return {
        ...agent,
        command,
        args: [],
        nativeKernel: kernel,
        env: runtime.executable ? { ...env, DISABLE_AUTOUPDATER: '1' } : env,
      }
    }
    return launchAgent({ ...agent, acpKernel: kernel, env })
  } catch {
    // Never redirect a missing or damaged account to the machine login.
    return
  }
}

export async function scanProfiles(manager: KernelManager, agents: Record<string, Agent>) {
  const checks = await scanAgents(agents)
  return checks.map(({ id, cli, found, path }) => {
    const identity = manager.lookup('acp-' + id)
    if (!identity) return { id, cli, found, path, standard: false }
    return {
      id,
      cli,
      found: identity.available,
      path: identity.available ? manager.executable(identity.kernel) : undefined,
      standard: true,
    }
  })
}
