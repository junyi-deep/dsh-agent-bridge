import { createHash } from 'node:crypto'
import type { ProfileIdentity } from '../shared/profiles.ts'
import {
  configuredProfiles,
  changeRecipient,
  replaceSource,
  excludeProfile,
  updateAccount,
  managedChoice,
  records,
  type Selection,
  selected,
  saveAccounts,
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
import { accountRuntime, applyKernelEnvironment, edit, kimiBase, prepareSource } from './manager-accounts.ts'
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
import {
  directory,
  ownedFile,
  save,
  ManagerError,
  managerRoot,
  message,
  stateFor,
  type State,
} from './manager-store.ts'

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

type Capability = { model?: string; permissions: 'unknown' | 'readable'; catalog: boolean }
type Candidate = Capability & { route: ManagerRow['route']; elapsedMs: number; version: string }
type Action = NonNullable<ManagerRow['busy']>
type Job = { action: Action; stop: AbortController; completion?: Promise<void> }
type Report = Partial<Pick<ManagerRow, 'auth' | 'network' | 'version' | 'detail' | 'checkingAccount'>> & {
  blocked?: boolean
  recheck?: boolean
  pending?: Promise<void>
  checkedAt?: number
  bin?: string
  accountId?: string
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
  observed?: (value: string) => void,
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
      const result = JSON.parse(stdout) as {
        loggedIn?: boolean
        email?: string
        orgId?: string
        accountId?: string
      }
      if (result.loggedIn && (result.accountId || result.email))
        observed?.(JSON.stringify([result.accountId || result.email, result.orgId]))
      if (typeof result.loggedIn === 'boolean') return result.loggedIn ? 'signed-in' : 'signed-out'
    } catch {}
    return 'unknown'
  }
  if (kernel === 'codex' && code === 0) {
    if (/api key/i.test(text)) return 'configured'
    const path = env.CODEX_HOME ?? join(env.HOME || env.USERPROFILE || homedir(), '.codex')
    try {
      const accountId =
        isAbsolute(path) &&
        JSON.parse(ownedFile(join(path, 'auth.json'), 1024 * 1024) ?? '{}').tokens?.account_id
      if (typeof accountId === 'string' && accountId) observed?.(accountId)
    } catch {
      /* The CLI may use the OS credential store. */
    }
  }
  if (code !== 0 && /network|timed? ?out|ECONN|quota|rate.limit|429/i.test(text)) return 'unknown'
  return code === 0 ? 'signed-in' : code === 1 ? 'signed-out' : 'unknown'
}

export class KernelManager {
  private readonly rejected = new Set<string>()
  recordFailure(provider: string, kind: string) {
    const profile = this.lookup(provider)
    if (!profile) return
    const { kernel, account } = profile
    const key = kernel + '/' + account
    const report: Report = { revision: this.revision(kernel), bin: this.executable(kernel) }
    if (kind === 'auth_required') {
      this.rejected.add(key)
      report.auth = 'signed-out'
      report.detail = '内核拒绝认证。请修复此账号，再检查连接。'
    } else if (kind === 'resource-exhausted') report.detail = '账号额度不足，请检查服务商用量或稍后重试。'
    else if (kind === 'timeout' || kind === 'crash') {
      report.network = 'failed'
      report.detail = '内核连接中断或超时，请检查网络和程序。'
    } else return
    this.reports.set(key, report)
  }

  private readonly jobs = new Map<KernelId, Job>()
  private readonly probes = new Set<Promise<void>>()
  private readonly reports = new Map<string, Report>()
  private readonly results = new Map<KernelId, Report>()
  private disposed = false
  private readonly stop = new AbortController()
  waitForIdle?: (kernel: KernelId, signal: AbortSignal) => Promise<void>
  beforePublish?: (kernel: KernelId) => void
  onChanged?: () => void
  onReady?: (provider: string) => void
  private candidates = new Map<KernelId, Candidate & { revision: string }>()
  verifyConnection?: (
    kernel: KernelId,
    route: ManagerRow['route'],
    bin: string,
    signal: AbortSignal,
    account?: ManagerRow['accounts'][number],
  ) => Promise<Capability>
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

