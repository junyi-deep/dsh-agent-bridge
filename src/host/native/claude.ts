import type { NativeAccess } from '#bridge-acp'
import { createHash, randomUUID } from 'node:crypto'
import type { ContentBlock, ToolCall, ToolKind } from '@agentclientprotocol/sdk/unstable'
import { NativeSession, type Model, content, httpServers, toolOutput } from './session.ts'
import {
  failed,
  identifier,
  invalid,
  isPacket,
  items,
  NativeProcess,
  strings,
  uuid,
  type Packet,
} from './transport.ts'

const kinds = new Map<string, ToolKind>([
  ['Read', 'read'],
  ['Write', 'edit'],
  ['Edit', 'edit'],
  ['MultiEdit', 'edit'],
  ['Bash', 'execute'],
  ['PowerShell', 'execute'],
  ['Glob', 'search'],
  ['Grep', 'search'],
  ['WebSearch', 'search'],
  ['WebFetch', 'fetch'],
  ['ExitPlanMode', 'switch_mode'],
])
function tool(id: string, name: string, input: Packet): ToolCall {
  return {
    toolCallId: id,
    title: name,
    name,
    kind: kinds.get(name) ?? 'other',
    rawInput: input,
    _meta: { claudeCode: { toolName: name } },
    ...(typeof input.file_path === 'string' && { locations: [{ path: input.file_path }] }),
  }
}
type Child = { id: string; owner: string; title: string; task: string; native?: string; output?: boolean }

export class ClaudeSession extends NativeSession {
  private requests = new Map<string, AbortController>()
  private denied = new Set<string>()
  private toolOwners = new Map<string, string>()
  private children = new Map<string, Child>()
  private streams = new Map<string, { id: string; streamed: boolean }>()
  private lastMessage?: { id: string; uuid: string }
  private visible = false
  private used?: number
  private rejection?: 'auth' | 'rate' | 'billing'
  private measured = new Map<string, number>()
  private lastCounters?: number[]

