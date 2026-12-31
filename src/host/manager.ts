import { lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import {
  kernelId,
  managerRequest,
  managerView,
  type KernelId,
  type ManagerRequest,
  type ManagerRow,
  type ManagerView,
} from '../shared/manager.ts'
import { accountRuntime, applyKernelEnvironment, edit, kimiBase } from './manager-accounts.ts'
import { changeInstallation, inspectInstallation, managedCli } from './manager-install.ts'
import { childEnvironment, cliVersion, external, interactive, run } from './manager-process.ts'
import { directory, ManagerError, managerRoot, message, stateFor, type State } from './manager-store.ts'

export { applyKernelEnvironment }
export function kernelRuntime(kernel: KernelId, root = managerRoot(), accountId?: string) {
  kernelId.parse(kernel)
  const state = stateFor(root, kernel)
  return { ...accountRuntime(kernel, root, state, accountId), executable: managedCli(root, kernel, state) }
}

type Action = NonNullable<ManagerRow['busy']>
type Job = { action: Action; stop: AbortController }
type Report = Partial<Pick<ManagerRow, 'auth' | 'network' | 'version' | 'detail'>> & { revision?: string }
const endpoints: Record<KernelId, string> = {
  claude: 'https://api.anthropic.com/',
  codex: 'https://auth.openai.com/',
  opencode: 'https://opencode.ai/',
  pi: 'https://pi.dev/',
  agy: 'https://antigravity.google/',
}
async function reach(url: string, signal: AbortSignal): Promise<Pick<ManagerRow, 'network' | 'detail'>> {
  // A fixed origin, no authentication, redirects or CLI output.
  const origin = new URL(url).hostname
  try {
    const result = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      redirect: 'manual',
    })
    if (result.status >= 500 || result.status === 407 || result.status === 429)
      return {
        network: 'failed',
        detail: origin + ' 返回 HTTP ' + result.status + '，请检查代理或稍后重试。',
      }
    return { network: 'ok', detail: origin + ' 可达，HTTP ' + result.status + '。仅检查网络，未发送凭据。' }
  } catch (e) {
    const code = (e as { cause?: { code?: string } }).cause?.code ?? ''
    const tip = /ENOTFOUND|EAI_AGAIN/.test(code)
      ? 'DNS 解析失败，请检查域名解析设置。'
      : /CERT|TLS|SSL/.test(code)
        ? 'TLS 连接失败，请检查证书和系统时间。'
        : /ECONNREFUSED/.test(code)
          ? '连接被拒绝，请检查代理和防火墙。'
          : '连接失败或超时，请检查网络和代理后重试。'
    return { network: 'failed', detail: origin + ' ' + tip }
  }
}

