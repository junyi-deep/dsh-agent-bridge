// The configured runtime and the command determine the product. Display names
// and registry catalog labels are editable and must never select an account.
function packedName(command: string) {
  return command.split(/[\\/]/).pop() ?? ''
}

export function profileEngine(_id: string, profile: { command: string; runtime?: string }) {
  const runtime = profile.runtime
  if (runtime === 'claude' || runtime === 'codex') return runtime
  if (profile.runtime === 'antigravity') return 'agy'
  if (profile.runtime) return 'external'
  const cmd = packedName(profile.command).replace(/\.(?:exe|cmd|bat)$/i, '')
  switch (cmd) {
    case 'claude-agent-acp':
      return 'claude'
    case 'codex-acp':
      return 'codex'
    case 'pi-acp':
      return 'pi'
    case 'opencode':
      return 'opencode'
    default:
      return 'external'
  }
}

// Only bare bundled aliases invoke adapters. An absolute executable path
// with the same basename is always passed through to the host unchanged.
export const bundledCommands = {
  'claude-agent-acp': { cli: 'claude', variable: 'CLAUDE_CODE_EXECUTABLE' },
  'codex-acp': { cli: 'codex', variable: 'CODEX_PATH' },
  'pi-acp': { cli: 'pi', variable: 'PI_ACP_PI_COMMAND' },
} as const
