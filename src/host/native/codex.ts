import { isAbsolute } from 'node:path'
import { z } from 'zod'
import type { NativeAccess, NativeLaunch } from '#bridge-acp'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { ContentBlock, ToolCall } from '@agentclientprotocol/sdk/unstable'
import { NativeSession, content, httpServers, toolOutput } from './session.ts'
import {
  failed,
  identifier,
  invalid,
  isPacket,
  items,
  NativeProcess,
  uuid,
  type Packet,
} from './transport.ts'

function accountIdentity(account?: Packet) {
  const routing = account?.workspaceRouting
  if (!identifier(account?.userId) || !identifier(routing?.chatgptAccountId)) return
  return createHash('sha256')
    .update(JSON.stringify([account.userId, routing.chatgptAccountId, routing.backendOrigin]))
    .digest('hex')
}

function tool(item: Packet): ToolCall | undefined {
  const id = item.id
  if (!identifier(id)) return
  switch (item.type) {
    case 'commandExecution':
      return {
        toolCallId: id,
        kind: 'execute',
        name: 'shell',
        title: 'Shell',
        rawInput: { command: item.command, cwd: item.cwd },
      }
    case 'fileChange':
      return {
        toolCallId: id,
        kind: 'edit',
        name: 'apply_patch',
        title: 'Apply patch',
        locations: items(item.changes)
          .filter((c) => identifier(c.path))
          .map((c) => ({ path: c.path })),
        rawInput: { changes: item.changes },
      }
    case 'mcpToolCall':
      if (!identifier(item.server) || !identifier(item.tool)) return
      return {
        toolCallId: id,
        kind: 'other',
        title: item.tool,
        name: item.tool,
        rawInput: { server: item.server, tool: item.tool, arguments: item.arguments },
        _meta: { is_mcp_tool_call: true },
      }
    case 'collabAgentToolCall':
      return {
        toolCallId: id,
        kind: 'other',
        name: item.tool,
        title: item.tool,
        rawInput: { prompt: item.prompt },
      }
    case 'webSearch':
      return {
        toolCallId: id,
        kind: 'search',
        name: 'web_search',
        title: 'Search',
        rawInput: { query: item.query },
      }
    case 'imageView':
      return {
        toolCallId: id,
        kind: 'read',
        name: 'view_image',
        title: 'View image',
        rawInput: { path: item.path },
      }
    default: {
      if (typeof item.type !== 'string' || !item.type.endsWith('ToolCall')) return
      const name = [item.tool, item.name, item.type].find(identifier)
      if (name) return { toolCallId: id, kind: 'other', name, title: name }
    }
  }
}

// Only express resource grants whose complete scope can be shown. Unknown
// fields, special globs and unresolved paths cannot be silently discarded.
const path = z
  .string()
  .max(4096)
  .refine((p) => isAbsolute(p) && !/[\x00-\x1f\x7f]/.test(p))
const paths = z.array(path).max(64).nullish()
const grant = z.strictObject({
  network: z.strictObject({ enabled: z.literal(true) }).nullish(),
  fileSystem: z
    .strictObject({
      read: paths,
      write: paths,
      globScanMaxDepth: z.int().nonnegative().optional(),
      entries: z
        .array(
          z.strictObject({
            access: z.enum(['read', 'write', 'deny']),
            path: z.strictObject({ type: z.literal('path'), path }),
          }),
        )
        .max(64)
        .optional(),
    })
    .nullish(),
})