const credentials = {
  claude: { login: ['auth', 'login'], status: ['auth', 'status', '--json'] },
  codex: { login: ['login'], status: ['login', 'status'] },
  agy: { login: ['login'], status: ['login', '--status'] },
}
async function auth(
  kernel: KernelId,
  bin: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<ManagerRow['auth']> {
  if (kernel === 'pi') {
    const root = env.PI_CODING_AGENT_DIR ?? join(env.HOME || env.USERPROFILE || homedir(), '.pi', 'agent')
    if (!isAbsolute(root)) return 'unknown'
    const file = lstatSync(join(root, 'auth.json'), { throwIfNoEntry: false })
    return (file?.isFile() && file.size > 3) || env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY
      ? 'configured'
      : 'unknown'
  }
  const args = kernel === 'opencode' ? ['auth', 'list'] : credentials[kernel].status
  const { code, text, stdout } = await run(bin, args, cwd, env, signal)
  if (kernel === 'opencode') {
    const n = /(\d+)\s+credentials?/i.exec(text)?.[1]
    return n === undefined || code !== 0 ? 'unknown' : Number(n) > 0 ? 'configured' : 'signed-out'
  }
  if (kernel === 'claude') {
    try {
      const result = JSON.parse(stdout) as { loggedIn?: boolean }
      if (typeof result.loggedIn === 'boolean') return result.loggedIn ? 'signed-in' : 'signed-out'
    } catch {}
    return 'unknown'
  }
  if (kernel === 'codex' && code === 0 && /api key/i.test(text)) return 'configured'
  return code === 0 ? 'signed-in' : code === 1 ? 'signed-out' : 'unknown'
}

export class KernelManager {
  private readonly jobs = new Map<KernelId, Job>()
  private readonly reports = new Map<KernelId, Report>()
  private disposed = false
  beforePublish?: (kernel: KernelId) => void
  onChanged?: () => void
  onInstalled?: (kernel: KernelId) => Promise<void>

  constructor(
    private readonly root = managerRoot(),
    private readonly host: NodeJS.ProcessEnv = process.env,
  ) {}

  dispose() {
    this.disposed = true
    for (const job of this.jobs.values()) job.stop.abort()
  }

  private async row(kernel: KernelId): Promise<ManagerRow> {
    const row: ManagerRow = {
      kernel,
      installation: 'missing',
      route: kernel === 'agy' ? 'native' : 'acp',
      auth: 'unknown',
      network: 'unknown',
      accounts: [],
      active: 'default',
      revision: 'initial',
      busy: this.jobs.get(kernel)?.action,
    }
    try {
      const state = stateFor(this.root, kernel)
      row.accounts = state.accounts
      row.active = state.active
      row.route = state.route
      row.revision = state.revision ?? 'initial'
      const managed = inspectInstallation(this.root, kernel, state)
      row.installation = managed ? 'managed' : (await external(kernel, this.host)) ? 'external' : 'missing'
      row.version = state.installed?.version
      const report = this.reports.get(kernel)
      if (report && report.revision === state.revision) {
        row.auth = report.auth ?? row.auth
        row.version = report.version ?? row.version
        row.detail = report.detail
        row.network = report.network ?? row.network
      }
      if (managed === 'repair') {
        row.version = undefined
        row.auth = 'unknown'
        row.detail = '托管程序缺失或不可执行，请点击更新修复。' + (row.detail ?? '')
      }
    } catch (e) {
      row.detail = message(e)
    }
    return row
  }

  private async execute(kernel: KernelId, job: Job, report: Report, state: State) {
    const {
      action,
      stop: { signal },
    } = job
    if (action === 'install' || action === 'update' || action === 'uninstall') {
      const note = await changeInstallation(
        this.root,
        kernel,
        action,
        this.host,
        signal,
        this.beforePublish,
        state,
      )
      report.revision = stateFor(this.root, kernel).revision
      report.detail =
        note ??
        (action === 'uninstall' ? '已卸载托管程序，保留账户与历史。' : '安装验证通过，下次启动内核时生效。')
      if (!this.disposed) {
        try {
          this.onChanged?.()
        } catch {
          report.detail = '托管变更已保存，请重启 DSH 刷新内核路径。'
        }
      }
      if (action === 'install' && !this.disposed) {
        try {
          await this.onInstalled?.(kernel)
        } catch {
          report.detail = 'CLI 已安装，但自动注册失败，请在 ACP 设置中添加内核。'
        }
      }
      return
    }
    const account = state.accounts.find((a) => a.id === state.active)!
    const base = kimiBase(account)
    if (action === 'diagnose') Object.assign(report, await reach(base ?? endpoints[kernel], signal))
    signal.throwIfAborted()
    const bin = managedCli(this.root, kernel, state) ?? (await external(kernel, this.host))
    if (!bin) {
      if (action === 'diagnose') {
        report.detail += ' 未找到 CLI，可先安装。'
        return
      }
      throw new ManagerError('未找到 CLI，请先安装。')
    }
    directory(this.root, true)
    const env = childEnvironment(this.host)
    const runtime = accountRuntime(kernel, this.root, state)
    if (base) {
      try {
        applyKernelEnvironment(kernel, runtime, env)
        report.auth = 'configured'
      } catch {
        report.auth = 'signed-out'
      }
      report.detail =
        (report.detail ?? '') +
        (report.auth === 'configured'
          ? '已配置 Kimi 密钥，未验证额度。'
          : '请设置 ' + account.keyEnv + ' 或在账户目录中放置 kimi.key。')
      return
    }
    applyKernelEnvironment(kernel, runtime, env)
    if (action === 'login') {
      if (account.provider === 'cc-switch') {
        report.detail = '请在 CC Switch 完成服务商切换，然后刷新状态。'
        return
      }
      if (kernel === 'pi' || kernel === 'opencode') {
        await interactive(bin, kernel, this.root, env, signal)
        report.detail =
          kernel === 'pi' ? '请在终端输入 /login，授权后刷新状态。' : '请在终端选择服务商，授权后刷新状态。'
        return
      }
      report.detail = '请在本机浏览器中完成授权。'
      const login = await run(bin, credentials[kernel].login, this.root, env, signal, 300000)
      if (login.code !== 0) throw new ManagerError('授权未完成，请检查浏览器和网络后重试。')
      report.detail = '已结束授权流程。'
    }
    report.version = await cliVersion(bin, this.root, env, signal)
    if (account.provider === 'cc-switch') {
      const config =
        kernel === 'codex'
          ? join(env.CODEX_HOME ?? join(env.HOME || env.USERPROFILE || homedir(), '.codex'), 'config.toml')
          : join(
              env.CLAUDE_CONFIG_DIR ?? join(env.HOME || env.USERPROFILE || homedir(), '.claude'),
              'settings.json',
            )
      if (isAbsolute(config) && lstatSync(config, { throwIfNoEntry: false })?.isFile())
        report.auth = 'configured'
      report.detail = (report.detail ?? '') + '跟随本机 CLI 配置，未读取服务商密钥。'
      return
    }
    report.auth = await auth(kernel, bin, this.root, env, signal)
  }

  private accept(q: ManagerRequest) {
    if (this.disposed) throw new ManagerError('管理服务已停止。')
    if (q.action === 'list') return
    const kernel = q.kernel
    const state = stateFor(this.root, kernel)
    if (q.expectedActive !== state.active || q.expectedRevision !== (state.revision ?? 'initial'))
      throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
    const current = this.jobs.get(kernel)
    if (q.action === 'cancel') {
      current?.stop.abort()
      return
    }
    if (current) throw new ManagerError('该内核正在执行操作，请稍候。')
    if (q.action === 'route' || q.action === 'add' || q.action === 'select') {
      edit(this.root, q, state)
      this.reports.delete(kernel)
      return
    }
    const job: Job = { action: q.action, stop: new AbortController() }
    const report: Report = { revision: state.revision }
    this.jobs.set(kernel, job)
    this.reports.set(kernel, report)
    void this.execute(kernel, job, report, state)
      .catch((e) => {
        report.detail = job.stop.signal.aborted
          ? '已取消。'
          : (report.network ? (report.detail ?? '') : '') + message(e)
      })
      .finally(() => this.jobs.delete(kernel))
  }

  async request(input: ManagerRequest): Promise<ManagerView> {
    let error: string | undefined
    const parsed = managerRequest.safeParse(input)
    if (!parsed.success) error = '请求无效，请检查账户名、模型和环境变量名。'
    else {
      try {
        this.accept(parsed.data)
      } catch (e) {
        error = message(e)
      }
    }
    const rows = await Promise.all(kernelId.options.map((k) => this.row(k)))
    return managerView.parse({ rows, error })
  }
}