  override nativePermissions() {
    return { ...super.nativePermissions(), bypassAvailable: this.launch.allowBypass === true }
  }
  private beforePlan?: string
  private initialMode?: string
  private overridden = false
  private observeMode(mode: unknown) {
    if (mode === 'plan' && this.actual.mode !== 'plan')
      this.beforePlan = this.actual.mode === 'bypassPermissions' ? undefined : this.actual.mode
    if (
      typeof mode === 'string' &&
      ['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode)
    )
      this.actual = { mode }
    else this.actual = {}
  }
  protected override async setPermissions(choice: NativeAccess) {
    if (choice.approval || choice.sandbox) throw invalid()
    if (!choice.mode && !this.overridden) return
    const mode = choice.mode ?? this.initialMode
    if (
      !mode ||
      !this.initialMode ||
      !['default', 'plan', 'acceptEdits', 'auto', 'dontAsk', 'bypassPermissions'].includes(mode)
    )
      throw invalid()
    this.overridden = true
    if (mode !== this.actual.mode) {
      const result = await this.pipe.control('set_permission_mode', { mode })
      this.observeMode(result.mode)
      if (this.actual.mode !== mode) throw failed()
    }
    this.overridden = !!choice.mode
  }
  async ready() {
    const { source, fork, cursor, servers } = this.launch
    if ((source && !uuid(source)) || (cursor && !uuid(cursor))) throw invalid()
    this.id = !fork && source ? source : randomUUID()
    const args = [
      '--print',
      '--verbose',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--include-partial-messages',
      '--permission-prompt-tool',
      'stdio',
    ]
    // This opt-in only makes a subsequent explicit switch possible. The
    // session still starts with its own settings and must confirm the mode.
    if (this.launch.allowBypass) args.push('--allow-dangerously-skip-permissions')
    if (source) args.push('--resume', source)
    if (fork) args.push('--fork-session')
    if (cursor) args.push('--resume-session-at', cursor)
    if (!source || fork) args.push('--session-id', this.id)
    this.pipe = new NativeProcess(
      this.launch.spawn(args),
      (p) => this.event(p),
      () => this.fail(),
    )
    const init = await this.pipe.control('initialize')
    if (init.work_in_flight === true || init.work_in_flight?.busy) throw failed()
    if (identifier(init.account?.email) && identifier(init.account?.organization))
      this.identity = createHash('sha256')
        .update(JSON.stringify([init.account.email, init.account.organization]))
        .digest('hex')
    this.observeMode(init.current_permission_mode)
    this.initialMode = this.actual.mode
    this.models = items(init.models)
      .filter((m) => identifier(m.value))
      .map((m) => ({
        value: m.value,
        name: identifier(m.displayName) ? m.displayName : m.value,
        efforts:
          m.supportsEffort === true ? [...new Set(strings(m.supportedEffortLevels).filter(identifier))] : [],
      }))
    if (!this.models.length) this.models.push({ value: 'default', name: 'Claude Code' })
    const model = this.models.find((m) => m.value === 'default') ?? this.models[0]!
    this.model = model.value
    this.effort = await this.currentEffort(model)
    if (servers.length) {
      // Dynamic leases travel over the private pipe. Do not persist their URLs
      // in project settings or expose them in process listings.
      const entries = httpServers(servers).map(({ name, url }) => [name, { type: 'http', url }])
      const result = await this.pipe.control('mcp_set_servers', { servers: Object.fromEntries(entries) })
      if (Object.keys(result.errors ?? {}).length) throw failed()
    }
    this.commands(
      items(init.commands)
        .filter((c) => identifier(c.name))
        .map((c) => ({
          name: c.name,
          description: typeof c.description === 'string' ? c.description : c.name,
          ...(identifier(c.argumentHint) && { input: { hint: c.argumentHint } }),
        })),
    )
    if (Array.isArray(init.agents)) this.resources({ agents: items(init.agents).map((a) => a.name) })
  }
  private async currentEffort(model: Model): Promise<string | undefined> {
    if (!model.efforts?.length) return
    const settings = await this.pipe.control('get_settings').catch(() => undefined)
    const value = settings?.applied?.effort
    return model.efforts.includes(value) ? value : undefined
  }
  protected override async selectModel(model: Model) {
    await this.pipe.control('set_model', { model: model.value })
    return this.currentEffort(model)
  }
  protected override async selectEffort(value: string) {
    const before = await this.pipe.control('get_settings')
    if (!identifier(before.applied?.effort)) throw invalid()
    // A lone effortLevel also disables an active ultracode workflow on some CLIs.
    const keepWorkflow = before.applied.ultracodeRequested === true
    const apply = (level: string) =>
      this.pipe.control('apply_flag_settings', {
        settings: { effortLevel: level, ...(keepWorkflow && { ultracode: true }) },
      })
    const read = async () => {
      const after = await this.pipe.control('get_settings').catch(() => undefined)
      return after &&
        (!keepWorkflow || after.applied?.ultracodeRequested) &&
        identifier(after.applied?.effort)
        ? after.applied.effort
        : undefined
    }
    this.resources({ effort: { model: this.model, requested: value } })
    const accepted = await apply(value).then(
      () => true,
      () => false,
    )
    let confirmed = await read()
    if ((!accepted || confirmed !== value) && confirmed !== before.applied.effort) {
      await apply(before.applied.effort).catch(() => undefined)
      confirmed = await read()
    }
    this.resources({ effort: { model: this.model, requested: value, ...(confirmed && { confirmed }) } })
    if (!accepted || confirmed !== value) {
      this.effort = confirmed
      if (confirmed !== before.applied.effort)
        this.update({ sessionUpdate: 'config_option_update', configOptions: this.configOptions })
      throw failed()
    }
  }
  protected async start(blocks: ContentBlock[]) {
    this.streams.clear()
    this.toolOwners.clear()
    this.denied.clear()
    this.lastMessage = undefined
    this.visible = false
    this.used = undefined
    this.measured.clear()
    this.lastCounters = undefined
    this.rejection = undefined
    const parts = blocks
      .map(content)
      .map((block) =>
        typeof block === 'string'
          ? { type: 'text', text: block }
          : { type: 'image', source: { type: 'base64', media_type: block.mimeType, data: block.data } },
      )
    this.pipe.send({
      type: 'user',
      session_id: this.id,
      parent_tool_use_id: null,
      message: { role: 'user', content: parts },
    })
  }
  async cancel(id: string) {
    if (id !== this.id) {
      const child = [...this.children.values()].find((c) => c.id === id)
      if (child?.native) await this.pipe.control('stop_task', { task_id: child.native })
      return
    }
    if (this.turn && !this.turn.controller.signal.aborted) {
      this.turn.controller.abort()
      await this.pipe.control('interrupt')
    }
  }
  private async permission(request: Packet, cancel: AbortSignal) {
    const denied = { behavior: 'deny', message: 'Permission was not granted.' }
    if (request.subtype === 'elicitation') {
      const result =
        request.mode !== 'url' && isPacket(request.requested_schema)
          ? await this.ask(this.id, undefined, request.message, request.requested_schema, cancel)
          : undefined
      return result ? { action: 'accept', content: result } : { action: 'decline' }
    }
    if (
      request.subtype !== 'can_use_tool' ||
      !identifier(request.tool_use_id) ||
      !identifier(request.tool_name) ||
      !isPacket(request.input)
    )
      return denied
    const { tool_use_id: id, tool_name: name, input } = request
    const child = request.agent_id && [...this.children.values()].find((c) => c.native === request.agent_id)
    const seen = this.toolOwners.get(id)
    // A child request cannot silently acquire the parent session's authority.
    if (request.agent_id && !child && (!seen || seen === this.id)) return denied
    const owner = seen ?? child?.id ?? this.id
    if (
      !owner ||
      (child && child.id !== owner) ||
      (owner !== this.id && ![...this.children.values()].some((c) => c.id === owner))
    )
      return denied
    if (name === 'ExitPlanMode') {
      if (
        owner !== this.id ||
        typeof input.plan !== 'string' ||
        !input.plan.trim() ||
        this.actual.mode !== 'plan'
      )
        return denied
      const mode = this.beforePlan ?? 'default'
      const choice = await this.decide(
        {
          ...tool(id, name, { ...input, afterApproval: mode }),
          _meta: { 'dsh/manualApproval': true },
          title: this.translate('Claude Code · 审核计划', 'Claude Code · Review plan'),
        },
        owner,
        [
          {
            optionId: 'yes',
            kind: 'allow_once',
            name: this.translate('批准计划 · ', 'Approve plan · ') + mode,
          },
          { optionId: 'revise', kind: 'reject_once', name: this.translate('请求修改', 'Request changes') },
          { optionId: 'no', kind: 'reject_once', name: this.translate('拒绝', 'Deny') },
        ],
        cancel,
      )
      if (choice === 'revise') {
        const result = await this.ask(
          owner,
          id,
          'Claude Code',
          {
            type: 'object',
            properties: {
              revision: {
                type: 'string',
                title: this.translate('修改意见', 'Requested plan changes'),
                maxLength: 8192,
              },
            },
            required: ['revision'],
          },
          cancel,
        )
        if (typeof result?.revision === 'string' && result.revision.trim())
          return { behavior: 'deny', message: result.revision }
      }
      if (choice !== 'yes' || this.actual.mode !== 'plan' || cancel.aborted) return denied
      return {
        behavior: 'allow',
        updatedInput: input,
        updatedPermissions: [{ type: 'setMode', mode, destination: 'session' }],
      }
    }
    if (name === 'AskUserQuestion') {
      const questions = items(input.questions)
      if (!questions.length || questions.length > 16) return denied
      const result = await this.questions(owner, id, 'Claude Code', questions, cancel)
      if (!result) return denied
      const answers = Object.fromEntries(questions.map((q, i) => [q.question, result[i]!.join(', ')]))
      return { behavior: 'allow', updatedInput: { ...input, answers } }
    }
    return (await this.allow(tool(id, name, input), owner, cancel))
      ? { behavior: 'allow', updatedInput: input }
      : denied
  }
  private control(m: Packet) {
    if (!identifier(m.request_id) || !isPacket(m.request) || this.requests.has(m.request_id)) throw failed()
    const request = new AbortController()
    this.requests.set(m.request_id, request)
    void this.permission(m.request, request.signal)
      .then((response) => {
        if (this.requests.get(m.request_id) !== request) return
        this.requests.delete(m.request_id)
        if ('behavior' in response && response.behavior === 'deny' && identifier(m.request.tool_use_id))
          this.denied.add(m.request.tool_use_id)
        this.pipe.send({
          type: 'control_response',
          response: { subtype: 'success', request_id: m.request_id, response },
        })
      })
      .catch(() => this.close())
  }
  private childResult(key: string, row: Child, status: string, text?: string) {
    if (!row.output && text) this.text(text, key, row.id)
    this.child(
      row.id,
      row.title,
      row.task,
      status === 'completed' ? 'end_turn' : ['cancelled', 'stopped'].includes(status) ? 'cancelled' : 'error',
      false,
      row.owner,
      { result: text, returned: true },
    )
    this.children.delete(key)
  }
  private system(m: Packet) {
    if ((m.subtype === 'status' || m.subtype === 'init') && 'permissionMode' in m)
      this.observeMode(m.permissionMode)
    switch (m.subtype) {
      case 'init':
        this.resources({
          ...(Array.isArray(m.agents) && { agents: strings(m.agents) }),
          ...(Array.isArray(m.skills) && { skills: strings(m.skills) }),
          ...(Array.isArray(m.mcp_servers) && {
            mcp: items(m.mcp_servers).map(({ name, status }) => ({ name, status })),
          }),
        })
        break
      case 'hook_started':
        this.resources({ hookEvent: m.hook_event })
        break
      case 'status':
        if (m.status === 'compacting') this.compact('in_progress')
        break
      case 'compact_boundary':
        this.used = undefined
        this.compact('in_progress')
        this.compact('completed')
        break
      case 'task_started': {
        const child = this.children.get(m.tool_use_id)
        if (child && identifier(m.task_id)) {
          child.native = m.task_id
          this.child(child.id, child.title, child.task, 'running', true, child.owner)
        }
        break
      }
      case 'task_notification':
        for (const [key, child] of this.children)
          if (child.native && child.native === m.task_id) this.childResult(key, child, m.status, m.summary)
    }
  }
  private output(owner: string, text: string, id: string) {
    if (typeof text !== 'string' || !text) return
    if (owner === this.id) this.visible = true
    else for (const row of this.children.values()) if (row.id === owner) row.output = true
    this.text(text, id, owner)
  }
  private assistant(m: Packet, owner: string) {
    const message = m.message
    if (owner === this.id && m.error) {
      if (m.error === 'authentication_failed') this.rejection = 'auth'
      if (m.error === 'rate_limit') this.rejection = 'rate'
      if (m.error === 'billing_error') this.rejection = 'billing'
    }
    if (!isPacket(message) || m.error) return
    const stream = this.streams.get(owner)
    const id = identifier(message.id) ? message.id : (stream?.id ?? randomUUID())
    if (owner === this.id && isPacket(message.usage)) {
      const u = message.usage
      const tokens = [
        u.input_tokens,
        u.output_tokens,
        u.cache_creation_input_tokens,
        u.cache_read_input_tokens,
      ]
      const reported = tokens.filter((n) => n !== undefined)
      this.used =
        reported.length >= 2 &&
        u.input_tokens !== undefined &&
        u.output_tokens !== undefined &&
        reported.every((n) => Number.isSafeInteger(n) && n >= 0)
          ? reported.reduce((a, b) => a + b)
          : undefined
      this.lastCounters = undefined
      if (identifier(message.id) && this.used !== undefined && reported.length === tokens.length) {
        this.measured.set(message.id, this.used)
        this.lastCounters = tokens
      }
    }
    for (const block of items(message.content)) {
      if (block.type === 'text') {
        if (!stream?.streamed || stream.id !== id) this.output(owner, block.text, id)
        if (owner === this.id && uuid(m.uuid)) this.lastMessage = { id, uuid: m.uuid }
      }
      if (block.type !== 'tool_use' || !identifier(block.id) || !identifier(block.name)) continue
      const previous = this.toolOwners.get(block.id)
      this.toolOwners.set(block.id, previous === undefined || previous === owner ? owner : '')
      const input = isPacket(block.input) ? block.input : {}
      this.update(
        { sessionUpdate: 'tool_call', ...tool(block.id, block.name, input), status: 'in_progress' },
        owner,
      )
      if (
        (block.name === 'Agent' || block.name === 'Task') &&
        this.launch.children &&
        !this.children.has(block.id)
      ) {
        const row = {
          id: 'agent:' + block.id,
          owner,
          title: identifier(input.description) ? input.description : 'Agent',
          task: typeof input.prompt === 'string' ? input.prompt : '',
        }
        this.child(row.id, row.title, row.task, 'running', false, owner, { model: input.model })
        this.children.set(block.id, row)
      }
    }
  }
  private results(m: Packet, owner: string) {
    const receipts = items(m.message?.content).filter((block) => block.type === 'tool_result')
    for (const block of receipts) {
      if (!identifier(block.tool_use_id)) continue
      const key = block.tool_use_id
      const rejected = this.denied.delete(key) && block.is_error && this.toolOwners.get(key) === owner
      this.update(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: key,
          status: block.is_error ? 'failed' : 'completed',
          ...(rejected && { _meta: { 'dsh/outcome': 'rejected' } }),
          rawOutput: toolOutput(block.content, receipts.length === 1 ? m.tool_use_result : undefined),
        },
        owner,
      )
      const row = this.children.get(key)
      if (!row || row.owner !== owner) continue
      const status = m.tool_use_result?.status
      if (status === 'async_launched' || status === 'remote_launched') continue
      const output =
        typeof block.content === 'string'
          ? block.content
          : items(block.content)
              .filter((b) => b.type === 'text')
              .map((b) => b.text)
              .join('\n')
      this.childResult(key, row, block.is_error ? 'failed' : (status ?? 'completed'), output)
    }
  }
  private event(m: Packet) {
    if (m.type === 'control_request') return this.control(m)
    if (m.type === 'control_cancel_request') {
      this.requests.get(m.request_id)?.abort('withdrawn')
      this.requests.delete(m.request_id)
      return
    }
    if (m.session_id && m.session_id !== this.id) throw failed()
    if (m.type === 'rate_limit_event' && m.session_id === this.id && !m.isReplay && !m.is_replay) {
      const limit = m.rate_limit_info
      if (
        isPacket(limit) &&
        typeof limit.utilization === 'number' &&
        (limit.rateLimitType === 'five_hour' || limit.rateLimitType === 'seven_day')
      )
        this.limits([
          {
            usedPercent: limit.utilization * 100,
            resetsAt: limit.resetsAt,
            windowDurationMins: limit.rateLimitType === 'five_hour' ? 300 : 10080,
          },
        ])
      return
    }
    if (m.type === 'system') return this.system(m)
    if (m.isReplay || m.is_replay) return
    const owner = m.parent_tool_use_id ? this.children.get(m.parent_tool_use_id)?.id : this.id
    if (!owner) return
    if (m.type === 'result' && !this.turn) throw failed()
    if (!this.turn && owner === this.id) return
    if (m.type === 'stream_event') {
      const event = m.event
      if (event?.type === 'message_start' && identifier(event.message?.id))
        this.streams.set(owner, { id: event.message.id, streamed: false })
      const stream = this.streams.get(owner)
      if (stream && event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
        stream.streamed = true
        this.output(owner, event.delta.text, stream.id)
      }
    } else if (m.type === 'assistant') this.assistant(m, owner)
    else if (m.type === 'user') this.results(m, owner)
    else if (m.type === 'result' && owner === this.id) {
      if (this.turn?.controller.signal.aborted && m.is_error && m.subtype === 'error_during_execution' && !this.rejection) return this.finish({ stopReason: 'cancelled' })
      if (m.subtype === 'error_max_turns') return this.finish({ stopReason: 'max_turn_requests' })
      if (m.is_error || m.subtype !== 'success') {
        if (this.rejection) return this.blocked(this.rejection)
        throw failed()
      }
      if (!this.visible && typeof m.result === 'string') this.text(m.result, randomUUID())
      if (this.lastMessage) this.cursor(this.lastMessage.uuid, this.lastMessage.id)
      const reportedUsd = m.total_cost_usd
      const hasCost = Number.isFinite(reportedUsd) && reportedUsd >= 0
      if (this.measured.size || hasCost)
        this.resources({
          consumption: {
            ...(this.measured.size && { turn: [...this.measured.values()].reduce((a, b) => a + b) }),
            ...(hasCost && { reportedUsd }),
          },
        })
      const modelUsage = Object.values(m.modelUsage ?? {})
      if (this.used !== undefined && modelUsage.length === 1 && isPacket(modelUsage[0]))
        this.usage(this.used, modelUsage[0].contextWindow, true)
      // Only a single model invocation with matching per-message and result
      // counters can be attributed to DSH's one request. No cache subtraction.
      const u = m.usage
      const single =
        this.lastCounters &&
        this.measured.size === 1 &&
        !this.toolOwners.size &&
        modelUsage.length === 1 &&
        m.num_turns === 1 &&
        isPacket(u) &&
        Number.isSafeInteger(this.used) &&
        [u.input_tokens, u.output_tokens, u.cache_creation_input_tokens, u.cache_read_input_tokens].every(
          (n, i) => n === this.lastCounters?.[i],
        )
      this.finish({
        stopReason: m.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn',
        ...(single && {
          _meta: {
            'dsh/usage': {
              inputTokens: u.input_tokens,
              outputTokens: u.output_tokens,
              cacheReadTokens: u.cache_read_input_tokens,
              cacheWriteTokens: u.cache_creation_input_tokens,
              totalTokens: this.used,
            },
          },
        }),
      })
    }
  }
}
