import { useText } from './i18n.tsx'
import { fallbackUsage, type Pressure } from './context-meter.ts'
import { ToolCards } from './tool-cards.tsx'
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import type { BridgeChild } from '../shared/bridge-children.ts'
import type { SessionResources, SessionView } from '../shared/bridge-session.ts'
import type { ThreadsResult } from '../shared/threads.ts'
import type { ThreadActions } from './threads.tsx'
import { AgentIcon } from './icons.tsx'
import { agentModelLabel, kernelName } from './kernels.ts'
import { engine } from './profile-directory.ts'
import { Action, Disclosure } from './action.tsx'
import { Glyph, IconAction } from './glyph.tsx'

const activity: Record<BridgeChild['state'], [string, string]> = {
  running: ['运行中', 'Running'],
  waiting: ['等待处理', 'Waiting'],
  cancelling: ['正在停止', 'Stopping'],
  completed: ['已完成', 'Completed'],
  failed: ['失败', 'Failed'],
  cancelled: ['已取消', 'Cancelled'],
  interrupted: ['状态未确认', 'Unconfirmed'],
}
const toolState: Record<string, [string, string]> = {
  pending: ['等待中', 'Pending'],
  rejected: ['已拒绝', 'Refused'],
  unknown: ['结果未知', 'Unknown'],
  in_progress: activity.running,
  completed: activity.completed,
  cancelled: activity.cancelled,
  failed: activity.failed,
}
const mcpState: Record<string, string> = {
  connected: '已连接',
  ready: '已就绪',
  pending: '连接中',
  starting: '启动中',
  failed: '连接失败',
  disabled: '已停用',
  cancelled: '已取消',
  'needs-auth': '需要登录',
  authenticationRequired: '需要登录',
}
const turns = {
  idle: '空闲',
  running: '运行中',
  stopping: '等待停止确认',
  cancelled: '已停止',
  finished: '本轮已结束',
  unknown: '等待确认',
}
const followups = {
  none: '',
  injecting: '正在追加',
  injected: '已追加到本轮',
  promptRequired: '需要新一轮',
  unknown: '追加结果未知，请先核对记录',
}
const compactState = {
  running: '压缩中',
  completed: '已压缩',
  failed: '压缩失败',
  cancelled: '压缩已取消',
  unknown: '结果待确认，正在核对内核回执',
}
const stamp = (time: number, locale: string) =>
  new Date(time).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })

function ResourceList({ data }: { data: SessionResources }) {
  const tr = useText()
  const states = {
    loading: tr('加载中'),
    partial: tr('部分加载失败'),
    unavailable: tr('暂不可用'),
    ready: tr('已加载'),
  }
  const rows = [
    [tr('技能'), 'skills', data.skills],
    [
      'MCP',
      'mcp',
      data.mcp?.map((m) =>
        [
          m.name,
          tr.message(mcpState[m.status]) || tr('状态未知'),
          m.tools ? tr('已提供工具 ') + (m.tools.join(tr.zh ? '、' : ', ') || tr('无')) : tr('工具未上报'),
        ].join(' · '),
      ),
    ],
    [tr('代理角色'), 'agents', data.agents],
    ['Hooks', 'hooks', data.hooks],
    [tr('已触发的 Hooks'), 'observed', data.observed],
  ] as const
  return (
    <>
      {rows.map(([label, key, list]) => {
        const state = key === 'observed' ? undefined : data.status?.[key]
        const status =
          state && state !== 'ready' ? states[state] : !list ? tr('未上报') : list.length ? '' : tr('无')
        return list?.length ? (
          <details key={label} open={key === 'mcp'}>
            <Disclosure title={label}>
              {label}{' '}
              <small>
                {list.length} {status}
              </small>
            </Disclosure>
            <div className="sab-tags">
              {list.map((name, i) => (
                <span key={i}>{name}</span>
              ))}
            </div>
          </details>
        ) : (
          <p key={label}>
            {label} · {status}
          </p>
        )
      })}
      <small>
        {tr(
          '工具执行还需通过当前权限检查。输入 / 搜索命令。若内核未推送目录变化，空闲时重连可刷新，可能需要恢复线程。',
        )}
      </small>
    </>
  )
}

