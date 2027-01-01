import { delegation, recipientFlags } from './delegation-history.ts'
import { z } from 'zod'
import { session } from './schema.ts'

export function hasReference({ content }: { content: readonly { type: string; text?: string }[] }) {
  return content.some((part) => part.type === 'text' && part.text?.includes('[[bridge-reference:'))
}
export const separateReference = '请取回会话引用单独排队发送，或改用固定引文。'

const id = z.string().min(1).max(512)
const sid = { sid: id }
const mode = z.enum(['queue', 'steer']).optional()
const destination = { ...sid, provider: id, model: id, from: id }
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const branchTarget = { ...sid, provider: id, model: id, through: z.int().positive().optional() }
const operation = z.uuid()
export const threadsRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('revoke'), key: revision }),
  z.strictObject({ action: z.literal('abandon'), ...sid, rpcId: id }),
  z.strictObject({ action: z.literal('grants') }),
  z.strictObject({ action: z.literal('delivery'), ...sid }),
  z.strictObject({ action: z.literal('review'), ...sid, revision }),
  z.strictObject({
    action: z.literal('admit'),
    mode,
    queuedId: id.optional(),
    command: z.strictObject({ name: id, args: z.boolean() }).optional(),
    attachments: z
      .array(z.union([z.strictObject({ receipt: id }), z.strictObject({ image: id })]))
      .max(256)
      .optional(),
    rpcId: id.optional(),
    ...sid,
    revision: revision.optional(),
    decision: z.enum(['none', 'once', 'remember']).optional(),
  }),
  z.strictObject({
    action: z.literal('select-model'),
    ...sid,
    provider: id,
    model: id,
    reasoningEffort: id.optional(),
  }),
  z.strictObject({ action: z.literal('switch-preview'), ...destination }),
  z.strictObject({ action: z.literal('switch'), ...destination, revision, share: z.boolean() }),
  z.strictObject({ action: z.literal('find'), ...sid, query: z.string().max(240) }),
  z.strictObject({ action: z.literal('timeline'), ...sid }),
  z.strictObject({ action: z.literal('native'), ...sid }),
  z.strictObject({ action: z.literal('fork'), ...sid, revision, operation, through: z.int().positive() }),
  z.strictObject({
    action: z.literal('preview'),
    ...sid,
    target: id,
    before: z.int().positive().optional(),
    combined: z.boolean().optional(),
  }),
  z.strictObject({
    action: z.literal('reference'),
    ...sid,
    target: id,
    workspace: id,
    provider: id,
    model: id,
  }),
  z.strictObject({ action: z.literal('branch-preview'), ...branchTarget }),
  z.strictObject({
    action: z.literal('branch'),
    share: z.boolean().optional(),
    revision: revision.optional(),
    operation: operation.optional(),
    empty: z.literal(true).optional(),
    ...branchTarget,
  }),
  z.strictObject({
    action: z.literal('reserve'),
    ...sid,
    rpcId: id.optional(),
    tokens: z.array(z.uuid()).min(1).max(4),
  }),
  z.strictObject({ action: z.literal('summarize'), ...sid, batch: z.uuid() }),
  z.strictObject({ action: z.literal('delegations'), ...sid }),
  z.strictObject({
    action: z.literal('recipients'),
    ...sid,
    targets: z.array(z.strictObject({ provider: id, model: id })).max(24),
  }),
  z.strictObject({
    action: z.literal('delegate'),
    ...sid,
    provider: id,
    model: id,
    recipient: revision.optional(),
    copies: z.int().min(1).max(4).optional(),
  }),
])
export const line = z.object({
  seq: z.int(),
  provider: id.optional(),
  origin: id.optional(),
  localSeq: z.int().optional(),
  role: z.enum(['user', 'assistant']),
  text: z.string(),
  time: z.number(),
})
export const link = z.object({
  from: id,
  through: z.int(),
  anchor: id,
  workspace: id,
  created: z.number(),
  provider: id,
  model: id,
  native: z.literal(true).optional(),
  operation: operation.optional(),
  revision: revision.optional(),
  noHistory: z.literal(true).optional(),
  scope: revision.optional(),
})
export const threadRow = session.extend({
  workspace: z.string(),
  link: link.optional(),
  branchState: z.enum(['pending', 'ready', 'recover']).optional(),
  crossProject: z.boolean().optional(),
})
const identity = z.object({
  provider: id,
  account: id,
  kernel: id,
  route: id,
  accountProvider: id,
  persistent: z.boolean(),
})
export const deliveryTarget = recipientFlags.extend({ label: z.string() })
export const threadsResult = z.object({
  runningTarget: deliveryTarget.optional(),
  queuedTargets: z.array(deliveryTarget.nullable()).optional(),
  mode,
  review: revision.optional(),
  waiting: z.array(id).optional(),
  queueRevision: revision.optional(),
  deliveryState: z.enum(['idle', 'running', 'stopping', 'cancelled', 'finished', 'unknown']).optional(),
  ok: z.boolean(),
  grants: z.array(z.object({ key: revision, source: identity, target: identity })).optional(),
  account: z.object({ source: identity, target: identity.optional() }).optional(),
  note: z.string().optional(),
  branch: z
    .object({
      revision,
      operation,
      through: z.int(),
      messages: z.int(),
      excerpt: z.string(),
      native: z.object({ through: z.int(), revision }).optional(),
    })
    .optional(),
  crossProject: z.boolean().optional(),
  branchRequired: z.literal(true).optional(),
  sid: id.optional(),
  token: z.string().optional(),
  orphans: z.array(z.string()).optional(),
  delegations: z.array(delegation).optional(),
  recipients: z
    .array(
      recipientFlags.extend({ key: revision, label: z.string() }),
    )
    .optional(),
  incomplete: z
    .array(z.object({ seq: z.int(), time: z.number(), turn: z.int(), step: z.int(), text: z.string() }))
    .optional(),
  transfers: z.array(z.object({ seq: z.int(), time: z.number(), summary: id })).optional(),
  rows: z.array(threadRow).optional(),
  kernels: z
    .array(
      z.strictObject({
        provider: id,
        model: id,
        excerpt: z.string().optional(),
        time: z.number().optional(),
      }),
    )
    .optional(),
  switch: z
    .strictObject({
      model: id,
      resume: z.boolean(),
      revision,
      messages: z.int().nonnegative(),
      excerpt: z.string().max(12000),
    })
    .optional(),
  lines: z.array(line).optional(),
  earlier: z.boolean().optional(),
  turns: z
    .array(
      z.strictObject({
        revision,
        seq: z.int().positive(),
        text: z.string(),
        time: z.number(),
        latest: z.boolean(),
      }),
    )
    .optional(),
})
export type Link = z.infer<typeof link>
export type ThreadRow = z.infer<typeof threadRow>
export type Line = z.infer<typeof line>
export type ThreadsRequest = z.infer<typeof threadsRequest>
export type ThreadsResult = z.infer<typeof threadsResult>

// Canonical DSH wire grammar. Keep the id lossless but remove markup from the display label.
export function mention(id: string, title: string) {
  const payload = btoa(
    Array.from(new TextEncoder().encode(JSON.stringify(id)), (b) => String.fromCharCode(b)).join(''),
  )
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '')
  const label =
    title
      .replace(/[\[\]\\\r\n]/gu, ' ')
      .replace(/dsh-session:/gi, '')
      .trim()
      .slice(0, 100) || '会话'
  return '@[' + label + '](dsh-session:' + payload + ')'
}