const sandboxes = new Map<string, Packet>([
  ['readOnly', { type: 'readOnly', networkAccess: false }],
  [
    'workspaceWrite',
    {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  ],
  ['dangerFullAccess', { type: 'dangerFullAccess' }],
])
const approvals = ['untrusted', 'on-request', 'never']

export class CodexSession extends NativeSession {
  private childAnswers = new Map<string, string>()
  private baseline?: Packet
  private settings?: Packet
  private overridden = false
  private updated?: ReturnType<typeof Promise.withResolvers<void>>
  private observeSettings(settings: Packet) {
    this.settings = settings
    if (this.effort && settings.model === this.model && identifier(settings.reasoningEffort))
      this.resources({
        effort: { model: this.model, requested: this.effort, confirmed: settings.reasoningEffort },
      })
    const { approvalPolicy, sandboxPolicy } = settings
    this.actual = {}
    if (approvals.includes(approvalPolicy)) this.actual.approval = approvalPolicy
    if (
      isPacket(sandboxPolicy) &&
      sandboxes.has(sandboxPolicy.type) &&
      isDeepStrictEqual(sandboxPolicy, sandboxes.get(sandboxPolicy.type))
    )
      this.actual.sandbox = sandboxPolicy.type
    this.updated?.resolve()
  }
  protected override async setPermissions({ mode, approval, sandbox }: NativeAccess) {
    if (this.accountChanged) throw invalid()
    if (mode || (approval && !approvals.includes(approval)) || (sandbox && !sandboxes.has(sandbox)))
      throw invalid()
    if (!approval && !sandbox && !this.overridden) return
    const approvalPolicy = approval ?? this.baseline?.approvalPolicy
    const sandboxPolicy = sandbox ? sandboxes.get(sandbox) : this.baseline?.sandboxPolicy
    const check = () =>
      isDeepStrictEqual(this.settings?.approvalPolicy, approvalPolicy) &&
      isDeepStrictEqual(this.settings?.sandboxPolicy, sandboxPolicy)
    const override = !!(approval || sandbox)
    if (check()) {
      this.overridden = override
      return
    }
    this.overridden = true
    if (!this.baseline?.approvalPolicy || !isPacket(this.baseline.sandboxPolicy)) throw invalid()
    const receipt = (this.updated = Promise.withResolvers<void>())
    let timer: NodeJS.Timeout | undefined
    try {
      await this.pipe.rpc('thread/settings/update', {
        threadId: this.id,
        ...(!isDeepStrictEqual(this.settings?.approvalPolicy, approvalPolicy) && { approvalPolicy }),
        ...(!isDeepStrictEqual(this.settings?.sandboxPolicy, sandboxPolicy) && { sandboxPolicy }),
      })
      timer = setTimeout(() => receipt.reject(failed()), 3000)
      await receipt.promise
      if (this.accountChanged || !check()) throw failed()
      this.overridden = override
    } finally {
      this.updated = undefined
      clearTimeout(timer)
    }
  }
  private requests = new Map<string | number, { thread: string; cancel: AbortController }>()
  private turns = new Map<string, string>()
  private interrupted = new Set<string>()
  private streamed = new Set<string>()
  private tools = new Map<string, ToolCall>()
  private pendingReceipts = new Map<string, {
    kind: ToolCall['kind']
    observer: NonNullable<ReturnType<NonNullable<NativeLaunch['captureReceipt']>>>
    timer: NodeJS.Timeout
  }>()
  private retainReceipts(owner: string, turn: string) {
    const observer = this.launch.captureReceipt?.(owner)
    if (!observer) return
    for (const [key, call] of this.tools) {
      if (key !== JSON.stringify([owner, call.toolCallId])) continue
      this.tools.delete(key)
      const token = JSON.stringify([owner, turn, call.toolCallId])
      if (this.pendingReceipts.size >= 128) this.forgetReceipt(this.pendingReceipts.keys().next().value!)
      this.forgetReceipt(token)
      const timer = setTimeout(() => this.pendingReceipts.delete(token), 60_000).unref()
      this.pendingReceipts.set(token, { kind: call.kind, observer, timer })
    }
  }
  private forgetReceipt(token: string) {
    clearTimeout(this.pendingReceipts.get(token)?.timer)
    this.pendingReceipts.delete(token)
  }
  override close() {
    for (const token of this.pendingReceipts.keys()) this.forgetReceipt(token)
    return super.close()
  }
  private lastMessage?: string
  private accountChanged = false
  private accountMatches = false
  private compactItem?: string
  private baselineTokens?: number
  private threadTokens?: number
  async ready() {
    const { cwd, source, fork, cursor, servers, replay } = this.launch
    if ((source && !uuid(source)) || (cursor && !identifier(cursor))) throw invalid()
    this.pipe = new NativeProcess(
      this.launch.spawn(['app-server', '--listen', 'stdio://']),
      (p) => this.event(p),
      () => this.fail(),
    )
    await this.pipe.rpc('initialize', {
      clientInfo: { name: 'dsh_agent_bridge', title: 'DSH Agent Bridge', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    })
    this.pipe.send({ method: 'initialized' })
    const options: Packet = { cwd }
    if (servers.length)
      options.config = {
        mcp_servers: Object.fromEntries(
          httpServers(servers).map(({ name, url }) => [name, { url, enabled: true }]),
        ),
      }
    if (source) options.threadId = source
    if (cursor) options.lastTurnId = cursor
    if (fork) options.deferGoalContinuation = true
    const response = await this.pipe.rpc(
      fork ? 'thread/fork' : source ? 'thread/resume' : 'thread/start',
      options,
    )
    const thread = response.thread
    if (!uuid(thread?.id) || !identifier(response.model)) throw failed()
    this.id = thread.id
    if (source && !fork && this.id !== source) throw failed()
    if (fork && (this.id === source || (thread.forkedFromId && thread.forkedFromId !== source)))
      throw failed()
    const history = items(thread.turns)
    if (history.some((t) => t.status === 'inProgress')) throw failed()
    // Older servers can ignore lastTurnId. Never send a prompt to an
    // unverified fork or truncate the original thread as a fallback.
    if (cursor && history.at(-1)?.id !== cursor) throw failed()
    this.baseline = { approvalPolicy: response.approvalPolicy, sandboxPolicy: response.sandbox }
    this.observeSettings(this.baseline)
    this.accountChanged = false
    const readAccount = () => this.pipe.rpc('account/read', { refreshToken: false })
    const identity = await readAccount().catch(() => undefined)
    const recipient = accountIdentity(identity)
    // Codex can announce the initial account while the first read is pending.
    // Before accepting work, require a second, uninterrupted read of the same recipient.
    if (this.accountChanged) {
      if (!recipient || !identifier(identity?.workspaceRouting?.backendOrigin)) throw failed()
      this.accountChanged = false
      const verified = await readAccount()
      if (this.accountChanged || accountIdentity(verified) !== recipient) throw failed()
    }
    this.identity = recipient
    this.accountMatches =
      response.modelProvider === 'openai' &&
      identity?.workspaceRouting?.backendOrigin === 'https://chatgpt.com'
    this.model = response.model
    this.incompleteCatalog = true
    const inventory = new Map<string, Packet>()
    const cursors = new Set<string>()
    let cursorId: string | undefined
    for (;;) {
      const page = () => this.pipe.rpc('model/list', cursorId ? { cursor: cursorId } : {})
      const list = await page()
        .catch(page)
        .catch(() => undefined)
      if (!list || !Array.isArray(list.data)) break
      for (const item of items(list.data)) if (identifier(item.model)) inventory.set(item.model, item)
      if (list.nextCursor == null) {
        this.incompleteCatalog = !inventory.size
        break
      }
      if (!identifier(list.nextCursor) || cursors.has(list.nextCursor) || cursors.size >= 63) break
      cursorId = list.nextCursor
      cursors.add(cursorId)
    }
    this.models = [...inventory.values()]
      .filter((m) => identifier(m.model) && !m.hidden)
      .map((m) => ({
        value: m.model,
        ...(Array.isArray(m.inputModalities) && { images: m.inputModalities.includes('image') }),
        name: identifier(m.displayName) ? m.displayName : m.model,
        defaultEffort: items(m.supportedReasoningEfforts).some(
          (e) => identifier(e.reasoningEffort) && e.reasoningEffort === m.defaultReasoningEffort,
        )
          ? m.defaultReasoningEffort
          : undefined,
        efforts: items(m.supportedReasoningEfforts)
          .map((e) => e.reasoningEffort)
          .filter(identifier),
      }))
    if (!this.models.some((m) => m.value === this.model))
      this.models.unshift({ value: this.model, name: this.model })
    const model = this.models.find((m) => m.value === this.model)!
    this.effort = model.efforts?.includes(response.reasoningEffort)
      ? response.reasoningEffort
      : model.defaultEffort
    if (!fork && !source && !history.length) this.baselineTokens = 0
    if (replay) this.replay(history)
    this.catalog(cwd)
  }
  private replay(history: Packet[]) {
    for (const turn of history) {
      let last: string | undefined
      for (const item of items(turn.items)) {
        if (item.type === 'userMessage') {
          for (const block of items(item.content))
            if (block.type === 'text') this.text(block.text, item.id, this.id, true)
        } else if (item.type === 'agentMessage' && identifier(item.id)) {
          this.text(item.text, item.id)
          last = item.id
        }
      }
      if (last && turn.status === 'completed') this.cursor(turn.id, last)
    }
  }
  private inventoryGeneration = 0
  private catalog(cwd: string) {
    const generation = ++this.inventoryGeneration
    const compact = { name: 'compact', description: 'Compact this thread' }
    this.resources({ status: { skills: 'loading', hooks: 'loading', agents: 'loading', mcp: 'loading' } })
    this.commands([compact])
    const load = async (
      key: 'skills' | 'hooks' | 'agents' | 'mcp',
      method: string,
      params: Packet,
      read: (data: Packet) => { rows: unknown[]; partial?: boolean } | undefined,
    ) => {
      const data = await this.pipe.rpc(method, params).catch(() => undefined)
      if (generation !== this.inventoryGeneration) return
      const result = data && read(data)
      this.resources(
        result
          ? {
              [key]: result.rows,
              status: { [key]: result.partial ? 'partial' : 'ready' },
            }
          : { status: { [key]: 'unavailable' } },
      )
    }
    const workspace = (data: Packet) => {
      const rows = items(data.data)
      return rows.find((row) => row.cwd === cwd) ?? (rows.length === 1 && !rows[0]?.cwd ? rows[0] : undefined)
    }
    void load('skills', 'skills/list', { cwds: [cwd] }, (data) => {
      const row = workspace(data)
      if (!Array.isArray(row?.skills)) return
      const skills = items(row.skills).filter((s) => identifier(s.name) && s.enabled !== false)
      const counts = new Map<string, number>()
      for (const skill of skills) counts.set(skill.name, (counts.get(skill.name) ?? 0) + 1)
      this.commands([
        compact,
        ...skills.map((s) => ({
          name: '$' + s.name,
          _meta: {
            ...(['repo', 'user', 'system', 'admin'].includes(s.scope) && { 'dsh/skillSource': s.scope }),
            ...(counts.get(s.name)! > 1 && { 'dsh/ambiguousSkill': true }),
          },
          description: typeof s.description === 'string' ? s.description : s.name,
        })),
      ])
      return {
        rows: skills.map((s) =>
          counts.get(s.name)! > 1 && ['repo', 'user', 'system', 'admin'].includes(s.scope)
            ? s.name + ' (' + s.scope + ')' : s.name),
        partial: !!row.errors?.length || skills.length >= 512,
      }
    })
    void load('mcp', 'mcpServerStatus/list', { threadId: this.id }, (data) => {
      if (!Array.isArray(data.data)) return
      return {
        rows: items(data.data).map((s) => ({
          name: s.name,
          status: s.runtimeStatus ?? 'unknown',
          ...(isPacket(s.tools) && { tools: Object.keys(s.tools) }),
        })),
        partial: !!data.nextCursor,
      }
    })
    void load('hooks', 'hooks/list', { cwds: [cwd] }, (data) => {
      const row = workspace(data)
      if (!Array.isArray(row?.hooks)) return
      return { rows: items(row.hooks).map((h) => h.eventName ?? h.event), partial: !!row.errors?.length }
    })
    void load('agents', 'config/read', { includeLayers: false, cwd }, (data) => {
      const roles = data.config?.agents
      if (isPacket(roles)) return { rows: Object.keys(roles).filter((k) => isPacket(roles[k])) }
    })
  }
  private inputs(blocks: ContentBlock[]) {
    return blocks
      .map(content)
      .map((block) =>
        typeof block === 'string'
          ? { type: 'text', text: block, text_elements: [] }
          : { type: 'image', url: 'data:' + block.mimeType + ';base64,' + block.data },
      )
  }
  async steer(blocks: ContentBlock[], dispatch: () => void | false) {
    const expectedTurnId = this.turns.get(this.id)
    if (this.accountChanged || !this.turn || this.turn.controller.signal.aborted || this.turn.compact || !expectedTurnId || this.requests.size) return 'promptRequired' as const
    const input = this.inputs(blocks)
    if (dispatch() === false) return 'promptRequired' as const
    const receipt = await this.pipe.rpc('turn/steer', { threadId: this.id, expectedTurnId, input })
    if (receipt.turnId !== expectedTurnId) throw failed()
    return 'injected' as const
  }
  protected async start(blocks: ContentBlock[]) {
    if (this.accountChanged) return this.blocked('auth')
    const threadId = this.id
    this.lastMessage = undefined
    this.streamed.clear()
    this.tools.clear()
    this.interrupted.clear()
    this.threadTokens = undefined
    this.compactItem = undefined
    const manualCompact =
      blocks.length === 1 && blocks[0]?.type === 'text' && blocks[0].text.trim() === '/compact'
    if (manualCompact) {
      this.compact('in_progress')
      await this.pipe.rpc('thread/compact/start', { threadId })
      return
    }
    const input = this.inputs(blocks)
    const turn = this.turn
    if (this.effort) this.resources({ effort: { model: this.model, requested: this.effort } })
    const response = await this.pipe.rpc('turn/start', {
      threadId,
      input,
      model: this.model,
      effort: this.effort,
    })
    if (turn === this.turn) this.started(threadId, response.turn?.id)
  }
  private started(thread: string, id: string) {
    const previous = this.turns.get(thread)
    if (!identifier(id) || (previous && previous !== id)) throw failed()
    this.turns.set(thread, id)
    if (thread === this.id && this.turn?.controller.signal.aborted)
      void this.cancel(thread).catch(() => this.close())
  }
  async cancel(threadId: string) {
    if (threadId === this.id) this.turn?.controller.abort()
    const turnId = this.turns.get(threadId)
    if (!turnId || this.interrupted.has(turnId)) return
    this.interrupted.add(turnId)
    await this.pipe.rpc('turn/interrupt', { threadId, turnId })
  }
  private current(p: Packet) {
    return this.owns(p.threadId) && identifier(p.turnId) && this.turns.get(p.threadId) === p.turnId
  }
  private async approval(method: string, p: Packet, signal: AbortSignal) {
    const current = !this.accountChanged && this.current(p) && !!this.turn
    const id = p.itemId
    if (method === 'item/permissions/requestApproval') {
      const denied = { permissions: {}, scope: 'turn' }
      if (!current || !identifier(id)) return denied
      const checked = grant.safeParse(p.permissions)
      if (!checked.success || !identifier(p.cwd) || !isAbsolute(p.cwd)) {
        this.resources({ permissionIssue: 'unsupported' })
        return denied
      }
      const { network, fileSystem } = checked.data
      if (!network && !fileSystem?.entries?.length && !fileSystem?.read?.length && !fileSystem?.write?.length)
        return denied
      const permissions = { ...(network && { network }), ...(fileSystem && { fileSystem }) }
      const selected = await this.decide(
        {
          toolCallId: id,
          name: 'request_permissions',
          title: this.translate('Codex · 额外权限申请', 'Codex · Additional permissions'),
          kind: 'other',
          _meta: { 'dsh/manualApproval': true },
          rawInput: {
            thread: p.threadId,
            environment: p.environmentId,
            cwd: p.cwd,
            reason: p.reason,
            permissions,
          },
        },
        p.threadId,
        [
          { optionId: 'turn', name: this.translate('本轮允许', 'Allow for this turn'), kind: 'allow_once' },
          {
            optionId: 'session',
            name: this.translate('本会话允许', 'Allow for this session'),
            kind: 'allow_always',
          },
          { optionId: 'no', name: this.translate('拒绝', 'Deny'), kind: 'reject_once' },
        ],
        signal,
      )
      if (!this.current(p) || (selected !== 'turn' && selected !== 'session')) return denied
      return { permissions, scope: selected }
    }
    if (method === 'item/tool/requestUserInput') {
      const qs = items(p.questions)
      if (!current || !qs.length || qs.some((q) => !identifier(q.id) || q.isSecret)) return { answers: {} }
      const result = await this.questions(p.threadId, id, 'Codex', qs, signal)
      return {
        answers:
          result && this.current(p)
            ? Object.fromEntries(qs.map((q, i) => [q.id, { answers: result[i] }]))
            : {},
      }
    }
    if (method === 'mcpServer/elicitation/request') {
      // Codex does not include itemId on this callback. An unambiguous,
      // still-live match is required before a one-time approval. Never
      // translate a general form or a durable allow rule into a tool grant.
      if (p._meta?.codex_approval_kind === 'mcp_tool_call') {
        const name = p._meta.tool_name
        const matches = [...this.tools.values()].filter((call) => {
          const raw = call.rawInput
          return (
            this.tools.get(JSON.stringify([p.threadId, call.toolCallId])) === call &&
            call._meta?.is_mcp_tool_call === true &&
            isPacket(raw) &&
            raw.server === p.serverName &&
            raw.tool === name &&
            isDeepStrictEqual(raw.arguments, p._meta.tool_params)
          )
        })
        const call = matches.length === 1 ? matches[0] : undefined
        if (
          current &&
          call &&
          p.mode === 'form' &&
          p.message === 'Allow the ' + p.serverName + ' MCP server to run tool "' + name + '"?' &&
          isDeepStrictEqual(p.requestedSchema, { type: 'object', properties: {} }) &&
          (await this.allow(call, p.threadId, signal)) &&
          this.current(p) &&
          this.tools.get(JSON.stringify([p.threadId, call.toolCallId])) === call
        )
          return { action: 'accept', content: {}, _meta: null }
        return { action: 'decline', content: null, _meta: null }
      }
      const result =
        current && p.mode === 'form' && isPacket(p.requestedSchema)
          ? await this.ask(p.threadId, undefined, p.message, p.requestedSchema, signal)
          : undefined
      return result && this.current(p)
        ? { action: 'accept', content: result, _meta: null }
        : { action: 'decline', content: null, _meta: null }
    }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (!current || !identifier(id)) return { decision: 'decline' }
      if (
        p.availableDecisions != null &&
        (!Array.isArray(p.availableDecisions) ||
          !p.availableDecisions.some((d) => d === 'accept' || d === 'acceptForSession'))
      ) {
        this.resources({ permissionIssue: 'unsupported' })
        return { decision: 'decline' }
      }
      const call = this.tools.get(JSON.stringify([p.threadId, id]))
      const shell = method === 'item/commandExecution/requestApproval'
      if (
        (!call && !(shell && identifier(p.command))) ||
        (call && call.kind !== (shell ? 'execute' : 'edit'))
      )
        return { decision: 'decline' }
      const toolCall: ToolCall = {
        ...(call ?? { toolCallId: id, kind: 'execute', name: 'shell', title: 'Shell' }),
        rawInput: {
          ...(isPacket(call?.rawInput) ? call.rawInput : {}),
          ...(p.command && { command: p.command }),
          ...(p.cwd && { cwd: p.cwd }),
          reason: p.reason,
          grantRoot: p.grantRoot,
          additionalPermissions: p.additionalPermissions,
          networkApprovalContext: p.networkApprovalContext,
        },
      }
      if (p.grantRoot != null && (!path.safeParse(p.grantRoot).success || shell)) {
        this.resources({ permissionIssue: 'unsupported' })
        return { decision: 'decline' }
      }
      const session = shell
        ? p.availableDecisions?.includes('acceptForSession') === true
        : p.grantRoot != null
      if (session) {
        const once = shell && p.availableDecisions.includes('accept')
        const selected = await this.decide(
          { ...toolCall, _meta: { ...toolCall._meta, 'dsh/manualApproval': true } },
          p.threadId,
          [
            ...(once
              ? [
                  {
                    optionId: 'yes',
                    kind: 'allow_once' as const,
                    name: this.translate('仅允许一次', 'Allow once'),
                  },
                ]
              : []),
            {
              optionId: 'session',
              kind: 'allow_always',
              name: this.translate('本会话允许', 'Allow for this session'),
            },
            { optionId: 'no', kind: 'reject_once', name: this.translate('拒绝', 'Deny') },
          ],
          signal,
        )
        if (!this.current(p)) return { decision: 'decline' }
        return {
          decision: selected === 'session' ? 'acceptForSession' : selected === 'yes' ? 'accept' : 'decline',
        }
      }
      const ok = await this.allow(toolCall, p.threadId, signal)
      return { decision: ok && this.current(p) ? 'accept' : 'decline' }
    }
    // No token refresh, arbitrary host function calls or legacy auto-approvals.
    return undefined
  }
  private childStatus(owner: string, item: Packet) {
    if (item.type === 'subAgentActivity' && identifier(item.agentThreadId)) {
      const id = item.agentThreadId
      this.child(
        id,
        item.agentPath ?? 'Agent',
        undefined,
        item.kind === 'completed' ? 'end_turn' : item.kind === 'interrupted' ? 'cancelled' : 'running',
        this.turns.has(id),
        owner,
      )
    }
    if (item.type !== 'collabAgentToolCall' || item.senderThreadId !== owner) return
    for (const id of Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds : []) {
      if (!uuid(id) || id === owner || id === this.id) continue
      const state = item.agentsStates?.[id]
      if (!this.childIds.has(id)) this.child(id, item.tool, item.prompt, 'running', false, owner)
      if (this.childIds.get(id) !== owner) continue
      if (state?.message && !this.streamed.has(id)) this.text(state.message, item.id, id)
      const status = state?.status
      this.child(
        id,
        item.tool,
        item.prompt,
        status === 'completed'
          ? 'end_turn'
          : ['errored', 'notFound'].includes(status)
            ? 'error'
            : ['interrupted', 'shutdown'].includes(status)
              ? 'cancelled'
              : 'running',
        this.turns.has(id),
        owner,
        {
          result: status === 'completed' ? state?.message : undefined,
          returned: status === 'completed',
          model: item.model,
        },
      )
    }
  }
  private item(owner: string, item: Packet, complete: boolean) {
    if (!identifier(item.id)) return
    this.childStatus(owner, item)
    const key = JSON.stringify([owner, item.id])
    if (item.type === 'agentMessage' && complete) {
      if (!this.streamed.has(key)) this.text(item.text, item.id, owner)
      if (owner === this.id) this.lastMessage = item.id
      else {
        this.streamed.add(owner)
        if (item.phase === 'final_answer' && typeof item.text === 'string')
          this.childAnswers.set(owner, item.text)
      }
    }
    if (item.type === 'contextCompaction' && owner === this.id) {
      if (this.compactItem && this.compactItem !== item.id) return
      this.compactItem = item.id
      this.compact('in_progress')
      if (complete) {
        this.compact(
          item.status === 'failed' || item.error
            ? 'failed'
            : item.status === 'cancelled'
              ? 'cancelled'
              : 'completed',
        )
        this.compactItem = undefined
      }
    }
    const call = tool(item)
    if (!call) return
    if (!this.tools.has(key)) {
      this.update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' }, owner)
      this.tools.set(key, call)
    }
    if (complete) {
      this.update(this.receipt(item), owner)
      this.tools.delete(key)
    }
  }
  private receipt(item: Packet) {
    const failed =
      item.status === 'failed' ||
      !!item.error ||
      item.success === false ||
      item.result?.isError === true ||
      (Number.isInteger(item.exitCode) && item.exitCode !== 0)
    const succeeded =
      item.status === 'completed' ||
      item.success === true ||
      item.result?.isError === false ||
      item.exitCode === 0
    const outcome =
      item.status === 'declined'
        ? 'rejected'
        : ['cancelled', 'interrupted'].includes(item.status)
          ? 'cancelled'
          : !failed && !succeeded
            ? 'unknown'
            : undefined
    const error = outcome || failed
    return {
      sessionUpdate: 'tool_call_update',
      toolCallId: item.id,
      status: error ? 'failed' : 'completed',
      ...(outcome && { _meta: { 'dsh/outcome': outcome } }),
      rawOutput:
        item.type === 'commandExecution'
          ? { output: item.aggregatedOutput, exitCode: item.exitCode, durationMs: item.durationMs }
          : toolOutput(item.result?.content, item.type === 'mcpToolCall' ? item.result : undefined),
    } as const
  }
  private event(m: Packet) {
    if (!identifier(m.method) || !isPacket(m.params)) return
    const p = m.params,
      id = p.threadId
    if (m.id !== undefined) {
      if (this.requests.has(m.id) || this.requests.size >= 128) throw failed()
      const row = { thread: id, cancel: new AbortController() }
      this.requests.set(m.id, row)
      void this.approval(m.method, p, row.cancel.signal)
        .then((result) => {
          if (this.requests.get(m.id) !== row) return
          this.requests.delete(m.id)
          this.pipe.send(
            result
              ? { id: m.id, result }
              : { id: m.id, error: { code: -32601, message: 'Unsupported request' } },
          )
        })
        .catch(() => this.close())
      return
    }
    if (
      this.id &&
      (m.method === 'skills/changed' || (id === this.id && m.method === 'mcpServer/startupStatus/updated'))
    )
      this.catalog(this.launch.cwd)
    if (m.method === 'account/updated') {
      this.accountChanged = true
      this.identity = undefined
      this.accountMatches = false
      for (const pending of this.requests.values()) pending.cancel.abort('expired')
    }
    if (this.accountMatches && m.method === 'account/rateLimits/updated' && p.rateLimits?.limitId === 'codex')
      this.limits(items([p.rateLimits.primary, p.rateLimits.secondary]))
    if (m.method === 'serverRequest/resolved') {
      const pending = this.requests.get(p.requestId)
      if (pending && pending.thread === id) {
        this.requests.delete(p.requestId)
        pending.cancel.abort('withdrawn')
      }
      return
    }
    if (id === this.id && m.method === 'thread/settings/updated' && isPacket(p.threadSettings))
      return this.observeSettings(p.threadSettings)
    if (m.method === 'item/completed' && isPacket(p.item) && !this.current(p)) {
      const token = JSON.stringify([id, p.turnId, p.item.id])
      const pending = this.pendingReceipts.get(token)
      if (!pending || pending.kind !== tool(p.item)?.kind) return
      const update = this.receipt(p.item)
      if (update._meta?.['dsh/outcome'] === 'unknown') return
      this.forgetReceipt(token)
      pending.observer({ sessionId: id, update })
      return
    }
    if (!this.owns(id) || (!this.turn && id === this.id)) return
    if (m.method === 'turn/started') {
      this.started(id, p.turn?.id)
      if (id !== this.id) this.child(id, 'Agent', undefined, 'running', true)
      return
    }
    if (m.method === 'turn/completed') {
      const turn = p.turn
      if (!identifier(turn?.id) || this.turns.get(id) !== turn.id) return
      this.retainReceipts(id, turn.id)
      this.turns.delete(id)
      const state =
        turn.status === 'completed' ? 'end_turn' : turn.status === 'interrupted' ? 'cancelled' : 'error'
      if (id !== this.id) {
        this.child(id, 'Agent', undefined, state, false, undefined, { result: this.childAnswers.get(id) })
        this.childAnswers.delete(id)
        return
      }
      const thread = this.threadTokens
      const baseline = this.baselineTokens
      this.baselineTokens = thread
      if (thread !== undefined)
        this.resources({
          consumption: {
            thread,
            ...(baseline !== undefined && thread >= baseline && { turn: thread - baseline }),
          },
        })
      if (state === 'error') {
        const code = turn.error?.codexErrorInfo
        if (code === 'unauthorized') return this.blocked('auth')
        if (code === 'rateLimitExceeded') return this.blocked('rate')
        if (
          [
            'usageLimitExceeded',
            'apiKeySpendLimitExceeded',
            'projectSpendLimitExceeded',
            'organizationSpendLimitExceeded',
          ].includes(code)
        )
          return this.blocked('quota')
        throw failed()
      }
      if (state === 'end_turn' && this.lastMessage) this.cursor(turn.id, this.lastMessage)
      this.finish({ stopReason: state })
      return
    }
    if (!this.current(p)) return
    switch (m.method) {
      case 'item/agentMessage/delta':
        if (!identifier(p.itemId) || typeof p.delta !== 'string') break
        this.streamed.add(JSON.stringify([id, p.itemId]))
        this.text(p.delta, p.itemId, id)
        if (id === this.id) this.lastMessage = p.itemId
        else this.streamed.add(id)
        break
      case 'item/started':
      case 'item/completed':
        if (isPacket(p.item)) this.item(id, p.item, m.method === 'item/completed')
        break
      case 'thread/tokenUsage/updated':
        if (id === this.id) {
          const total = p.tokenUsage?.total?.totalTokens
          this.threadTokens = Number.isSafeInteger(total) && total >= 0 ? total : undefined
          this.usage(p.tokenUsage?.last?.totalTokens, p.tokenUsage?.modelContextWindow)
        }
        break
      case 'thread/compacted':
        if (id === this.id && this.turn?.compact) this.compact('completed')
        break
    }
  }
}
