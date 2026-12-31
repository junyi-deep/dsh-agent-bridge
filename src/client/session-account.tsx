import { acpRouteId } from '../../vendor/acp/src/contract/agent-config.ts'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { MenuCaption } from './choice.tsx'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ManagerRow } from '../shared/manager.ts'
import type { ThreadsRequest, ThreadsResult } from '../shared/threads.ts'
import { Action } from './action.tsx'
import { Glyph, IconAction } from './glyph.tsx'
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
  const [rows, setRows] = useState<ManagerRow[]>()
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
    if (challenge) {
      decide()
      anchor.current?.querySelector('button')?.focus()
    }
    show(false)
    report('')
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
    if (!open) {
      setRows(undefined)
      return
    }
    const ctrl = new AbortController()
    const ticket = ++version.current
    // A default account or a grant may have changed in another window.
    // Never replace a pending handoff with an ordinary account snapshot.
    void Promise.all([
      remote.manage({ action: 'list' }, ctrl.signal),
      challenge ? undefined : remote.threads({ action: 'account', sid }, ctrl.signal),
    ])
      .then(([list, current]) => {
        if (ctrl.signal.aborted || ticket !== version.current) return
        if (!list.ok || !list.value.rows.length || (current && (!current.ok || !current.value.account)))
          throw Error()
        if (current?.ok) setView(current.value)
        setRows(list.value.rows)
      })
      .catch(() => {
        if (ctrl.signal.aborted || ticket !== version.current) return
        setRows([])
        report('无法读取账号列表，请重新打开或检查内核设置。')
      })
    return () => ctrl.abort()
  }, [open, challenge, remote, sid])

  useEffect(() => {
    if (!challenge) return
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
    return () => document.removeEventListener('pointerdown', away, true)
  }, [challenge])

  async function update(input: ThreadsRequest) {
    const ticket = ++version.current
    wait(true)
    report('')
    try {
      const reply = await remote.threads(input)
      if (ticket !== version.current) return
      if (!reply.ok || !reply.value.ok) report(reply.ok ? reply.value.note || offline : offline)
      else {
        setView(reply.value)
        close()
      }
    } catch {
      if (ticket === version.current) report(offline)
    } finally {
      wait(false)
    }
  }

  const row = rows?.find((r) => r.kernel === account?.source.kernel)
  const alias = (a: Account['source']) =>
    rows?.find((r) => r.kernel === a.kernel)?.accounts.find((item) => item.id === a.account)?.label ||
    '账号 ' + a.account.slice(-8)
  const label = (a: Account['source']) =>
    alias(a) + ' · ' + providerLabel(a.accountProvider) + ' · 配置 ' + a.provider.slice(-6)

  const options = row?.profiles?.filter((p) => p.route === account?.source.route && !p.disabled) ?? []
  const selected = account?.pinned
    ? options.find((p) => p.account === account.pinned && acpRouteId(p.id) === account.target?.provider)?.id
    : 'follow'
  const items: MenuEntry[] = []
  const item = (id: string, text: string, hint: string, icon: 'refresh' | 'lock' | '设置' | 'remove') => ({
    id,
    disabled: busy,
    label: (
      <MenuCaption label={id === selected ? '当前选择，' + text : text} hint={hint}>
        <Glyph name={icon} />
        <span>{text}</span>
      </MenuCaption>
    ),
  })
  if (open && !challenge) {
    if (!rows) items.push({ type: 'label', id: 'loading', text: '正在读取会话账号…' })
    else {
      if (row && account) {
        const active = row.accounts.find((a) => a.id === row.active)?.label
        items.push(
          { type: 'label', id: 'next', text: names[row.kernel] + ' · 下次发送时生效' },
          item('follow', '跟随默认 · ' + (active || '不可用'), '默认账号变化时，本会话自动跟随', 'refresh'),
        )
        if (options.length) items.push({ type: 'label', id: 'pins', text: '仅在本会话固定账号' })
        for (const profile of options) {
          const name = row.accounts.find((a) => a.id === profile.account)?.label
          if (!name) continue
          const hint =
            profile.account === 'default'
              ? '固定使用本机 CLI 的登录配置。CLI 换号后会使用新登录的账号'
              : '固定使用「' + name + '」，不随默认账号变化'
          items.push(item(profile.id, name, hint, 'lock'))
        }
        if (view?.grants?.length) {
          items.push(
            { type: 'separator', id: 'divider' },
            { type: 'label', id: 'grants', text: '自动交接摘录 · 所有会话' },
          )
          for (const grant of view.grants) {
            const direction = alias(grant.source) + ' → ' + alias(grant.target)
            items.push(
              item(
                grant.key,
                '撤销 · ' + direction,
                '撤销所有会话中 ' + label(grant.source) + ' → ' + label(grant.target) + ' 的自动交接授权',
                'remove',
              ),
            )
          }
        }
      }
      items.push(
        { type: 'separator', id: 'end' },
        item('settings', '管理账号', '在内核设置中登录、添加账号或更改默认账号', '设置'),
      )
    }
  }

  const select = (id: string) => {
    if (busy) return
    if (id === selected) return close()
    if (id === 'settings') {
      close()
      settings()
    } else if (id === 'follow') void update({ action: 'pin', sid, provider: null })
    else if (options.some((p) => p.id === id)) void update({ action: 'pin', sid, provider: acpRouteId(id) })
    else if (view?.grants?.some((g) => g.key === id)) void update({ action: 'revoke', sid, key: id })
  }

  if (!account && !open) return null
  return (
    <>
      <span ref={anchor}>
        <Menu
          className="sab-link-trigger"
          listClassName="sab-account-menu"
          open={open && !challenge}
          portal
          autoFocus
          side="top"
          maxVisibleRows={9}
          items={items}
          selectedId={selected}
          onClose={close}
          onSelect={select}
          anchor={
            <IconAction
              name={account?.pinned ? 'lock' : 'user'}
              label="会话账号"
              title={
                account?.pinned
                  ? '会话账号 · 已固定，点击更换或跟随默认'
                  : '会话账号 · 跟随默认，点击为本会话固定账号'
              }
              aria-haspopup="menu"
              aria-expanded={open && !challenge}
              onClick={() => (open ? close() : show(true))}
              onKeyDown={(e) => {
                if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                  e.preventDefault()
                  show(true)
                }
              }}
            />
          }
        >
          {note ? (
            <div role="alert">{note}</div>
          ) : row && account?.pinned && !selected ? (
            <div role="alert">固定账号不可用，请跟随默认或选择其他账号。</div>
          ) : null}
        </Menu>
      </span>
      {challenge &&
        account?.target &&
        plan &&
        createPortal(
          <div
            className="sab sab-threads sab-transfer"
            ref={panel}
            role="dialog"
            aria-label="交接对话摘录"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation()
                close()
              }
            }}
          >
            <header>
              <strong>交接对话摘录</strong>
              <IconAction name="close" label="关闭并保留草稿" onClick={close} />
            </header>
            {note && <p role="alert">{note}</p>}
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
