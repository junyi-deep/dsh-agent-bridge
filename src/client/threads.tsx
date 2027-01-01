import { ExcerptPreview } from './transfer-approval.tsx'
import { DelegationHistory } from './delegation-history.tsx'
import { isBridgeProvider, selectable } from './profile-directory.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { InputTriggerSource, ReferenceInsert } from '@deepseek-ai/dsh-client-input-trigger/client'
import type { ISessions } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { createPortal } from 'react-dom'
import { useState, useLayoutEffect, useEffect, useRef } from 'react'
import { engine } from './profile-directory.ts'
import type { BridgeRemote } from '../shared/bridge-remote.ts'
import type { ThreadRow, Line, ThreadsRequest, ThreadsResult } from '../shared/threads.ts'
import { AgentIcon } from './icons.tsx'
import { MenuCaption } from './choice.tsx'
import { Action, Disclosure } from './action.tsx'
import { IconAction } from './glyph.tsx'
import { agentModelLabel, kernelName, modelChoices } from './kernels.ts'

declare module '@deepseek-ai/dsh-client-ui-conversation/client' {
  interface UserTextDataMap {
    'bridge-delegation': { pending: true }
  }
}

type Chip = {
  label: string
  target: string
  sid: string
  model?: string
  recipient?: string
  copies?: number
}
const source = 'bridge-thread'
function chip(item: Chip): ReferenceInsert {
  return {
    source,
    ref: JSON.stringify(item),
    appearance: 'session',
    label: item.label,
    clipboardText: '@' + item.label,
  }
}
export function installThreads(ctx: Context, remote: BridgeRemote) {
  // While DSH is still admitting the request, render its one-use receipt
  // as a status. The accepted turn later carries ordinary readable text.
  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() =>
      scope.uiConversation.userText.register({
        id: 'bridge-delegation',
        order: 9,
        match(text, from) {
          const re = /\[\[bridge-delegate:[a-f0-9-]{36}\]\]/g
          re.lastIndex = from
          const hit = re.exec(text)
          if (hit)
            return { id: 'bridge-delegation', start: hit.index, end: re.lastIndex, data: { pending: true } }
        },
      }),
    )
    scope.slots.inject('conversation.user.text.node', () =>
      scope.slots.register(
        { name: 'conversation.user.text.node', key: 'bridge-delegation', priority: 100 },
        () => <span>模型委派</span>,
      ),
    )
  })
  ctx.inject(['inputTriggers', 'modelDirectories'], (scope) => {
    const sessions = scope.sessions as unknown as ISessions
    const triggers: InputTriggerSource = {
      name: source,
      trigger: '@',
      order: 50,
      showGroupTitle: false,
      async candidates({ sessionId }, { query, signal }) {
        if (signal.aborted || !sessions.binding(sessionId) || sessions.subagentAddress(sessionId)) return []
        const zh = /^zh/i.test(scope.get('locale', false)?.getLocale().active ?? 'en')
        const copies = Number(/^([234])[x×]/i.exec(query)?.[1] ?? 1)
        const term = query
          .replace(/^[234][x×]/i, '')
          .replace(/^(委派|模型|model):?/i, '')
          .toLowerCase()
        const choices = modelChoices(
          scope.modelDirectories.directoryFor(sessionId).store.getSnapshot().groups,
        )
        const seen = new Set<string>()
        const shown = choices
          .filter((c) => {
            if (!term && seen.has(c.provider)) return false
            seen.add(c.provider)
            return !term || [c.provider, c.model, c.label, c.caption].join(' ').toLowerCase().includes(term)
          })
          .slice(0, query ? 24 : 6)
        if (!shown.length) return []
        const r = await remote.threads(
          {
            action: 'recipients',
            sid: sessionId,
            targets: shown.map(({ provider, model }) => ({ provider, model })),
          },
          signal,
        )
        if (!r.ok || !r.value.ok || signal.aborted) return []
        return shown.flatMap((c, i) => {
          const target = r.value.recipients?.[i]
          if (!target) return []
          const collision = r.value.recipients?.some((t, j) => j !== i && t.label === target.label)
          const label =
            (zh
              ? target.label
              : target.label
                  .replace('跟随内核默认', 'Kernel default')
                  .replace('外部内核', 'External kernel')) +
            (collision ? ' · ' + target.key.slice(0, 6) : '') +
            (copies > 1 ? ' × ' + copies : '')
          const description = zh
            ? '只发本条纯文本，共享工作区，结果回传主模型。按序执行，每份额外消耗。' +
              (copies === 1 ? '重复合并，@2x 可指定两份。' : '已指定 ' + copies + ' 份。')
            : 'Only this text. Shared workspace. Results go to the parent. Runs in sequence. Each copy costs extra.' +
              (copies === 1 ? ' Duplicates merge. Use @2x for two copies.' : '')
          const hint =
            label +
            ' · ' +
            description +
            (zh
              ? '不含历史和单次授权，不隔离外部进程或内核内部并发。'
              : ' No history or one-time grants. Kernel tasks and external processes can run concurrently.')
          return [
            {
              name: label,
              section: zh ? '委派模型 · 发送后启动 DSH 子代理' : 'Delegate · Start a DSH subagent on send',
              icon: () => (
                <MenuCaption label={label} hint={hint}>
                  <AgentIcon agent={engine(c.provider)} />
                </MenuCaption>
              ),
              description,
              hint,
              value: JSON.stringify({
                sid: sessionId,
                target: c.provider,
                model: c.model,
                copies,
                recipient: target.key,
                label: (zh ? '委派 ' : 'Delegate ') + label,
              }),
            },
          ]
        })
      },
      onPick({ candidate, session }) {
        if (!candidate.value) return
        const selected: Chip = JSON.parse(candidate.value)
        if (session.sessionId !== selected.sid) return
        return { insert: chip(selected) }
      },
      codec: {
        clipboardText: (ref) => '@' + JSON.parse(ref).label,
        async serialize(ref, signal) {
          const { sid, target, model, recipient, copies } = JSON.parse(ref) as Chip
          if (model && (!recipient || !selectable(target))) throw Error('委派目标已变化，请重新选择模型。')
          const reply = await remote.threads(
            model
              ? { action: 'delegate', sid, provider: target, model, recipient, copies }
              : { action: 'reference', sid, target },
            signal,
          )
          if (!reply.ok || !reply.value.token)
            throw Error(reply.ok ? reply.value.note : '请重新选择会话或模型')
          return reply.value.token
        },
      },
      openReference({ sessionId }, { ref }) {
        const item = JSON.parse(ref) as Chip
        if (item.model || item.sid !== sessionId) return false
        scope.uiWorkspace.openSession(item.target as SessionId)
        return true
      },
    }
    scope.effect(() => scope.inputTriggers.registerSource(triggers))
  })
}
export type ThreadActions = {
  remote: BridgeRemote
  insert: (ref: ReferenceInsert) => boolean
  quote: (text: string) => boolean
  open: (id: string) => void
  openChild: (parent: string, child: string, continuable?: boolean) => void
  zh: boolean
  summarize: (token: string) => Promise<boolean>
  compact: (provider: string) => Promise<boolean>
}
export type Route = { provider: string; model: string }
export function ThreadPicker({
  controls,
  sid,
  blank,
  locked,
  actions,
  current,
  destination,
  requestSwitch,
  alternatives,
  providerName,
  reset,
}: {
  controls?: React.ReactNode
  sid: string
  blank: boolean
  locked: boolean
  actions: ThreadActions
  current: Route
  destination?: Route
  alternatives?: ThreadsResult['kernels']
  requestSwitch: (to: Route) => void
  providerName: (id: string) => string
  reset: () => void
}) {
  const [mode, setMode] = useState<'find' | 'timeline' | 'branch'>()
  const [combined, setCombined] = useState(false)
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<ThreadRow[]>([])
  const [incomplete, setIncomplete] = useState<ThreadsResult['incomplete']>()
  const [transfers, setTransfers] = useState<ThreadsResult['transfers']>()
  const [kernels, setKernels] = useState<NonNullable<ThreadsResult['kernels']>>([])
  const [plan, setPlan] = useState<ThreadsResult['switch']>()
  const [share, setShare] = useState(false)
  const [preview, setPreview] = useState<ThreadRow>()
  const [lines, setLines] = useState<Line[]>([])
  const [cut, setCut] = useState<number>()
  const [earlier, setEarlier] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const card = useRef<HTMLElement>(null)
  const version = useRef(0)
  const remote = actions.remote
  function close(focus = true) {
    version.current++
    setCombined(false)
    setMode(undefined)
    setPreview(undefined)
    setError('')
    setQuery('')
    setCut(undefined)
    setPlan(undefined)
    reset()
    if (focus) anchor.current?.querySelector('button')?.focus()
  }
  useEffect(() => {
    if (destination) {
      setMode('branch')
      setPreview(undefined)
      setCut(undefined)
    }
  }, [destination])
  useLayoutEffect(() => {
    if (!mode) return
    const position = () => {
      const rect = anchor.current?.getBoundingClientRect(),
        el = card.current
      if (!el || !rect) return
      el.style.left = Math.max(8, Math.min(rect.left - 8, window.innerWidth - el.offsetWidth - 8)) + 'px'
      const bottom = window.innerHeight - rect.top + 6
      el.style.bottom = (rect.top > 270 ? bottom : 10) + 'px'
      el.style.maxHeight = (rect.top > 270 ? Math.min(500, rect.top - 16) : window.innerHeight - 20) + 'px'
    }
    const away = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        !(e.target instanceof Element && e.target.closest('.sab-choice, .sab-permissions')) &&
        !card.current?.contains(e.target) &&
        !anchor.current?.contains(e.target) &&
        !saving
      )
        close(false)
    }
    position()
    const el = card.current
    ;(el?.querySelector<HTMLElement>('input') ?? el?.querySelector<HTMLElement>('button'))?.focus()
    window.addEventListener('resize', position)
    document.addEventListener('pointerdown', away, true)
    return () => {
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', away, true)
    }
  }, [mode, preview, saving])
  useEffect(() => {
    const seq = ++version.current
    setError('')
    setLoading(false)
    if (
      !mode ||
      (mode === 'branch' && (!destination || alternatives || destination.provider === current.provider))
    )
      return
    const ctrl = new AbortController()
    const request: ThreadsRequest =
      mode === 'branch' && destination
        ? { action: 'switch-preview', sid, from: current.provider, ...destination }
        : preview
          ? { action: 'preview', sid, target: preview.id, combined }
          : mode === 'find'
            ? { action: 'find', sid, query }
            : { action: 'timeline', sid }
    setLoading(true)
    setPlan(undefined)
    setTransfers(undefined)
    setKernels([])
    if (preview) setLines([])
    else setRows([])
    const timer = setTimeout(
      () => {
        void remote
          .threads(request, ctrl.signal)
          .then((r) => {
            if (seq !== version.current) return
            if (!r.ok || !r.value.ok) {
              setError(r.ok ? r.value.note || '暂不可用' : '未能加载会话')
              return
            }
            if (r.value.switch) {
              setPlan(r.value.switch)
              setShare(false)
            } else if (preview) {
              setLines(r.value.lines ?? [])
              setEarlier(!!r.value.earlier)
            } else {
              setRows(r.value.rows ?? [])
              setIncomplete(r.value.incomplete)
              setTransfers(r.value.transfers)
              setKernels(r.value.kernels ?? [])
            }
          })
          .catch(() => {
            if (version.current === seq) setError('连接已中断，请重试')
          })
          .finally(() => {
            if (version.current === seq) setLoading(false)
          })
      },
      mode === 'find' && query ? 150 : 0,
    )
    return () => {
      clearTimeout(timer)
      ctrl.abort()
      version.current++
    }
  }, [remote, mode, preview, query, sid, combined, destination, current.provider])
  async function more() {
    if (!preview || !lines.length || loading) return
    const seq = version.current
    setLoading(true)
    try {
      const r = await remote.threads({
        action: 'preview',
        sid,
        target: preview.id,
        combined,
        before: lines[0]?.seq,
      })
      if (seq !== version.current) return
      if (!r.ok || !r.value.ok) throw Error()
      setLines([...(r.value.lines ?? []), ...lines])
      setEarlier(!!r.value.earlier)
    } catch {
      if (seq === version.current) setError('无法加载更早的消息')
    } finally {
      if (seq === version.current) setLoading(false)
    }
  }
  const to = destination ?? current
  const modelLabel = (provider: string, model: string) => agentModelLabel(provider, model) ?? model
  async function switchKernel() {
    if (saving || locked || !plan || !destination) return
    setSaving(true)
    setError('')
    try {
      const r = await remote.threads({
        action: 'switch',
        sid,
        from: current.provider,
        ...destination,
        share,
        revision: plan.revision,
      })
      if (!r.ok || !r.value.ok) {
        setError(r.ok ? r.value.note || '切换未完成' : '切换结果未知，请核对当前内核。')
        return
      }
      close()
    } catch {
      setError('连接中断，请核对当前内核。没有自动发送消息。')
    } finally {
      setSaving(false)
    }
  }
  async function branch(empty = false) {
    if (saving || locked) return
    setSaving(true)
    setError('')
    const seq = version.current
    try {
      const r = await remote.threads({
        action: 'branch',
        sid,
        ...to,
        through: cut,
        ...(empty && { empty: true }),
      })
      if (seq !== version.current || !anchor.current) return
      if (!r.ok || !r.value.sid) {
        setError(r.ok ? r.value.note || '创建失败' : '无法创建，请检查连接')
        return
      }
      close(false)
      actions.open(r.value.sid)
    } catch {
      setError('交接未完成，请在时间线检查是否已创建')
    } finally {
      setSaving(false)
    }
  }
  function insert(row: ThreadRow) {
    if (actions.insert(chip({ sid, target: row.id, label: row.title }))) close(false)
    else setError('草稿暂不可编辑，请稍后重试')
  }
  const title =
    mode === 'branch'
      ? destination
        ? '切换内核'
        : '从此处派生会话'
      : mode === 'timeline'
        ? '会话时间线'
        : '引用会话'
  return (
    <span ref={anchor} className="sab-link-trigger">
      <IconAction
        name="link"
        label="引用会话与查看时间线"
        aria-expanded={!!mode}
        onClick={() => (mode ? close() : setMode('find'))}
      />
      {mode &&
        createPortal(
          <section
            className="sab sab-threads"
            role="dialog"
            aria-label={title}
            ref={card}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && !saving) {
                e.stopPropagation()
                if (preview) setPreview(undefined)
                else close()
              }
            }}
          >
            <header>
              {preview && (
                <IconAction label="返回会话列表" name="back" onClick={() => setPreview(undefined)} />
              )}
              <strong>
                {preview && combined ? '连续阅读 · ' + preview.title : (preview?.title ?? title)}
              </strong>
              {!preview && mode !== 'branch' && (
                <IconAction
                  name={mode === 'find' ? 'history' : 'link'}
                  label={mode === 'find' ? '查看会话时间线' : '引用其他会话'}
                  onClick={() => {
                    setRows([])
                    setMode(mode === 'find' ? 'timeline' : 'find')
                  }}
                />
              )}
              <IconAction label="关闭会话面板" name="close" disabled={saving} onClick={() => close()} />
            </header>
            {mode === 'branch' ? (
              <>
                <p>
                  <AgentIcon agent={engine(to.provider)} /> {providerName(to.provider)} ·{' '}
                  {modelLabel(to.provider, plan?.model ?? to.model)}
                </p>
                {destination && destination.provider === current.provider && (
                  <p>
                    当前线程不支持切换到所选模型。另开分支会在首次发送时附上对话摘录。也可以新建空白会话。
                  </p>
                )}
                {destination && alternatives && (
                  <div className="sab-switch-kernels">
                    <p>有多条可恢复的线程。请选择要继续的对话。</p>
                    {alternatives.map((row) => (
                      <Action
                        key={row.provider}
                        title="选择原线程，继续核对模型和历史范围"
                        disabled={locked || saving}
                        onClick={() => requestSwitch({ provider: row.provider, model: destination.model })}
                      >
                        {modelLabel(row.provider, row.model)}
                        {row.time && ' · ' + new Date(row.time).toLocaleString()}
                        {row.excerpt && ' · ' + row.excerpt}
                      </Action>
                    ))}
                  </div>
                )}
                {destination && loading && <p role="status">正在核对原线程…</p>}
                {destination && !alternatives && plan && (
                  <>
                    <p>
                      {plan.resume ? '返回此内核的原线程。' : '建立独立线程，保留当前会话、草稿和分支。'}
                      {isBridgeProvider(to.provider)
                        ? '发送下一条消息时连接，原生工具权限由目标内核管理。'
                        : '发送时 DSH 会将当前会话上下文交给所选服务商，可能包含工具结果。'}
                    </p>
                    {plan.resume && plan.model !== to.model && (
                      <p>原线程无法直接切换到所选模型。返回时保留原模型，或另开分支使用所选模型。</p>
                    )}
                    {plan.messages > 0 && <ExcerptPreview excerpt={plan.excerpt} />}
                    {plan.messages > 0 && (
                      <Action
                        type="button"
                        aria-pressed={share}
                        className="sab-switch-history"
                        title="勾选后，在下一条普通消息中附上可见文字摘录，不含工具输入输出或审批记录"
                        disabled={saving}
                        onClick={() => setShare(!share)}
                      >
                        {share ? '✓ 已选' : '可选'} · 同步{plan.resume ? '离开期间' : '此前'}的对话摘录（
                        {plan.messages} 条可见消息）
                      </Action>
                    )}
                  </>
                )}
                {!destination && (
                  <p>
                    {cut ? '仅接续选中消息及之前的内容。' : '在当前工作区新建关联会话。'}
                    首次发送会附上可见对话摘录，原会话、草稿和权限保持独立。
                  </p>
                )}
                <footer>
                  <Action title="保留当前内核并关闭" disabled={saving} onClick={() => close()}>
                    取消
                  </Action>
                  {destination && (
                    <Action
                      title="新会话不带入历史，原会话和草稿保持不变"
                      disabled={locked || saving}
                      onClick={() => void branch(true)}
                    >
                      新建空白会话
                    </Action>
                  )}
                  <Action
                    title={'新建关联会话，首次发送附上摘录 · ' + modelLabel(to.provider, to.model)}
                    className={destination ? undefined : 'main'}
                    disabled={locked || saving}
                    onClick={() => void branch()}
                  >
                    {destination ? '另开分支' : saving ? '正在接续…' : '确认接续'}
                  </Action>
                  {destination && !alternatives && plan && (
                    <Action
                      className="main"
                      title={plan.resume ? '在当前会话恢复原来的内核线程' : '在当前会话使用所选内核'}
                      disabled={locked || saving || loading}
                      onClick={() => void switchKernel()}
                    >
                      {plan.resume
                        ? plan.model !== to.model
                          ? '保留原模型并返回'
                          : '返回原线程'
                        : '在此切换'}
                    </Action>
                  )}
                </footer>
              </>
            ) : (
              <>
                {!preview && mode === 'find' && (
                  <input
                    value={query}
                    maxLength={240}
                    aria-label="搜索可引用的会话"
                    placeholder="会话、工作区、内核或 ID"
                    onChange={(e) => setQuery(e.target.value)}
                  />
                )}
                <div key={preview?.id ?? mode} className="sab-thread-body" aria-busy={loading}>
                  {!preview && controls}
                  {!preview && mode === 'timeline' && (
                    <DelegationHistory
                      sid={sid}
                      actions={actions}
                      locked={locked}
                      close={() => close(false)}
                    />
                  )}
                  {!preview &&
                    mode === 'timeline' &&
                    transfers?.map((t) => (
                      <p key={t.seq} className="sab-thread-segment">
                        <time>{new Date(t.time).toLocaleString()}</time> {t.summary}
                      </p>
                    ))}
                  {!preview &&
                    mode === 'timeline' &&
                    incomplete?.map((row) => (
                      <details key={row.seq}>
                        <Disclosure title="查看中断前已收到的文字">
                          第 {row.turn} 轮 · 未完成 · {new Date(row.time).toLocaleString()}
                        </Disclosure>
                        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.text}</p>
                        <small>工具执行记录请查看轨迹。停止不会撤销已写入的文件。</small>
                      </details>
                    ))}
                  {!preview && mode === 'timeline' && kernels.length > 0 && (
                    <div className="sab-switch-kernels">
                      {kernels
                        .filter((k) => selectable(k.provider))
                        .map((k) => (
                          <Action
                            key={k.provider}
                            disabled={locked || saving}
                            title={
                              '返回此会话的 ' +
                              providerName(k.provider) +
                              ' · ' +
                              modelLabel(k.provider, k.model)
                            }
                            onClick={() => requestSwitch({ provider: k.provider, model: k.model })}
                          >
                            <AgentIcon agent={engine(k.provider)} /> 返回 {providerName(k.provider)} ·{' '}
                            {modelLabel(k.provider, k.model)}
                            {k.time && ' · ' + new Date(k.time).toLocaleString()}
                            {k.excerpt && ' · ' + k.excerpt}
                          </Action>
                        ))}
                    </div>
                  )}
                  {!preview &&
                    rows.map((row) => {
                      const from = rows.find((r) => r.id === row.link?.from)
                      return (
                        <div key={row.id} className="sab-thread-row">
                          <Action
                            title={'预览 · ' + row.title}
                            onClick={() => {
                              setCombined(false)
                              setPreview(row)
                            }}
                          >
                            <AgentIcon agent={engine(row.provider)} />
                            <span>
                              <b>
                                {row.title}
                                {sid === row.id ? ' · 当前' : ''}
                              </b>
                              <small>
                                {from ? '接续自 ' + from.title + ' · #' + row.link?.through : row.workspace} ·{' '}
                                {kernelName(row.provider)} · {row.model} · {row.id.slice(-6)}
                              </small>
                            </span>
                          </Action>
                          {row.id !== sid && (
                            <>
                              <IconAction
                                name="link"
                                label={'引用到当前草稿 · ' + row.title}
                                disabled={row.blank}
                                onClick={() => insert(row)}
                              />
                              <IconAction
                                name="arrow"
                                label={'打开原会话 · ' + row.title}
                                onClick={() => {
                                  close(false)
                                  actions.open(row.id)
                                }}
                              />
                            </>
                          )}
                        </div>
                      )
                    })}
                  {preview && earlier && lines.length > 0 && (
                    <Action
                      title="加载这条会话中更早的文字消息"
                      disabled={loading}
                      onClick={() => void more()}
                    >
                      加载更早消息
                    </Action>
                  )}
                  {preview &&
                    lines.map((l, i) => (
                      <article key={l.seq}>
                        {combined && (i === 0 || lines[i - 1]?.origin !== l.origin) && (
                          <small className="sab-thread-segment">
                            {rows.find((r) => r.id === l.origin)?.title ?? '历史段'}
                          </small>
                        )}
                        <div>
                          <b>
                            {l.role === 'user'
                              ? '用户'
                              : kernelName(
                                  l.provider ??
                                    rows.find((r) => r.id === l.origin)?.provider ??
                                    preview.provider,
                                )}
                          </b>
                          <time>{new Date(l.time).toLocaleString()}</time>
                          <IconAction
                            name="chat"
                            label="仅引用这段文字"
                            onClick={() => {
                              // A quote never authorizes another snapshot or delegated action.
                              const plain = l.text
                                .replace(/dsh-session:/gi, 'dsh-session：')
                                .replace(/bridge-delegate:/gi, 'bridge-delegate：')
                              if (actions.quote(plain)) close(false)
                              else setError('草稿不可编辑，请稍后重试')
                            }}
                          />
                          {sid === (l.origin ?? preview.id) && (
                            <IconAction
                              label={'从第 ' + l.seq + ' 条消息派生会话'}
                              name="关系"
                              disabled={locked}
                              onClick={() => {
                                setCut(l.localSeq ?? l.seq)
                                setPreview(undefined)
                                setMode('branch')
                              }}
                            />
                          )}
                        </div>
                        {l.text}
                      </article>
                    ))}
                  {!loading && !error && !(preview ? lines : rows).length && (
                    <p>{preview ? '暂无可预览的文字' : '没有匹配的会话'}</p>
                  )}
                  {loading && <p role="status">正在加载…</p>}
                </div>
                {preview ? (
                  preview.id !== sid && (
                    <footer>
                      <Action
                        title="在工作区打开预览中的原会话"
                        onClick={() => {
                          close(false)
                          actions.open(preview.id)
                        }}
                      >
                        打开原会话
                      </Action>
                      <Action
                        title="将这条会话的只读引用插入当前草稿"
                        className="main"
                        onClick={() => insert(preview)}
                      >
                        引用到草稿
                      </Action>
                    </footer>
                  )
                ) : mode === 'find' ? (
                  <small>发送时以只读快照引用，最多 3 条。输入 @ 可直接搜索会话或委派模型。</small>
                ) : (
                  <footer>
                    <Action
                      title="按先后顺序阅读当前会话与接续来源"
                      disabled={!rows.some((r) => r.id === sid && (!r.blank || r.link))}
                      onClick={() => {
                        setCombined(true)
                        setPreview(rows.find((r) => r.id === sid))
                      }}
                    >
                      连续阅读
                    </Action>
                    <Action
                      title="从当前会话最新可见消息创建独立分支"
                      disabled={locked || blank}
                      onClick={() => setMode('branch')}
                    >
                      派生新会话
                    </Action>
                  </footer>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </section>,
          document.body,
        )}
    </span>
  )
}
