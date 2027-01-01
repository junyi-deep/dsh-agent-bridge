import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'

// DSH keeps automatic browser selection on the client. Use the local process
// locale for host-only messages in this case. Explicit DSH settings win and
// Bridge panels resolve their own locale even when the browser is remote.
export function hostLocale(ctx: Context | undefined): string | undefined {
  try {
    const value = ctx
      ?.get('settings', false)
      ?.describe({ redactSecrets: true })
      .find((row) => row.ns === 'locale')?.value
    if (
      value &&
      typeof value === 'object' &&
      'preference' in value &&
      typeof value.preference === 'string' &&
      value.preference &&
      value.preference !== 'auto'
    )
      return value.preference.toLowerCase()
  } catch {
    // Optional presentation services can be disposing during a catalog read.
  }
  if (!ctx) return
  const system =
    process.env.LC_ALL ||
    process.env.LC_MESSAGES ||
    process.env.LANG ||
    Intl.DateTimeFormat().resolvedOptions().locale
  return /^zh(?:[-_.]|$)/i.test(system) ? 'zh' : 'en'
}

export function hostText(ctx: Context | undefined, zh: string, en: string): string {
  return /^zh(?:[-_]|$)/i.test(hostLocale(ctx) ?? '') ? zh : en
}
