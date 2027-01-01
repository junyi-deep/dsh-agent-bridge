import { z } from 'zod'
import { bridgeChild } from './bridge-children.ts'

const scope = { sid: z.string().min(1).max(256), provider: z.string().regex(/^acp-[a-z0-9_.-]{1,80}$/i) }
export const budgetThreshold = z.union([z.literal(0), z.literal(70), z.literal(80), z.literal(90)])
export const toolActivity = z.strictObject({
  order: z.int().positive(),
  origin: z.enum(['kernel', 'mcp', 'dsh']).optional(),
  kind: z.string(),
  name: z.string(),
  state: z.string(),
  started: z.int().nonnegative(),
  count: z.int().optional(),
  targets: z.array(z.string()).max(3).optional(),
  program: z.string().optional(),
  exit: z.int().optional(),
  duration: z.int().nonnegative().optional(),
  added: z.int().optional(),
  removed: z.int().optional(),
})
export type ToolActivity = z.infer<typeof toolActivity>
export const sessionRequest = z.discriminatedUnion('action', [
  z.strictObject({ ...scope, action: z.literal('read') }),
  z.strictObject({ ...scope, action: z.literal('budget'), threshold: budgetThreshold }),
  z.strictObject({ ...scope, action: z.literal('cancel'), child: z.string().min(1).max(256) }),
])
const names = z.array(z.string())
export const sessionResources = z.strictObject({
  effort: z
    .strictObject({ model: z.string(), requested: z.string(), confirmed: z.string().optional() })
    .optional(),
  consumption: z
    .strictObject({
      turn: z.int().nonnegative().optional(),
      thread: z.int().nonnegative().optional(),
      reportedUsd: z.number().nonnegative().optional(),
      session: z.int().nonnegative().optional(),
    })
    .optional(),
  status: z
    .partialRecord(
      z.enum(['skills', 'hooks', 'mcp', 'agents']),
      z.enum(['loading', 'ready', 'partial', 'unavailable']),
    )
    .optional(),
  permissionIssue: z.literal('unsupported').optional(),
  tools: z.array(toolActivity).max(64).optional(),
  skills: names.optional(),
  hooks: names.optional(),
  observed: names.optional(),
  agents: names.optional(),
  mcp: z.array(z.strictObject({ name: z.string(), status: z.string(), tools: names.optional() })).optional(),
})
const contextUsage = z.strictObject({ used: z.int().nonnegative(), size: z.int().positive() })
export const sessionView = z.strictObject({
  workspace: z.string().optional(),
  children: z.array(bridgeChild),
  savedUsage: contextUsage.optional(),
  resources: sessionResources,
  threshold: budgetThreshold.optional(),
  runtime: z
    .strictObject({
      turn: z.enum(['idle', 'running', 'stopping', 'cancelled', 'finished', 'unknown']),
      followup: z.enum(['none', 'injecting', 'injected', 'promptRequired', 'unknown']),
      received: z.boolean().optional(),
      images: z.boolean().optional(),
      imageModel: z.string().optional(),
      steering: z.boolean(),
      compact: z.boolean(),
      commands: z.array(z.string()).optional(),
      directory: z.uuid().optional(),
      usage: contextUsage.optional(),
      sample: z
        .strictObject({
          turn: z.int().nonnegative(),
          model: z.string(),
          source: z.enum(['reported', 'estimate']),
        })
        .optional(),
      compaction: z.enum(['running', 'completed', 'failed', 'cancelled', 'unknown']).optional(),
    })
    .nullable(),
  sent: z.boolean().optional(),
})
export type SessionResources = z.infer<typeof sessionResources>
export type SessionView = z.infer<typeof sessionView>
export type SessionRequest = z.infer<typeof sessionRequest>