  executable(kernel: KernelId) {
    try {
      const state = stateFor(this.root, kernel)
      return (
        managedCli(this.root, kernel, state) ??
        (state.externalPending ? undefined : externalCli(kernel, this.host))
      )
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
      const record = selected(settings, kernel).accounts.find((a) => a.id === account)
      if (!record) return
      const { provider: accountProvider, label } = record
      let available = false
      try {
        const runtime = this.runtime(kernel, account)
        const bin = runtime.executable ?? this.executable(kernel)
        const report = this.reports.get(kernel + '/' + account)
        available =
          !profile.disabled &&
          !!bin &&
          !(
            report?.auth === 'signed-out' &&
            report.revision === this.revision(kernel, settings) &&
            report.bin === bin
          )
      } catch {}
      return {
        id,
        provider,
        ...mode,
        label,
        accountProvider,
        available,
        persistent: accountProvider !== 'default' && accountProvider !== 'cc-switch',
      }
    } catch {
      return
    }
  }

  async verifyDefault({ kernel, route }: Pick<ProfileIdentity, 'kernel' | 'route'>) {
    const settings = this.read()
    const state = selected(settings, kernel)
    const id = selectedId(settings, { ...state, kernel, route })
    if (!id || state.disabled || records(records(settings.agents)[id]).disabled) return
    return this.verifyRecipient('acp-' + id)
  }

  async verifyRecipient(provider: string) {
    const profile = this.lookup(provider)
    if (!profile) {
      if (/^acp-p-[a-f0-9-]{36}$/.test(provider)) throw new ManagerError('接收方已变化，请重新核对。')
      return
    }
    const { kernel, account } = profile
    const state = selected(this.read(), kernel)
    const record = state.accounts.find((a) => a.id === account)!
    const bin = this.executable(kernel)
    if (!bin) throw new ManagerError('未找到内核程序，请检查安装。')
    const key = kernel + '/' + account
    const revision = this.revision(kernel)
    let report = this.reports.get(key)
    if (!report || report.revision !== revision || report.bin !== bin) {
      report = { revision }
      this.reports.set(key, report)
    }
    await (report.pending ?? this.checkAccount(kernel, { ...state, active: account }, bin, report))
    const live = this.lookup(provider)
    if (
      !live ||
      report.blocked ||
      report.revision !== this.revision(kernel) ||
      this.reports.get(key) !== report
    )
      throw new ManagerError('接收方已变化或无法确认，请重新核对历史交接和权限。')
    if (report.auth === 'signed-out')
      throw new ManagerError(
        record.keyEnv
          ? '请检查账号的密钥来源，再重新提交。'
          : record.provider === 'isolated'
            ? '请在内核设置中登录该独立账号，草稿已保留。'
            : '请在内核设置中重新登录，草稿已保留。',
      )
    if (!live.available) throw new ManagerError('内核不可用，请检查启用状态。')
    return { ...live, label: record.label }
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
    const { route: preferred, version } = await firstRoute(
      kernel,
      bin,
      this.root,
      this.host,
      AbortSignal.any([this.stop.signal, AbortSignal.timeout(5000)]),
    )
    if (kernel === 'codex' || kernel === 'claude') {
      const state = selected(this.read(), kernel)
      const key = kernel + '/' + state.active
      const revision = this.revision(kernel)
      let report = this.reports.get(key)
      if (!report || report.revision !== revision || report.bin !== bin) {
        report = { revision }
        this.reports.set(key, report)
      }
      await (report.pending ?? this.checkAccount(kernel, state, bin, report))
      if (report.auth === 'signed-out') throw new ManagerError('请在内核设置中登录。')
      if (this.reports.get(key) !== report || this.disposed || this.revision(kernel) !== revision)
        throw new ManagerError('配置已变化。')
    }
    if (!this.verifyConnection) throw new ManagerError('连接服务尚未就绪，请稍后重试。')
    let best: Candidate | undefined
    const score = (candidate: Candidate) =>
      (candidate.permissions === 'readable' ? 2 : 0) + Number(candidate.catalog)
    for (const route of preferred === 'native' ? (['native', 'acp'] as const) : (['acp'] as const)) {
      try {
        const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
        const start = performance.now()
        const capability = await this.verifyConnection(kernel, route, bin, signal)
        signal.throwIfAborted()
        const candidate = {
          version,
          catalog: capability.catalog,
          permissions: capability.permissions,
          route,
          elapsedMs: Math.round(performance.now() - start),
        }
        if (!best || score(candidate) > score(best)) best = candidate
        if (score(candidate) === 3) break
      } catch {
        this.stop.signal.throwIfAborted()
      }
    }
    if (best) return best
    throw new ManagerError('内核未能完成初始化，请检查安装和登录状态。')
  }

