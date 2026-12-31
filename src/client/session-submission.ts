import type { ISession, SubmissionHandle } from '@deepseek-ai/dsh-api-session-controller/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

type Admit = (signal?: AbortSignal) => Promise<string | undefined>
const guarded = new WeakMap<ISession, { views: Set<Admit>; restore(): void }>()

// DSH 0.4 accepts and clears the draft before agent/pre-step. Decorate only
// the retained Session's public submission pair while its picker is mounted.
// Keep DSH's own attachment admission, echo, request ID and queue semantics.
export function guardSubmissions(session: ISession, admit: Admit) {
  let guard = guarded.get(session)
  if (!guard) {
    const views = new Set<Admit>()
    const pending = new Map<string, SubmissionHandle>()
    const { beginSubmission, prompt } = session
    const begin: ISession['beginSubmission'] = (input) => {
      const handle = beginSubmission.call(session, input)
      pending.set(handle.requestId, handle)
      return {
        requestId: handle.requestId,
        abandon() {
          pending.delete(handle.requestId)
          handle.abandon()
        },
      }
    }
    const send: ISession['prompt'] = async (content, mode, signal, id) => {
      const handle = id && pending.get(id)
      if (id) pending.delete(id)
      const check = [...views].at(-1)
      if (check && mode === 'queue' && content.length) {
        const note = await check(signal).catch(() => '未能核对账号，请检查连接。')
        if (note || signal?.aborted || !views.size) {
          if (handle) handle.abandon()
          const reason = note || '已取消发送。'
          return { ok: false, error: new RemoteError('session/agent-busy', reason, { reason }) }
        }
      }
      return prompt.call(session, content, mode, signal, id)
    }
    session.beginSubmission = begin
    session.prompt = send
    guard = {
      views,
      restore() {
        if (session.beginSubmission === begin) session.beginSubmission = beginSubmission
        if (session.prompt === send) session.prompt = prompt
      },
    }
    guarded.set(session, guard)
  }
  guard.views.add(admit)
  return () => {
    if (!guard.views.delete(admit) || guard.views.size) return
    guard.restore()
    guarded.delete(session)
  }
}
