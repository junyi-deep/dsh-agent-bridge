import { acpRouteId } from '../../vendor/acp/src/contract/agent-config.ts'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ManagerRow } from '../shared/manager.ts'
import type { ThreadsRequest, ThreadsResult } from '../shared/threads.ts'
import { Action } from './action.tsx'
import { IconAction } from './glyph.tsx'
import { names } from '../shared/schema.ts'
import { protocolLabel, providerLabel } from '../shared/profiles.ts'
import { guardSubmissions } from './session-submission.ts'

type Decision = 'once' | 'remember' | 'none'
type Account = NonNullable<ThreadsResult['account']>
type Props = { session: ISession; remote: BridgeRemote; settings: () => void; provider: string }
const offline = '未收到确认。请检查连接和会话状态，草稿已保留。'

function useSubmissionApproval(
  session: ISession,
  remote: BridgeRemote,
  version: { current: number },
  setView: (view: ThreadsResult) => void,
  show: (open: boolean) => void,
  report: (note: string) => void,
) {
  const sid = session.sessionId
  const choose = useRef<(decision?: Decision) => void>(undefined)
  const [challenge, setChallenge] = useState(false)
  useLayoutEffect(() => {
    const lifetime = new AbortController()
    const stop = guardSubmissions(
      session,
      async (signal, rpcId) => {
        const abort = signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal
        const call = async (input: ThreadsRequest) => {
          const r = await remote.threads(input, abort)
          if (!r.ok || !r.value.ok) throw Error(r.ok ? r.value.note : offline)
          return r.value
        }
        try {
          const next = await call({ action: 'admit', sid, rpcId })
          if (!next.switch) return
          if (choose.current || abort.aborted) return '已取消发送。'
          version.current++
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
            report('')
            show(true)
          })
          setChallenge(false)
          show(false)
          if (!decision || abort.aborted) return '已取消发送。'
          const confirmed = await call({ action: 'admit', sid, rpcId, decision, revision: plan.revision })
          if (confirmed.switch) throw Error('账号已变化，请重新核对。')
        } catch (error) {
          const text = error instanceof Error ? error.message : offline
          if (!abort.aborted) {
            report(text)
            show(true)
          }
          return text
        }
      },
      (rpcId) => {
        void remote.threads({ action: 'abandon', sid, rpcId }).catch(() => {})
      },
    )
    return () => {
      lifetime.abort()
      stop()
    }
  }, [session, remote, sid])

  return { challenge, decide: (answer?: Decision) => choose.current?.(answer) }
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
  return (
    <>
      <p>
        {label(account.source)} → {label(target)}
      </p>
      <p>
        {names[target.kernel as keyof typeof names]} · {protocolLabel(target.kernel, target.route)} ·{' '}
        {plan.resume ? '恢复已绑定线程' : '建立独立线程'}
      </p>
      <small>
        将从当前账号的 {plan.messages} 条可见消息中摘录最多 12,000
        字符，只传对话文字。排除工具、附件、审批和检测到的凭据。授权不会改变工具权限。
      </small>
      <Action title="仅随这条消息传递摘录" onClick={() => decide('once')}>
        仅本次允许
      </Action>
      {account.source.persistent && target.persistent && (
        <Action
          title="在所有会话中允许相同账号、方向、服务商和文字范围的交接"
          onClick={() => decide('remember')}
        >
          记住此方向 · 所有会话
        </Action>
      )}
      <Action title="不传递历史，直接发送当前消息" onClick={() => decide('none')}>
        不带历史继续
      </Action>
    </>
  )
}