function ChildRows({
  items,
  sid,
  openChild,
  cancel,
  busy,
  zh,
}: {
  zh: boolean
  items: BridgeChild[]
  sid: string
  openChild: ThreadActions['openChild']
  cancel: (id: string) => void
  busy: boolean
}) {
  const [expanded, setExpanded] = useState<string>()
  const headers = useRef(new Map<string, HTMLElement>())
  const tree = new Map(items.map((row) => [row.id, row]))
  const ordered: { row: BridgeChild; depth: number }[] = []
  const seen = new Set<string>()
  const visit = (row: BridgeChild, depth = 0) => {
    if (seen.has(row.id)) return
    seen.add(row.id)
    ordered.push({ row, depth })
    for (const next of items) if (next.parentId === row.id) visit(next, depth + 1)
  }
  for (const row of items) if (!row.parentId || !tree.has(row.parentId)) visit(row)
  for (const row of items) visit(row)
  if (!items.length) return <p>{zh ? '还没有收到原生子代理活动。' : 'No native child activity yet.'}</p>
  return (
    <>
      {items.some((row) => row.historyLimited) && (
        <p>{zh ? '仅显示最近 200 条历史和在途任务。' : 'Showing the latest 200 records and active tasks.'}</p>
      )}
      <small>
        {zh
          ? '停止仅请求所选任务，后代与独立后台工作可能继续。'
          : 'Stop targets only the selected task. Descendants and independent work may continue.'}
      </small>
      {ordered.map(({ row, depth }) => {
        const { id, state, sessionId } = row
        const visible = expanded === id
        const parent = row.parentId ? tree.get(row.parentId)?.sessionId : sid
        const status = activity[state][zh ? 0 : 1]
        const title = row.title || row.task || (zh ? '子代理' : 'Subagent')
        const icon =
          state === 'completed'
            ? 'check'
            : state === 'waiting'
              ? '审批'
              : state === 'running' || state === 'cancelling'
                ? 'running'
                : state === 'cancelled'
                  ? 'cancelled'
                  : 'failed'
        return (
          <article key={id} style={{ marginInlineStart: Math.min(depth, 5) * 12 }} data-state={state}>
            <div
              className="sab-child"
              ref={(node) => {
                if (node) headers.current.set(id, node)
                else headers.current.delete(id)
              }}
            >
              <Action
                type="button"
                title={
                  (zh
                    ? (visible ? '收起' : '查看') + '子代理消息与工具'
                    : (visible ? 'Hide' : 'Show') + ' child messages and tools') +
                  ' · ' +
                  title
                }
                aria-expanded={visible}
                onClick={() => setExpanded(visible ? undefined : id)}
              >
                <Glyph name={icon} />
                <b>{title}</b>
                <small>{status}</small>
                <Glyph name="down" />
              </Action>
              {row.canCancel && (
                <IconAction
                  name="cancelled"
                  label={zh ? '请求内核停止此子代理' : 'Ask the kernel to stop this child'}
                  disabled={busy || state === 'cancelling'}
                  onClick={() => cancel(id)}
                />
              )}
              {sessionId && parent && (
                <IconAction
                  name="jump"
                  label={zh ? '在 DSH 打开原生子代理记录' : 'Open the native child record in DSH'}
                  onClick={() => openChild(parent, sessionId)}
                />
              )}
            </div>
            {visible && (
              <div className="sab-events">
                <small>
                  {row.engine === 'claude' ? 'Claude Code' : 'Codex'} ·{' '}
                  {row.model || (zh ? '模型未报告' : 'Model not reported')} · {zh ? '执行' : 'Run'}{' '}
                  {(row.cycle ?? 0) + 1} · {id.slice(0, 8)}
                </small>
                {row.parentId && !tree.has(row.parentId) && (
                  <p>{zh ? '父任务不在当前记录中' : 'Parent missing from this history'}</p>
                )}
                {row.stopRequested && (
                  <p>
                    {zh ? '已请求停止' : 'Stop requested'} · {status}
                  </p>
                )}
                {!row.canCancel && (state === 'running' || state === 'waiting') && (
                  <p>{zh ? '此处只读，请在所属内核查看。' : 'Read only here. Check the owning kernel.'}</p>
                )}
                {row.task && row.task !== row.messages[0]?.text && <p>{row.task}</p>}
                {row.messages.map((m, i) => (
                  <div key={i}>
                    <small>
                      {m.role === 'assistant'
                        ? zh
                          ? '子代理'
                          : 'Subagent'
                        : m.role === 'tool'
                          ? zh
                            ? '工具'
                            : 'Tool'
                          : zh
                            ? '指令'
                            : 'Task'}{' '}
                      {m.status && toolState[m.status]?.[zh ? 0 : 1]}
                    </small>
                    <p dir="auto">{m.text}</p>
                  </div>
                ))}
                {state === 'waiting' && (
                  <small>
                    {row.waitingFor === 'question'
                      ? zh
                        ? '等待业务答复'
                        : 'Awaiting a reply'
                      : row.waitingFor === 'approval'
                        ? zh
                          ? '等待工具审批'
                          : 'Awaiting tool approval'
                        : zh
                          ? '等待人工处理'
                          : 'Awaiting input'}{' '}
                    · {zh ? '在主会话查看' : 'Check the main session'}
                  </small>
                )}
                {row.partial && <small>{zh ? '部分记录已裁剪' : 'Preview truncated'}</small>}
                {row.body && (
                  <small>
                    {
                      {
                        empty: zh ? '未收到最终正文' : 'No final text received',
                        truncated: zh ? '最终正文已截断' : 'Final text truncated',
                        preview: zh ? '仅有流式预览' : 'Stream preview only',
                        full: zh ? '已收到最终正文' : 'Final text received',
                      }[row.body]
                    }{' '}
                    ·{' '}
                    {row.returned
                      ? zh
                        ? '已回传父任务'
                        : 'Returned to parent'
                      : zh
                        ? '回传未确认'
                        : 'Delivery unconfirmed'}
                  </small>
                )}
                <small>
                  {zh ? '更新于' : 'Updated'} {stamp(row.updatedAt, zh ? 'zh-CN' : 'en')}
                </small>
                <Action
                  type="button"
                  title={
                    zh
                      ? depth
                        ? '展开上一级子代理并返回'
                        : '收起子代理并返回父任务'
                      : 'Return to the parent task'
                  }
                  onClick={() => {
                    const target = row.parentId && tree.has(row.parentId) ? row.parentId : undefined
                    setExpanded(target)
                    headers.current
                      .get(target ?? id)
                      ?.querySelector('button')
                      ?.focus()
                  }}
                >
                  {zh ? '返回父任务' : 'Back to parent'}
                </Action>
              </div>
            )}
          </article>
        )
      })}
    </>
  )
}

