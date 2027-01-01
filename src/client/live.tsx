import { useText, currentText, Language, useLanguage, type Translator } from './i18n.tsx'
import type { Context } from '@deepseek-ai/cordis'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { CommandClaim, InputTriggerSource } from '@deepseek-ai/dsh-client-input-trigger/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { useEffect, useState } from 'react'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import { pending, type Delivery, type LiveTarget } from '../shared/live.ts'
import { MenuCaption } from './choice.tsx'
import { Action } from './action.tsx'
import { Glyph, IconAction } from './glyph.tsx'
import { AgentIcon } from './icons.tsx'
import { clientValue } from './client-state.ts'

const names = { claude: 'Claude Code', codex: 'Codex' }
const states = { active: '在线', busy: '忙碌', idle: '空闲', waiting: '待处理' }
const phases = {
  sending: '发送中',
  sent: '等待回信',
  queued: '已排队',
  waiting: '等待原会话确认',
  rejected: '未送达',
  unknown: '结果未知',
  reply: '已回复',
}
function destination(t: LiveTarget, tr: Translator) {
  return (
    (t.crossProject ? tr('跨项目 · ') : '') +
    names[t.engine] +
    ' · ' +
    t.folder +
    ' · ' +
    t.name +
    ' · ' +
    t.badge
  )
}

// DSH renders and persists the literal spelling, not CommandClaim.name.
// Keep the single-use credential in the submit closure only.
export function liveSpelling(t: LiveTarget) {
  const slug = t.name.replace(/[^\p{L}\p{N}_.-]+/gu, '-').replace(/^-+|-+$/g, '')
  return '/本机@' + (Array.from(slug).slice(0, 16).join('') || t.engine) + '#' + t.badge
}

