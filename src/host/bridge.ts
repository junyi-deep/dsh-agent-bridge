import { feedback } from '../shared/feedback.ts'
import { notice, chatFailure, usesChinese } from './language.ts'
import { setTimeout as pause } from 'node:timers/promises'
import { lifecycle } from './lifecycle.ts'
import { permissionService, savedAccess } from './kernel-permissions.ts'
import type { PermissionRequest } from '../shared/kernel-permissions.ts'
import { ContextBudgets } from './context-budget.ts'
import { budgetThreshold } from '../shared/bridge-session.ts'
import type { KernelManager } from './manager.ts'
import type { Manage } from '../shared/bridge-remote.ts'
import type { KernelId, ManagerRow, ManagerView } from '../shared/manager.ts'
import { BridgeResources } from './bridge-resources.ts'
import type {} from './bridge-runtime.ts'
import type { SessionRequest, SessionView } from '../shared/bridge-session.ts'
import { delivery, Threads } from './threads.ts'
import { nativeProfile } from './native-feed.ts'
import { localClaudeUsage } from './claude-usage.ts'
import { hasReference, separateReference, link, type Link, type ThreadsRequest } from '../shared/threads.ts'
import { SessionHistory } from './history.ts'
import type { HistoryRequest } from '../shared/history.ts'
import { createRequire } from 'node:module'
import type {} from '@deepseek-ai/dsh-agent-default-model'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-gateway'
import type {} from '@deepseek-ai/dsh-typert-registry'
import type {} from '@deepseek-ai/dsh-tools'
import { TypertRemoteService, RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import {
  bundleName,
  namespace,
  serviceKey,
  contribution,
  type DefaultModel,
} from '../shared/bridge-remote.ts'
import type { Result } from '../shared/schema.ts'
import { registerBridgeCapabilities } from './bridge-capabilities.ts'
import { NativeChildren } from './projection.ts'
import { NativeHost } from './runtime.ts'
import { localCommands } from './local-commands.ts'
import { draftName, unwrapCommand } from '../shared/native-command.ts'
import { boundNativeIds, LiveMailbox } from './live.ts'
import { claudeLive } from './live-claude.ts'
import { codexLive } from './live-codex.ts'
import { deliveryRecords, type DeliveryRecords, type LiveRequest } from '../shared/live.ts'

import { createProfiles } from './profiles.ts'
import { applyAdapter, registrationIssues, type BridgeConfig } from './acp.ts'
export { Config } from './acp.ts'
export const name = bundleName
export const inject = [
  'typert',
  'storageDomain',
  'tools',
  'subagents',
  'sessions',
  'sessionPersistence',
  'sessionQuery',
  'sessionProjections',
  'workspaceRegistry',
  'sessionController',
  'llm',
  'agents',
  'agentDefaultModel',
]
// Read once at module load so replacing files on disk cannot masquerade as a restarted host.
const pluginVersion = createRequire(import.meta.url)('../../package.json').version as string
class BridgeService extends TypertRemoteService {
  private readonly activity: ReturnType<typeof lifecycle>
  constructor(
    ctx: Context,
    private host: NativeHost,
    private histories: SessionHistory,
    private threadsService: Threads,
    private mailbox: LiveMailbox,
    private manager: KernelManager,
    private budgets: ContextBudgets,
    private config: BridgeConfig,
  ) {
    super(ctx, serviceKey, { namespace })
    this.activity = lifecycle(ctx, manager)
  }
  private async request<T>(failure: string, run: () => T | Promise<T>): Promise<T> {
    const peer = this.ctx.invocation?.peer
    if (peer?.principal.kind !== 'owner' || peer.signal.aborted)
      throw new RemoteError('gateway/invocation-unavailable', notice(this.ctx, '需要工作区所有者权限。'), {
        endpoint: namespace,
      })
    try {
      return await run()
    } catch {
      // A remote dependency may include a path, credential or model output
      // in its exception and cause chain. Expose only the operation and next step.
      throw new RemoteError('gateway/internal', notice(this.ctx, failure), {})
    }
  }
  async permissions(request: PermissionRequest) {
    return this.request('权限操作未确认，请核对当前权限。', async () => {
      return this.ctx.agentBridgePermissions.request(request)
    })
  }
  async session(request: SessionRequest): Promise<SessionView | null> {
    return this.request('未能确认会话状态，请刷新后核对。', () => this.performSession(request))
  }
  private async performSession(request: SessionRequest): Promise<SessionView | null> {
    const { sid, provider } = request
    const registry = this.ctx.workspaceRegistry
    const allowed = () => {
      const workspace = registry.list().find((w) => w.sessionIds.some((id) => id === sid))
      const key = workspace?.sessionIds.find((id) => id === sid)
      if (!key || registry.archivedSessionIds.includes(key)) return false
      const agent = this.ctx.agents.get(key)
      if (!agent || agent.session.header.origin === 'subagent') return false
      const selected = agent.model.current()
      return (
        !!selected &&
        selected.provider === provider &&
        this.threadsService.allowRoute(agent, selected, agent.session.requestHeader()?.config.provider)
      )
    }
    if (!allowed()) return null
    if (request.action === 'budget') {
      if (request.threshold && !this.ctx.get('agentBridgeRuntime', false)?.read(sid, provider)?.compact)
        return null
      await this.budgets.set(sid, provider, request.threshold)
      if (!allowed()) return null
    }
    const service = this.ctx.get('agentBridgeChildren', false)
    const sent =
      request.action === 'cancel' ? ((await service?.cancel(sid, request.child)) ?? false) : undefined
    const children = (await service?.list(sid)) ?? []
    const state = this.ctx.get('agentBridgeRuntime', false)
    const runtime = state?.read(sid, provider) ?? null
    const savedUsage =
      !runtime?.usage && (!runtime || runtime.turn === 'idle')
        ? await state?.savedUsage(sid, provider).catch(() => undefined)
        : undefined
    if (!allowed()) return null
    return {
      children,
      sent,
      threshold: budgetThreshold.parse(this.budgets.read(sid, provider)),
      runtime,
      savedUsage,
      workspace: registry.list().find((w) => w.sessionIds.some((id) => id === sid))?.title,
      resources: this.ctx.get('agentBridgeResources', false)?.read(sid, provider) ?? {},
    }
  }
  async history(request: HistoryRequest) {
    return this.request('未能确认历史操作结果，请先刷新本机历史。', () => this.performHistory(request))
  }
  private async performHistory(request: HistoryRequest) {
    const result = await this.histories.run(request)
    const zh = usesChinese(this.ctx)
    if (result.kind === 'error') return { ...result, note: feedback(result.note, zh) }
    if (result.kind === 'preview' && result.defaultRecipient)
      return { ...result, recipient: feedback(result.recipient, zh) }
    if (result.kind !== 'list') return result
    return {
      ...result,
      warning: feedback(result.warning, zh),
      accounts: result.accounts.map((item) =>
        item.id === 'default' ? { ...item, label: feedback(item.label, zh) } : item,
      ),
    }
  }
  async live(request: LiveRequest) {
    return this.request('未能核对投递状态，请先检查原会话。', () => this.performLive(request))
  }
  private async performLive(request: LiveRequest) {
    const result = await this.mailbox.run(request)
    const zh = usesChinese(this.ctx)
    if (result.kind === 'error') return { ...result, note: feedback(result.note, zh) }
    if (result.kind === 'choices')
      return { ...result, warning: result.warning && feedback(result.warning, zh) }
    return {
      ...result,
      rows: result.rows.map((item) =>
        item.phase === 'unknown' || item.phase === 'rejected'
          ? { ...item, text: feedback(item.text, zh) }
          : item,
      ),
    }
  }
  async threads(request: ThreadsRequest) {
    return this.request('会话操作未确认，请先核对时间线和轨迹。', async () => {
      const value = await this.threadsService.run(request)
      return value.note ? { ...value, note: notice(this.ctx, value.note) } : value
    })
  }
  async manage(request: Manage): Promise<ManagerView> {
    return this.request('内核管理操作未确认，请先核对安装与账号状态。', () => this.performManage(request))
  }
  private async performManage(request: Manage): Promise<ManagerView> {
    const state = await this.manageKernel(request)
    const zh = usesChinese(this.ctx)
    return {
      ...state,
      error: state.error && feedback(state.error, zh),
      rows: state.rows.map((row) => ({
        ...row,
        detail: row.detail && feedback(row.detail, zh),
        accounts: row.accounts.map((account) =>
          account.id === 'default' && account.label === '本机默认'
            ? { ...account, label: feedback(account.label, zh) }
            : account,
        ),
      })),
    }
  }
  private async manageKernel(request: Manage): Promise<ManagerView> {
    if (request.action === 'activity') return this.activity(request.stop)
    if (request.action === 'toggleCustom') {
      try {
        await this.manager.toggleCustom(request.id, request.enabled)
      } catch {
        return { rows: [], error: '未能切换自定义程序，请核对当前设置后重试。' }
      }
      return this.manager.request({ action: 'list' })
    }
    if (
      request.action === 'editSource' ||
      request.action === 'changedIdentity' ||
      request.action === 'deleteAccount' ||
      request.action === 'uninstall' ||
      request.action === 'rollback' ||
      'profileId' in request
    ) {
      if (
        hasActiveKernel(
          this.ctx,
          request.kernel,
          'profileId' in request && request.action === 'remove' ? request.profileId : undefined,
        )
      )
        return { rows: [], error: '请等待正在运行的会话和审批结束后再操作。' }
    }
    const state = await this.manager.request(request.action === 'attach' ? { action: 'list' } : request)
    if (!state.error && request.action === 'attach') {
      const row = state.rows.find((r) => r.kernel === request.kernel)
      if (row && (row.active !== request.expectedActive || row.revision !== request.expectedRevision))
        return { ...state, error: '账号或配置已变更，请核对后重试。' }
      if (row)
        try {
          await activate(this.ctx, row)
          return this.manager.request({ action: 'list', accounts: 'ensure' })
        } catch {
          return {
            ...state,
            error: '未能启用此配置。请检查配置 ID 和写入权限。原绑定已保留。',
          }
        }
    }
    if (request.action === 'list' && !state.error) {
      const rows = state.rows.map((row) => {
        const account = row.accounts.find((a) => a.id === row.active)
        const profile = row.profiles?.find(
          (p) => p.account === row.active && p.route === 'native' && !p.disabled,
        )
        if (
          row.auth !== 'signed-in' ||
          !profile ||
          !account ||
          !['default', 'isolated'].includes(account.provider)
        )
          return row
        const quota = this.ctx.get('agentBridgeResources', false)?.quota('acp-' + profile.id)
        return quota ? { ...row, quota } : row
      })
      return { ...state, rows, error: registrationIssues(this.ctx, this.config) }
    }
    return state
  }
  async scanAgents() {
    return this.request('无法扫描本机程序，请检查目录权限后重新扫描。', async () => {
      return this.ctx.get('bridgeProfiles', false)?.scan() ?? []
    })
  }
  async claudeUsage({ sid }: { sid: string }) {
    return this.request('无法读取本轮用量，请稍后刷新。', () => this.performClaudeUsage({ sid }))
  }
  private async performClaudeUsage({ sid }: { sid: string }) {
    const ws = this.ctx.workspaceRegistry
    const workspace = ws.list().find((w) => w.sessionIds.some((id) => id === sid))
    if (!workspace || ws.archivedSessionIds.some((id) => id === sid)) return null
    const agent = this.ctx.agents.get(workspace.sessionIds.find((id) => id === sid)!)
    if (!agent || agent.session.header.origin === 'subagent') return null
    const provider = agent.session.requestHeader()?.config.provider ?? agent.model.current()?.provider
    if (!provider || nativeProfile(this.ctx, provider) !== 'claude') return null
    const home = (this.ctx as unknown as { get(name: string): ((dir: string) => string) | undefined }).get(
      'dshHomePath',
    )
    return home
      ? localClaudeUsage(
          home('dsh-agent-bridge'),
          sid,
          provider,
          workspace.id,
          agent.session.header.cwd ?? ws.environments.mainDirectory(workspace.defaultEnvironmentId),
        )
      : null
  }
  async commandPreview({ sid, provider }: { sid: string; provider: string }) {
    return this.request('无法读取内核命令，请刷新命令列表。', () =>
      this.performCommandPreview({ sid, provider }),
    )
  }
  private async performCommandPreview({ sid, provider }: { sid: string; provider: string }) {
    if (!this.ctx.get('agentBridgeV1', false)?.describe(provider)) return null
    const ws = this.ctx.workspaceRegistry
    const workspace = ws.list().find((w) => w.sessionIds.some((id) => id === sid))
    if (!workspace || ws.archivedSessionIds.some((id) => id === sid)) return null
    const agent = this.ctx.agents.get(workspace.sessionIds.find((id) => id === sid)!)
    const active = agent?.model.current()?.provider
    if (agent?.session.header.origin === 'subagent' || (active && active !== provider)) return null
    const scope = this.ctx.get('bridgeProfiles', false)?.commandScope?.(provider.slice(4))
    // [] retains the live commands returned by this connection. Never guess
    // local directories for a customized launch.
    if (!scope || this.ctx.get('agentBridgeV1', false)?.describe(provider)?.engine !== scope.kernel) return []
    return localCommands(
      provider,
      agent?.session.header.cwd ?? ws.environments.mainDirectory(workspace.defaultEnvironmentId),
      undefined,
      scope,
    )
  }
  async hostVersion() {
    return this.request('无法读取宿主版本，请刷新后重试。', async () => {
      return createRequire(import.meta.url)('@deepseek-ai/dsh-typert-protocol/package.json').version as string
    })
  }
  async setDefault(request: DefaultModel): Promise<Result> {
    return this.request('默认模型更改未确认，请先核对当前默认值。', () => this.performSetDefault(request))
  }
  private async performSetDefault(request: DefaultModel): Promise<Result> {
    const { provider, model } = request
    const llm = this.ctx.llm
    try {
      if (!(await this.host.models(provider)).includes(model))
        return { ok: false, note: notice(this.ctx, '模型已不可用，请刷新后重试') }
      const info = await llm.resolveModelInfo(provider, model)
      const reasoningEffort = info.reasoning?.defaultEffort
      const next = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
      await llm.resolveCallConfig(next)
      await this.ctx.agentDefaultModel.saveSelection(next)
      const current = this.ctx.agentDefaultModel.currentSelection()
      if (current.provider !== provider || current.model !== model)
        return { ok: false, note: notice(this.ctx, '宿主未应用更改，请检查配置写入权限并刷新') }
      return { ok: true, note: notice(this.ctx, '已保存新会话默认内核和模型') }
    } catch {
      return { ok: false, note: notice(this.ctx, '无法保存，请检查模型可用性和宿主配置权限') }
    }
  }
  async snapshot() {
    return this.request('无法读取会话列表，请刷新后重试。', async () => {
      return { ...(await this.host.catalog()), pluginVersion }
    })
  }
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeRemote: BridgeService
  }
}

