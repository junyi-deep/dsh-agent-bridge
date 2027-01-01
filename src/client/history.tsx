import { useText } from './i18n.tsx'
import { useEffect, useRef, useState } from 'react'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import { names } from '../shared/schema.ts'
import {
  historyEngines,
  historyPage,
  type HistoryRequest,
  type HistoryResult,
  type HistoryRow,
} from '../shared/history.ts'
import { Action } from './action.tsx'
import { Choice } from './choice.tsx'
import { Glyph, IconAction } from './glyph.tsx'
import { AgentIcon } from './icons.tsx'
import { delegatedModelLabel } from './kernels.ts'

type Props = { preferred?: string; remote: BridgeRemote; open: (sid: string) => void }
type Page = Extract<HistoryResult, { kind: 'list' }>
type Preview = Extract<HistoryResult, { kind: 'preview' }>
type Filters = Extract<HistoryRequest, { action: 'list' }>
const all = '*'
const dates = [
  { id: all, label: '全部时间' },
  { id: '1', label: '今天' },
  { id: '7', label: '近 7 天' },
  { id: '30', label: '近 30 天' },
  { id: 'older', label: '30 天前' },
]
const kernels = [
  { id: all, label: '全部内核' },
  ...historyEngines.map((agent) => ({ id: agent, label: names[agent], engine: agent })),
]
function stamp(time: number, locale: string) {
  return new Date(time).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric',
    ...(new Date(time).getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  })
}
function period(value: string) {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  const before = value === 'older'
  const time = now.setDate(now.getDate() + 1 - (before ? 30 : Number(value)))
  return { since: value === all || before ? undefined : time, before: before ? time : undefined }
}

