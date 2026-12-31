// The configured runtime and the command determine the product. Display names
// and registry catalog labels are editable and must never select an account.
function packedName(command: string) {
  return command.split(/[\\/]/).pop() ?? ''
}

export function profileEngine(id: string, profile: { command: string; runtime?: string }) {
  const runtime = profile.runtime ?? id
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