  async activate(row: ManagerRow) {
    if (!this.config) throw new ManagerError('无法写入插件配置。')
    const { kernel, revision } = row
    const settings = this.read()
    const first = records(settings.kernels)[kernel] === undefined
    const candidate = first ? await this.detect(kernel) : undefined
    const route = candidate?.route ?? row.route
    const receipt = stateFor(this.root, kernel)
    if (receipt.externalPending) {
      const bin = await external(kernel, this.host)
      if (!bin || !this.verifyConnection) throw new ManagerError('未找到可用的外部安装。')
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
      const account = row.accounts.find((a) => a.id === row.active)
      const checked = await this.verifyConnection(kernel, route, bin, signal, account)
      signal.throwIfAborted()
      if (account?.model && account.model !== checked.model) throw new ManagerError('未核实目标模型。')
    }
    await this.config.edit((current) => {
      if (this.disposed || revision !== this.revision(kernel, current))
        throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
      if (receipt.externalPending) {
        this.beforePublish?.(kernel)
        for (const account of selected(current, kernel).accounts)
          current = changeRecipient(current, kernel, account.id)
      }
      const state = selected(current, kernel)
      if (state.disabled) {
        state.disabled = false
        const agents = { ...records(current.agents) }
        for (const profile of configuredProfiles(current, kernel))
          agents[profile.id] = { ...records(agents[profile.id]), disabled: false }
        current = saveAccounts({ ...current, agents }, kernel, state)
      }
      const choice = { ...state, kernel, route }
      const id = selectedId(current, choice)
      if (!id) return saveChoice(current, choice, true)
      const agents = records(current.agents)
      if (!records(agents[id]).disabled) return current
      return { ...current, agents: { ...agents, [id]: { ...records(agents[id]), disabled: false } } }
    })
    if (receipt.externalPending) {
      this.beforePublish?.(kernel)
      delete receipt.externalPending
      save(this.root, kernel, receipt)
    }
    if (candidate) this.candidates.set(kernel, { ...candidate, revision: this.revision(kernel) })
    this.onChanged?.()
  }

  private readonly discoveries = new Map<KernelId, Promise<void>>()
  async discover() {
    const config = this.config
    if (!config || this.disposed) return
    await Promise.all(
      kernelId.options.map((kernel) => {
        const pending = this.discoveries.get(kernel)
        if (pending) return pending
        const task = this.discoverProfile(kernel, config).finally(() => this.discoveries.delete(kernel))
        this.discoveries.set(kernel, task)
        return task
      }),
    )
  }

