import type { Context } from '@deepseek-ai/cordis'
import { hostLocale } from '#bridge-acp'
import { feedback, failureFeedback } from '../shared/feedback.ts'

export function usesChinese(ctx: Context) {
  return /^zh(?:[-_]|$)/i.test(hostLocale(ctx) ?? '')
}

export function notice(ctx: Context, text: string) {
  return feedback(text, usesChinese(ctx))
}

// Do not forward an arbitrary exception (including its cause chain) to DSH.
// Keep cancellation separate from failures and leave other middleware alone.
export function chatFailure(ctx: Context, signal: AbortSignal, error: unknown): never {
  signal.throwIfAborted()
  throw Error(failureFeedback(error, usesChinese(ctx)))
}