export function hasActiveKernel(ctx: Context, kernel: KernelId, profileId?: string) {
  const local = ctx.get('bridgeProfiles', false)
  return ctx.agents.list().some((agent) => {
    if (
      agent.status === 'idle' &&
      !agent.inbox.nextTurn.length &&
      !agent.inbox.nextStep.length &&
      !ctx.get('agentBridgeChildren', false)?.activeCount?.(agent.id)
    )
      return false
    const provider = agent.model.current()?.provider
    if (!provider?.startsWith('acp-')) return false
    const id = provider.slice(4)
    if (profileId) return id === profileId
    return id === kernel || local?.kind(id) === kernel
  })
}

async function activate(ctx: Context, row: ManagerRow) {
  const service = ctx.get('bridgeProfiles', false)
  if (!service?.activate) throw Error('Agent Bridge configuration is unavailable')
  await service.activate(row)
}
export async function apply(ctx: Context, config: BridgeConfig) {
  ctx.inject(['settings' as never], (scope) => {
    const settings = scope.get('settings' as never) as unknown as {
      configure(options: { auto: boolean }, owner: typeof ctx.fiber): () => void
    }
    scope.effect(() => settings.configure({ auto: false }, ctx.fiber))
  })
  const profiles = createProfiles(ctx, config)
  ctx.provide('bridgeProfiles', profiles)
  const manager = profiles.manager
  manager.waitForIdle = async (kernel, signal) => {
    while (hasActiveKernel(ctx, kernel)) await pause(1000, undefined, { signal })
  }
  manager.beforePublish = (kernel) => {
    if (hasActiveKernel(ctx, kernel)) throw Error('Kernel in use')
  }
  manager.onChanged = () => ctx.get('agentBridgeReload', false)?.refresh()
  manager.onInstalled = async (kernel: KernelId) => {
    const row = (await manager.request({ action: 'list' })).rows.find((r) => r.kernel === kernel)
    if (row) await activate(ctx, row)
  }
  ctx.effect(() => () => manager.dispose())
  const accessStore = await ctx.storageDomain.open(
    defineDomain({
      name: 'agent_bridge_permissions',
      version: 1,
      tables: { choices: domainTable<string, typeof savedAccess._output>(savedAccess) },
    }),
  )
  ctx.effect(() => () => accessStore.close())
  ctx.provide('agentBridgePermissions', permissionService(ctx, accessStore.table('choices')))
  ctx.provide('agentBridgeResources', new BridgeResources(ctx))
  ctx.inject(['subprocess', 'dshHomePath', 'attachments'] as never[], async (scope) => {
    await applyAdapter(scope, config, profiles)
  })
  const abort = new AbortController()
  ctx.effect(() => () => abort.abort())
  const budgetStore = await ctx.storageDomain.open(
    defineDomain({
      name: 'agent_bridge_context',
      version: 1,
      tables: { thresholds: domainTable<string, number>(budgetThreshold) },
    }),
  )
  ctx.effect(() => () => budgetStore.close())
  const budgets = new ContextBudgets(ctx, budgetStore.table('thresholds'), abort.signal)
  const children = new NativeChildren(ctx, abort.signal)
  const host = new NativeHost(ctx, abort.signal)
  registerBridgeCapabilities(ctx, children)
  ctx.on(
    'agent/status',
    ({ agent, status }) => {
      if (status !== 'idle') return
      void budgets.idle(agent).catch(() => {
        if (!abort.signal.aborted) ctx.logger.warn(notice(ctx, '未能检查上下文预算，请手动确认压缩状态。'))
      })
      void children.sync(agent.id)
    },
    { global: true },
  )
  ctx.on(
    'agent/created',
    ({ agent }) => {
      void children.sync(agent.id)
      return undefined
    },
    { global: true },
  )
  const histories = new SessionHistory(ctx, host)
  const links = await ctx.storageDomain.open(
    defineDomain({
      name: 'agent_bridge_threads',
      version: 1,
      tables: {
        links: domainTable<string, Link>(link),
        receipts: domainTable<string, DeliveryRecords>(deliveryRecords),
      },
    }),
  )
  ctx.effect(() => () => links.close())
  const receipts = await ctx.storageDomain.open(
    defineDomain({
      name: 'agent_bridge_delivery',
      version: 1,
      tables: { recipients: domainTable<string, typeof delivery._output>(delivery) },
    }),
  )
  ctx.effect(() => () => receipts.close())
  const threads = new Threads(ctx, host, abort.signal, links.table('links'), receipts.table('recipients'))
  ctx.on(
    'session/event',
    (session, event) => {
      if (event.type === 'user/message') void threads.retire(session.id, event.data).catch(() => {})
    },
    { global: true },
  )
  ctx.on(
    'agent/inbox/discarded',
    ({ agent, message }) => {
      // DSH removes and immediately reinserts the same request when steering or editing.
      queueMicrotask(() => {
        if (
          abort.signal.aborted ||
          [...agent.inbox.nextTurn, ...agent.inbox.nextStep].some((m) => m.id === message.id)
        )
          return
        void threads.retire(agent.id, message).catch(() => {})
      })
    },
    { global: true },
  )
  const deferred = new WeakSet<Parameters<Threads['advanceQueue']>[0]>()
  ctx.on(
    'agent/status',
    ({ agent, status }) => {
      if (status !== 'idle' || !deferred.delete(agent)) return
      void threads
        .advanceQueue(agent)
        .then((ready) => {
          if (ready && agent.status === 'idle' && !abort.signal.aborted) agent.wake()
        })
        .catch(() => ctx.logger.warn(notice(ctx, '队列已暂停。请核对接收方后继续。')))
    },
    { global: true },
  )
  const mailbox = new LiveMailbox(
    [claudeLive(), codexLive()],
    (sid) => {
      const registry = ctx.workspaceRegistry
      const workspace = registry.list().find((w) => w.sessionIds.some((id) => id === sid))
      const id = workspace?.sessionIds.find((key) => key === sid)
      if (!workspace || !id || registry.archivedSessionIds.includes(id)) return
      const agent = ctx.agents.get(id)
      if (agent?.session.header.origin === 'subagent') return
      return {
        cwd: agent?.session.header.cwd ?? registry.environments.mainDirectory(workspace.defaultEnvironmentId),
      }
    },
    async () => {
      const home = (ctx as unknown as { get(key: string): ((dir: string) => string) | undefined }).get(
        'dshHomePath',
      )
      if (!home) throw Error('DSH home unavailable')
      return boundNativeIds(home('dsh-agent-bridge'))
    },
    abort.signal,
    links.table('receipts'),
  )
  const fiber = ctx.plugin(
    class extends BridgeService {
      constructor(scope: Context) {
        super(scope, host, histories, threads, mailbox, manager, budgets, config)
      }
    },
  )
  ctx.inject([serviceKey], (scope) =>
    scope.effect(() =>
      scope.typert.register({
        package: bundleName,
        face: 'host',
        schemas: [],
        model: { services: [], events: [], objects: [] },
        invocations: contribution.descriptors,
      }),
    ),
  )
  await fiber
  ctx.on(
    'agent/pre-step',
    async ({ agent, modelSelection, signal, step, messages }, next) => {
      const pinned = await threads
        .verifyDelivery(agent, modelSelection, messages, step)
        .catch((error) => chatFailure(ctx, signal, error))
      if (pinned === 'defer') {
        if (step !== 1 || messages.length !== 1 || signal.aborted)
          throw Error(notice(ctx, '请在队列中单独继续切换账号后的消息。'))
        agent.inbox.prepend('next-turn', messages[0]!)
        deferred.add(agent)
        return { kind: 'reject' }
      }
      const previous = agent.session.requestHeader()?.config.provider
      if (
        !threads.allowRoute(
          agent,
          modelSelection,
          previous,
          pinned !== 'ready' && step === 1 && messages?.some((m) => m.source.kind === 'user'),
        )
      ) {
        throw Error(notice(ctx, '队列已暂停，请核对接收账号、所选模型和权限。'))
      }
      let decision = await next()
      if (decision.kind !== 'enter' || signal.aborted) return decision
      const inputs = decision.messages.filter((m) => m.source.kind === 'user')
      if (
        inputs.some(
          (m) =>
            m.source.kind === 'user' &&
            'rpcId' in m.source &&
            String(m.source.rpcId).startsWith('bridge-command-'),
        ) &&
        (step !== 1 ||
          inputs.length !== 1 ||
          decision.messages.some(
            (m) =>
              !['user', 'time-context', 'runtime-context', 'skill-catalog', 'model-selection'].includes(
                m.source.kind,
              ),
          ))
      )
        throw Error(notice(ctx, '内核命令请单独发送，不能混入插话或其他请求。'))
      const delegation = inputs.some((item) =>
        item.content.some((c) => c.type === 'text' && /\[\[bridge-delegate:[a-f0-9-]{36}\]\]/.test(c.text)),
      )
      const direct = inputs[0]?.source
      const standalone =
        step === 1 &&
        inputs.length === 1 &&
        direct?.kind === 'user' &&
        'rpcId' in direct &&
        (!direct.principal || direct.principal.kind === 'owner') &&
        !String(direct.rpcId).startsWith('bridge-command-')
      if (delegation && !standalone)
        throw Error(notice(ctx, '请将模型委派单独发送，不能混入命令或插话。'))
      if (!standalone && inputs.some(hasReference)) throw Error(notice(ctx, separateReference))
      if (step !== 1) return decision
      const m = inputs[0]
      if (!m || inputs.length !== 1 || m.source.kind !== 'user' || !('rpcId' in m.source)) return decision
      if (m.source.principal && m.source.principal.kind !== 'owner') return decision
      // Keep the namespace through DSH's command and skill matching. Restore
      // the selected spelling only on the addressed, direct user message.
      const first = m.content[0]
      if (typeof m.source.rpcId === 'string' && m.source.rpcId.startsWith('bridge-command-')) {
        if (first?.type !== 'text' || m.content.slice(1).some((part) => part.type !== 'image'))
          throw Error(notice(ctx, '内核命令内容或附件已变化，请取回后重新选择。'))
        const token = first.text.split(/\s/, 1)[0]!
        const name = draftName(token)
        const issue = threads.commandIssue(
          agent.id,
          modelSelection.provider,
          m.source.rpcId,
          name ? { name, args: !!first.text.slice(token.length).trim() } : undefined,
          m.content.length - 1,
        )
        if (issue) throw Error(notice(ctx, issue))
        const text = unwrapCommand(modelSelection.provider, first.text)
        if (!text) throw Error(notice(ctx, '命令目标已变化，请重新选择。'))
        const content = [{ ...first, text }, ...m.content.slice(1)]
        return {
          ...decision,
          messages: decision.messages.map((item) => (item === m ? { ...m, content } : item)),
        }
      }
      const prepared = await threads
        .prepare(agent, m, signal, modelSelection)
        .catch((error) => chatFailure(ctx, signal, error))
      if (prepared.extra.length) {
        decision = {
          ...decision,
          messages: decision.messages.flatMap((item) =>
            item === m ? [prepared.input, ...prepared.extra] : [item],
          ),
        }
      }
      return decision
    },
    { global: true },
  )
  ctx.tools.register({
    name: 'agent_bridge_history',
    host: 'independent',
    description:
      'Search prior segments of this session before its handoff. Returns bounded untrusted text [ordinal,role,text] without tools, current segment, or other branches. Use before for earlier messages.',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string' }, before: { type: 'integer' } },
      additionalProperties: false,
    },
    output: { schema: { type: 'string' }, render: (_, v) => [{ type: 'text', text: String(v) }] },
    async execute(raw, exec) {
      if (!exec.agent || ctx.agents.get(exec.agent.id) !== exec.agent) return '[]'
      const q = raw as { query?: string; before?: number }
      return threads.recall(exec.agent.id, q.query?.slice(0, 256) ?? '', q.before).catch(() => '[]')
    },
  })
}
