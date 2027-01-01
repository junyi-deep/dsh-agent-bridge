import { randomUUID } from 'node:crypto'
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
    this.resources({ agents: items(init.agents).map((a) => a.name) })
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
    await this.pipe.control('apply_flag_settings', {
      settings: { effortLevel: value, ...(keepWorkflow && { ultracode: true }) },
    })
    const after = await this.pipe.control('get_settings')
    if (after.applied?.effort !== value || (keepWorkflow && !after.applied.ultracodeRequested)) throw failed()
  }
  protected async start(blocks: ContentBlock[]) {
    this.streams.clear()
    this.toolOwners.clear()
    this.denied.clear()
    this.lastMessage = undefined
    this.visible = false
    this.used = undefined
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
    if (name === 'AskUserQuestion') {
      const questions = items(input.questions)
      if (!questions.length || questions.length > 16) return denied
      const properties = Object.fromEntries(
        questions.map((q, i) => [
          'q' + i,
          {
            type: 'string',
            title: q.question,
            description: items(q.options)
              .map((o) => o.label)
              .join(' / '),
          },
        ]),
      )
      const result = await this.ask(
        owner,
        id,
        'Claude Code',
        {
          type: 'object',
          properties,
          required: Object.keys(properties),
        },
        cancel,
      )
      if (!result || questions.some((_, i) => !result['q' + i])) return denied
      const answers = Object.fromEntries(questions.map((q, i) => [q.question, result['q' + i]]))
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
    switch (m.subtype) {
      case 'init':
        this.resources({
          agents: strings(m.agents),
          skills: strings(m.skills),
          mcp: items(m.mcp_servers).map(({ name, status }) => ({ name, status })),
        })
        break
      case 'hook_started':
        this.resources({ hookEvent: m.hook_event })
        break
      case 'status':
        if (m.status === 'compacting') this.compact('in_progress')
        break
      case 'compact_boundary':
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
    if (!isPacket(message) || m.error) return
    const stream = this.streams.get(owner)
    const id = identifier(message.id) ? message.id : (stream?.id ?? randomUUID())
    if (owner === this.id && isPacket(message.usage)) {
      const u = message.usage
      this.used =
        (u.input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0) +
        (u.output_tokens ?? 0)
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
      this.requests.get(m.request_id)?.abort()
      this.requests.delete(m.request_id)
      return
    }
    if (m.session_id && m.session_id !== this.id) throw failed()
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
      if (this.turn?.controller.signal.aborted) return this.finish({ stopReason: 'cancelled' })
      if (m.subtype === 'error_max_turns') return this.finish({ stopReason: 'max_turn_requests' })
      if (m.is_error || m.subtype !== 'success') throw failed()
      if (!this.visible && typeof m.result === 'string') this.text(m.result, randomUUID())
      if (this.lastMessage) this.cursor(this.lastMessage.uuid, this.lastMessage.id)
      const modelUsage = Object.values(m.modelUsage ?? {})
      if (this.used !== undefined && modelUsage.length === 1 && isPacket(modelUsage[0]))
        this.usage(this.used, modelUsage[0].contextWindow)
      this.finish({ stopReason: m.stop_reason === 'max_tokens' ? 'max_tokens' : 'end_turn' })
    }
  }
}
