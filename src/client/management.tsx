import type { ThreadsResult } from '../shared/threads.ts'
import { CustomAgents, type AgentForm } from './custom-agents.tsx'
import { useEffect, useRef, useState } from 'react'
import type { BridgeRemote, Manage } from '../shared/bridge-remote.ts'
import type { Account, KernelId, ManagerRow } from '../shared/manager.ts'
import { accountAlias, profileId, protocolLabel, providers } from '../shared/profiles.ts'
import { names } from '../shared/schema.ts'
import { Action } from './action.tsx'
import { Choice } from './choice.tsx'
import { AgentIcon } from './icons.tsx'
import { Glyph } from './glyph.tsx'
import { diagnostics, type Health } from './kernels.ts'

const authLabel = {
  'signed-in': '已登录',
  'signed-out': '待登录',
  configured: '已配置',
  unknown: '状态未知',
}
const installationLabel = { missing: '未安装', managed: 'Bridge 托管', external: '外部安装' }
const actionLabel = {
  install: '安装中',
  update: '更新中',
  uninstall: '卸载中',
  login: '等待授权',
  status: '检查中',
  diagnose: '诊断中',
}
type Run = (request: Manage) => Promise<boolean>

function Accounts({ row, run }: { row: ManagerRow; run: Run }) {
  const { kernel, accounts, active, route } = row
  const [adding, add] = useState(false)
  const [advanced, toggle] = useState(false)
  const [editing, edit] = useState<Account>()
  const [deleting, confirm] = useState<Account>()
  const [provider, choose] = useState<Exclude<Account['provider'], 'default'>>('isolated')
  const selected = accounts.find((a) => a.id === active)
  const kimi = provider.startsWith('kimi')
  if (kernel !== 'codex' && kernel !== 'claude') return null
  return (
    <>
      <div className="sab-options">
        <label>
          默认账号
          <Choice
            label="选择默认账号，该内核的所有会话将在下次发送时跟随"
            value={active}
            disabled={!!row.busy}
            items={accounts.map((a) => ({ id: a.id, label: a.label }))}
            onChange={(id) => void run({ action: 'select', kernel, id })}
          />
        </label>
        <Action
          type="button"
          title={adding ? '收起账号表单' : '添加独立账号或服务商'}
          aria-expanded={adding}
          disabled={!!row.busy}
          onClick={() => add(!adding)}
        >
          <Glyph name={adding ? 'close' : 'plus'} />
          {adding ? '收起' : '添加账号'}
        </Action>
      </div>
      <p>该内核的所有会话从下次发送开始跟随默认账号。正在运行的任务继续使用原账号。</p>
      <div className="sab-inline">
        <Action
          type="button"
          title="管理账号名称或诊断连接"
          aria-expanded={advanced}
          onClick={() => toggle(!advanced)}
        >
          高级诊断与账号管理
          <Glyph name="down" />
        </Action>
      </div>
      {advanced && (
        <>
          <div className="sab-options">
            <label>
              连接协议
              <Choice
                label={'为' + names[kernel] + '选择连接协议'}
                disabled={!!row.busy}
                value={route}
                items={[
                  { id: 'acp', label: 'ACP · 兼容' },
                  { id: 'native', label: '原生 · ' + protocolLabel(kernel, 'native') },
                ]}
                onChange={(id) =>
                  void run({ action: 'route', kernel, route: id === 'native' ? 'native' : 'acp' })
                }
              />
            </label>
          </div>
          <p>适用于新配置。已有会话保留原协议。</p>
          <p>
            {selected?.label} · 账号额度 {row.quota ? new Date(row.quota.at).toLocaleTimeString() : '未上报'}
          </p>
          {row.quota?.windows.map((w, i) => (
            <p key={i}>
              {w.minutes} 分钟 · 剩余 {w.remaining.toLocaleString()}%
              {w.reset && ' · 重置于 ' + new Date(w.reset).toLocaleString()}
            </p>
          ))}
          {accounts
            .filter((a) => a.id !== 'default')
            .map((account) => (
              <div key={account.id} className="sab-inline">
                {editing?.id === account.id ? (
                  <form
                    className="sab-options"
                    onSubmit={async (e) => {
                      e.preventDefault()
                      const label = String(new FormData(e.currentTarget).get('label') ?? '').trim()
                      if (await run({ action: 'rename', kernel, id: account.id, label })) edit(undefined)
                    }}
                  >
                    <label>
                      账号名称
                      <input name="label" maxLength={32} required defaultValue={account.label} />
                    </label>
                    <Action type="submit" title="保存账号名称，保留会话绑定" disabled={!!row.busy}>
                      保存名称
                    </Action>
                    <Action type="button" title="放弃改名" onClick={() => edit(undefined)}>
                      取消
                    </Action>
                  </form>
                ) : deleting?.id === account.id ? (
                  <>
                    <span>移除「{account.label}」及其所有关联配置，保留本机登录目录与会话历史。</span>
                    <Action
                      type="button"
                      className="danger"
                      title="删除此账号的所有配置"
                      disabled={!!row.busy || active === account.id}
                      onClick={async () => {
                        if (await run({ action: 'deleteAccount', kernel, id: account.id })) confirm(undefined)
                      }}
                    >
                      确认移除账号
                    </Action>
                    <Action type="button" title="保留账号" onClick={() => confirm(undefined)}>
                      取消
                    </Action>
                  </>
                ) : (
                  <>
                    <span>
                      {account.label}
                      {account.id === active ? ' · 默认' : ''}
                    </span>
                    <span className="sab-spacer" />
                    <Action
                      type="button"
                      title={'修改' + account.label + '的显示名称'}
                      onClick={() => {
                        edit(account)
                        confirm(undefined)
                      }}
                    >
                      改名
                    </Action>
                    {account.id !== active && (
                      <Action
                        type="button"
                        className="danger"
                        title={'查看移除' + account.label + '的影响'}
                        onClick={() => {
                          confirm(account)
                          edit(undefined)
                        }}
                      >
                        移除账号
                      </Action>
                    )}
                  </>
                )}
              </div>
            ))}
        </>
      )}
      {selected?.keyEnv && (
        <p>
          从宿主环境变量 <code>{selected.keyEnv}</code> 或独立目录中的 kimi.key 读取凭据。模型为{' '}
          {selected.model}。
        </p>
      )}
      {selected?.provider === 'cc-switch' && (
        <p>跟随 CC Switch 写入的本机 CLI 配置。切换服务商前先结束工作，随后重新检测连接。</p>
      )}
      {adding && (
        <form
          className="sab-account"
          onSubmit={async (e) => {
            e.preventDefault()
            const form = new FormData(e.currentTarget)
            const label = String(form.get('alias') || '').trim()
            const keyEnv = String(form.get('keyEnv') || '').trim() || undefined
            const model = String(form.get('model') || '').trim() || undefined
            if (await run({ action: 'add', kernel, provider, label, ...(kimi ? { keyEnv, model } : {}) }))
              add(false)
          }}
        >
          <div className="sab-options">
            <label>
              服务商
              <Choice
                label="选择账号来源"
                value={provider}
                items={[...providers]}
                onChange={(id) => choose(id as typeof provider)}
              />
            </label>
            <label>
              账号名称
              <input autoComplete="off" name="alias" maxLength={32} required placeholder="例如 工作账号" />
            </label>
            {kimi && (
              <>
                <label>
                  密钥变量名
                  <input
                    autoComplete="off"
                    name="keyEnv"
                    pattern="KIMI_([A-Z0-9_]+_)?API_KEY"
                    maxLength={64}
                    placeholder="KIMI_API_KEY"
                  />
                </label>
                <label>
                  模型 ID
                  <input autoComplete="off" name="model" maxLength={64} placeholder="k3.2-flash" />
                </label>
              </>
            )}
            <Action type="submit" title="创建配置并添加到可选模型" className="main" disabled={!!row.busy}>
              添加并启用
            </Action>
          </div>
          <p>
            {kimi
              ? '只填写环境变量名，请勿输入密钥。'
              : provider === 'cc-switch'
                ? '沿用本机服务商设置，不复制凭据。'
                : '使用独立配置目录，添加后请单独登录。'}
          </p>
        </form>
      )}
    </>
  )
}

