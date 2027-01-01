import { z } from 'zod'

export const copySessionPrefix = 'session-bridge-history-'
export const historyEngines = ['claude', 'codex', 'opencode', 'pi'] as const
const agent = z.enum(historyEngines)
const id = z.string().min(1).max(256)
const token = z.string().regex(/^[a-f\d]{64}$/)
const key = { id: token, workspace: id }
const choice = { ...key, direct: z.literal(true).optional() }
export const historyRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('skip'), sid: id }),
  z.strictObject({
    action: z.literal('list'),
    agent: agent.optional(),
    account: id.optional(),
    deep: z.boolean().optional(),
    preferred: id.optional(),
    query: z.string().max(160).optional(),
    workspace: id.optional(),
    since: z.int().nonnegative().optional(),
    before: z.int().positive().optional(),
    offset: z.int().nonnegative().optional(),
    refresh: z.boolean().optional(),
  }),
  z.strictObject({ action: z.literal('preview'), ...choice, model: id.optional() }),
  z.strictObject({
    action: z.literal('import'),
    copy: z.uuid().optional(),
    ...choice,
    revision: token,
    model: id,
  }),
  z.strictObject({
    action: z.literal('resume'),
    renew: z.boolean().optional(),
    ...choice,
    revision: token,
    model: id,
  }),
])

const row = z.strictObject({
  ...key,
  agent,
  account: id.optional(),
  title: z.string(),
  updated: z.number(),
  excerpt: z.string(),
  sid: id.optional(),
  parked: z.boolean().optional(),
  boundWorkspace: id.optional(),
  copies: z.array(z.strictObject({ sid: id, archived: z.boolean() })).optional(),
  archived: z.boolean().optional(),
})

export const historySnapshot = z.strictObject({
  ...choice,
  agent,
  account: id.optional(),
  nativeId: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(['user', 'assistant']),
        text: z.string().min(1).max(12000),
      }),
    )
    .min(1)
    .max(40),
  truncated: z.boolean(),
})
export const historyResult = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('list'),
    rows: z.array(row),
    total: z.int(),
    workspaces: z.array(z.strictObject({ id, label: z.string() })),
    accounts: z.array(z.strictObject({ id, label: z.string() })),
    warning: z.string(),
  }),
  z.strictObject({
    kind: z.literal('preview'),
    row,
    snapshot: historySnapshot,
    revision: token,
    models: z.array(z.string()),
    recipient: z.string(),
    defaultRecipient: z.boolean().optional(),
    renew: z.boolean().optional(),
    occupied: z.boolean().optional(),
    native: z.literal(true).optional(),
    direct: z.literal(true).optional(),
    alternate: z.literal(true).optional(),
  }),
  z.strictObject({ kind: z.literal('opened'), sid: id }),
  z.strictObject({ kind: z.literal('error'), note: z.string() }),
])

export type HistoryRequest = z.infer<typeof historyRequest>
export type HistoryResult = z.infer<typeof historyResult>
export type HistorySnapshot = z.infer<typeof historySnapshot>
export type HistoryRow = z.infer<typeof row>
export const historyPage = 16