// Keep the search, page and exact matching row when inspecting similar titles.
export function HistoryImport({ remote, open, preferred }: Props) {
  const tr = useText()
  const [filters, change] = useState<Filters>({ action: 'list', preferred })
  const [days, setDays] = useState(all)
  const [query, write] = useState('')
  const copy = useRef('')
  const composing = useRef(false)
  const [list, setList] = useState<Page>()
  const [preview, show] = useState<Preview>()
  const [model, setModel] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<HistoryRequest['action']>('list')
  const [loading, toggle] = useState(true)
  const search = useRef<HTMLInputElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const selected = useRef<string>('')
  const task = useRef<AbortController>(undefined)
  const offset = filters.offset ?? 0
  const accounts =
    list?.accounts.map((a) => (a.id === 'default' ? { ...a, label: tr('本机默认登录') } : a)) ?? []
  const scope = new Map(list?.workspaces.map((w) => [w.id, w.label]))
  function update(values: Partial<Filters>) {
    task.current?.abort()
    setError('')
    setBusy('list')
    toggle(true)
    change((last) => ({ ...last, offset: 0, refresh: false, ...values }))
  }

  async function load(request: HistoryRequest) {
    task.current?.abort()
    const controller = new AbortController()
    task.current = controller
    setError('')
    setBusy(request.action)
    toggle(true)
    try {
      const result = await remote.history(request, controller.signal)
      if (controller.signal.aborted) return
      if (!result.ok) throw new Error()
      const v = result.value
      switch (v.kind) {
        case 'list':
          if (!v.rows.length && v.total && request.action === 'list' && request.offset) {
            update({ offset: 0 })
            return
          }
          setList(v)
          break
        case 'preview':
          copy.current = crypto.randomUUID()
          show(v)
          setModel(
            request.action === 'preview' && request.model
              ? request.model
              : (v.models.find((m) => delegatedModelLabel(m, tr)) ??
                  (v.models.length === 1 ? v.models[0]! : '')),
          )
          break
        case 'opened':
          show(undefined)
          update({})
          open(v.sid)
          break
        case 'error':
          setError(v.note)
      }
    } catch {
      if (!controller.signal.aborted) setError('未能连接 DSH，请刷新后重试')
    } finally {
      if (!controller.signal.aborted) toggle(false)
    }
  }

  useEffect(() => {
    const timer = setTimeout(() => void load(filters), filters.query && !filters.refresh ? 150 : 0)
    return () => {
      clearTimeout(timer)
      task.current?.abort()
    }
  }, [filters, remote])

  useEffect(() => {
    if (preview) {
      heading.current?.focus()
      return
    }
    if (selected.current) {
      const target = rows.current?.querySelector<HTMLButtonElement>(
        '[data-history="' + selected.current + '"]',
      )
      target?.focus()
      selected.current = ''
    }
  }, [preview])

  function inspect(row: HistoryRow) {
    selected.current = row.id + '-' + row.workspace
    void load({ action: 'preview', id: row.id, workspace: row.workspace })
  }
  function back() {
    if (loading) return
    setError('')
    show(undefined)
  }
  function filter(value: string) {
    write(value)
    if (!composing.current) update({ query: value })
  }
  const shortcuts = (e: React.KeyboardEvent) => {
    if (loading || e.nativeEvent.isComposing || composing.current) return
    const choices = Array.from(rows.current?.querySelectorAll('button[data-history]') ?? [])
    const index = choices.indexOf(e.target as HTMLButtonElement)
    if (e.key === 'Enter' && index === -1 && list?.rows[0]) inspect(list.rows[0])
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const next = index + (e.key === 'ArrowDown' ? 1 : -1)
      if (next < 0) search.current?.focus()
      else (choices[next] as HTMLButtonElement | undefined)?.focus()
    }
  }
  if (preview) {
    const { row, models, snapshot, revision, direct } = preview
    const known = !!row.sid || !!row.copies?.length
    const account = accounts.find((a) => a.id === row.account)?.label
    const source = names[row.agent]
    const recipient = preview.defaultRecipient ? tr.message(preview.recipient) : preview.recipient
    return (
      <section
        className="sab-import"
        onKeyDown={(e) => {
          if (
            e.key === 'Escape' &&
            !e.nativeEvent.isComposing &&
            e.keyCode !== 229 &&
            !e.defaultPrevented &&
            !e.currentTarget.querySelector('[aria-expanded="true"]')
          ) {
            e.preventDefault()
            e.stopPropagation()
            if (!e.repeat) back()
          }
        }}
      >
        <div className="sab-import-bar">
          <IconAction label={tr('返回历史搜索结果')} name="back" onClick={back} disabled={loading} />
          <AgentIcon agent={row.agent} />
          <h3 ref={heading} tabIndex={-1}>
            {row.title}
          </h3>
        </div>
        <p className="sab-import-meta">
          {source} · {account} · {scope.get(row.workspace)} ·{' '}
          {new Date(row.updated).toLocaleString(tr.locale)}
          <br />
          {tr('来源 ID')} {snapshot.nativeId}
        </p>
        <div className="sab-import-next">
          {row.sid && (
            <p>
              {row.boundWorkspace && row.boundWorkspace !== row.workspace && (
                <>{tr('原线程所在工作区为 {0}。', scope.get(row.boundWorkspace) ?? row.boundWorkspace)}</>
              )}
              {row.archived
                ? tr('原线程已归档，请先在侧栏恢复。')
                : row.parked
                  ? tr('原线程绑定已暂停，打开会话不会切换内核。')
                  : tr('已绑定原线程，打开不改变当前内核。')}
            </p>
          )}
          {known && (
            <div className="sab-import-bar">
              {row.sid && (
                <Action
                  title={tr('打开原线程所在的 DSH 会话')}
                  disabled={loading || row.archived}
                  disabledReason={row.archived ? tr('请先在侧栏恢复已归档会话') : undefined}
                  onClick={() => open(row.sid!)}
                >
                  {tr('打开原线程')}
                </Action>
              )}
              {row.copies?.map((entry, i) => (
                <Action
                  key={entry.sid}
                  title={tr('打开独立副本 · {0}', entry.sid.slice(-8))}
                  disabled={loading || entry.archived}
                  disabledReason={entry.archived ? tr('请先在侧栏恢复已归档会话') : undefined}
                  onClick={() => open(entry.sid)}
                >
                  {entry.archived ? tr('副本已归档') : i ? tr('打开副本 {0}', i + 1) : tr('打开会话')}
                </Action>
              ))}
            </div>
          )}
          <p>
            {tr(
              '首次发送的接收方为 {0} · {1}。复制只带下方 {2} 条可见文字{3}。',
              source,
              recipient,
              snapshot.messages.length,
              snapshot.truncated ? tr('（已截取）') : '',
            )}
          </p>
          {preview.native && !row.sid && (
            <p>
              {preview.occupied
                ? tr('已有客户端占用，请只读查看、复制摘录，或通过 @ 联系活跃会话。')
                : tr('续接会恢复内核原生上下文。无法排除所有外部写入，请勿同时编辑同一线程。')}
            </p>
          )}
          {!models.length && <p>{tr('请在内核设置中核对登录及可用模型。')}</p>}
          <div className="sab-import-bar">
            {models.length > 0 && (
              <Choice
                label={tr('选择续聊模型')}
                items={models.map((m) => ({ id: m, label: delegatedModelLabel(m, tr) ?? m }))}
                value={model}
                placeholder={tr('请选择续聊模型')}
                onChange={(model) =>
                  void load({ action: 'preview', id: row.id, workspace: row.workspace, model })
                }
                disabled={loading}
              />
            )}
            <Action
              className={preview.native && !row.sid ? undefined : 'main'}
              type="button"
              title={tr('仅复制下方文字，首次发送时交给 {0}', recipient)}
              disabled={loading || !model}
              disabledReason={!model ? tr('请先选择模型') : undefined}
              onClick={() =>
                void load({
                  action: 'import',
                  id: row.id,
                  workspace: row.workspace,
                  revision,
                  ...(direct ? { direct } : {}),
                  model,
                  ...(known ? { copy: copy.current } : {}),
                })
              }
            >
              <Glyph name={loading ? 'running' : 'arrow'} />
              {loading && busy === 'import'
                ? tr('正在打开…')
                : known
                  ? tr('另存摘录副本')
                  : preview.native
                    ? tr('复制摘录')
                    : tr('导入并打开')}
            </Action>
            {preview.native && (!row.sid || (preview.renew && !preview.occupied)) && (
              <Action
                className="main"
                type="button"
                title={tr('绑定此原生会话，首次发送时恢复原上下文')}
                disabled={loading || !model || preview.occupied}
                disabledReason={
                  preview.occupied ? tr('线程正在使用中') : !model ? tr('请先选择模型') : undefined
                }
                onClick={() =>
                  void load({
                    action: 'resume',
                    renew: preview.renew,
                    id: row.id,
                    workspace: row.workspace,
                    revision,
                    model,
                    ...(direct ? { direct } : {}),
                  })
                }
              >
                <Glyph name={loading && busy === 'resume' ? 'running' : 'history'} />
                {preview.renew ? tr('核对更新并续接') : tr('续接原会话')}
              </Action>
            )}
          </div>
        </div>
        {error && <p role="alert">{tr.message(error)}</p>}
        <div className="sab-import-log">
          {snapshot.messages.map((m, i) => (
            <div key={i}>
              <strong>
                {m.role === 'user' ? <Glyph name="user" /> : <AgentIcon agent={row.agent} />}
                {m.role === 'user' ? tr('你') : source}
              </strong>
              <p dir="auto">{m.text}</p>
            </div>
          ))}
        </div>
      </section>
    )
  }
  return (
    <section className="sab-import" aria-label={tr('本机历史')}>
      <div className="sab-import-bar">
        <div className="sab-home-search">
          <Glyph name="search" />
          <input
            ref={search}
            aria-label={tr('搜索本机历史')}
            maxLength={160}
            value={query}
            placeholder={tr('搜索标题、可见消息或会话 ID')}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={(e) => {
              composing.current = false
              filter(e.currentTarget.value)
            }}
            onChange={(e) => filter(e.target.value)}
            onKeyDown={shortcuts}
          />
          {query && (
            <IconAction
              label={tr('清除搜索')}
              name="close"
              onClick={() => {
                filter('')
                search.current?.focus()
              }}
            />
          )}
        </div>
        <IconAction
          label={tr('重新扫描本机历史')}
          name={loading ? 'running' : 'refresh'}
          disabled={loading}
          onClick={() => update({ refresh: true })}
        />
      </div>
      <div className="sab-import-filters">
        <Choice
          label={tr('筛选内核')}
          value={filters.agent ?? all}
          items={kernels.map((k) => (k.id === all ? { ...k, label: tr('全部内核') } : k))}
          onChange={(id) => update({ agent: historyEngines.find((a) => a === id) })}
        />
        <Choice
          label={tr('筛选来源账号')}
          value={filters.account ?? all}
          items={[{ id: all, label: tr('全部账号') }, ...accounts]}
          onChange={(id) => update({ account: id === all ? undefined : id })}
        />
        <Choice
          label={tr('筛选工作区')}
          value={filters.workspace ?? all}
          items={[{ id: all, label: tr('全部工作区') }, ...(list?.workspaces ?? [])]}
          onChange={(id) => update({ workspace: id === all ? undefined : id })}
        />
        <Choice
          label={tr('筛选更新时间')}
          value={days}
          items={dates.map((d) => ({ ...d, label: tr.message(d.label) }))}
          onChange={(id) => {
            setDays(id)
            update(period(id))
          }}
        />
      </div>
      <div className="sab-import-bar sab-import-meta">
        <span>
          {filters.deep
            ? tr('检索可读正文，预览与复制仍限近期文字')
            : tr('搜索标题、ID 与近期摘录（最多 40 条、12,000 字符）')}
        </span>
        <Action
          title={tr('查找较早的可见正文，不扩大复制范围')}
          aria-pressed={!!filters.deep}
          disabled={!filters.deep && !query.trim()}
          disabledReason={tr('请先输入搜索内容')}
          onClick={() => update({ deep: !filters.deep })}
        >
          {filters.deep ? tr('仅搜近期') : tr('查更早正文')}
        </Action>
      </div>
      <div className="sab-import-bar sab-import-meta">
        <span role="status">
          {loading
            ? busy === 'preview'
              ? tr('正在读取预览…')
              : tr('正在查找本机历史…')
            : list?.total
              ? tr('找到 {0} 条 · 选择会话预览', list.total)
              : tr('只显示已添加工作区的本机历史')}
        </span>
        {!!list && list.total > historyPage && (
          <>
            <IconAction
              label={tr('上一页')}
              name="back"
              disabled={loading || offset === 0}
              disabledReason={!offset ? tr('已经是第一页') : undefined}
              onClick={() => update({ offset: offset - historyPage })}
            />
            <span>
              {1 + offset / historyPage} / {Math.ceil(list.total / historyPage)}
            </span>
            <IconAction
              label={tr('下一页')}
              name="arrow"
              disabled={loading || offset + historyPage >= list.total}
              disabledReason={!loading ? tr('已经是最后一页') : undefined}
              onClick={() => update({ offset: offset + historyPage })}
            />
          </>
        )}
      </div>
      {error && <p role="alert">{tr.message(error)}</p>}
      {list?.warning && <p className="sab-import-meta">{tr.message(list.warning)}</p>}
      {!loading && list && !list.total && !!list.workspaces.length && (
        <p className="sab-import-empty">
          {query || filters.workspace || filters.agent || days !== all
            ? tr('没有匹配的会话，请调整搜索或筛选条件。')
            : tr('尚未发现 Claude Code、Codex、Pi 或 OpenCode 的可见历史。')}
        </p>
      )}
      <div ref={rows} aria-busy={loading} onKeyDown={shortcuts}>
        {list?.rows.map((row) => (
          <Action
            key={row.id + '-' + row.workspace}
            type="button"
            data-history={row.id + '-' + row.workspace}
            className="sab-row-content"
            title={tr('预览 {0} · {1}', names[row.agent], row.title)}
            aria-label={names[row.agent] + ' · ' + row.title + ' · ' + scope.get(row.workspace)}
            aria-disabled={loading}
            onClick={() => {
              if (!loading) inspect(row)
            }}
          >
            <AgentIcon agent={row.agent} />
            <span className="sab-home-copy">
              <strong>{row.title}</strong>
              <small>
                {names[row.agent]} · {accounts.find((a) => a.id === row.account)?.label} ·{' '}
                {scope.get(row.workspace)} · {row.excerpt}
              </small>
            </span>
            <span className="sab-import-stamp">
              {stamp(row.updated, tr.locale)}
              {row.sid && <small>{row.archived ? tr('已归档') : tr('已关联')}</small>}
            </span>
          </Action>
        ))}
      </div>
    </section>
  )
}