function ProfileActions({ row, run }: { row: ManagerRow; run: Run }) {
  const { kernel, active, route, busy } = row
  const profile = row.profiles?.find((p) => p.account === active && p.route === route)
  const [removing, confirm] = useState<string>()
  if (!profile) return null
  return (
    <div className="sab-inline">
      <span>
        当前账号 · {row.accounts.find((a) => a.id === active)?.label}
        {profile.disabled ? ' · 已禁用' : ''}
      </span>
      <span className="sab-spacer" />
      {removing === profile.id ? (
        <>
          <span>将移除该配置的绑定身份。保留账号、程序和 DSH 会话历史。</span>
          <Action
            type="button"
            disabled={!!busy}
            className="danger"
            title="移除当前配置，不再自动发现"
            onClick={() => void run({ action: 'remove', kernel, profileId: profile.id })}
          >
            确认移除配置
          </Action>
          <Action type="button" title="保留当前配置" onClick={() => confirm(undefined)}>
            取消
          </Action>
        </>
      ) : (
        <>
          {!profile.disabled && (
            <Action
              type="button"
              title="从可选模型中隐藏，保留配置以便重新启用"
              disabled={!!busy}
              onClick={() => void run({ action: 'disable', kernel, profileId: profile.id })}
            >
              禁用配置
            </Action>
          )}
          <Action
            type="button"
            title="查看移除此协议配置的影响"
            className="danger"
            disabled={!!busy}
            onClick={() => confirm(profile.id)}
          >
            移除配置
          </Action>
        </>
      )}
    </div>
  )
}

