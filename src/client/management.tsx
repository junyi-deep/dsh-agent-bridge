import { accountName, useText, localized, type Localized } from './i18n.tsx'
import { manageKernel } from './settings-actions.ts'
import { DiagnosticSummary } from './diagnostic-summary.tsx'
import type { ThreadsResult } from '../shared/threads.ts'
import { CustomAgents, type AgentForm } from './custom-agents.tsx'
import { useEffect, useRef, useState } from 'react'
import type { BridgeRemote, Manage } from '../shared/bridge-remote.ts'
import type { Account, KernelId, ManagerRow, ManagerView } from '../shared/manager.ts'
import { profileId, protocolLabel, providers } from '../shared/profiles.ts'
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
  rollback: '回退中',
  uninstall: '卸载中',
  login: '等待授权',
  status: '检查中',
  diagnose: '诊断中',
}
type Run = (request: Manage) => Promise<boolean>

function Accounts({ row, run }: { row: ManagerRow; run: Run }) {
  const tr = useText()
  const { kernel, active, route } = row
  const accounts = row.accounts.map((a) => (a.id === 'default' ? { ...a, label: tr('本机默认') } : a))
  const [adding, add] = useState(false)
  const [advanced, toggle] = useState(false)
  const [source, setSource] = useState<string>()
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
          {tr('默认账号')}
          <Choice
            label={tr('选择默认账号，该内核的所有会话将在下次发送时跟随')}
            value={active}
            disabled={!!row.busy}
            items={accounts.map((a) => ({ id: a.id, label: a.label }))}
            onChange={(id) => void run({ action: 'select', kernel, id })}
          />
        </label>
        <Action
          type="button"
          title={adding ? tr('收起账号表单') : tr('添加独立账号或服务商')}
          aria-expanded={adding}
          disabled={!!row.busy}
          onClick={() => add(!adding)}
        >
          <Glyph name={adding ? 'close' : 'plus'} />
          {adding ? tr('收起') : tr('添加账号')}
        </Action>
      </div>
      <p>{tr('该内核的所有会话从下次发送开始跟随默认账号。正在运行的任务继续使用原账号。')}</p>
      {row.checked && row.checked.id !== active && (
        <p role="status">
          {accounts.find((account) => account.id === row.checked?.id)?.label} ·{' '}
          {row.busy ? tr.message(actionLabel[row.busy]) : tr.message(authLabel[row.checked.auth])}
        </p>
      )}
      <div className="sab-inline">
        <Action
          type="button"
          title={tr('管理账号名称或诊断连接')}
          aria-expanded={advanced}
          onClick={() => toggle(!advanced)}
        >
          {tr('高级诊断与账号管理')}
          <Glyph name="down" />
        </Action>
      </div>
      {advanced && (
        <>
          <div className="sab-options">
            <label>
              {tr('连接协议')}
              <Choice
                label={tr('为{0}选择连接协议', names[kernel])}
                disabled={!!row.busy}
                value={route}
                items={[
                  { id: 'acp', label: tr('ACP · 兼容') },
                  { id: 'native', label: tr('原生 · {0}', protocolLabel(kernel, 'native')) },
                ]}
                onChange={(id) =>
                  void run({ action: 'route', kernel, route: id === 'native' ? 'native' : 'acp' })
                }
              />
            </label>
          </div>
          <p>{tr('适用于新配置。已有会话保留原协议。')}</p>
          {row.elapsedMs !== undefined && (
            <p>
              {tr('连接检查用时 {0} ms', row.elapsedMs)} ·{' '}
              {row.catalog ? tr('已读取模型') : tr('模型目录未确认')} ·{' '}
              {row.permissions === 'readable' ? tr('权限可读') : tr('权限未知')}
            </p>
          )}
          <p>
            {row.identityKnown
              ? tr('已核对登录身份。')
              : tr('当前来源未提供可核对的身份，可能无法自动识别外部换号。')}{' '}
            {tr('换号后需要重新核对历史交接与高权限。')}
          </p>
          <Action
            title={tr('标记当前账号已换人，重新核对旧会话授权')}
            disabled={!!row.busy}
            onClick={() => void run({ action: 'changedIdentity', kernel, id: active })}
          >
            {tr('已在外部换号')}
          </Action>
          <p>
            {selected?.label} {tr('· 账号额度')}{' '}
            {row.quota ? new Date(row.quota.at).toLocaleTimeString(tr.locale) : tr('未上报')}
          </p>
          {row.quota?.windows.map((w, i) => (
            <p key={i}>
              {tr('{0} 分钟 · 剩余 {1}%', w.minutes, w.remaining.toLocaleString(tr.locale))}
              {w.reset && tr(' · 重置于 {0}', new Date(w.reset).toLocaleString(tr.locale))}
            </p>
          ))}
          {accounts
            .filter((a) => a.id !== 'default' || active !== 'default')
            .map((account) => (
              <div key={account.id} className="sab-inline">
                {source === account.id ? (
                  <form
                    className="sab-options"
                    onSubmit={async (e) => {
                      e.preventDefault()
                      const data = new FormData(e.currentTarget)
                      if (
                        await run({
                          action: 'editSource',
                          kernel,
                          id: account.id,
                          model: String(data.get('model')).trim(),
                          keyEnv: String(data.get('keyEnv')).trim(),
                        })
                      )
                        setSource(undefined)
                    }}
                  >
                    <label>
                      {tr('模型 ID')}
                      <input name="model" required maxLength={64} defaultValue={account.model} />
                    </label>
                    <label>
                      {tr('密钥变量名')}
                      <input
                        name="keyEnv"
                        required
                        autoComplete="off"
                        pattern="KIMI_([A-Z0-9_]+_)?API_KEY"
                        defaultValue={account.keyEnv}
                      />
                    </label>
                    <p>{tr('使用宿主环境变量验证新配置。保留原目录和历史，旧会话需重新核对接收方。')}</p>
                    <Action type="submit" title={tr('核实目标模型并保存新账号配置')} disabled={!!row.busy}>
                      {tr('验证并保存')}
                    </Action>
                    <Action
                      type="button"
                      title={tr('保留当前模型与密钥来源')}
                      onClick={() => setSource(undefined)}
                    >
                      {tr('取消')}
                    </Action>
                  </form>
                ) : editing?.id === account.id ? (
                  <form
                    className="sab-options"
                    onSubmit={async (e) => {
                      e.preventDefault()
                      const label = String(new FormData(e.currentTarget).get('label') ?? '').trim()
                      if (await run({ action: 'rename', kernel, id: account.id, label })) edit(undefined)
                    }}
                  >
                    <label>
                      {tr('账号名称')}
                      <input name="label" maxLength={32} required defaultValue={account.label} />
                    </label>
                    <Action type="submit" title={tr('保存账号名称，保留会话绑定')} disabled={!!row.busy}>
                      {tr('保存名称')}
                    </Action>
                    <Action type="button" title={tr('放弃改名')} onClick={() => edit(undefined)}>
                      {tr('取消')}
                    </Action>
                  </form>
                ) : deleting?.id === account.id ? (
                  <>
                    <span>
                      {tr('移除「{0}」及其所有关联配置，保留本机登录目录与会话历史。', account.label)}
                    </span>
                    <Action
                      type="button"
                      className="danger"
                      title={tr('删除此账号的所有配置')}
                      disabled={!!row.busy || active === account.id}
                      disabledReason={active === account.id ? tr('请先切换默认账号') : undefined}
                      onClick={async () => {
                        if (await run({ action: 'deleteAccount', kernel, id: account.id })) confirm(undefined)
                      }}
                    >
                      {tr('确认移除账号')}
                    </Action>
                    <Action type="button" title={tr('保留账号')} onClick={() => confirm(undefined)}>
                      {tr('取消')}
                    </Action>
                  </>
                ) : (
                  <>
                    <span>
                      {account.label}
                      {account.id === active ? tr(' · 默认') : ''}
                    </span>
                    <span className="sab-spacer" />
                    <Action
                      title={tr('检查{0}的登录和连接，不切换默认账号', account.label)}
                      disabled={!!row.busy}
                      onClick={() => void run({ action: 'status', kernel, accountId: account.id })}
                    >
                      {tr('检查连接')}
                    </Action>
                    {account.id !== active && account.provider === 'isolated' && (
                      <Action
                        title={tr('登录{0}的独立目录，不切换默认账号', account.label)}
                        disabled={!!row.busy}
                        onClick={() => void run({ action: 'login', kernel, accountId: account.id })}
                      >
                        {tr('登录')}
                      </Action>
                    )}
                    {account.keyEnv && (
                      <Action
                        title={tr('修改{0}的模型与密钥来源', account.label)}
                        disabled={!!row.busy}
                        onClick={() => setSource(account.id)}
                      >
                        {tr('编辑来源')}
                      </Action>
                    )}
                    {account.id !== 'default' && (
                      <Action
                        type="button"
                        title={tr('修改{0}的显示名称', account.label)}
                        onClick={() => {
                          edit(account)
                          confirm(undefined)
                        }}
                      >
                        {tr('改名')}
                      </Action>
                    )}
                    {account.id !== active && account.id !== 'default' && (
                      <Action
                        type="button"
                        className="danger"
                        title={tr('查看移除{0}的影响', account.label)}
                        onClick={() => {
                          confirm(account)
                          edit(undefined)
                        }}
                      >
                        {tr('移除账号')}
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
          {tr('从宿主环境变量')} <code>{selected.keyEnv}</code>{' '}
          {tr('或独立目录中的 kimi.key 读取凭据。模型为')} {selected.model}
          {tr.zh ? '。' : '.'}
        </p>
      )}
      {selected?.provider === 'cc-switch' && (
        <p>{tr('跟随 CC Switch 写入的本机 CLI 配置。切换服务商前先结束工作，随后重新检测连接。')}</p>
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
            const select = (e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'select'
            const purpose = select ? 'loginAndSelect' : provider === 'cc-switch' ? undefined : 'login'
            if (
              await run({
                action: 'add',
                kernel,
                provider,
                label,
                purpose,
                ...(kimi ? { keyEnv, model } : {}),
              })
            )
              add(false)
          }}
        >
          <div className="sab-options">
            <label>
              {tr('服务商')}
              <Choice
                label={tr('选择账号来源')}
                value={provider}
                items={providers.map((p) => ({ ...p, label: tr(p.label) }))}
                onChange={(id) => choose(id as typeof provider)}
              />
            </label>
            <label>
              {tr('账号名称')}
              <input
                autoComplete="off"
                name="alias"
                maxLength={32}
                required
                placeholder={tr('例如 工作账号')}
              />
            </label>
            {kimi && (
              <>
                <label>
                  {tr('密钥变量名')}
                  <input
                    autoComplete="off"
                    name="keyEnv"
                    pattern="KIMI_([A-Z0-9_]+_)?API_KEY"
                    maxLength={64}
                    placeholder="KIMI_API_KEY"
                  />
                </label>
                <label>
                  {tr('模型 ID')}
                  <input autoComplete="off" name="model" maxLength={64} placeholder="k3.2-flash" />
                </label>
              </>
            )}
            <Action type="submit" title={tr('添加备用账号，保留当前默认账号')} disabled={!!row.busy}>
              {provider === 'isolated' ? tr('仅添加并登录') : kimi ? tr('添加并检查') : tr('仅添加')}
            </Action>
            {provider !== 'cc-switch' && (
              <Action
                type="submit"
                value="select"
                className="main"
                title={tr('验证此账号后将它设为默认账号')}
                disabled={!!row.busy}
              >
                {kimi ? tr('验证后设为默认') : tr('登录后设为默认')}
              </Action>
            )}
          </div>
          <p>
            {kimi
              ? tr('只填写环境变量名，请勿输入密钥。')
              : provider === 'cc-switch'
                ? tr('沿用本机服务商设置，不复制凭据。')
                : tr('使用独立目录。请在运行 DSH 的设备上完成授权。')}
          </p>
        </form>
      )}
    </>
  )
}

function ProfileActions({ row, run }: { row: ManagerRow; run: Run }) {
  const tr = useText()
  const { kernel, active, route, busy } = row
  const profile = row.profiles?.find((p) => p.account === active && p.route === route)
  const [removing, confirm] = useState<string>()
  if (!profile) return null
  return (
    <div className="sab-inline">
      <span>
        {tr('当前账号 ·')}{' '}
        {active === 'default' ? tr('本机默认') : row.accounts.find((a) => a.id === active)?.label}
        {profile.disabled ? tr(' · 已禁用') : ''}
      </span>
      <span className="sab-spacer" />
      {!profile.disabled && <small>{tr('禁用后所有账号与连接暂停，保留默认选择和会话绑定。')}</small>}
      {removing === profile.id ? (
        <>
          <span>{tr('将移除该配置的绑定身份。保留账号、程序和 DSH 会话历史。')}</span>
          <Action
            type="button"
            disabled={!!busy}
            className="danger"
            title={tr('移除当前配置，不再自动发现')}
            onClick={() => void run({ action: 'remove', kernel, profileId: profile.id })}
          >
            {tr('确认移除配置')}
          </Action>
          <Action type="button" title={tr('保留当前配置')} onClick={() => confirm(undefined)}>
            {tr('取消')}
          </Action>
        </>
      ) : (
        <>
          {!profile.disabled && (
            <Action
              type="button"
              title={tr('停用该内核的全部账号与连接，保留默认选择和会话绑定')}
              disabled={!!busy}
              onClick={() => void run({ action: 'disable', kernel, profileId: profile.id })}
            >
              {tr('禁用内核')}
            </Action>
          )}
          <Action
            type="button"
            title={tr('查看移除此协议配置的影响')}
            className="danger"
            disabled={!!busy}
            onClick={() => confirm(profile.id)}
          >
            {tr('移除配置')}
          </Action>
        </>
      )}
    </div>
  )
}

function HistoryGrants({ remote, rows }: { remote: BridgeRemote; rows: ManagerRow[] }) {
  const tr = useText()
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
      <h3>{tr('对话摘录授权')}</h3>
      <p>{tr('适用于所有会话。撤销后，再次传递摘录需要重新授权。已发送的内容会保留。')}</p>
      {error && (
        <div role="alert">
          {tr.message(error)}
          <Action title={tr('重新读取交接授权')} disabled={busy} onClick={() => void load()}>
            {tr('重试')}
          </Action>
        </div>
      )}
      {grants?.map(({ key, source, target }) => {
        const direction = accountName(tr, rows, source) + ' → ' + accountName(tr, rows, target)
        return (
          <div className="sab-inline" key={key}>
            <span>
              {names[source.kernel as KernelId]} · {direction}
            </span>
            <Action
              type="button"
              disabled={busy}
              aria-label={tr('撤销 · {0}', direction)}
              title={tr('停止自动传递对话摘录 · {0}', direction)}
              onClick={() => void load(undefined, key)}
            >
              {tr('撤销')}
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
  const tr = useText()
  const [disabledCustom, setDisabledCustom] = useState<NonNullable<ManagerView['disabledCustom']>>([])
  const [discovering, setDiscovering] = useState(false)
  const [rows, show] = useState<ManagerRow[]>([])
  const [open, expand] = useState<KernelId>()
  const [confirm, setConfirm] = useState<KernelId>()
  const [error, report] = useState<string | Localized>('')
  const inFlight = useRef<'reading' | 'writing' | null>(null)
  const epoch = useRef(0)
  const pendingRefresh = useRef(false)
  const needsRead = useRef(new Set<string>())
  const last = useRef<ManagerRow[]>([])
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  async function run(request: Manage) {
    const writing = request.action !== 'list'
    const key = 'kernel' in request ? request.kernel : 'custom'
    if (writing && needsRead.current.has(key)) {
      report('上次更改结果未知，请先重新获取管理状态。')
      return false
    }
    if (inFlight.current === 'writing' || (!writing && inFlight.current)) {
      if (request.action === 'list' && request.accounts === 'refresh') pendingRefresh.current = true
      if (writing) report('上一项操作正在提交，请稍后重试。')
      return false
    }
    if ('kernel' in request) {
      const { kernel } = request
      const row = last.current.find((r) => r.kernel === kernel)
      if (!row) return false
      request = { ...request, expectedActive: row.active, expectedRevision: row.revision }
      expand(request.kernel)
    }
    const current = ++epoch.current
    inFlight.current = writing ? 'writing' : 'reading'
    try {
      const { view, unconfirmed } = await manageKernel(request, remote)
      if (current !== epoch.current) return false
      if (unconfirmed) needsRead.current.add(key)
      if (!view) throw Error()
      const { rows: next, error: failure } = view
      if (!failure && next.length && (unconfirmed || !writing)) {
        for (const row of next) needsRead.current.delete(row.kernel)
        if (view.disabledCustom) needsRead.current.delete('custom')
      }
      report(
        unconfirmed
          ? localized((tr) =>
              tr(
                '{0} · 未收到操作回执，请核对当前状态后再操作。',
                'kernel' in request ? names[request.kernel] : tr('自定义程序'),
              ),
            )
          : (failure ?? ''),
      )
      setDiscovering(!!view.discovering)
      setDisabledCustom(view.disabledCustom ?? [])
      if (discovering && !view.discovering) refreshRef.current()
      if (next.length) {
        const finished = next.filter(
          (r) =>
            !r.busy &&
            last.current.some(
              (prev) =>
                prev.kernel === r.kernel &&
                prev.busy &&
                ['install', 'update', 'rollback', 'uninstall', 'login', 'diagnose', 'status'].includes(
                  prev.busy,
                ),
            ),
        )
        const recovered = next.some(
          (row) =>
            row.profileId &&
            last.current.some(
              (prev) =>
                prev.kernel === row.kernel &&
                (prev.profileId !== row.profileId ||
                  (prev.auth === 'signed-out' && row.auth === 'signed-in')),
            ),
        )
        if (recovered && !finished.length) refreshRef.current()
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
        ['rename', 'deleteAccount', 'disable', 'remove', 'select', 'changedIdentity', 'editSource'].includes(
          request.action,
        )
      )
        refreshRef.current()
      if (
        !unconfirmed &&
        !failure &&
        'kernel' in request &&
        ['route', 'add', 'attach'].includes(request.action)
      ) {
        const row = next.find((r) => r.kernel === request.kernel)
        refreshRef.current(row && row.installation !== 'missing' ? profileId(row) : undefined)
      }
      return !failure && !unconfirmed
    } catch {
      if (current === epoch.current) {
        if (writing) needsRead.current.add(key)
        report(
          needsRead.current.size
            ? '上次更改结果未知，请先重新获取管理状态。'
            : '管理服务未连接，请检查宿主版本与所有者权限。',
        )
      }
      return false
    } finally {
      if (current === epoch.current) {
        inFlight.current = null
        if (pendingRefresh.current) {
          pendingRefresh.current = false
          void run({ action: 'list', accounts: 'refresh' })
        }
      }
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
    window.addEventListener('online', resume)
    window.addEventListener('focus', resume)
    document.addEventListener('visibilitychange', resume)
    return () => {
      window.removeEventListener('online', resume)
      window.removeEventListener('focus', resume)
      document.removeEventListener('visibilitychange', resume)
      clearTimeout(timer)
      epoch.current++
      inFlight.current = null
    }
  }, [remote])
  const lastRevision = useRef(revision)
  useEffect(() => {
    if (revision === lastRevision.current) return
    lastRevision.current = revision
    void run({ action: 'list', accounts: 'refresh' })
  }, [revision])
  const polling = discovering || rows.some((row) => row.busy || row.checkingAccount)
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      if (!document.hidden) void run({ action: 'list', accounts: 'ensure' })
    }, 900)
    return () => clearInterval(timer)
  }, [polling, discovering, remote])
  return (
    <section className="sab-manager" aria-label={tr('内核管理')}>
      {error && (
        <div role="alert" className="sab-inline">
          {tr.message(error)}
          <Action
            type="button"
            title={tr('重新获取管理状态')}
            onClick={() => void run({ action: 'list', accounts: 'refresh' })}
          >
            {tr('重试')}
          </Action>
        </div>
      )}
      {!rows.length && !error && <p role="status">{tr('正在读取本机安装…')}</p>}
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
        const canLogin =
          !missing &&
          !row.externalPending &&
          !row.disabled &&
          !row.repair &&
          !account?.keyEnv &&
          account?.provider !== 'cc-switch'
        const login = auth === 'signed-out' || snapshot?.state === 'auth-required'
        const disabled =
          row.disabled ||
          row.profiles?.some((p) => p.account === row.active && p.route === route && p.disabled)
        const connecting = row.discovering || checking || snapshot?.checking
        const connect = () => refresh(id)
        const [state, action] = (() => {
          if (busy) return [tr.message(actionLabel[busy]), 'cancel'] as const
          if (row.ownershipUnknown) return [tr('归属未确认')] as const
          if (missing) return [tr('未安装'), 'install'] as const
          if (row.repair) return [tr('需要修复'), 'update'] as const
          if (row.externalPending) return [tr('待确认来源'), 'adopt'] as const
          if (disabled) return [tr('已禁用'), 'attach'] as const
          if (login)
            return [account?.keyEnv ? tr('检查密钥') : tr('待登录'), canLogin ? 'login' : 'status'] as const
          if (connecting) return [tr('检查中')] as const
          if (!id) return [tr('未启用'), 'attach'] as const
          if (ready) return [tr('可用')] as const
          return [tr('暂未连接'), 'diagnose'] as const
        })()
        const label =
          action &&
          {
            cancel: busy === 'uninstall' ? tr('卸载中') : tr('取消'),
            install: tr('安装'),
            update: tr('修复'),
            adopt: tr('查看来源'),
            status: tr('重新检查'),
            attach: tr('启用'),
            login: tr('登录'),
            diagnose: tr('诊断'),
          }[action]
        const hint =
          action &&
          {
            cancel: busy === 'uninstall' ? tr('正在卸载托管程序') : tr('取消当前操作'),
            install: tr('仅安装到运行 DSH 的设备上的托管目录'),
            update: tr('验证可用版本并修复缺失的托管程序'),
            adopt: tr('查看改用外部安装的影响'),
            status: tr('检查此账号的密钥与连接'),
            attach: tr('添加到 DSH 内核选择器'),
            login: tr('启动本机 CLI 授权'),
            diagnose: tr('测试网络、检查登录并重试连接'),
          }[action]
        return (
          <article key={kernel} data-kernel={kernel}>
            <div className="sab-manager-row">
              <Action
                className="sab-product"
                title={tr('{0}{1} 的账号、安装和连接设置', visible ? tr('收起') : tr('展开'), name)}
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
              <span className="sab-health-state" data-ok={state === tr('可用') || undefined}>
                {state}
              </span>
              <span className="sab-sub">
                {missing || login ? '—' : checking ? tr('检查中') : tr.message(authLabel[auth])}
              </span>
              <span className="sab-sub">{version ?? '—'}</span>
              {action && (
                <Action
                  title={name + ' · ' + hint}
                  disabled={busy === 'uninstall'}
                  onClick={() =>
                    action === 'adopt'
                      ? expand(kernel)
                      : void run(action === 'attach' ? { action: 'attach', kernel } : { action, kernel })
                  }
                >
                  {label}
                </Action>
              )}
            </div>
            {visible && (
              <div className="sab-detail">
                <p>{tr('安装和登录在运行 DSH 的设备上完成。普通 API 模型请在 DSH 服务商设置中管理。')}</p>
                {row.externalPending && (
                  <div className="sab-inline">
                    <span>
                      {tr('发现同名外部程序。改用后保留账号设置和历史，旧会话需要重新核对接收方与权限。')}
                    </span>
                    <Action
                      title={tr('验证并改用外部程序')}
                      disabled={!!busy}
                      onClick={() => void run({ action: 'attach', kernel })}
                    >
                      {tr('确认改用外部安装')}
                    </Action>
                  </div>
                )}
                <div className="sab-inline">
                  <span>
                    {row.ownershipUnknown
                      ? tr('无法核实安装凭据')
                      : tr.message(installationLabel[installation])}
                  </span>
                  {!missing && (
                    <small>
                      {row.network === 'ok'
                        ? tr('网络可达')
                        : row.network === 'failed'
                          ? tr('网络异常')
                          : tr('网络未检测')}
                    </small>
                  )}
                  <span className="sab-spacer" />
                  {canLogin && action !== 'login' && (
                    <Action
                      type="button"
                      title={
                        kernel === 'pi' || kernel === 'opencode'
                          ? tr('在系统终端完成授权')
                          : tr('使用本机 CLI 打开授权流程')
                      }
                      disabled={!!busy}
                      onClick={() => void run({ action: 'login', kernel })}
                    >
                      <Glyph name="user" />
                      {auth === 'signed-in' ? tr('重新登录') : tr('登录')}
                    </Action>
                  )}
                  {!missing && !row.externalPending && !row.repair && (
                    <Action
                      type="button"
                      title={tr('检查网络、命令与授权，不提交模型消息')}
                      disabled={!!busy}
                      onClick={() => void run({ action: 'diagnose', kernel })}
                    >
                      {tr('网络诊断')}
                    </Action>
                  )}
                  {snapshot && !missing && (
                    <Action
                      type="button"
                      title={tr('重新探测当前配置的模型和连接')}
                      disabled={!!busy || snapshot.checking}
                      onClick={connect}
                    >
                      <Glyph name="refresh" />
                      {tr('重试连接')}
                    </Action>
                  )}
                </div>
                <div role="status">
                  {account?.keyEnv && auth === 'signed-out'
                    ? tr('请设置 {0} 或在账号目录中放置 kimi.key。', account.keyEnv)
                    : tr.message(row.detail) ||
                      (busy === 'login'
                        ? tr('请在本机完成登录。')
                        : busy
                          ? tr.message(actionLabel[busy]) + '…'
                          : '')}
                </div>
                <ProfileActions row={row} run={run} />
                {login && (
                  <p>
                    {account?.provider === 'isolated'
                      ? tr('请用本页登录按钮修复独立账号。')
                      : account?.provider === 'cc-switch'
                        ? tr('请在 CC Switch 核对服务商。')
                        : tr('修复后请重新检查连接。')}
                  </p>
                )}
                <DiagnosticSummary
                  lines={[
                    name,
                    state,
                    row.ownershipUnknown
                      ? tr('无法核实安装凭据')
                      : tr.message(installationLabel[installation]),
                    row.network === 'ok'
                      ? tr('网络可达')
                      : row.network === 'failed'
                        ? tr('网络异常')
                        : tr('网络未检测'),
                    ...(!login && snapshot ? diagnostics(snapshot, tr) : []),
                  ]}
                />
                {!row.externalPending &&
                  (!missing || row.accounts.length > 1) &&
                  (kernel === 'claude' || kernel === 'codex') && <Accounts row={row} run={run} />}
                {installation === 'external' && <p>{tr('由外部安装管理。更新或卸载请使用原安装工具。')}</p>}
                {installation === 'managed' && (
                  <div className="sab-inline">
                    {confirm === kernel ? (
                      <>
                        <span>
                          {tr(
                            '卸载将删除托管程序与回退版本。保留默认账号、会话和历史。确认其他来源前不会改用同名程序。',
                          )}
                        </span>
                        <Action
                          type="button"
                          title={tr('仅删除托管的 {0} 程序', name)}
                          className="danger"
                          disabled={!!busy}
                          onClick={() => {
                            setConfirm(undefined)
                            void run({ action: 'uninstall', kernel })
                          }}
                        >
                          {tr('确认卸载')}
                        </Action>
                        <Action type="button" title={tr('取消卸载')} onClick={() => setConfirm(undefined)}>
                          {tr('取消')}
                        </Action>
                      </>
                    ) : (
                      <>
                        <Action
                          type="button"
                          title={tr('下载并验证最新 {0} 后切换版本', name)}
                          disabled={!!busy}
                          onClick={() => void run({ action: 'update', kernel })}
                        >
                          {row.repair ? tr('修复托管程序') : tr('更新')}
                        </Action>
                        {row.rollback && (
                          <Action
                            title={tr('验证并切回 {0}', row.rollback)}
                            disabled={!!busy}
                            onClick={() => void run({ action: 'rollback', kernel })}
                          >
                            {tr('回退到')} {row.rollback}
                          </Action>
                        )}
                        <Action
                          type="button"
                          title={tr('检查卸载范围并确认')}
                          className="danger"
                          disabled={!!busy}
                          onClick={() => setConfirm(kernel)}
                        >
                          {tr('卸载')}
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
      {form && rows.length > 0 && (
        <CustomAgents
          form={form}
          rows={rows}
          disabledCustom={disabledCustom}
          toggle={async (id, enabled) => {
            if (await run({ action: 'toggleCustom', id, enabled })) refresh(enabled ? id : undefined)
          }}
          agents={agents}
          refresh={(id) => {
            refresh(id)
            void run({ action: 'list', accounts: 'refresh' })
          }}
        />
      )}
    </section>
  )
}
