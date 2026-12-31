import { productFor } from './profiles.ts'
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
const limits = z.object({
  parallel: z.int().min(1).max(32),
  depth: z.int().min(1).max(16),
  retries: z.int().min(0).max(5),
  hops: z.int().min(1).max(100),
  minutes: z.int().min(1).max(1440),
  tokens: z.int().min(0).max(100000000),
  members: z.int().min(1).max(100),
})
export type Limits = z.infer<typeof limits>
export const defaults: Limits = {
  parallel: 4,
  depth: 3,
  retries: 1,
  hops: 8,
  minutes: 60,
  tokens: 0,
  members: 12,
}
// Preserve the empty compatibility payload returned by the original Bridge.
const state = z.object({
  revision: z.int(),
  teams: z.array(z.never()),
  jobs: z.array(z.never()),
  limits,
  templates: z.array(z.never()),
  paused: z.array(id),
})
type State = z.infer<typeof state>
export const fresh = (): State => ({
  revision: 0,
  teams: [],
  jobs: [],
  limits: { ...defaults, parallel: 8, members: 40 },
  templates: [],
  paused: [],
})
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
  data: state,
  pluginVersion: z.string().optional(),
  planningSessions: z.array(id).optional(),
})
export type Snapshot = z.infer<typeof snapshot>
export function engine(provider: string): Engine {
  if (provider.startsWith('acp-'))
    return (
      productFor(provider)?.kernel ??
      engines.find((k) => k !== 'dsh' && k === provider.slice(4)) ??
      'external'
    )
  return engines.find((k) => k === provider) ?? 'dsh'
}
