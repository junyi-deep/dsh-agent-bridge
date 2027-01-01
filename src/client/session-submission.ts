import { delegationInput } from '../shared/delegation-input.ts'
import type { ISession, SubmissionHandle } from '@deepseek-ai/dsh-api-session-controller/client'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'

type Draft = { mode: 'steer' | 'queue'; queuedId?: string; content?: Parameters<ISession['prompt']>[0] }
type Admit = (
  signal?: AbortSignal,
  rpcId?: string,
  tokens?: string[],
  draft?: Draft,
) => Promise<string | undefined | { mode: Draft['mode']; note: string }>
type View = {
  status?: (note: string) => void
  abandon: (id: string) => void
  notify?: (reason: string) => void
}
const guarded = new WeakMap<ISession, { views: Map<Admit, View>; restore(): void }>()

// DSH 0.4 accepts and clears the draft before agent/pre-step. Decorate only
// the retained Session's public submission pair while its picker is mounted.
// Keep DSH's own attachment admission, echo, request ID and queue semantics.
export function guardSubmissions(
  session: ISession,
  admit: Admit,
  abandon: (id: string) => void = () => {},
  notify?: View['notify'],
  status?: View['status'],
) {
  let guard = guarded.get(session)
  if (!guard) {
    const views = new Map<Admit, View>()
    const pending = new Map<string, SubmissionHandle>()
    const { beginSubmission, prompt, updateQueue } = session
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
      const current = [...views].at(-1)
      const check = current?.[0]
      const invalidate = () => {
        if (id && current) current[1].abandon(id)
      }
      if (!id && check && content.length) id = crypto.randomUUID() as SubmissionHandle['requestId']
      let success = ''
      const task = delegationInput(content, mode === 'steer')
      const blocked = task?.error
      if (blocked) current?.[1].notify?.(blocked)
      if (check && content.length) {
        const result =
          blocked ||
          (await check(signal, id, task?.tokens, { mode, content }).catch(() => '未能核对账号，请检查连接。'))
        if (typeof result === 'object') {
          mode = result.mode
          success = result.note
        }
        const note = typeof result === 'string' ? result : undefined
        if (note || signal?.aborted || !views.size) {
          invalidate()
          if (handle) handle.abandon()
          const reason = note || '已取消发送。'
          return { ok: false, error: new RemoteError('session/agent-busy', reason, { reason }) }
        }
      }
      try {
        const response = await prompt.call(session, content, mode, signal, id)
        if (!response.ok) invalidate()
        else if (success && !signal?.aborted) current?.[1].status?.(success)
        return response
      } catch (error) {
        invalidate()
        throw error
      }
    }
    const edit: ISession['updateQueue'] = async (itemId, action) => {
      const current = [...views].at(-1)
      if (action.kind === 'steer' && current) {
        const result = await current[0](undefined, undefined, undefined, { mode: 'steer', queuedId: itemId })
        if (result && (typeof result === 'string' || result.mode === 'queue')) {
          const reason = typeof result === 'string' ? result : result.note
          current[1].status?.(reason)
          return { ok: false, error: new RemoteError('session/steer-unavailable', reason, { itemId }) }
        }
      }
      return updateQueue.call(session, itemId, action)
    }
    session.updateQueue = edit
    session.beginSubmission = begin
    session.prompt = send
    guard = {
      views,
      restore() {
        if (session.beginSubmission === begin) session.beginSubmission = beginSubmission
        if (session.updateQueue === edit) session.updateQueue = updateQueue
        if (session.prompt === send) session.prompt = prompt
      },
    }
    guarded.set(session, guard)
  }
  guard.views.set(admit, { abandon, notify, status })
  return () => {
    if (!guard.views.delete(admit) || guard.views.size) return
    guard.restore()
    guarded.delete(session)
  }
}

type DraftInput = {
  getSnapshot(): { draft: string; attachmentIds: readonly string[] }
  subscribe(listener: () => void): () => void
}

// A projected choice is durable. Only an untouched input may keep following
// the catalog. Read attachment IDs too, without reading attachment contents.
export function followBlankModel(input: DraftInput, keep: () => void) {
  let started = false
  const observe = () => {
    const draft = input.getSnapshot()
    if (started || (!draft.draft && !draft.attachmentIds.length)) return
    started = true
    keep()
  }
  const stop = input.subscribe(observe)
  observe()
  return stop
}

// The stock picker closes a checked row without calling select. Observe its
// public radio semantics (including search) without cancelling the host action.
export function confirmsCurrent(target: Element, key?: string, shift = false) {
  if (key && key !== 'Enter' && (key !== 'Tab' || shift)) return false
  const active = key && target.getAttribute('aria-activedescendant')
  if (key && !active) return false // A focused button emits its own click.
  const row = active ? target.ownerDocument.getElementById(active) : target.closest('[role="menuitemradio"]')
  return row?.matches('[role="menuitemradio"][aria-checked="true"]:not(:disabled)') === true
}
