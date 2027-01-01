import { recipientLabel } from '../shared/delegation-history.ts'
import { useDialog } from './use-dialog.ts'
import { useText } from './i18n.tsx'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ThreadsResult } from '../shared/threads.ts'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Action } from './action.tsx'
import { IconAction } from './glyph.tsx'

type Props = { session: ISession; remote: BridgeRemote; locked: boolean; note: string; zh: boolean }
export function DeliveryStatus({ session, remote, locked, note, zh }: Props) {
  const tr = useText()
  const sid = session.sessionId
  const [state, show] = useState<ThreadsResult>()
  const [open, expand] = useState(false)
  const [error, notify] = useState(false)
  const [busy, save] = useState(false)
  const [confirm, ask] = useState<{ revision: string; ids: string[] }>()
  const [revision, refresh] = useState(0)
  const [recent, flash] = useState(false)
  const t = (cn: string, en: string) => (zh ? cn : en)
  useEffect(() => {
    if (!note) return
    flash(true)
    const timeout = setTimeout(() => flash(false), 3500)
    return () => clearTimeout(timeout)
  }, [note])
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      const result = await remote.threads({ action: 'delivery', sid }, ctrl.signal).catch(() => undefined)
      if (ctrl.signal.aborted) return
      if (result?.ok && result.value.ok) {
        show(result.value)
        ask((prev) => prev?.revision === result.value.queueRevision ? prev : undefined)
      } else ask(undefined)
      if (locked || open) timer = setTimeout(read, 1200)
    }
    void read()
    const off = session.projections.faceOf('inbox').subscribe(() => refresh((n) => n + 1))
    return () => {
      ctrl.abort()
      clearTimeout(timer)
      off()
    }
  }, [session, sid, remote, locked, open, revision])
  const dialog = useDialog(open, () => expand(false))
  const pending = !locked && state?.waiting?.length
  const detail = [recent && tr.message(note), tr.message(state?.note)].filter(Boolean).join(' ')
  if (
    !open &&
    !state?.review &&
    !pending &&
    !locked &&
    !recent &&
    state?.deliveryState !== 'stopping' &&
    state?.deliveryState !== 'cancelled'
  )
    return null
  const act = async (action: 'review' | 'clear' | 'resume') => {
    if (busy) return
    save(true)
    notify(false)
    try {
      if (action === 'review' && state?.review) {
        const r = await remote.threads({ action, sid, revision: state.review })
        if (!r.ok || !r.value.ok) throw Error()
      }
      if (action === 'resume' && !(await session.resumeQueue()).ok) throw Error()
      if (action === 'clear') {
        ask(undefined)
        const latest = await remote.threads({ action: 'delivery', sid })
        if (!confirm || !latest.ok || !latest.value.ok || latest.value.queueRevision !== confirm.revision)
          throw Error()
        for (const id of confirm.ids) {
          if (!(await session.updateQueue(id as never, { kind: 'remove' })).ok) throw Error()
        }
      }
      expand(false)
    } catch {
      notify(true)
    } finally {
      save(false)
      refresh((n) => n + 1)
    }
  }
  const label = state?.review
    ? t('待复核', 'Review')
    : pending
      ? t('队列暂停', 'Paused')
      : detail || t('发送中', 'Sending')
  return (
    <>
      <Action
        className="sab-trigger"
        type="button"
        title={detail || t('查看消息投递状态', 'Check delivery')}
        aria-label={label}
        aria-expanded={open}
        onClick={() => {
          ask(undefined)
          notify(false)
          expand(!open)
        }}
      >
        <span role="status">{label}</span>
      </Action>
      {open &&
        createPortal(
          <div
            {...dialog}
            role="dialog"
            aria-label={t('消息投递', 'Delivery')}
            className="sab sab-threads sab-transfer"
          >
            <header>
              <strong>{t('消息投递', 'Delivery')}</strong>
              <IconAction name="close" label={t('关闭', 'Close')} onClick={() => expand(false)} />
            </header>
            <p>{detail}</p>
            {state?.runningTarget && (
              <p>
                {t('当前任务与实时插话', 'Current task and live input')} ·{' '}
                {recipientLabel(state.runningTarget.label, state.runningTarget, zh)}
              </p>
            )}
            {!!state?.queuedTargets?.length && (
              <ol aria-label={t('待发接收方', 'Queued recipients')}>
                {state.queuedTargets.map((target, index) => (
                  <li key={state.waiting?.[index] ?? index}>
                    {target ? recipientLabel(target.label, target, zh) : t('接收方待核对', 'Recipient unverified')}
                  </li>
                ))}
              </ol>
            )}
            <small>
              {t(
                '原路径仅作引用。上传文件提供只读副本路径，图片作为模型输入。实际读取、工具和子任务结果请在轨迹核对。',
                'Paths are references. Uploaded files use read-only copies. Images are model inputs. Check the trace for reads, tools and subtasks.',
              )}
            </small>
            {state?.review && (
              <Action
                disabled={busy}
                title={t('仅确认这次未知结果，不会自动发送', 'Acknowledge this result without sending')}
                onClick={() => void act('review')}
              >
                {t('已复核，允许继续', 'Reviewed, allow continuation')}
              </Action>
            )}
            {!!pending && (
              <>
                <Action
                  disabled={busy || !!state?.review}
                  disabledReason={
                    state?.review ? t('请先复核上次投递', 'Review the last delivery first') : undefined
                  }
                  title={t('按原顺序继续待发消息', 'Resume in order')}
                  onClick={() => void act('resume')}
                >
                  {t('继续队列', 'Resume queue')}
                </Action>
                <Action
                  disabled={busy}
                  title={t('仅移除列出的待发消息，保留草稿', 'Remove pending messages and keep the draft')}
                  onClick={() => {
                    if (confirm) return void act('clear')
                    if (state?.queueRevision && state.waiting)
                      ask({ revision: state.queueRevision, ids: [...state.waiting] })
                  }}
                >
                  {confirm ? t('确认清空', 'Confirm removal') : t('清空队列', 'Clear queue')} · {pending}
                </Action>
              </>
            )}
            {error && (
              <p role="alert">
                {t('状态已变化，请核对剩余队列。', 'Check the remaining queue before continuing.')}
              </p>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
