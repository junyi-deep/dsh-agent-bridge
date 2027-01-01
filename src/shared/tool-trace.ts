import { z } from 'zod'

export const toolRecord = 'plugin:dsh-agent-bridge/tool'

export const approval = z.object({
  decision: z
    .enum([
      'waiting',
      'allow_once',
      'allow_always',
      'reject_once',
      'reject_always',
      'allow_turn',
      'allow_session',
      'withdrawn',
      'expired',
      'replaced',
      'cancelled',
      'unknown',
    ])
    .catch('unknown'),
  via: z
    .enum([
      'native-question',
      'native-approval',
      'external-policy',
      'unattended-delegation',
      'opencode-ai',
      'devin-ai',
      'dsh-ai',
      'claude-ai',
      'codex-ai',
      'codebuddy-ai',
      'unknown',
    ])
    .catch('unknown'),
  waitMs: z.int().nonnegative().optional(),
})

// Every revision is independently readable when the first page was evicted.
export const toolTrace = z.object({
  callId: z.uuid(),
  turn: z.int().positive(),
  taskId: z
    .string()
    .regex(/^[a-f0-9]{36}$/)
    .optional(),
  parentTaskId: z
    .string()
    .regex(/^[a-f0-9]{36}$/)
    .optional(),
  cycle: z.int().nonnegative().optional(),
  step: z.int().nonnegative().optional(),
  name: z.string().regex(/^[\p{L}\p{N}_.:-]{0,80}$/u),
  kind: z.enum([
    'read',
    'edit',
    'delete',
    'move',
    'search',
    'execute',
    'think',
    'fetch',
    'switch_mode',
    'other',
  ]),
  state: z.enum(['pending', 'in_progress', 'completed', 'failed', 'rejected', 'cancelled', 'unknown']),
  origin: z.enum(['kernel', 'dsh', 'mcp']),
  approval: approval.optional(),
  hostResult: z.enum(['completed', 'failed']).optional(),
  started: z.int().nonnegative(),
  durationMs: z.int().nonnegative().optional(),
  exit: z.int().optional(),
})
export type ToolTrace = z.infer<typeof toolTrace>
