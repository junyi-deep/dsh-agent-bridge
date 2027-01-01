import { z } from 'zod'

// Session ids in ACP are opaque, transport-scoped values. Only the local,
// root-bound handle and a published DSH one-shot id can cross the RPC boundary.
export const bridgeChild = z.strictObject({
  id: z.string(),
  waitingFor: z.enum(['question', 'approval', 'both']).optional(),
  returned: z.boolean().optional(),
  stopRequested: z.boolean().optional(),
  body: z.enum(['empty', 'full', 'truncated', 'preview']).optional(),
  partial: z.boolean().optional(),
  historyLimited: z.boolean().optional(),
  cycle: z.int().nonnegative().optional(),
  model: z.string().optional(),
  parentId: z.string().optional(),
  sessionId: z.string().optional(),
  title: z.string(),
  task: z.string(),
  engine: z.enum(['claude', 'codex']),
  state: z.enum(['running', 'waiting', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted']),
  canCancel: z.boolean(),
  startedAt: z.number(),
  updatedAt: z.number(),
  messages: z.array(
    z.strictObject({
      role: z.enum(['user', 'assistant', 'tool']),
      text: z.string(),
      status: z.string().optional(),
    }),
  ),
})
export type BridgeChild = z.infer<typeof bridgeChild>
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeChildren: {
      activeCount?(sid?: string): number
      list(sid: string): Promise<BridgeChild[]>
      cancel(sid: string, id: string): Promise<boolean>
    }
  }
}