export function installLive(ctx: Context, remote: BridgeRemote) {
  ctx.inject(['inputTriggers'], (scope) => {
    const sessions = scope.sessions as unknown as ISessions
    const updated = clientValue({ sid: '' })
    const selectAgain = () => currentText(scope)('请删除旧收件人，再通过 @ 选择本机活跃会话。')
    const blocked = (token: string): CommandClaim => ({
      name: currentText(scope)('请重选本机会话'),
      token: token + ' ',
      hint: selectAgain(),
      attachments: false,
      async submit() {
        return { kind: 'error', text: selectAgain() }
      },
    })
    function claim(sid: SessionId, t: LiveTarget): CommandClaim {
      const tr = currentText(scope)
      return {
        name: '@' + t.name.slice(0, 22) + ' · ' + t.badge,
        token: liveSpelling(t) + ' ',
        attachments: false,
        hint: tr('发送给 {0}，只传本条文字', destination(t, tr)),
        async submit(args, actx, files) {
          const binding = sessions.binding(sid)
          if (!binding || sessions.sessionOf(actx) !== binding.session || sessions.subagentAddress(sid))
            return { kind: 'error', text: selectAgain() }
          if (files.length || !args.trim() || args.length > 5000)
            return { kind: 'error', text: currentText(scope)('请单独输入 1–5000 字纯文本。') }
          try {
            const r = await remote.live({ action: 'send', sid, pin: t.pin, text: args })
            if (r.ok && r.value.kind === 'error')
              return { kind: 'error', text: currentText(scope).message(r.value.note) }
            if (r.ok && r.value.kind === 'deliveries') return { kind: 'success' }
          } catch {
            // An interrupted RPC can still have been accepted. Refresh, never replay.
          } finally {
            updated.publish({ sid })
          }
          return { kind: 'error', text: currentText(scope)('连接中断，请核对回执和原会话后再决定是否重发。') }
        },
      }
    }
    const source: InputTriggerSource = {
      name: 'bridge-live',
      trigger: '@',
      order: 18,
      showGroupTitle: true,
      async candidates({ sessionId }, { query, position, signal }) {
        if (
          position !== 'leading' ||
          signal.aborted ||
          !sessions.binding(sessionId) ||
          sessions.subagentAddress(sessionId) ||
          query.length > 200
        )
          return []
        const r = await remote.live({ action: 'find', sid: sessionId, query }, signal)
        if (signal.aborted) return []
        const tr = currentText(scope)
        const section = tr('投递本条文字给活跃会话')
        const note = !r.ok
          ? '活跃会话暂不可用'
          : r.value.kind === 'choices'
            ? r.value.warning
            : r.value.kind === 'error'
              ? r.value.note
              : undefined
        const choices = r.ok && r.value.kind === 'choices' ? r.value.rows : []
        return [
          ...choices.map((t) => ({
            section,
            name: t.name + ' · ' + t.badge,
            description: [
              t.crossProject ? tr('跨项目') : tr('当前项目'),
              names[t.engine],
              t.folder,
              tr.message(states[t.status]),
            ].join(' · '),
            hint: tr('仅投递本条纯文本给 {0}', destination(t, tr)),
            icon: () => (
              <MenuCaption label={t.name} hint={tr('仅投递本条纯文本给 {0}', destination(t, tr))}>
                <AgentIcon agent={t.engine} />
              </MenuCaption>
            ),
            value: JSON.stringify({ sid: sessionId, target: t }),
          })),
          ...(note && query.trim()
            ? [{ section, name: tr.message(note), description: tr('查看本机历史'), value: 'history' }]
            : []),
        ]
      },
      onPick({ candidate, session, position }) {
        if (position !== 'leading' || !candidate.value) return 'handled'
        if (candidate.value === 'history') {
          scope.get('agentBridgeNavigation', false)?.open('history')
          return 'handled'
        }
        const { sid, target } = JSON.parse(candidate.value)
        if (sid !== session.sessionId || !sessions.binding(sid)) return 'handled'
        return { claim: claim(sid, target) }
      },
    }
    scope.effect(() => scope.inputTriggers.registerSource(source))
    // Only a real pick grants a send. Pasted text and restored drafts must
    // neither contact another process nor leak their private route to a model.
    scope.effect(() =>
      scope.inputTriggers.registerSource({
        name: 'bridge-live-draft',
        trigger: '/',
        showGroupTitle: false,
        async candidates() {
          return []
        },
        onPick() {
          return 'handled'
        },
        async matchClaim(_, token) {
          if (token.startsWith('/本机@')) return blocked(token)
        },
        async matchEnter(_, line) {
          if (line.startsWith('/本机@')) return { claim: blocked(line.split(/\s/, 1)[0]!) }
        },
      }),
    )
    scope.slots.inject('conversation.input.dock', () =>
      scope.slots.register(
        { name: 'conversation.input.dock', id: 'bridge-live', order: 28 },
        function Inbox({ sessionId }: PropsRuntime<'conversation.input.dock'>) {
          const refresh = updated.useValue()
          return (
            <Language.Provider value={useLanguage(scope)}>
              <Receipts
                key={sessionId}
                quote={(text) => {
                  const local = sessions.scope(sessionId)
                  const input = local?.get('conversation')?.input.for(local)
                  if (
                    !input?.insertQuote(
                      text
                        .replace(/dsh-session:/gi, 'dsh-session：')
                        .replace(/bridge-(delegate|reference):/gi, 'bridge-$1：'),
                    )
                  )
                    return false
                  input.focus()
                  return true
                }}
                remote={remote}
                sid={sessionId}
                change={refresh.sid === sessionId ? refresh : undefined}
                reload={() => updated.publish({ sid: sessionId })}
              />
            </Language.Provider>
          )
        },
      ),
    )
  })
}

