import { join } from 'node:path'
import { kernelRuntime } from './manager.ts'
import { external, externalCli } from './manager-process.ts'
import { scanAgents, bridges } from './local-agents.ts'
import { defaultAgents } from './acp-defaults.ts'
import { profileId, productFor } from '../shared/profiles.ts'
import type { ManagerRow } from '../shared/manager.ts'
import { names } from '../shared/schema.ts'

export function parseLaunch(args: readonly string[]) {
  if (!args[0]?.startsWith('--dsh-bridge=')) return
  const match = /^--dsh-bridge=(acp|native):(default|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(
    args[0],
  )
  if (!match || args.length !== 1) throw Error('Invalid Agent Bridge launch profile')
  return { route: match[1] as 'acp' | 'native', account: match[2]! }
}

export function profileFor(row: ManagerRow) {
  const { kernel, active, route } = row
  if (kernel === 'agy') return { name: 'Antigravity', ...agy }
  const base = defaultAgents()[kernel]
  if (profileId(row) === kernel) return base
  const account = row.accounts.find((a) => a.id === active)
  if (!account) throw Error('Missing account')
  // The built-in runtime is a singleton. Additional routes are ordinary ACP
  // profiles. Only the child reads credentials, after selecting this account.
  return {
    name: [names[kernel], route === 'native' ? '原生' : 'ACP', active === 'default' ? '' : account.label]
      .filter(Boolean)
      .join(' · '),
    command: base.command,
    args: ['--dsh-bridge=' + route + ':' + active],
  }
}

type Launch = {
  command: string
  args?: readonly string[]
  runtime?: string
  env?: Readonly<Record<string, string>>
}
function sameLaunch(a: Launch, b: Launch) {
  return (
    a.command === b.command &&
    a.runtime === b.runtime &&
    Object.keys(a.env ?? {}).length === 0 &&
    JSON.stringify(a.args ?? []) === JSON.stringify(b.args ?? [])
  )
}
const agy = { command: 'agy', args: ['acp', '--stdio'], runtime: 'antigravity' }
function standard(id: string, agent: Launch) {
  const identity = productFor('acp-' + id)
  if (identity && (identity.native || identity.account)) {
    return sameLaunch(agent, {
      command: defaultAgents()[identity.kernel].command,
      args: ['--dsh-bridge=' + (identity.native ? 'native' : 'acp') + ':' + (identity.account ?? 'default')],
    })
  }
  const profiles: Record<string, Launch> = { ...defaultAgents(), agy }
  return Object.hasOwn(profiles, id) && sameLaunch(agent, profiles[id]!)
}

export function attachProfile(current: Record<string, unknown>, row: ManagerRow) {
  const id = profileId(row)
  const profile = profileFor(row)
  const existing = current.agents
  if (existing !== undefined && (!existing || typeof existing !== 'object' || Array.isArray(existing)))
    throw Error('Invalid ACP configuration')
  const agents = (existing ?? defaultAgents()) as Record<string, Launch>
  if (Object.hasOwn(agents, id)) {
    const prev = agents[id]!
    if (!prev || !sameLaunch(prev, profile)) throw Error('Occupied profile')
    return current
  }
  if (
    'runtime' in profile &&
    Object.entries(agents).some(([key, p]) => (p.runtime ?? key) === profile.runtime)
  )
    throw Error('Runtime already configured')
  return { ...current, agents: { ...agents, [id]: profile } }
}

// Never hand a binding to a different account, even if a user merged two
// configuration files. Leave the ID registered so correcting it restores access.
export function resolvedProfile<T extends Required<Pick<Launch, 'command' | 'env' | 'args'>> & Launch>(
  id: string,
  agent: T,
): T {
  const command = agent.command
  const identity = productFor('acp-' + id)
  try {
    if (identity?.native || identity?.account || agent.args.some((arg) => arg.startsWith('--dsh-bridge='))) {
      if (!identity || !standard(id, agent)) throw Error('Account mismatch')
      if (!identity.account) return agent
      const account = kernelRuntime(identity.kernel, undefined, identity.account)
      const dir = identity.kernel === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME'
      return {
        ...agent,
        env: {
          DSH_BRIDGE_ACCOUNT: identity.account,
          ...(account.env[dir] ? { [dir]: account.env[dir] } : {}),
        },
      }
    }
    if ((command !== 'opencode' && command !== 'agy') || Object.keys(agent.env).length) return agent
    const executable = kernelRuntime(command, undefined, 'default').executable
    if (executable) return { ...agent, command: executable }
    if (externalCli(command, process.env, true)) return agent
    const fallback = externalCli(command)
    if (fallback) return { ...agent, command: fallback }
  } catch {
    // An impossible path leaves the other profiles operational.
    return { ...agent, command: join(process.execPath, 'invalid-bridge-profile'), args: [], env: {} }
  }
  return agent
}

export async function scanProfiles(
  agents: Record<string, Launch & { args: readonly string[]; env: Record<string, string> }>,
) {
  const resolved = Object.fromEntries(Object.entries(agents).map(([id, a]) => [id, resolvedProfile(id, a)]))
  const scanned = await scanAgents(resolved)
  for (const row of scanned) {
    const agent = agents[row.id]!
    const bridge = bridges.get(agent.command)
    if (
      !bridge ||
      Object.keys(agent.env).some((k) => k.toUpperCase() === 'PATH' || k.toUpperCase() === bridge.variable)
    )
      continue
    try {
      const kernel = row.cli as 'pi' | 'claude' | 'codex'
      const path = process.env[bridge.variable]
        ? row.path
        : (kernelRuntime(kernel, undefined, 'default').executable ??
          row.path ??
          (await external(kernel, process.env)))
      row.path = path
      row.found = Boolean(path)
    } catch {
      row.path = undefined
      row.found = false
    }
  }
  for (const [id, agent] of Object.entries(resolved)) {
    if (agent.command === join(process.execPath, 'invalid-bridge-profile'))
      scanned.push({ id, cli: productFor('acp-' + id)?.kernel ?? id, path: undefined, found: false })
  }
  return scanned.map((row) => ({ ...row, standard: standard(row.id, agents[row.id]!) }))
}
