import { z } from 'zod'

export const recipientFlags = z.object({
  defaultAccount: z.boolean().optional(),
  automaticModel: z.boolean().optional(),
  external: z.boolean().optional(),
})
export type RecipientFlags = z.infer<typeof recipientFlags>

// Translate only segments inserted by Bridge. Account and model names may
// themselves be identical to the Chinese or English defaults.
export function recipientLabel(label: string, flags: RecipientFlags, zh: boolean) {
  if (zh) return label
  if (flags.defaultAccount) label = label.replace(' · 本机默认 · ', ' · Local default · ')
  if (flags.external) label = label.replace(/^外部内核 · /, 'External kernel · ')
  if (flags.automaticModel) label = label.replace(/ · 跟随内核默认$/, ' · Kernel default')
  return label
}

export const item = recipientFlags.extend({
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