function Receipts({
  remote,
  sid,
  change,
  reload,
  quote,
}: {
  quote(text: string): boolean
  remote: BridgeRemote
  sid: string
  change?: object
  reload(): void
}) {
  const tr = useText()
  const [notice, notify] = useState('')
  const [rows, set] = useState<Delivery[]>([])
  const [picked, select] = useState('')
  const [open, expand] = useState(true)
  const [offline, disconnected] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let attempts = 0
    async function refresh() {
      try {
        const r = await remote.live({ action: 'read', sid }, ctrl.signal)
        if (ctrl.signal.aborted) return
        if (r.ok && r.value.kind === 'deliveries') {
          const list = r.value.rows
          set(list)
          disconnected(false)
          attempts = 0
          if (list.some(pending)) timer = setTimeout(refresh, 1100)
          return
        }
        if (r.ok) {
          set([])
          return
        }
      } catch {}
      if (ctrl.signal.aborted) return
      disconnected(true)
      if (++attempts <= 3) timer = setTimeout(refresh, attempts * 1500)
    }
    if (change) {
      select('')
      expand(true)
    }
    void refresh()
    return () => {
      ctrl.abort()
      clearTimeout(timer)
    }
  }, [remote, sid, change])
  const i = Math.max(
    0,
    rows.findIndex((r) => r.target.pin === picked),
  )
  const d = rows[i]
  if (!d) return null
  const t = d.target
  const title = destination(t, tr)
  const state = offline ? tr('连接中断') : tr.message(phases[d.phase])
  return (
    <section
      className="sab-live"
      aria-label={tr('本机会话回执')}
      data-pending={pending(d)}
      data-phase={d.phase}
    >
      <div className="sab-live-row">
        <Action
          type="button"
          title={tr('{0}与 {1} 的消息', open ? tr('收起') : tr('展开'), title)}
          aria-expanded={open}
          className="sab-live-summary"
          onClick={() => expand(!open)}
        >
          <AgentIcon agent={t.engine} />
          <strong>{t.name}</strong>
          <span className="sab-live-id">{t.badge}</span>
          <span role="status">{state}</span>
          <Glyph name="down" />
        </Action>
        {rows.length > 1 && (
          <>
            <IconAction
              name="back"
              label={tr('查看上一条回执')}
              disabled={i === rows.length - 1}
              disabledReason={tr('已经是第一条回执')}
              onClick={() => select(rows[i + 1]!.target.pin)}
            />
            <span>
              {rows.length - i}/{rows.length}
            </span>
            <IconAction
              name="arrow"
              label={tr('查看下一条回执')}
              disabled={!i}
              disabledReason={tr('已经是最后一条回执')}
              onClick={() => select(rows[i - 1]!.target.pin)}
            />
          </>
        )}
        {offline ? (
          <IconAction name="history" label={tr('重新查询回执，不重发消息')} onClick={reload} />
        ) : (
          !pending(d) && (
            <IconAction
              name="close"
              label={tr('关闭回执，不会取消外部任务')}
              onClick={async () => {
                await remote.live({ action: 'dismiss', sid, pin: t.pin }).catch(() => undefined)
                reload()
              }}
            />
          )
        )}
      </div>
      {open && (
        <div className="sab-live-body" key={t.pin}>
          <small>{title}</small>
          {d.restored && <p>{tr('仅保留投递状态。请在原会话核对内容，未自动重发。')}</p>}
          <div className="sab-live-question">{d.question}</div>
          <div aria-live="polite" dir="auto">
            {(d.phase === 'unknown' || d.phase === 'rejected' ? tr.message(d.text) : d.text) ||
              (offline
                ? tr('等待恢复连接，消息不会自动重发。')
                : d.phase === 'waiting'
                  ? tr('请在目标会话中处理审批或待答问题。')
                  : '')}
          </div>
          {d.truncated && <small>{tr('仅显示部分回复，请前往原会话查看完整内容。')}</small>}
          {d.phase === 'reply' && d.text && (
            <Action
              title={tr('将当前显示的外部回复作为固定引文插入草稿')}
              onClick={() => notify(quote(d.text) ? '已插入固定引文' : '草稿暂不可编辑')}
            >
              {tr('引用回复')}
            </Action>
          )}
          {notice && <small role="status">{tr.message(notice)}</small>}
        </div>
      )}
    </section>
  )
}