export function SessionAccount({ session, remote, settings, provider }: Props) {
  const sid = session.sessionId
  const [view, setView] = useState<ThreadsResult>()
  const [rows, setRows] = useState<ManagerRow[]>([])
  const [open, show] = useState(false)
  const [busy, wait] = useState(false)
  const [note, report] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const anchor = useRef<HTMLSpanElement>(null)
  const version = useRef(0)
  const { decide, challenge } = useSubmissionApproval(session, remote, version, setView, show, report)
  const account = view?.account
  const plan = view?.switch
  const close = () => {
    decide()
    show(false)
    anchor.current?.querySelector('button')?.focus()
  }
  useEffect(() => {
    const versionAtRead = ++version.current
    const ctrl = new AbortController()
    void remote
      .threads({ action: 'account', sid }, ctrl.signal)
      .then((r) => {
        if (!ctrl.signal.aborted && versionAtRead === version.current && r.ok) setView(r.value)
      })
      .catch(() => {})
    return () => ctrl.abort()
  }, [sid, provider, remote])

  useEffect(() => {
    if (!open) return
    const ctrl = new AbortController()
    void remote
      .manage({ action: 'list' }, ctrl.signal)
      .then((r) => {
        if (r.ok && !ctrl.signal.aborted) setRows(r.value.rows)
      })
      .catch(() => {})
    const away = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        !panel.current?.contains(e.target) &&
        !anchor.current?.contains(e.target)
      )
        close()
    }
    panel.current?.querySelector('button')?.focus()
    document.addEventListener('pointerdown', away, true)
    return () => {
      ctrl.abort()
      document.removeEventListener('pointerdown', away, true)
    }
  }, [open, remote])

  async function update(input: ThreadsRequest) {
    const ticket = ++version.current
    wait(true)
    report('')
    try {
      const reply = await remote.threads(input)
      if (ticket !== version.current) return
      if (!reply.ok || !reply.value.ok) report(reply.ok ? reply.value.note || offline : offline)
      else setView(reply.value)
    } catch {
      report(offline)
    } finally {
      wait(false)
    }
  }

  const row = rows.find((r) => r.kernel === account?.source.kernel)
  const label = (a: Account['source']) => {
    const name = rows
      .find((r) => r.kernel === a.kernel)
      ?.accounts.find((item) => item.id === a.account)?.label
    return (
      (name || '账号 ' + a.account.slice(-8)) +
      ' · ' +
      providerLabel(a.accountProvider) +
      ' · 配置 ' +
      a.provider.slice(-6)
    )
  }

  return (
    <>
      {(account || open) && (
        <span ref={anchor} className="sab-link-trigger">
          <IconAction
            name={account?.pinned ? 'lock' : 'user'}
            label="固定本会话账号、跟随默认或撤销交接授权"
            aria-expanded={open}
            onClick={() => {
              if (open) close()
              else {
                show(true)
                void update({ action: 'account', sid })
              }
            }}
          />
        </span>
      )}
      {open &&
        createPortal(
          <div
            className="sab sab-threads sab-account"
            ref={panel}
            role="dialog"
            aria-label="会话账号"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                close()
              }
            }}
          >
            <header>
              <strong>{challenge ? '交接对话摘录' : '会话账号'}</strong>
              <IconAction name="close" label="关闭并保留草稿" onClick={close} />
            </header>
            {note && <p role="alert">{note}</p>}
            {challenge && account?.target && plan ? (
              <TransferDecision
                account={account}
                target={account.target}
                label={label}
                plan={plan}
                decide={decide}
              />
            ) : (
              <>
                {account && (
                  <>
                    <p>
                      {account.pinned ? '固定账号' : '跟随默认'} ·{' '}
                      {account.target ? label(account.target) : '账号不可用'}
                    </p>
                    <Action
                      title="从下次发送起使用此内核的默认账号"
                      disabled={busy || !account.pinned}
                      onClick={() => void update({ action: 'pin', sid, provider: null })}
                    >
                      解除固定，跟随默认
                    </Action>
                    {row?.profiles
                      ?.filter((p) => p.route === account.source.route && !p.disabled)
                      .map((p) => (
                        <Action
                          key={p.id}
                          title="仅固定这个会话，下次发送时生效"
                          disabled={
                            busy ||
                            (account.pinned === p.account && account.target?.provider === acpRouteId(p.id))
                          }
                          onClick={() => void update({ action: 'pin', sid, provider: acpRouteId(p.id) })}
                        >
                          固定 · {row.accounts.find((a) => a.id === p.account)?.label || p.account.slice(-8)}
                        </Action>
                      ))}
                    {view?.grants?.map((g) => (
                      <Action
                        key={g.key}
                        title="撤销此方向在所有会话中的持续文字交接授权"
                        disabled={busy}
                        onClick={() => void update({ action: 'revoke', sid, key: g.key })}
                      >
                        撤销 · {label(g.source)} → {label(g.target)}
                      </Action>
                    ))}
                  </>
                )}
                <Action
                  title="打开管理页登录或切换默认账号"
                  onClick={() => {
                    close()
                    settings()
                  }}
                >
                  登录或更换账号
                </Action>
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
