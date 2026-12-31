import { z } from 'zod'

export const engines = ['dsh', 'claude', 'codex', 'opencode', 'pi', 'agy'] as const
export const names = {
  dsh: 'DSH',
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  pi: 'Pi',
  agy: 'Antigravity',
  external: '外部内核',
}
const engineKinds = z.enum([...engines, 'external'])
export type Engine = z.infer<typeof engineKinds>
const id = z.string().trim().min(1).max(256)
export const session = z.object({
  id,
  wid: z.string(),
  title: z.string(),
  provider: z.string(),
  model: z.string(),
  running: z.boolean(),
  blank: z.boolean().optional(),
  engine: engineKinds.optional(),
  unavailable: z.string().optional(),
  archived: z.boolean(),
  pending: z.number(),
  child: z.boolean(),
})
export type Row = z.infer<typeof session>
export const workspace = z.object({ id, title: z.string(), path: z.string() })
export type Workspace = z.infer<typeof workspace>
export const catalog = z.object({
  sessions: z.array(session),
  workspaces: z.array(workspace),
  providers: z.array(
    z.object({ id, name: z.string(), engine: engineKinds.optional(), unavailable: z.string().optional() }),
  ),
})
export type Catalog = z.infer<typeof catalog>
export type Command = { action: 'handoff'; workspace: string; provider: string; model: string; title: string }
export const result = z.object({
  ok: z.boolean(),
  note: z.string(),
})
export type Result = z.infer<typeof result>
export const snapshot = catalog.extend({
  pluginVersion: z.string().optional(),
})
export type Snapshot = z.infer<typeof snapshot>
export function engine(provider: string): Engine {
  if (provider.startsWith('acp-'))
    return engines.find((k) => k !== 'dsh' && k === provider.slice(4)) ?? 'external'
  return engines.find((k) => k === provider) ?? 'dsh'
}