  private async discoverProfile(kernel: KernelId, config: ProfileConfig) {
    try {
      const settings = config.read()
      if (
        this.jobs.has(kernel) ||
        stateFor(this.root, kernel).externalPending ||
        records(settings.kernels)[kernel] !== undefined ||
        configuredProfiles(settings, kernel).length
      )
        return
      const revision = this.revision(kernel, settings)
      const candidate = await this.detect(kernel)
      if (this.disposed) return
      await config.edit((current) => {
        if (this.disposed || this.revision(kernel, current) !== revision) return current
        return saveChoice(current, { ...initialChoice(kernel), route: candidate.route })
      })
      const published = this.revision(kernel)
      this.candidates.set(kernel, { ...candidate, revision: published })
      const report = this.reports.get(kernel + '/default')
      if (report?.revision === revision && !report.pending) report.revision = published
      if (!this.disposed) {
        this.onChanged?.()
        const profile = this.target({ kernel, route: candidate.route })
        if (profile) this.onReady?.(profile.provider)
      }
    } catch {
      // A broken command or receipt must not suppress healthy siblings.
    }
  }

  activeJobs() {
    return [...this.jobs.values()].map((job) => job.stop)
  }

  async dispose() {
    this.disposed = true
    this.stop.abort()
    for (const job of this.jobs.values()) job.stop.abort()
    // A cancelled CLI (or its Windows launcher) can still hold the profile
    // open until its pipes close. Finish teardown before the next mount.
    await Promise.allSettled([...this.jobs.values()].map((job) => job.completion))
    await Promise.allSettled(this.discoveries.values())
    await Promise.allSettled(this.probes)
  }

  // A passive check never takes the installation/login lock. Changing identity or
  // starting a job replaces the report, so a late result can only update its old copy.
  private checkAccount(kernel: KernelId, state: Selection, bin: string, report: Report) {
    if (report.pending) {
      report.recheck = true
      return report.pending
    }
    report.bin = bin
    report.checkingAccount = true
    const probe = (async () => {
      do {
        report.recheck = false
        let identity: string | undefined
        const result = await this.readAccount(kernel, state, bin, (value) => {
          identity = value
        }).catch(() => 'unknown' as const)
        if (
          this.disposed ||
          this.reports.get(kernel + '/' + state.active) !== report ||
          this.revision(kernel) !== report.revision
        )
          return
        if (!report.recheck) {
          // Losing a previously visible recipient during a successful login
          // requires re-authorization once. A failed status query is inconclusive.
          const identified = result === 'signed-in' || result === 'configured'
          if (identified && this.config && records(this.read().kernels)[kernel]) {
            const digest = identity
              ? createHash('sha256')
                  .update(JSON.stringify([kernel, state.active, identity]))
                  .digest('hex')
              : undefined
            if (state.recipients?.[state.active] !== digest) {
              report.blocked = true
              const changed = !!state.recipients?.[state.active]
              if (changed) this.beforePublish?.(kernel)
              await this.config.edit((current) => {
                if (
                  this.disposed ||
                  report.revision !== this.revision(kernel, current) ||
                  this.reports.get(kernel + '/' + state.active) !== report
                )
                  throw new ManagerError('接收方已变化。')
                return changeRecipient(current, kernel, state.active, digest)
              })
              report.revision = this.revision(kernel)
              report.blocked = false
              if (changed) this.onChanged?.()
            }
          }
          const wasOut = report.auth === 'signed-out'
          report.auth = this.rejected.has(kernel + '/' + state.active) ? 'signed-out' : result
          if (wasOut && (report.auth === 'signed-in' || report.auth === 'configured')) {
            this.onChanged?.()
            const profile = this.target({ kernel, route: state.route }, state.active)
            if (profile) this.onReady?.(profile.provider)
          }
          report.checkedAt = Date.now()
        }
      } while (report.recheck)
    })()
      .catch(() => {
        report.auth = 'unknown'
      })
      .finally(() => {
        report.pending = undefined
        report.checkingAccount = false
        this.probes.delete(probe)
      })
    this.probes.add(probe)
    report.pending = probe
    return probe
  }