function HistoryGrants({ remote, rows }: { remote: BridgeRemote; rows: ManagerRow[] }) {
  const [grants, setGrants] = useState<ThreadsResult['grants']>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function load(signal?: AbortSignal, key?: string) {
    setBusy(true)
    try {
      const response = await remote.threads(key ? { action: 'revoke', key } : { action: 'grants' }, signal)
      if (!response.ok || !response.value.ok || !response.value.grants) throw Error()
      if (!signal?.aborted) {
        setGrants(response.value.grants)
        setError('')
      }
    } catch {
      if (!signal?.aborted) setError('无法确认交接授权，请重新读取。')
    } finally {
      if (!signal?.aborted) setBusy(false)
    }
  }
  useEffect(() => {
    const ctrl = new AbortController()
    void load(ctrl.signal)
    return () => ctrl.abort()
  }, [remote])
  if (!grants?.length && !error) return null
  return (
    <>
      <h3>对话摘录授权</h3>
      <p>适用于所有会话。撤销后，再次传递摘录需要重新授权。已发送的内容会保留。</p>
      {error && (
        <div role="alert">
          {error}
          <Action title="重新读取交接授权" disabled={busy} onClick={() => void load()}>
            重试
          </Action>
        </div>
      )}
      {grants?.map(({ key, source, target }) => {
        const direction = accountAlias(rows, source) + ' → ' + accountAlias(rows, target)
        return (
          <div className="sab-inline" key={key}>
            <span>
              {names[source.kernel as KernelId]} · {direction}
            </span>
            <Action
              type="button"
              disabled={busy}
              aria-label={'撤销 · ' + direction}
              title={'停止自动传递对话摘录 · ' + direction}
              onClick={() => void load(undefined, key)}
            >
              撤销
            </Action>
          </div>
        )
      })}
    </>
  )
}

type ManagementProps = {
  form?: AgentForm
  remote: BridgeRemote
  agents?: Health[]
  refresh: (id?: string | true) => void
  revision: number
}

