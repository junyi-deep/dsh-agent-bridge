import type { ProfileIdentity } from '../shared/profiles.ts'
import { fileURLToPath } from 'node:url'
import { bridges, profileEngine, windowsPath } from './local-agents.ts'

// Resolve from this package on every host start. Never store a user-specific
// path in DSH or rely on a global npm bin directory. Custom paths pass through.
export function launchAgent<
  T extends { command: string; args: readonly string[]; env: Readonly<Record<string, string>> },
>(agent: T) {
  if (!bridges.has(agent.command) && agent.command !== 'opencode') return agent
  const hadPath = Object.keys(agent.env).some((key) =>
    process.platform === 'win32' ? key.toUpperCase() === 'PATH' : key === 'PATH',
  )
  if (process.platform === 'win32' && !hadPath) {
    agent = { ...agent, env: { ...agent.env, PATH: windowsPath(process.env) } }
  }
  if (agent.command === 'opencode') return agent
  const entry = fileURLToPath(new URL('./acp-run.js', import.meta.url))
  return {
    ...agent,
    command: process.execPath,
    args: [entry, agent.command, ...agent.args],
    env: {
      ...agent.env,
      ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      ...(hadPath ? { DSH_BRIDGE_EXPLICIT_PATH: '1' } : {}),
    },
  }
}

// Only the bundled, unmodified launch can predict conventional resource
// roots. A custom executable, flags or profile environment may redirect
// discovery. Never open configured paths or forward their values to the UI.
export function commandScope(
  id: string,
  profile: {
    command: string
    args: readonly string[]
    env: Readonly<Record<string, string>>
    runtime?: string
  },
  inherited: NodeJS.ProcessEnv = process.env,
  identity?: ProfileIdentity,
) {
  const kernel = profileEngine(id, profile)
  const standard = identity?.kernel === kernel && identity.available
  if (kernel === 'external' || kernel === 'agy' || Object.keys(profile.env).length) return
  const command = { claude: 'claude-agent-acp', codex: 'codex-acp', pi: 'pi-acp', opencode: 'opencode' }[
    kernel
  ]
  if (
    profile.command !== command ||
    (kernel === 'opencode'
      ? profile.args.length !== 1 || profile.args[0] !== 'acp'
      : !standard && profile.args.length !== 0)
  )
    return
  const redirects = {
    claude: ['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_EXECUTABLE', 'CLAUDE_CODE_PATH'],
    codex: ['CODEX_HOME', 'CODEX_PATH', 'CODEX_BIN'],
    opencode: ['OPENCODE_CONFIG', 'OPENCODE_CONFIG_DIR', 'OPENCODE_CONFIG_CONTENT', 'XDG_CONFIG_HOME'],
    pi: ['PI_CODING_AGENT_DIR', 'PI_CODING_AGENT_CONFIG_DIR', 'PI_ACP_PI_COMMAND'],
  }[kernel]
  if (Object.keys(inherited).some((k) => redirects.includes(k.toUpperCase()))) return
  if (!standard && id !== kernel && kernel !== 'claude' && kernel !== 'codex') return
  return { kernel, projectOnly: standard ? identity.account !== 'default' : id !== kernel } as const
}
