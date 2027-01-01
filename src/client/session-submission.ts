import { hasReference, separateReference } from '../shared/threads.ts'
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
  display: (reason: string) => string
  status?: (note: string) => void
  abandon: (id: string) => void
  notify?: (reason: string) => void
}
// A second plugin may legitimately hold our pair until its own unload.
// Keep only forwarding functions across bundle reloads, never an old view.
const pair = Symbol.for('dsh-agent-bridge/submission-pair')
type Pair = {
  begin: ISession['beginSubmission']
  send: ISession['prompt']
  edit: ISession['updateQueue']
  views: Map<Admit, View>
  mount(): void
  restore(): void
}
type Composer = ISession & { [pair]?: Pair }

function forwardingPair(session: Composer): Pair {
  const { beginSubmission, prompt, updateQueue } = session
  const value: Pair = {
    begin: beginSubmission,
    send: prompt,
    edit: updateQueue,
    views: new Map(),
    mount() {
      if (session.beginSubmission === beginSubmission) session.beginSubmission = begin
      if (session.prompt === prompt) session.prompt = send
      if (session.updateQueue === updateQueue) session.updateQueue = edit
    },
    restore() {
      value.begin = beginSubmission
      value.send = prompt
      value.edit = updateQueue
      if (session.updateQueue === edit) session.updateQueue = updateQueue
      if (session.beginSubmission === begin) session.beginSubmission = beginSubmission
      if (session.prompt === send) session.prompt = prompt
      if (
        session[pair] === value &&
        session.updateQueue === updateQueue &&
        session.beginSubmission === beginSubmission &&
        session.prompt === prompt
      )
        delete session[pair]
    },
  }
  const begin: ISession['beginSubmission'] = (...args) => {
    if (!value.views.size) value.restore()
    return value.begin.call(session, ...args)
  }
  const send: ISession['prompt'] = (...args) => {
    if (!value.views.size) value.restore()
    return value.send.call(session, ...args)
  }
  const edit: ISession['updateQueue'] = (...args) => {
    if (!value.views.size) value.restore()
    return value.edit.call(session, ...args)
  }
  Object.defineProperty(session, pair, { value, configurable: true })
  return value
}

// DSH 0.4 accepts and clears the draft before agent/pre-step. Decorate only
// the retained Session's public submission pair while its picker is mounted.
// Keep DSH's own attachment admission, echo, request ID and queue semantics.
export function guardSubmissions(
  session: Composer,
  admit: Admit,
  abandon: (id: string) => void = () => {},
  notify?: View['notify'],
  status?: View['status'],
  display: View['display'] = (reason) => reason,
) {
  const guard = session[pair] ?? forwardingPair(session)
  if (!guard.views.size) {
    const views = guard.views
    const pending = new Map<string, SubmissionHandle>()
    const { begin: beginSubmission, send: prompt, edit: updateQueue } = guard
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
      const blocked = mode === 'steer' && hasReference({ content }) ? separateReference : task?.error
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
        if (note || signal?.aborted || views.get(check) !== current?.[1]) {
          invalidate()
          if (handle) handle.abandon()
          const reason = current![1].display(note || '已取消发送。')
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
        if (views.get(current[0]) !== current[1])
          return {
            ok: false,
            error: new RemoteError(
              'session/steer-unavailable',
              current[1].display('会话已变化，保留原队列。'),
              { itemId },
            ),
          }
        if (result && (typeof result === 'string' || result.mode === 'queue')) {
          const reason = typeof result === 'string' ? result : result.note
          current[1].status?.(reason)
          return {
            ok: false,
            error: new RemoteError('session/steer-unavailable', current[1].display(reason), { itemId }),
          }
        }
      }
      return updateQueue.call(session, itemId, action)
    }
    guard.edit = edit
    guard.begin = begin
    guard.send = send
    guard.mount()
  }
  const view = { abandon, notify, status, display }
  guard.views.set(admit, view)
  return () => {
    if (guard.views.get(admit) !== view) return
    guard.views.delete(admit)
    if (guard.views.size) return
    guard.restore()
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
