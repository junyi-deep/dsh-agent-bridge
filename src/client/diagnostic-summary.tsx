import { useText } from './i18n.tsx'
import { useState } from 'react'
import { Action, Disclosure } from './action.tsx'

// Callers supply allowlisted status labels only. Keep the exact clipboard
// payload visible and invalidate the receipt when a background check updates it.
export function DiagnosticSummary({ lines }: { lines: string[] }) {
  const tr = useText()
  const text = lines.join('\n')
  const [receipt, set] = useState<{ text: string; ok: boolean }>()
  if (!text) return null
  return (
    <details className="sab-diagnostics">
      <Disclosure title={tr('诊断摘要')}>{tr('诊断摘要')}</Disclosure>
      <pre>{text}</pre>
      <Action
        title={tr('只复制上方内容，不含路径、账号名称或原始日志')}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            set({ text, ok: true })
          } catch {
            set({ text, ok: false })
          }
        }}
      >
        {tr('复制诊断摘要')}
      </Action>
      {receipt?.text === text && (
        <span role="status">
          {receipt.ok ? tr('已复制') : tr('无法访问剪贴板，请手动选择上方文字复制。')}
        </span>
      )}
    </details>
  )
}