type Props = { sid: string; provider: string; locked: boolean; actions: ThreadActions; pressure: Pressure }
export function NativeSession({ sid, provider, locked, actions, pressure }: Props) {
  const tr = useText()
  const host = useSyncExternalStore(pressure.subscribe, pressure.getSnapshot)
  const anchor = useRef<HTMLSpanElement>(null)
  const panel = useRef<HTMLElement>(null)
  const [tab, select] = useState<'活动' | '资源' | '原生记录'>()
  const [data, setData] = useState<SessionView>()
  const [log, setLog] = useState<ThreadsResult>()
  const [error, setError] = useState('')
  const [notice, notify] = useState<string | number>('')
  const [saving, setSaving] = useState(false)
  const [point, setPoint] = useState<{ seq: number; revision: string; operation: string }>()
  const [revision, reload] = useState(0)
  const epoch = useRef(0)
  const remote = actions.remote
  const visible = !!tab
  const runtime = data?.runtime
  const usage = runtime?.usage
  const fallback = usage ?? fallbackUsage(host, data)
  const selected = log?.turns?.find((r) => r.seq === point?.seq && r.revision === point.revision)
  const active =
    locked || !!data?.children.some((c) => ['running', 'cancelling', 'waiting'].includes(c.state))
  const scroll = useRef<HTMLDivElement>(null)
  const atTail = useRef(true)
  useLayoutEffect(() => {
    if (tab !== '原生记录') {
      atTail.current = true
      return
    }
    if (atTail.current && scroll.current && log) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [tab, log?.lines?.at(-1)?.seq, log?.turns?.at(-1)?.seq])
  function close(focus = true) {
    epoch.current++
    select(undefined)
    setPoint(undefined)
    setLog(undefined)
    setData(undefined)
    setError('')
    notify('')
    if (focus) anchor.current?.querySelector('button')?.focus()
  }
  useLayoutEffect(() => {
    if (!visible) return
    const position = () => {
      const card = panel.current,
        rect = anchor.current?.getBoundingClientRect()
      if (!card || !rect) return
      card.style.left = Math.max(8, Math.min(window.innerWidth - card.offsetWidth - 8, rect.left - 10)) + 'px'
      const top = rect.top > 240
      card.style.bottom = (top ? window.innerHeight - rect.top + 6 : 8) + 'px'
      card.style.maxHeight = Math.min(560, top ? rect.top - 16 : window.innerHeight - 16) + 'px'
    }
    const away = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !anchor.current?.contains(event.target)
      )
        close(false)
    }
    position()
    panel.current?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('resize', position)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      window.removeEventListener('resize', position)
    }
  }, [visible])
  useEffect(() => {
    if (!tab || saving) return
    const guard = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      const signal = guard.signal
      try {
        if (!document.hidden) {
          if (tab === '原生记录') {
            const response = await remote.threads({ action: 'native', sid }, signal)
            if (signal.aborted) return
            if (!response.ok) throw Error()
            setLog(response.value)
            setError(response.value.ok ? '' : response.value.note || '无法读取原生记录')
          } else {
            const result = await remote.session({ action: 'read', sid, provider }, signal)
            if (signal.aborted) return
            if (!result.ok || !result.value) throw Error()
            setData(result.value)
            setError('')
          }
        }
      } catch {
        if (!signal.aborted) {
          setLog(undefined)
          setData(undefined)
          setError('未能同步当前会话，正在重连…')
        }
      }
      if (!signal.aborted) timer = setTimeout(read, tab === '原生记录' ? 4500 : active ? 800 : 3200)
    }
    void read()
    return () => {
      clearTimeout(timer)
      guard.abort()
    }
  }, [tab, remote, provider, sid, active, saving, revision])

  async function setBudget(threshold: 0 | 70 | 80 | 90) {
    if (saving) return
    const id = epoch.current
    setSaving(true)
    notify('')
    try {
      const result = await remote.session({ action: 'budget', threshold, sid, provider })
      if (id !== epoch.current) return
      if (!result.ok || !result.value) throw Error()
      setData(result.value)
      notify(threshold ? threshold : '已关闭自动压缩。')
    } catch {
      if (id === epoch.current) notify('未能确认预算设置，请刷新状态。')
    } finally {
      setSaving(false)
    }
  }
  async function perform(kind: 'compact' | 'fork' | 'cancel', child?: string) {
    if (saving) return
    const id = epoch.current
    setSaving(true)
    notify('')
    try {
      if (kind === 'fork' && point && selected && !active) {
        const result = await remote.threads({
          action: 'fork',
          sid,
          through: selected.seq,
          revision: point.revision,
          operation: point.operation,
        })
        if (id !== epoch.current || !anchor.current) return
        if (result.ok && result.value.sid) {
          close(false)
          actions.open(result.value.sid)
        } else notify(result.ok ? result.value.note || '分支创建失败' : '未能确认创建结果，请检查侧边栏')
      } else if (kind === 'cancel' && child) {
        const result = await remote.session({ action: 'cancel', sid, provider, child })
        if (id !== epoch.current) return
        if (!result.ok || !result.value) throw Error()
        setData(result.value)
        if (!result.value.sent) notify('子代理已结束或未授权停止')
      } else if (kind === 'compact' && !active) {
        const ok = await actions.compact(provider)
        if (id === epoch.current && !ok) notify('未发送，请检查当前内核状态')
      }
    } catch {
      if (id === epoch.current) notify('结果未知，请先刷新确认，避免重复提交')
    } finally {
      setSaving(false)
    }
  }
  const label = kernelName(provider, undefined, tr)
  const children = data?.children ?? []
  const pendingStop = children.some((c) => c.state === 'cancelling')
  return (
    <span className="sab-link-trigger" ref={anchor}>
      <IconAction
        name="stack"
        label={tr('原生会话 · 子代理、上下文和分支')}
        aria-expanded={visible}
        onClick={() => (visible ? close() : select('活动'))}
      />
      {tab &&
        createPortal(
          <section
            tabIndex={-1}
            ref={panel}
            role="dialog"
            aria-label={tr('原生会话')}
            className="sab sab-threads sab-session"
            onKeyDown={(e) => {
              if (
                e.key === 'Escape' &&
                !e.defaultPrevented &&
                !e.nativeEvent.isComposing &&
                e.keyCode !== 229
              ) {
                e.stopPropagation()
                if (selected) setPoint(undefined)
                else close()
              }
            }}
          >
            <header>
              <AgentIcon agent={engine(provider)} />
              <strong>{label}</strong>
              <IconAction
                name="refresh"
                label={tr('刷新原生会话状态')}
                disabled={saving}
                onClick={() => {
                  notify('')
                  reload((n) => n + 1)
                }}
              />
              <IconAction name="close" label={tr('关闭原生会话面板')} onClick={() => close()} />
            </header>
            <nav aria-label={tr('会话详情')}>
              {(['活动', '资源', '原生记录'] as const)
                .filter((t) => t !== '原生记录' || !['pi', 'opencode', 'agy'].includes(engine(provider)))
                .map((name) => (
                  <Action
                    title={tr('查看{0}', tr(name))}
                    key={name}
                    type="button"
                    aria-pressed={name === tab}
                    onClick={() => {
                      select(name)
                      setPoint(undefined)
                      setError('')
                      notify('')
                    }}
                  >
                    {tr(name)}
                    {name === '活动' && children.length > 0 ? ' · ' + children.length : ''}
                  </Action>
                ))}
            </nav>
            {error && <p role="alert">{tr.message(error)}</p>}
            {notice && (
              <p role="status">
                {typeof notice === 'number'
                  ? tr('达到 {0}% 后，在普通回合结束时自动执行 /compact。', notice)
                  : tr.message(notice)}
              </p>
            )}
            {!notice && pendingStop && tab === '活动' && (
              <p role="status">{tr('已请求停止，等待内核确认')}</p>
            )}
            <div
              className="sab-scroll"
              key={tab}
              ref={scroll}
              onScroll={(e) => {
                const el = e.currentTarget
                atTail.current = el.scrollHeight - el.clientHeight - el.scrollTop < 40
              }}
            >
              {!error && !(tab === '原生记录' ? log : data) && <p>{tr('正在同步…')}</p>}
              {tab === '活动' && data && (
                <>
                  {data.resources.effort && (
                    <p>
                      {data.resources.effort.model} {tr('· 已请求推理强度')} {data.resources.effort.requested}{' '}
                      ·{' '}
                      {data.resources.effort.confirmed
                        ? tr('内核已确认 {0}', data.resources.effort.confirmed)
                        : tr('待确认')}
                    </p>
                  )}
                  {fallback && (
                    <div className="sab-runtime">
                      <div>
                        {runtime?.sample ? tr('内核上下文') : tr('上次内核上下文')}{' '}
                        {Math.round((fallback.used * 1000) / fallback.size) / 10}%
                        <small>
                          {runtime?.sample && (
                            <>
                              {runtime.sample.source === 'reported' ? tr('内核上报') : tr('内核估算')} ·{' '}
                              {agentModelLabel(provider, runtime.sample.model, tr) || runtime.sample.model} ·{' '}
                              {tr('第 {0} 轮', runtime.sample.turn)} ·{' '}
                            </>
                          )}
                          {fallback.used.toLocaleString(tr.locale)} /{' '}
                          {fallback.size.toLocaleString(tr.locale)} tokens
                        </small>
                      </div>
                      <progress value={fallback.used} max={fallback.size} aria-label={tr('内核上下文用量')} />
                    </div>
                  )}
                  {runtime?.compaction === 'completed' && !usage && (
                    <small>{tr('压缩已完成，等待内核上报新读数。')}</small>
                  )}
                  {!runtime && !!data.threshold && (
                    <Action
                      title={tr('离线关闭本会话附加压缩规则')}
                      disabled={saving}
                      onClick={() => void setBudget(0)}
                    >
                      {tr('关闭自动压缩 ·')} {data.threshold}%
                    </Action>
                  )}
                  {runtime && (
                    <div className="sab-runtime">
                      <div>
                        <b>
                          {locked && runtime.turn === 'idle' ? tr('准备中') : tr.message(turns[runtime.turn])}
                        </b>
                        <small>
                          {tr.message(followups[runtime.followup]) ||
                            (runtime.steering ? tr('支持运行中追加') : tr('可在下一轮发送'))}
                        </small>
                      </div>
                      {((runtime.compact && usage) || !!data.threshold) && (
                        <div className="sab-budget" role="group" aria-label={tr('自动压缩阈值')}>
                          <small>{tr('附加自动压缩 · 仅按内核上报读数触发')}</small>
                          {([0, 70, 80, 90] as const).map((n) => (
                            <Action
                              key={n}
                              type="button"
                              aria-pressed={(data.threshold ?? 0) === n}
                              title={
                                n
                                  ? tr(
                                      '本会话当前内核用量达到 {0}% 后，空闲时执行 /compact。可能消耗额度。',
                                      n,
                                    )
                                  : tr('停止自动执行 /compact')
                              }
                              disabled={
                                saving || (!!n && (!runtime.compact || runtime.sample?.source !== 'reported'))
                              }
                              disabledReason={!saving ? tr('需要内核支持压缩并报告上下文占用') : undefined}
                              onClick={() => void setBudget(n)}
                            >
                              {n ? n + '%' : tr('关闭')}
                            </Action>
                          ))}
                        </div>
                      )}
                      {(runtime.compact || runtime.compaction) && (
                        <div>
                          <small>
                            {runtime.compaction
                              ? tr.message(compactState[runtime.compaction])
                              : tr('压缩当前内核上下文，保留 DSH 历史')}
                          </small>
                          {runtime.compact && (
                            <Action
                              type="button"
                              title={tr('在本会话执行原生 /compact 命令')}
                              disabled={
                                saving ||
                                active ||
                                !!error ||
                                runtime.compaction === 'running' ||
                                runtime.compaction === 'unknown'
                              }
                              disabledReason={
                                error || runtime.compaction === 'unknown'
                                  ? tr('请先核实上次压缩结果')
                                  : undefined
                              }
                              onClick={() => void perform('compact')}
                            >
                              <Glyph name="fold" />
                              {tr('压缩')}
                            </Action>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                  <details>
                    <Disclosure title={tr('已核实的用量')}>{tr('已核实的用量')}</Disclosure>
                    {(
                      [
                        [tr('本轮'), data.resources.consumption?.turn],
                        [tr('原生线程'), data.resources.consumption?.thread],
                        [tr('DSH 会话'), data.resources.consumption?.session],
                      ] as const
                    ).map(([scope, count]) => (
                      <p key={scope}>
                        {scope} ·{' '}
                        {count === undefined ? tr('未上报') : count.toLocaleString(tr.locale) + ' tokens'}
                      </p>
                    ))}
                    <small>{tr('会话仅累计可核实的主任务读数，可能不完整。')}</small>
                    <p>
                      {data.resources.consumption?.reportedUsd === undefined
                        ? tr('费用未上报')
                        : tr(
                            '内核报告费用 · USD {0} · 实际扣费以账单为准',
                            data.resources.consumption.reportedUsd,
                          )}
                    </p>
                  </details>
                  <ToolCards items={data.resources.tools ?? []} />
                  <h3>
                    {tr('子代理')}
                    <small>{children.length}</small>
                  </h3>
                  <ChildRows
                    zh={actions.zh}
                    items={children}
                    sid={sid}
                    openChild={actions.openChild}
                    cancel={(key) => void perform('cancel', key)}
                    busy={saving || !!error}
                  />
                </>
              )}
              {tab === '资源' && data && (
                <>
                  <b>
                    {kernelName(provider, undefined, tr)} · {data.workspace || tr('当前工作区')}
                  </b>
                  <ResourceList data={data.resources} />
                </>
              )}
              {tab === '原生记录' && log?.ok && (
                <>
                  <small>
                    {tr.message(log.note) || tr('来自本机原生记录，外部更新不代表当前内核已经读取')}
                    {log.earlier ? tr(' · 仅显示最近记录') : ''}
                  </small>
                  {log.lines?.map((line, i) => (
                    <div className="sab-entry" key={i}>
                      <small>
                        {line.role === 'user' ? tr('你') : label} · {stamp(line.time, tr.locale)}
                      </small>
                      <p dir="auto">{line.text}</p>
                    </div>
                  ))}
                  {!log.lines?.length && <p>{tr('暂无可读取的原生消息。')}</p>}
                  {!!log.turns?.length && (
                    <>
                      <h3>{tr('从这里创建分支')}</h3>
                      {log.turns.map((t) => (
                        <Action
                          key={t.seq}
                          type="button"
                          className="sab-turn"
                          title={t.latest ? tr('从最新回复派生原生分支') : tr('回到这轮回复并保留原对话')}
                          aria-pressed={t.seq === point?.seq}
                          disabled={saving || active || !!error}
                          disabledReason={error ? tr('请先刷新记录') : undefined}
                          onClick={() =>
                            setPoint(
                              t.seq === point?.seq ? undefined : { ...t, operation: crypto.randomUUID() },
                            )
                          }
                        >
                          <Glyph name={t.latest ? 'graph' : 'history'} />
                          <b>{t.text}</b>
                          <small>{t.latest ? tr('最新') : stamp(t.time, tr.locale)}</small>
                        </Action>
                      ))}
                    </>
                  )}
                </>
              )}
            </div>
            {selected && tab === '原生记录' && (
              <footer>
                <small>
                  {tr('首次发送时连接原生分支，保留原对话和文件。需要文字摘录时可从时间线创建分支。')}
                </small>
                <Action
                  title={tr('在所选回复处创建分支，保留原会话')}
                  className="main"
                  type="button"
                  disabled={active || saving || !!error}
                  disabledReason={error ? tr('请先刷新记录') : undefined}
                  onClick={() => void perform('fork')}
                >
                  {saving ? tr('创建中…') : tr('创建原生分支')}
                </Action>
              </footer>
            )}
          </section>,
          document.body,
        )}
    </span>
  )
}
