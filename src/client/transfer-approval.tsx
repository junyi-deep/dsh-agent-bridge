import { accountName, useText } from './i18n.tsx'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ManagerRow } from '../shared/manager.ts'
import type { ThreadsRequest, ThreadsResult } from '../shared/threads.ts'
import { Action, Disclosure } from './action.tsx'
import { IconAction } from './glyph.tsx'
import { names } from '../shared/schema.ts'
import { providerLabel } from '../shared/profiles.ts'
import { draftName } from '../shared/native-command.ts'
import { DeliveryStatus } from './delivery.tsx'
import { guardSubmissions } from './session-submission.ts'

type Decision = 'once' | 'remember' | 'none'
type Account = NonNullable<ThreadsResult['account']>
type Props = {
  locked: boolean
  zh: boolean
  session: ISession
  remote: BridgeRemote
  onError: (message: string) => void
}
const offline = '未收到确认。请检查连接和会话状态，草稿已保留。'

function useSubmissionApproval(
  session: ISession,
  remote: BridgeRemote,
  setView: (view: ThreadsResult) => void,
  onError: Props['onError'],
) {
  // A language switch must not dispose the live admission guard or a pending decision.
  const tr = useText()
  const language = useRef(tr)
  useLayoutEffect(() => {
    language.current = tr
  }, [tr])
  const sid = session.sessionId
  const choose = useRef<(decision?: Decision) => void>(undefined)
  const [status, setStatus] = useState('')
  const [challenge, setChallenge] = useState(false)
  useLayoutEffect(() => {
    const lifetime = new AbortController()
    const stop = guardSubmissions(
      session,
      async (signal, rpcId, tokens, draft) => {
        const abort = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
        const call = async (input: ThreadsRequest) => {
          const r = await remote.threads(input, abort)
          if (!r.ok || !r.value.ok) throw Error(r.ok ? r.value.note : offline)
          return r.value
        }
        try {
          onError('')
          setStatus('')
          if (tokens) await call({ action: 'reserve', sid, rpcId, tokens })
          const attachments = draft?.content
            ?.filter((c) => c.type !== 'text')
            .map((c) => (c.type === 'file' ? { receipt: c.receiptId } : { image: c.mediaType }))
          const first = draft?.content?.[0]
          const text = first?.type === 'text' && rpcId?.startsWith('bridge-command-') ? first.text : ''
          const token = text.split(/\s/, 1)[0]!
          const name = draftName(token)
          const command = name ? { name, args: !!text.slice(token.length).trim() } : undefined
          const request = {
            command,
            attachments,
            action: 'admit' as const,
            sid,
            rpcId,
            mode: draft?.mode,
            queuedId: draft?.queuedId,
          }
          const next = await call(request)
          if (!next.switch)
            return {
              mode: next.mode ?? ('queue' as const),
              note: next.note ?? '已提交至 DSH 队列，等待内核确认。',
            }
          if (choose.current || abort.aborted) return '已取消发送。'
          const plan = next.switch
          const decision = await new Promise<Decision | undefined>((resolve) => {
            const cancel = () => choose.current?.()
            choose.current = (answer) => {
              abort.removeEventListener('abort', cancel)
              choose.current = undefined
              resolve(answer)
            }
            abort.addEventListener('abort', cancel, { once: true })
            setChallenge(true)
            setView(next)
          })
          setChallenge(false)
          if (!decision || abort.aborted) return '已取消发送。'
          const confirmed = await call({ ...request, decision, revision: plan.revision })
          if (confirmed.switch) throw Error('账号已变化，请重新核对。')
          return { mode: 'queue' as const, note: '已提交至 DSH 队列，等待内核确认。' }
        } catch (error) {
          // Admission precedes DSH prompt dispatch, so the session's promptError
          // may never update. Keep the repair action next to the selected kernel.
          const reason = error instanceof Error ? error.message : offline
          if (!abort.aborted) onError(reason)
          return reason
        }
      },
      (rpcId) => {
        void remote.threads({ action: 'abandon', sid, rpcId }).catch(() => {})
      },
      onError,
      setStatus,
      (reason) => language.current.message(reason),
    )
    return () => {
      lifetime.abort()
      stop()
    }
  }, [session, remote, sid, onError])

  return { status, challenge, decide: (answer?: Decision) => choose.current?.(answer) }
}