export function Management({ form, remote, agents, refresh, revision }: ManagementProps) {
  const [discovering, setDiscovering] = useState(false)
  const [rows, show] = useState<ManagerRow[]>([])
  const [open, expand] = useState<KernelId>()
  const [confirm, setConfirm] = useState<KernelId>()
  const [error, report] = useState('')
  const inFlight = useRef<'reading' | 'writing' | null>(null)
  const epoch = useRef(0)
  const last = useRef<ManagerRow[]>([])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  async function run(request: Manage) {
    const writing = request.action !== 'list'
    if (inFlight.current === 'writing' || (!writing && inFlight.current)) {
      if (writing) report('上一项操作正在提交，请稍后重试。')
      return false
    }
    if (request.action !== 'list') {
      const { kernel } = request
      const row = last.current.find((r) => r.kernel === kernel)
      if (!row) return false
      request = { ...request, expectedActive: row.active, expectedRevision: row.revision }
      expand(request.kernel)
    }
    const current = ++epoch.current
    inFlight.current = writing ? 'writing' : 'reading'
    try {
      const response = await remote.manage(request)
      if (current !== epoch.current) return false
      if (!response.ok) throw Error()
      const { rows: next, error: failure } = response.value
      report(failure ?? '')
      setDiscovering(!!response.value.discovering)
      if (discovering && !response.value.discovering) refreshRef.current()
      if (next.length) {
        const finished = next.filter(
          (r) =>
            !r.busy &&
            last.current.some(
              (prev) =>
                prev.kernel === r.kernel &&
                prev.busy &&
                ['install', 'update', 'uninstall', 'login', 'diagnose'].includes(prev.busy),
            ),
        )
        last.current = next
        show(next)
        if (finished.length)
          refreshRef.current(
            finished.length > 1
              ? true
              : finished[0]!.installation === 'missing'
                ? undefined
                : profileId(finished[0]!),
          )
      }
      if (
        'kernel' in request &&
        ['rename', 'deleteAccount', 'disable', 'remove', 'select'].includes(request.action)
      )
        refreshRef.current()
      if (!failure && 'kernel' in request && ['route', 'add', 'attach'].includes(request.action)) {
        const row = next.find((r) => r.kernel === request.kernel)
        refreshRef.current(row && row.installation !== 'missing' ? profileId(row) : undefined)
      }
      return !failure
    } catch {
      if (current === epoch.current) report('管理服务未连接，请检查宿主版本与所有者权限。')
      return false
    } finally {
      if (current === epoch.current) inFlight.current = null
    }
  }
  useEffect(() => {
    const check = () => void run({ action: 'list', accounts: 'refresh' })
    check()
    let timer: ReturnType<typeof setTimeout>
    const resume = () => {
      clearTimeout(timer)
      if (!document.hidden) timer = setTimeout(check, 250)
    }
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
      clearTimeout(timer)
      epoch.current++
      inFlight.current = null
    }
  }, [remote, revision])
  const polling = discovering || rows.some((row) => row.busy || row.checkingAccount)
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      if (!document.hidden) void run({ action: 'list', accounts: 'ensure' })
    }, 900)
    return () => clearInterval(timer)
  }, [polling, discovering, remote])
  return (
    <section className="sab-manager" aria-label="内核管理">
      {error && (
        <div role="alert" className="sab-inline">
          {error}
          <Action
            type="button"
            title="重新获取管理状态"
            onClick={() => void run({ action: 'list', accounts: 'refresh' })}
          >
            重试
          </Action>
        </div>
      )}
      {!rows.length && !error && <p role="status">正在读取本机安装…</p>}
      {rows.map((row) => {
        const { kernel, installation, busy, auth, route, version } = row
        const name = names[kernel]
        const id = profileId(row)
        const snapshot = agents?.find((a) => a.id === id)
        const account = row.accounts.find((a) => a.id === row.active)
        const visible = kernel === open
        const missing = installation === 'missing'
        const ready = snapshot?.state === 'ready'
        const checking = row.checkingAccount && auth === 'unknown'
        const canLogin = !missing && !account?.keyEnv && account?.provider !== 'cc-switch'
        const login =
          auth === 'signed-out' || (auth === 'unknown' && !checking && snapshot?.state === 'auth-required')
        const state = busy
          ? actionLabel[busy]
          : missing
            ? '未安装'
            : login
              ? account?.keyEnv
                ? '缺少密钥'
                : '待登录'
              : snapshot?.checking
                ? '连接中'
                : !id
                  ? row.profiles?.some((p) => p.account === row.active && p.route === route && p.disabled)
                    ? '已禁用'
                    : '未启用'
                  : ready
                    ? '可用'
                    : '未连接'
        const connect = () => refresh(id)
        const action = busy
          ? 'cancel'
          : missing
            ? 'install'
            : !id
              ? 'attach'
              : login
                ? canLogin
                  ? 'login'
                  : undefined
                : ready || checking || snapshot?.checking
                  ? undefined
                  : 'diagnose'
        const label =
          action &&
          {
            cancel: busy === 'uninstall' ? '卸载中' : '取消',
            install: '安装',
            attach: '启用',
            login: '登录',
            diagnose: '诊断',
          }[action]
        const hint =
          action &&
          {
            cancel: busy === 'uninstall' ? '正在卸载托管程序' : '取消当前操作',
            install: '仅安装到 Bridge 托管目录',
            attach: '添加到 DSH 内核选择器',
            login: '启动本机 CLI 授权',
            diagnose: '测试网络、检查登录并重试连接',
          }[action]
        return (
          <article key={kernel} data-kernel={kernel}>
            <div className="sab-manager-row">
              <Action
                className="sab-product"
                title={(visible ? '收起' : '展开') + name + ' 的账号、安装和连接设置'}
                aria-expanded={visible}
                onClick={() => {
                  expand(visible ? undefined : kernel)
                  setConfirm(undefined)
                }}
              >
                <AgentIcon agent={kernel} />
                {name}
                <Glyph name="down" />
              </Action>
              <span
                className="sab-health-state"
                data-ok={(ready && !busy && !missing && !login) || undefined}
              >
                {state}
              </span>
              <span className="sab-sub">
                {missing || login ? '—' : checking ? '检查中' : authLabel[auth]}
              </span>
              <span className="sab-sub">{version ?? '—'}</span>
              {action && (
                <Action
                  title={name + ' · ' + hint}
                  disabled={busy === 'uninstall'}
                  onClick={() =>
                    void run(action === 'attach' ? { action: 'attach', kernel } : { action, kernel })
                  }
                >
                  {label}
                </Action>
              )}
            </div>
            {visible && (
              <div className="sab-detail">
                <div className="sab-inline">
                  <span>{installationLabel[installation]}</span>
                  {!missing && (
                    <small>
                      {row.network === 'ok'
                        ? '网络可达'
                        : row.network === 'failed'
                          ? '网络异常'
                          : '网络未检测'}
                    </small>
                  )}
                  <span className="sab-spacer" />
                  {canLogin && action !== 'login' && (
                    <Action
                      type="button"
                      title={
                        kernel === 'pi' || kernel === 'opencode'
                          ? '在系统终端完成授权'
                          : '使用本机 CLI 打开授权流程'
                      }
                      disabled={!!busy}
                      onClick={() => void run({ action: 'login', kernel })}
                    >
                      <Glyph name="user" />
                      {auth === 'signed-in' ? '重新登录' : '登录'}
                    </Action>
                  )}
                  <Action
                    type="button"
                    title="检查网络、命令与授权，不提交模型消息"
                    disabled={!!busy}
                    onClick={() => void run({ action: 'diagnose', kernel })}
                  >
                    网络诊断
                  </Action>
                  {snapshot && !missing && (
                    <Action
                      type="button"
                      title="重新探测当前配置的模型和连接"
                      disabled={!!busy || snapshot.checking}
                      onClick={connect}
                    >
                      <Glyph name="refresh" />
                      重试连接
                    </Action>
                  )}
                </div>
                <div role="status">
                  {account?.keyEnv && auth === 'signed-out'
                    ? '请设置 ' + account.keyEnv + ' 或在账号目录中放置 kimi.key。'
                    : row.detail ||
                      (busy === 'login' ? '请在本机完成登录。' : busy ? actionLabel[busy] + '…' : '')}
                </div>
                <ProfileActions row={row} run={run} />
                {snapshot && diagnostics(snapshot).map((d, i) => <p key={i}>{d}</p>)}
                {(kernel === 'claude' || kernel === 'codex') && <Accounts row={row} run={run} />}
                {installation === 'external' && <p>由外部安装管理。更新或卸载请使用原安装工具。</p>}
                {installation === 'managed' && (
                  <div className="sab-inline">
                    {confirm === kernel ? (
                      <>
                        <span>卸载程序后将保留账号配置与历史。</span>
                        <Action
                          type="button"
                          title={'仅删除托管的 ' + name + ' 程序'}
                          className="danger"
                          disabled={!!busy}
                          onClick={() => {
                            setConfirm(undefined)
                            void run({ action: 'uninstall', kernel })
                          }}
                        >
                          确认卸载
                        </Action>
                        <Action type="button" title="取消卸载" onClick={() => setConfirm(undefined)}>
                          取消
                        </Action>
                      </>
                    ) : (
                      <>
                        <Action
                          type="button"
                          title={'下载并验证最新 ' + name + ' 后切换版本'}
                          disabled={!!busy}
                          onClick={() => void run({ action: 'update', kernel })}
                        >
                          更新
                        </Action>
                        <Action
                          type="button"
                          title="检查卸载范围并确认"
                          className="danger"
                          disabled={!!busy}
                          onClick={() => setConfirm(kernel)}
                        >
                          卸载
                        </Action>
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </article>
        )
      })}
      <HistoryGrants remote={remote} rows={rows} />
      {form && rows.length > 0 && <CustomAgents form={form} rows={rows} refresh={refresh} />}
    </section>
  )
}
