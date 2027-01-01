import { forLanguage } from './i18n.tsx'
import { isBridgeProvider, type profiles } from './profile-directory.ts'
import type { ModelCatalogFailure } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'

// Match the ownership ledger, never a provider prefix or display name.
// The native picker renders these values and keeps its own retry buttons.
export function menuFailures(
  failures: readonly ModelCatalogFailure[],
  known: ReturnType<typeof profiles.read>,
  locale: string,
) {
  if (!known || !failures.some(({ id }) => known.has(id))) return failures
  const message = forLanguage(locale)('无法读取模型，请重试或在内核设置中检查登录状态。')
  return failures.map((entry) => (known.has(entry.id) ? { ...entry, message } : entry))
}

// DSH renders provider failures as siblings immediately above the model list.
// They have no provider attributes. Check the localized caption against the
// directory before attaching a retry hint, including when React reuses it after a refresh.
export function acpWarningRows(
  menu: Element,
  failures: readonly ModelCatalogFailure[],
  t: TranslateNS<'model'>,
) {
  const rows: { caption: Element; name: string; retry: Element }[] = []
  if (!failures.length) return rows
  let row = menu.querySelector(':scope > div[role="menu"]')?.previousElementSibling
  for (let i = failures.length - 1; i >= 0 && row; i--, row = row.previousElementSibling) {
    const { id, name, message } = failures[i]!
    if (
      isBridgeProvider(id) &&
      row.tagName === 'DIV' &&
      row.childElementCount === 2 &&
      row.firstElementChild?.tagName === 'SPAN' &&
      row.lastElementChild?.tagName === 'BUTTON' &&
      row.firstElementChild.textContent === t('warning.groupLoad', { name, message })
    ) {
      rows.push({ caption: row.firstElementChild, name, retry: row.lastElementChild })
    }
  }
  return rows
}