  private async readAccount(
    kernel: KernelId,
    state: Selection,
    bin: string,
    observed?: (value: string) => void,
  ): Promise<ManagerRow['auth']> {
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
    return auth(kernel, bin, this.root, env, this.stop.signal, runtime.provider === 'cc-switch', observed)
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
      row.disabled = choice.disabled
      row.identityKnown = !!choice.recipients?.[choice.active]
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
      row.discovering = this.discoveries.has(kernel)
      const candidate = this.candidates.get(kernel)
      if (candidate?.revision === row.revision && candidate.route === row.route) Object.assign(row, candidate)
      const managed = inspectInstallation(this.root, kernel, state)
      const bin =
        managed === 'repair'
          ? undefined
          : (managedCli(this.root, kernel, state) ?? (await external(kernel, this.host)))
      row.installation = managed ? 'managed' : bin ? 'external' : 'missing'
      row.version = state.installed?.version ?? row.version
      row.rollback = state.rollback?.version
      row.externalPending = !!state.externalPending && !!bin
      if (row.externalPending) row.profileId = undefined
      row.repair = managed === 'repair'
      const key = kernel + '/' + choice.active
      let report = this.reports.get(key)
      const result = this.results.get(kernel)
      if (
        result &&
        result.revision === row.revision &&
        result.accountId &&
        result.accountId !== choice.active
      ) {
        row.checked = { id: result.accountId, auth: result.auth ?? 'unknown' }
        row.detail = result.detail
      }
      if (
        accounts &&
        !row.externalPending &&
        !row.disabled &&
        !this.disposed &&
        !row.busy &&
        !this.jobs.has(kernel) &&
        bin &&
        row.revision === this.revision(kernel)
      ) {
        if (report?.revision !== row.revision || (report.bin && report.bin !== bin)) {
          report = { revision: row.revision }
          this.reports.set(key, report)
        }
        if (
          accounts === 'refresh' ||
          (!report.checkingAccount &&
            (report.auth === undefined || (report.checkedAt && Date.now() - report.checkedAt > 60000)))
        ) {
          this.checkAccount(kernel, choice, bin, report)
        }
      }
      if (report && report.revision === row.revision) {
        row.checkingAccount = report.checkingAccount
        if (report.accountId) row.checked = { id: report.accountId, auth: report.auth ?? 'unknown' }
        if (!report.accountId || report.accountId === row.active) row.auth = report.auth ?? row.auth
        row.version = report.version ?? row.version
        row.detail ??= report.detail
        row.network = report.network ?? row.network
      }
      if (managed === 'repair') {
        row.version = undefined
        row.auth = 'unknown'
        row.detail = '托管程序缺失或不可执行，请修复托管程序。' + (row.detail ?? '')
      }
    } catch (e) {
      row.ownershipUnknown = true
      row.detail = message(e)
    }
    return row
  }

  private async execute(kernel: KernelId, job: Job, report: Report, receipt: State, state: Selection) {
    const {
      action,
      stop: { signal },
    } = job
    if (action === 'install' || action === 'update' || action === 'rollback' || action === 'uninstall') {
      if (action === 'update' && this.waitForIdle) {
        report.detail = '任务、审批和队列空闲后自动更新，可取消等待。'
        await this.waitForIdle(kernel, signal)
        signal.throwIfAborted()
        if (this.revision(kernel) !== report.revision)
          throw new ManagerError('安装或配置已变化，请重新检查。')
        delete report.detail
      }
      const note = await changeInstallation(
        this.root,
        kernel,
        action,
        this.host,
        signal,
        this.beforePublish,
        receipt,
        async (bin) => {
          if (!this.verifyConnection) throw new ManagerError('连接服务尚未就绪。')
          if (action === 'update') await this.waitForIdle?.(kernel, signal)
          const routes = new Set([
            state.route,
            ...configuredProfiles(this.read(), kernel).map((p) => p.route),
          ])
          for (const route of routes) {
            const stop = AbortSignal.any([signal, AbortSignal.timeout(15000)])
            try {
              const check = await this.verifyConnection(
                kernel,
                route,
                bin,
                stop,
                state.accounts.find((a) => a.id === state.active),
              )
              stop.throwIfAborted()
              const previous = this.candidates.get(kernel)
              if (
                previous?.route === route &&
                ((previous.catalog && !check.catalog) ||
                  (previous.permissions === 'readable' && check.permissions !== 'readable'))
              )
                throw Error()
            } catch {
              throw new ManagerError('新版本未通过连接兼容性检查，请检查网络和登录。原版本已保留。')
            }
          }
        },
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
    if (receipt.externalPending) throw new ManagerError('请先确认改用外部安装。')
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

  private async accept(q: ManagerRequest): Promise<void> {
    if (this.disposed) throw new ManagerError('管理服务已停止。')
    if (q.action === 'list') {
      if (q.accounts === 'refresh' && this.verifyConnection) void this.discover()
      return
    }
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
    if (q.action === 'editSource') {
      const previous = state.accounts.find((a) => a.id === q.id)
      const bin = this.executable(kernel)
      if (!previous || !this.config || !this.verifyConnection || !bin)
        throw new ManagerError('请检查账号和程序安装。')
      if (!this.host[q.keyEnv]?.trim()) throw new ManagerError('未找到宿主密钥变量，请先配置再验证。')
      const next = prepareSource(this.root, kernel, previous, q.model, q.keyEnv)
      const trial = { ...state, accounts: [next], active: next.id }
      if ((await this.readAccount(kernel, trial, bin)) !== 'configured')
        throw new ManagerError('密钥来源未生效。')
      const signal = AbortSignal.any([this.stop.signal, AbortSignal.timeout(15000)])
      const check = await this.verifyConnection(kernel, state.route, bin, signal, next)
      if (signal.aborted || check.model !== next.model)
        throw new ManagerError('未核实目标模型，已保留原账号设置。')
      this.beforePublish?.(kernel)
      await this.config.edit((current) => {
        if (this.disposed || q.expectedRevision !== this.revision(kernel, current))
          throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
        return replaceSource(current, kernel, q.id, next)
      })
      this.onChanged?.()
      return
    }
    if (
      q.action === 'changedIdentity' ||
      q.action === 'route' ||
      q.action === 'add' ||
      q.action === 'select' ||
      q.action === 'rename' ||
      q.action === 'deleteAccount' ||
      'profileId' in q
    ) {
      if (!this.config) throw new ManagerError('无法写入插件配置。')
      let added: string | undefined
      await this.config.edit((current) => {
        if (this.disposed || q.expectedRevision !== this.revision(kernel, current))
          throw new ManagerError('账号或安装状态已变化，请核对当前选择后重试。')
        if (q.action === 'changedIdentity') return changeRecipient(current, kernel, q.id)
        if ('profileId' in q) return excludeProfile(current, kernel, q.profileId, q.action === 'remove')
        if (q.action === 'rename' || q.action === 'deleteAccount') return updateAccount(current, q)
        const choice = selected(current, kernel)
        added = edit(this.root, q, choice)
        if (added) return saveAccounts(current, kernel, choice)
        return saveChoice(current, { kernel, ...choice })
      })
      this.onChanged?.()
      this.results.delete(kernel)
      if (q.action === 'add' && q.purpose && added) {
        const next = selected(this.read(), kernel)
        return this.accept({
          action: 'login',
          kernel,
          accountId: added,
          selectAfter: q.purpose === 'loginAndSelect',
          expectedActive: next.active,
          expectedRevision: this.revision(kernel),
        })
      }
      return
    }
    const id = q.accountId ?? state.active
    if (
      !state.accounts.some((a) => a.id === id) ||
      (q.selectAfter && q.action !== 'login') ||
      (q.accountId && !['login', 'status', 'diagnose'].includes(q.action))
    )
      throw new ManagerError('账号操作无效。')
    const job: Job = { action: q.action, stop: new AbortController() }
    const report: Report = { revision: q.expectedRevision, accountId: q.accountId }
    this.jobs.set(kernel, job)
    report.bin = this.executable(kernel)
    this.results.set(kernel, report)
    this.reports.set(kernel + '/' + id, report)
    job.completion = this.execute(kernel, job, report, receipt, { ...state, active: id })
      .then(async () => {
        const key = kernel + '/' + id
        if (
          ['login', 'status', 'diagnose'].includes(q.action) &&
          (report.auth === 'signed-in' || report.auth === 'configured') &&
          (this.rejected.has(key) || q.selectAfter || q.action === 'status')
        ) {
          const bin = this.executable(kernel)
          if (!bin || !this.verifyConnection) throw new ManagerError('暂时无法验证账号，请检查安装。')
          const signal = AbortSignal.any([job.stop.signal, AbortSignal.timeout(15000)])
          const account = state.accounts.find((a) => a.id === id)
          const check = await this.verifyConnection(kernel, state.route, bin, signal, account)
          signal.throwIfAborted()
          if (this.reports.get(key) !== report || this.revision(kernel) !== q.expectedRevision)
            throw new ManagerError('账号已变化，请重新检查。')
          if (account?.model && account.model !== check.model) throw new ManagerError('内核未确认所选模型。')
          this.rejected.delete(key)
          if (id === state.active) this.onChanged?.()
        }
        if (!q.selectAfter || !this.config) {
          return
        }
        if (report.auth !== 'signed-in' && report.auth !== 'configured')
          throw new ManagerError('尚未验证账号，原默认账号已保留。')
        await this.config.edit((current) => {
          job.stop.signal.throwIfAborted()
          if (this.disposed || this.revision(kernel, current) !== q.expectedRevision)
            throw new ManagerError('账号或配置已变更，未切换默认账号。')
          return saveChoice(current, { ...selected(current, kernel), kernel, active: id })
        })
        report.revision = this.revision(kernel)
        this.onChanged?.()
      })
      .catch((e) => {
        if (this.rejected.has(kernel + '/' + id)) report.auth = 'signed-out'
        report.detail = job.stop.signal.aborted
          ? '已取消。'
          : (report.network ? (report.detail ?? '') : '') + message(e)
      })
      .finally(() => {
        this.jobs.delete(kernel)
        if (q.action === 'login' && report.auth === 'signed-in' && !job.stop.signal.aborted)
          void this.discover()
      })
  }

  async toggleCustom(id: string, enabled: boolean) {
    if (!this.config || !/^[a-z][a-z0-9-]*$/.test(id)) throw new ManagerError('无效的内核配置。')
    await this.config.edit((current) => {
      const agents = records(current.agents)
      const agent = records(agents[id])
      if (!Object.hasOwn(agents, id) || managedChoice(id, agent) || (agent.disabled === true) !== enabled)
        throw new ManagerError('启动配置已变化，请刷新后重试。')
      return { ...current, agents: { ...agents, [id]: { ...agent, disabled: !enabled } } }
    })
    this.onChanged?.()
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
    const discovering = this.discoveries.size > 0
    const query = error ? undefined : parsed.data
    const rows = await Promise.all(
      kernelId.options.map((kernel) => {
        if (query?.action === 'list') return this.row(kernel, query.accounts)
        return this.row(kernel, query?.kernel === kernel && query.action !== 'add' ? 'ensure' : undefined)
      }),
    )
    // Runtime omits inactive agents. The editable settings mirror can retain
    // their launch fields without reflecting the disabled bit.
    const disabledCustom = Object.entries(records(this.read().agents))
      .filter(
        ([id, value]) =>
          /^[a-z][a-z0-9-]*$/.test(id) && records(value).disabled === true && !managedChoice(id, value),
      )
      .map(([id, value]) => {
        const name = records(value).name
        return { id, name: typeof name === 'string' && name.trim() ? name.slice(0, 80) : id }
      })
    return managerView.parse({ rows, error, discovering, disabledCustom })
  }
}
