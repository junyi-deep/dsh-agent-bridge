// Check the serialized user message both before DSH accepts the draft and
// before spawning. Clipboard/persisted display text carries no authority.
export function delegationInput(content: readonly { type: string; text?: string }[], steering = false) {
  const original = content.flatMap((c) => (c.type === 'text' ? [c.text] : [])).join('\n')
  if (!original.includes('[[bridge-delegate:')) return
  const markers = original.match(/\[\[bridge-delegate:[a-f0-9-]{36}\]\]/g) ?? []
  const prompt = original.replace(/\[\[bridge-delegate:[a-f0-9-]{36}\]\]/g, '').trim()
  if (
    steering ||
    !prompt ||
    content.some((c) => c.type !== 'text') ||
    /dsh-session:|bridge-reference:|bridge-delegate:/i.test(prompt) ||
    prompt.startsWith('/')
  )
    return { error: '委派仅接收本条纯文本任务，请移除附件、会话引用或命令，单独排队发送。' }
  if (markers.length > 4 || new Set(markers).size !== markers.length)
    return { error: '请重新选择，一次最多委派四份任务。' }
  return { original, prompt, tokens: markers.map((marker) => marker.slice('[[bridge-delegate:'.length, -2)) }
}
