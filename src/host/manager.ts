import { createHash } from 'node:crypto'
import type { ProfileIdentity } from '../shared/profiles.ts'
import {
  configuredProfiles,
  excludeProfile,
  updateAccount,
  managedChoice,
  records,
  type Selection,
  selected,
  saveChoice,
  initialChoice,
  selectedId,
  type ProfileConfig,
} from './kernel-config.ts'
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
import {
  childEnvironment,
  cliVersion,
  firstRoute,
  external,
  externalCli,
  interactive,
  run,
} from './manager-process.ts'
import { directory, ManagerError, managerRoot, message, stateFor, type State } from './manager-store.ts'

export { applyKernelEnvironment }
export function kernelRuntime(
  kernel: KernelId,
  root = managerRoot(),
  accountId?: string,
  selection: Selection = initialChoice(kernel),
) {
  kernelId.parse(kernel)
  const state = stateFor(root, kernel)
  return {
    ...accountRuntime(kernel, root, selection, accountId),
    executable: managedCli(root, kernel, state),
  }
}

type Action = NonNullable<ManagerRow['busy']>
type Job = { action: Action; stop: AbortController }
type Report = Partial<Pick<ManagerRow, 'auth' | 'network' | 'version' | 'detail' | 'checkingAccount'>> & {
  revision?: string
}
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
  ccSwitch = false,
): Promise<ManagerRow['auth']> {
  if (ccSwitch) {
    const config =
      kernel === 'codex'
        ? join(env.CODEX_HOME ?? join(env.HOME || env.USERPROFILE || homedir(), '.codex'), 'config.toml')
        : join(
            env.CLAUDE_CONFIG_DIR ?? join(env.HOME || env.USERPROFILE || homedir(), '.claude'),
            'settings.json',
          )
    if (isAbsolute(config) && lstatSync(config, { throwIfNoEntry: false })?.isFile()) return 'configured'
    return 'unknown'
  }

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
  private readonly stop = new AbortController()
  beforePublish?: (kernel: KernelId) => void
  onChanged?: () => void
  verifyConnection?: (
    kernel: KernelId,
    route: ManagerRow['route'],
    bin: string,
    signal: AbortSignal,
  ) => Promise<void>
  onInstalled?: (kernel: KernelId) => Promise<void>

  constructor(
    private readonly root = managerRoot(),
    private readonly host: NodeJS.ProcessEnv = process.env,
    private readonly config?: ProfileConfig,
  ) {}

  private read() {
    return this.config?.read() ?? {}
  }

  runtime(kernel: KernelId, account?: string) {
    return kernelRuntime(kernel, this.root, account, selected(this.read(), kernel))
  }

  // Check a fixed identity before DSH admits the draft. The manager's
  // cached status is for the default account, which may be different.
  async canPrompt(profile: ProfileIdentity) {
    const { kernel, account, accountProvider } = profile
    try {
      const runtime = this.runtime(kernel, account)
      const bin = this.executable(kernel)
      if (!bin || runtime.provider !== accountProvider) return false
      directory(this.root, true)
      const env = childEnvironment(this.host)
      applyKernelEnvironment(kernel, runtime, env)
      if (accountProvider === 'kimi' || accountProvider === 'kimi-global' || accountProvider === 'cc-switch')
        return true
      return (await auth(kernel, bin, this.root, env, this.stop.signal)) !== 'signed-out'
    } catch {
      return false
    }
  }

  executable(kernel: KernelId) {
    try {
      return managedCli(this.root, kernel, stateFor(this.root, kernel)) ?? externalCli(kernel, this.host)
    } catch {
      return
    }
  }

  lookup(provider: string): ProfileIdentity | undefined {
    if (!provider.startsWith('acp-')) return
    const id = provider.slice(4)
    try {
      const settings = this.read()
      const profile = records(records(settings.agents)[id])
      const mode = managedChoice(id, profile)
      if (!mode) return
      const { kernel, account } = mode
      const accountProvider = selected(settings, kernel).accounts.find((a) => a.id === account)?.provider
      if (!accountProvider) return
      let available = false
      try {
        const runtime = this.runtime(kernel, account)
        available = !profile.disabled && Boolean(runtime.executable ?? externalCli(kernel, this.host))
      } catch {}
      return {
        id,
        provider,
        ...mode,
        accountProvider,
        available,
        persistent: accountProvider !== 'default' && accountProvider !== 'cc-switch',
      }
    } catch {
      return
    }
  }

  target({ kernel, route }: Pick<ProfileIdentity, 'kernel' | 'route'>, account?: string) {
    try {
      const settings = this.read()
      const state = selected(settings, kernel)
      const active = account ?? state.active
      const id = selectedId(settings, { kernel, route, active, accounts: state.accounts })
      const target = id && this.lookup('acp-' + id)
      return target && target.available ? target : undefined
    } catch {
      return
    }
  }

  private revision(kernel: KernelId, settings = this.read()) {
    const install = stateFor(this.root, kernel).revision
    const choice = selected(settings, kernel)
    const profiles = configuredProfiles(settings, kernel)
    if (!install && !choice.revision && !profiles.length && records(settings.kernels)[kernel] === undefined)
      return 'initial'
    return createHash('sha256')
      .update(JSON.stringify([install, choice, profiles]))
      .digest('hex')
  }

  private async detect(kernel: KernelId) {
    const bin =
      managedCli(this.root, kernel, stateFor(this.root, kernel)) ?? (await external(kernel, this.host))
    if (!bin) throw new ManagerError('未找到 CLI，请先安装。')
    directory(this.root, true)
    const preferred = await firstRoute(
      kernel,
      bin,
      this.root,
      this.host,
      AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]),
    )
    if (!this.verifyConnection) throw new ManagerError('连接服务尚未就绪，请稍后重试。')
    for (const route of preferred === 'native' ? (['native', 'acp'] as const) : (['acp'] as const)) {
      try {
        const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
        await this.verifyConnection(kernel, route, bin, signal)
        signal.throwIfAborted()
        return route
      } catch {
        this.stop.signal.throwIfAborted()
      }
    }
    throw new ManagerError('内核未能完成初始化，请检查安装和登录状态。')
  }

  async activate(row: ManagerRow) {
    if (!this.config) throw new ManagerError('无法写入插件配置。')
    const { kernel, revision } = row
    const settings = this.read()
    const first = records(settings.kernels)[kernel] === undefined
    const route = first ? await this.detect(kernel) : row.route
    await this.config.edit((current) => {
      if (this.disposed || revision !== this.revision(kernel, current))
        throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
      const choice = { ...selected(current, kernel), kernel, route }
      const id = selectedId(current, choice)
      if (!id) return saveChoice(current, choice, true)
      const agents = records(current.agents)
      if (!records(agents[id]).disabled) return current
      return { ...current, agents: { ...agents, [id]: { ...records(agents[id]), disabled: false } } }
    })
    this.onChanged?.()
  }

  private discovery?: Promise<void>
  discover() {
    this.discovery ??= this.discoverProfiles().finally(() => {
      this.discovery = undefined
    })
    return this.discovery
  }

  private async discoverProfiles() {
    if (!this.config || Object.hasOwn(this.config.read(), 'agents')) return
    const choices = await Promise.all(
      kernelId.options.map(async (kernel) => {
        try {
          if (records(this.read().kernels)[kernel] !== undefined) return
          const route = await this.detect(kernel)
          return { ...initialChoice(kernel), route }
        } catch {
          // A broken command or receipt must not suppress healthy siblings.
        }
      }),
    )
    if (this.disposed || !choices.some(Boolean)) return
    await this.config.edit((current) => {
      if (this.disposed || Object.hasOwn(current, 'agents')) return current
      for (const choice of choices)
        if (choice && records(current.kernels)[choice.kernel] === undefined)
          current = saveChoice(current, choice)
      return current
    })
    if (!this.disposed) this.onChanged?.()
  }

  dispose() {
    this.disposed = true
    this.stop.abort()
    for (const job of this.jobs.values()) job.stop.abort()
  }

  // A passive check never takes the installation/login lock. Changing identity or
  // starting a job replaces the report, so a late result can only update its old copy.
  private checkAccount(kernel: KernelId, state: Selection, bin: string, report: Report) {
    report.checkingAccount = true
    void this.readAccount(kernel, state, bin)
      .catch(() => 'unknown' as const)
      .then((result) => {
        report.auth = result
        report.checkingAccount = false
      })
  }

  private async readAccount(kernel: KernelId, state: Selection, bin: string): Promise<ManagerRow['auth']> {
    directory(this.root, true)
    const env = childEnvironment(this.host)
    const runtime = accountRuntime(kernel, this.root, state)
    try {
      applyKernelEnvironment(kernel, runtime, env)
    } catch (error) {
      if (runtime.keyEnv) return 'signed-out'
      throw error
    }
    if (runtime.keyEnv) return 'configured'
    return auth(kernel, bin, this.root, env, this.stop.signal, runtime.provider === 'cc-switch')
  }

  private async row(kernel: KernelId, accounts?: 'ensure' | 'refresh'): Promise<ManagerRow> {
    const row: ManagerRow = {
      kernel,
      installation: 'missing',
      route: 'acp',
      auth: 'unknown',
      network: 'unknown',
      accounts: [],
      active: 'default',
      revision: 'initial',
      busy: this.jobs.get(kernel)?.action,
    }
    try {
      const state = stateFor(this.root, kernel)
      const choice = selected(this.read(), kernel)
      row.accounts = choice.accounts
      row.active = choice.active
      row.route = choice.route
      if (this.config) {
        row.profiles = configuredProfiles(this.read(), kernel)
        row.profileId = row.profiles.find(
          (item) => item.account === row.active && item.route === row.route && !item.disabled,
        )?.id
      }
      row.revision = this.revision(kernel)
      const managed = inspectInstallation(this.root, kernel, state)
      const bin =
        managed === 'repair'
          ? undefined
          : (managedCli(this.root, kernel, state) ?? (await external(kernel, this.host)))
      row.installation = managed ? 'managed' : bin ? 'external' : 'missing'
      row.version = state.installed?.version
      let report = this.reports.get(kernel)
      if (
        accounts &&
        !this.disposed &&
        !row.busy &&
        !this.jobs.has(kernel) &&
        bin &&
        row.revision === this.revision(kernel)
      ) {
        if (report?.revision !== row.revision) {
          report = { revision: row.revision }
          this.reports.set(kernel, report)
        }
        if (!report.checkingAccount && (accounts === 'refresh' || report.auth === undefined)) {
          this.checkAccount(kernel, choice, bin, report)
        }
      }
      if (report && report.revision === row.revision) {
        row.checkingAccount = report.checkingAccount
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

  private async execute(kernel: KernelId, job: Job, report: Report, receipt: State, state: Selection) {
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
        receipt,
      )
      report.revision = this.revision(kernel)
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
          const settings = this.read()
          // Reinstall only restores the binary. Existing selections (including
          // disabled or excluded profiles) require an explicit enable action.
          if (records(settings.kernels)[kernel] === undefined && !configuredProfiles(settings, kernel).length)
            await this.onInstalled?.(kernel)
        } catch {
          report.detail = 'CLI 已安装，但自动注册失败，请在内核管理中启用。'
        }
      }
      return
    }
    const account = state.accounts.find((a) => a.id === state.active)!
    const base = kimiBase(account)
    if (action === 'diagnose') Object.assign(report, await reach(base ?? endpoints[kernel], signal))
    signal.throwIfAborted()
    const bin = managedCli(this.root, kernel, receipt) ?? (await external(kernel, this.host))
    if (!bin) {
      if (action === 'diagnose') {
        report.detail += ' 未找到 CLI，可先安装。'
        return
      }
      throw new ManagerError('未找到 CLI，请先安装。')
    }
    if (base) {
      report.auth = await this.readAccount(kernel, state, bin)
      report.detail =
        (report.detail ?? '') +
        (report.auth === 'configured'
          ? '已配置 Kimi 密钥，未验证额度。'
          : '请设置 ' + account.keyEnv + ' 或在账户目录中放置 kimi.key。')
      return
    }
    directory(this.root, true)
    const env = childEnvironment(this.host)
    const runtime = accountRuntime(kernel, this.root, state)
    applyKernelEnvironment(kernel, runtime, env)
    if (action === 'login') {
      if (account.provider === 'cc-switch') {
        report.detail = '请在 CC Switch 完成服务商切换，然后返回 DSH。'
        return
      }
      if (kernel === 'pi' || kernel === 'opencode') {
        await interactive(bin, kernel, this.root, env, signal)
        report.detail =
          kernel === 'pi' ? '请在终端输入 /login，授权后返回 DSH。' : '请在终端选择服务商，授权后返回 DSH。'
        return
      }
      report.detail = '请在本机浏览器中完成授权。'
      const login = await run(bin, credentials[kernel].login, this.root, env, signal, 300000)
      if (login.code !== 0) throw new ManagerError('授权未完成，请检查浏览器和网络后重试。')
      report.detail = '已结束授权流程。'
    }
    report.version = await cliVersion(bin, this.root, env, signal)
    if (account.provider === 'cc-switch')
      report.detail = (report.detail ?? '') + '跟随本机 CLI 配置，未读取服务商密钥。'
    report.auth = await auth(kernel, bin, this.root, env, signal, account.provider === 'cc-switch')
  }

  private async accept(q: ManagerRequest) {
    if (this.disposed) throw new ManagerError('管理服务已停止。')
    if (q.action === 'list') return
    const kernel = q.kernel
    const receipt = stateFor(this.root, kernel)
    const state = selected(this.read(), kernel)
    if (q.expectedActive !== state.active || q.expectedRevision !== this.revision(kernel))
      throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
    const current = this.jobs.get(kernel)
    if (q.action === 'cancel') {
      current?.stop.abort()
      return
    }
    if (current) throw new ManagerError('该内核正在执行操作，请稍候。')
    if (
      q.action === 'route' ||
      q.action === 'add' ||
      q.action === 'select' ||
      q.action === 'rename' ||
      q.action === 'deleteAccount' ||
      'profileId' in q
    ) {
      if (!this.config) throw new ManagerError('无法写入插件配置。')
      await this.config.edit((current) => {
        if (this.disposed || q.expectedRevision !== this.revision(kernel, current))
          throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
        if ('profileId' in q) return excludeProfile(current, kernel, q.profileId, q.action === 'remove')
        if (q.action === 'rename' || q.action === 'deleteAccount') return updateAccount(current, q)
        const choice = selected(current, kernel)
        edit(this.root, q, choice)
        return saveChoice(current, { kernel, ...choice })
      })
      this.onChanged?.()
      this.reports.delete(kernel)
      return
    }
    const job: Job = { action: q.action, stop: new AbortController() }
    const report: Report = { revision: q.expectedRevision }
    this.jobs.set(kernel, job)
    this.reports.set(kernel, report)
    void this.execute(kernel, job, report, receipt, state)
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
        await this.accept(parsed.data)
      } catch (e) {
        error = message(e)
      }
    }
    // Capture before awaiting rows. Discovery can publish settings during
    // the read, so the client still needs one more refresh in that case.
    const discovering = !!this.discovery
    const query = error ? undefined : parsed.data
    const rows = await Promise.all(
      kernelId.options.map((kernel) => {
        if (query?.action === 'list') return this.row(kernel, query.accounts)
        return this.row(kernel, query?.kernel === kernel ? 'ensure' : undefined)
      }),
    )
    return managerView.parse({ rows, error, discovering })
  }
}
