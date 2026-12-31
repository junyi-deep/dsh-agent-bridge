import { useEffect, useRef, useState } from 'react'
import type { BridgeRemote, Manage } from '../shared/bridge-remote.ts'
import type { Account, KernelId, ManagerRow } from '../shared/manager.ts'
import { profileId } from '../shared/profiles.ts'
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
  unknown: '未检查账号',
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
const providers = [
  { id: 'isolated', label: '独立登录' },
  { id: 'kimi', label: 'Kimi Code · 国内' },
  { id: 'kimi-global', label: 'Kimi Code · 国际' },
  { id: 'cc-switch', label: 'CC Switch · 跟随本机' },
] as const
type Run = (request: Manage) => Promise<boolean>

function Accounts({ row, run }: { row: ManagerRow; run: Run }) {
  const { kernel, accounts, active, route } = row
  const [adding, add] = useState(false)
  const [provider, choose] = useState<Exclude<Account['provider'], 'default'>>('isolated')
  const selected = accounts.find((a) => a.id === active)
  const kimi = provider.startsWith('kimi')
  if (kernel !== 'codex' && kernel !== 'claude') return null
  return (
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
              { id: 'native', label: kernel === 'codex' ? '原生 · App Server' : '原生 · Stream JSON' },
            ]}
            onChange={(id) =>
              void run({ action: 'route', kernel, route: id === 'native' ? 'native' : 'acp' })
            }
          />
        </label>
        <label>
          管理账号
          <Choice
            label="选择登录、诊断和添加到模型列表的账号"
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
      {selected && (
        <p>
          选中后在模型列表使用「{names[kernel]}
          {route === 'native' ? ' · 原生' : active !== 'default' ? ' · ACP' : ''}
          {active === 'default' ? '' : ' · ' + selected.label}」。原会话继续使用原账号。
        </p>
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

type ManagementProps = {
  remote: BridgeRemote
  agents?: Health[]
  refresh: (id?: string | true) => void
  revision: number
}

export function Management({ remote, agents, refresh, revision }: ManagementProps) {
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
      if (!failure && 'kernel' in request && ['route', 'add', 'select', 'attach'].includes(request.action)) {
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
    void run({ action: 'list' })
    return () => {
      epoch.current++
      inFlight.current = null
    }
  }, [remote, revision])
  const polling = rows.some((row) => row.busy)
  useEffect(() => {
    if (!polling) return
    const timer = setInterval(() => {
      if (!document.hidden) void run({ action: 'list' })
    }, 900)
    return () => clearInterval(timer)
  }, [polling, remote])
  return (
    <section className="sab-manager" aria-label="内核管理">
      {error && (
        <div role="alert" className="sab-inline">
          {error}
          <Action type="button" title="重新获取管理状态" onClick={() => void run({ action: 'list' })}>
            重试
          </Action>
        </div>
      )}
      {!rows.length && !error && <p role="status">正在读取本机安装…</p>}
      {rows.map((row) => {
        const { kernel, installation, busy, auth, route, version } = row
        const name = names[kernel]
        const id = profileId(row)
        const existing = agents?.find((a) => a.id === id)
        const snapshot = existing?.local?.standard ? existing : undefined
        const account = row.accounts.find((a) => a.id === row.active)
        const visible = kernel === open
        const missing = installation === 'missing'
        const ready = snapshot?.state === 'ready'
        const state = busy
          ? actionLabel[busy]
          : existing && !snapshot
            ? '自定义'
            : missing
              ? '未安装'
              : auth === 'signed-out'
                ? '待登录'
                : snapshot?.checking
                  ? '连接中'
                  : !snapshot
                    ? '未启用'
                    : ready
                      ? '可用'
                      : snapshot.state === 'auth-required'
                        ? '待登录'
                        : '未连接'
        const login = auth === 'signed-out' || snapshot?.state === 'auth-required'
        const connect = () => refresh(id)
        const action = busy
          ? 'cancel'
          : missing
            ? 'install'
            : existing && !snapshot
              ? 'status'
              : !snapshot
                ? 'attach'
                : login
                  ? 'login'
                  : ready
                    ? 'status'
                    : 'diagnose'
        const label = {
          cancel: busy === 'uninstall' ? '卸载中' : '取消',
          install: '安装',
          attach: '启用',
          login: account?.keyEnv ? '检查密钥' : '登录',
          status: '检查账号',
          diagnose: '诊断',
        }[action]
        const hint = {
          cancel: busy === 'uninstall' ? '正在卸载托管程序' : '取消当前操作',
          install: '仅安装到 Bridge 托管目录',
          attach: '添加到 DSH 内核选择器',
          login: account?.keyEnv ? '检查 Kimi 密钥是否已设置' : '启动本机 CLI 授权',
          status: '读取 CLI 版本和登录状态',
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
                className="sat-health-state"
                data-ok={(ready && !busy && !missing && !login) || undefined}
              >
                {state}
              </span>
              <span className="sab-sub">{missing ? '—' : authLabel[auth]}</span>
              <span className="sab-sub">{version ?? (route === 'native' ? '原生' : 'ACP')}</span>
              <Action
                title={name + ' · ' + hint}
                disabled={busy === 'uninstall'}
                onClick={() =>
                  void run(action === 'attach' ? { action: 'attach', kernel } : { action, kernel })
                }
              >
                {label}
              </Action>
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
                  {!missing && (
                    <>
                      <Action
                        type="button"
                        title={'刷新 ' + name + ' 版本和账号状态'}
                        disabled={!!busy}
                        onClick={() => void run({ action: 'status', kernel })}
                      >
                        检查状态
                      </Action>
                      <Action
                        type="button"
                        title={
                          account?.keyEnv
                            ? '检查 Kimi 密钥是否已设置'
                            : kernel === 'pi' || kernel === 'opencode'
                              ? '在系统终端完成授权'
                              : '使用本机 CLI 打开授权流程'
                        }
                        disabled={!!busy}
                        onClick={() => void run({ action: 'login', kernel })}
                      >
                        <Glyph name="user" />
                        {account?.keyEnv ? '检查密钥' : '登录'}
                      </Action>
                    </>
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
                  {row.detail ||
                    (busy === 'login' ? '请在本机完成登录。' : busy ? actionLabel[busy] + '…' : '')}
                </div>
                {existing && !snapshot && <p>同名配置由原适配器管理，请在下方已注册配置中查看与重试。</p>}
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
    </section>
  )
}
