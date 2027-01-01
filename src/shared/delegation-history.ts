import { z } from 'zod'

export const item = z.object({
  name: z.string(),
  child: z.string().optional(),
  execution: z.string(),
  status: z.string(),
  body: z.enum(['full', 'truncated', 'empty', 'withheld', 'unknown']),
  text: z.string().max(5000).optional(),
  stopRequested: z.boolean().optional(),
})
export type Receipt = z.infer<typeof item>
export const delegation = z.object({
  id: z.uuid(),
  time: z.number(),
  items: z.array(item.omit({ text: true })),
  summary: z.enum(['unsent', 'submitted', 'empty', 'completed', 'failed', 'cancelled']),
})
