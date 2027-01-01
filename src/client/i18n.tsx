import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import { createContext, useContext, useSyncExternalStore } from 'react'
import type { ManagerRow } from '../shared/manager.ts'
import { feedback } from '../shared/feedback.ts'
import { english } from './english.ts'

export type Localized = { zh: string; en: string }
type Key = keyof typeof english

// Keys are the Chinese source strings. Substitute arguments exactly once so
// braces, markup and other text in account/model names stay literal.
function dictionary(zh: boolean) {
  const translate = (key: Key, ...args: (string | number)[]) => {
    const template = zh ? key : english[key]
    return args.length ? template.replace(/\{(\d+)\}/g, (_, n) => String(args[n])) : template
  }
  return Object.assign(translate, {
    zh,
    locale: zh ? 'zh-CN' : 'en',
    // Only for Bridge-owned feedback held in state, never arbitrary content.
    message(value?: string | Localized) {
      if (!value) return ''
      if (typeof value === 'object') return zh ? value.zh : value.en
      return Object.hasOwn(english, value) ? translate(value as Key) : feedback(value, zh)
    },
  })
}

export type Translator = ReturnType<typeof dictionary>
export const chinese = dictionary(true)
const fallback = dictionary(false)
export function localized(format: (tr: Translator) => string): Localized {
  return { zh: format(chinese), en: format(fallback) }
}
export function forLanguage(locale?: string) {
  return /^zh(?:-|$)/i.test(locale ?? '') ? chinese : fallback
}
export function currentText(scope: Context) {
  return forLanguage(scope.get('locale', false)?.getLocale().active)
}

// Subscribe at each slot root, without changing React keys or re-registering
// the slot. Portals inherit this context, including menus and tooltips.
export const Language = createContext(fallback)
export function useLanguage(scope: Context) {
  const locale = scope.get('locale', false)
  return useSyncExternalStore(
    (listener) => locale?.subscribe(listener) ?? (() => {}),
    () => currentText(scope),
  )
}
export function useText() {
  return useContext(Language)
}

export function accountName(tr: Translator, rows: ManagerRow[], a: { kernel: string; account: string }) {
  if (a.account === 'default') return tr('本机默认')
  return (
    rows.find((r) => r.kernel === a.kernel)?.accounts.find((item) => item.id === a.account)?.label ||
    tr('账号 {0}', a.account.slice(-8))
  )
}
