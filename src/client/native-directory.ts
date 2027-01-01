import type { AcpAgentSessionSnapshotView } from 'dsh-agent-bridge.protocol/client'
import { commandName, commandToken, nativeSpelling } from '../shared/native-command.ts'
import { builtins, commandCaption } from './command-captions.ts'
import { acpRouteId } from '../../vendor/acp/src/contract/agent-config.ts'
import type { Engine } from '../shared/schema.ts'
import { engine } from './profile-directory.ts'
import type { LocalCommand } from '../shared/bridge-remote.ts'

export type NativeEntry = {
  name: string
  description: string
  inputHint?: string
  kind: 'command' | 'skill' | 'native'
  connection?: string
  skillSource?: string
  ambiguous?: boolean
}

export function directoryFor(
  sid: string,
  provider: string,
  view:
    Pick<AcpAgentSessionSnapshotView, 'sessionId' | 'profileId' | 'nativeCommands' | 'freshness'> | undefined,
  preview: LocalCommand[],
  chinese = true,
  kernel: Engine = engine(provider),
): NativeEntry[] {
  if (view && (view.sessionId !== sid || acpRouteId(view.profileId) !== provider)) return []
  const announced = view?.freshness === 'live' && view.nativeCommands
  const local = new Map(preview.map((row) => [row.name, row]))
  const commands = new Map<string, NativeEntry>()
  const add = (item: Pick<NativeEntry, 'name' | 'description' | 'inputHint' | 'skillSource' | 'ambiguous'>, connection?: string) => {
    const name = commandName(item.name)
    if (!name) return
    const prior = commands.get(name)
    if (prior && !(connection && name.startsWith('$'))) return
    if (prior) prior.ambiguous = true
    const known = local.get(name)
    const kind = known?.kind ?? (name.startsWith('skill:') || name.startsWith('$') ? 'skill' : 'native')
    const description = (item.description || known?.description || '')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 240)
    const inputHint = item.inputHint?.slice(0, 120)
    commands.set(prior ? name + '#' + commands.size : name, {
      name,
      ...(item.skillSource && { skillSource: item.skillSource }),
      ...((item.ambiguous || prior) && { ambiguous: true }),
      kind,
      ...(chinese ? commandCaption(kernel, name, description, inputHint) : { description, inputHint }),
      connection,
    })
  }
  // An empty announcement is also authoritative. Never borrow another session's tools.
  if (announced) for (const item of announced.commands) add(item, announced.connectionId)
  else {
    for (const item of preview) add(item)
    for (const [name, description] of builtins(kernel)) add({ name, description })
  }
  return [...commands.values()]
}

export function searchCommands(items: NativeEntry[], provider: string, query: string) {
  const q = query.trim().toLowerCase()
  const matches = items
    .map((item) => {
      const name = item.name.toLowerCase()
      const spelling = nativeSpelling(provider, name).replace(/^\//, '')
      const short = name.replace(/^(?:skill:|\$)/, '')
      const full = commandToken(provider, name).slice(1)
      const rank = !q
        ? 0
        : [name, short, full, spelling].includes(q)
          ? 0
          : [name, short, full].some((s) => s.startsWith(q))
            ? 1
            : name.includes(q)
              ? 2
              : [
                    item.description,
                    item.skillSource,
                    item.inputHint,
                    item.kind === 'skill' ? '技能 Skill' : '命令 Command',
                  ].some((s) => s?.toLowerCase().includes(q))
                ? 3
                : 4
      return { item, rank }
    })
    .filter((x) => x.rank < 4)
    .sort((a, b) => a.rank - b.rank)
  // Keep a same-named DSH command immediately below an exact match. Longer
  // names stay reachable by typing the next character.
  return (q && matches[0]?.rank === 0 ? matches.filter((x) => !x.rank) : matches).map((x) => x.item)
}
