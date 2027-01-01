import type { LlmModelInfo } from '@deepseek-ai/dsh-llm'

// A stale row is only a display hint. Requests must use a verified inventory.
export function incompleteModel(model: Pick<LlmModelInfo, 'badge'>) {
  const badge = model.badge
  return (
    badge?.tone === 'warning' && typeof badge.text === 'object' && badge.text.en === 'Incomplete model list'
  )
}