export function ExcerptPreview({ excerpt }: { excerpt: string }) {
  const tr = useText()
  return (
    <details>
      <Disclosure title={tr('预览发送内容')}>{tr('预览摘录 · {0} 字符', excerpt.length)}</Disclosure>
      <pre style={{ maxHeight: '25vh', overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {excerpt}
      </pre>
    </details>
  )
}

function TransferDecision({
  account,
  target,
  label,
  plan,
  decide,
}: {
  account: Account
  target: Account['source']
  label: (identity: Account['source']) => string
  plan: NonNullable<ThreadsResult['switch']>
  decide: (answer: Decision) => void
}) {
  const tr = useText()
  return (
    <>
      <p>
        {label(account.source)} → {label(target)}
      </p>
      <p>
        {names[target.kernel as keyof typeof names]} ·{' '}
        {plan.resume ? tr('恢复已绑定线程') : tr('建立独立线程')}
      </p>
      <small>
        {tr(
          '将发送 {0} 条消息的文字摘录，省略号表示截断。排除工具、附件、审批和检测到的凭据。授权不会改变工具权限。',
          plan.messages,
        )}
      </small>
      <ExcerptPreview excerpt={plan.excerpt} />
      <Action title={tr('仅随这条消息传递摘录')} onClick={() => decide('once')}>
        {tr('仅本次允许')}
      </Action>
      {account.source.persistent && target.persistent && (
        <Action
          title={tr('在所有会话中允许相同账号、方向、服务商和文字范围的交接')}
          onClick={() => decide('remember')}
        >
          {tr('记住此方向 · 所有会话')}
        </Action>
      )}
      <Action title={tr('不传递历史，直接发送当前消息')} onClick={() => decide('none')}>
        {tr('不带历史继续')}
      </Action>
    </>
  )
}

export function TransferApproval({ session, remote, onError, locked, zh }: Props) {
  const tr = useText()
  const [view, setView] = useState<ThreadsResult>()
  const [rows, setRows] = useState<ManagerRow[]>([])
  const panel = useRef<HTMLDivElement>(null)
  const { status, decide, challenge } = useSubmissionApproval(session, remote, setView, onError)
  const account = view?.account
  const plan = view?.switch
  const close = () => decide()
  useEffect(() => {
    if (!challenge) return
    const ctrl = new AbortController()
    const previous = document.activeElement
    setRows([])
    void remote
      .manage({ action: 'list' }, ctrl.signal)
      .then((r) => {
        if (!ctrl.signal.aborted && r.ok) setRows(r.value.rows)
      })
      .catch(() => {})
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target)) close()
    }
    panel.current?.querySelector('button')?.focus()
    document.addEventListener('pointerdown', away, true)
    return () => {
      ctrl.abort()
      document.removeEventListener('pointerdown', away, true)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [challenge, remote])
  const label = (a: Account['source']) =>
    tr(
      '{0} · {1} · 配置 {2}',
      accountName(tr, rows, a),
      tr(providerLabel(a.accountProvider)),
      a.provider.slice(-6),
    )
  return (
    <>
      <DeliveryStatus session={session} remote={remote} locked={locked} note={status} zh={zh} />
      {challenge &&
        account?.target &&
        plan &&
        createPortal(
          <div
            className="sab sab-threads sab-transfer"
            ref={panel}
            role="dialog"
            aria-label={tr('交接对话摘录')}
            onKeyDown={(e) => {
              if (
                e.key === 'Escape' &&
                !e.defaultPrevented &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.stopPropagation()
                close()
              }
            }}
          >
            <header>
              <strong>{tr('交接对话摘录')}</strong>
              <IconAction name="close" label={tr('关闭并保留草稿')} onClick={close} />
            </header>
            <TransferDecision
              account={account}
              target={account.target}
              label={label}
              plan={plan}
              decide={decide}
            />
          </div>,
          document.body,
        )}
    </>
  )
}
