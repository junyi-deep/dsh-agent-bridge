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

export class CodexSession extends NativeSession {
  private childAnswers = new Map<string, string>()
  private turns = new Map<string, string>()
  private interrupted = new Set<string>()
  private streamed = new Set<string>()
  private tools = new Map<string, ToolCall>()
  private lastMessage?: string
  private manualCompact = false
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
        name: identifier(m.displayName) ? m.displayName : m.model,
        defaultEffort: m.defaultReasoningEffort,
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
  private catalog(cwd: string) {
    const compact = { name: 'compact', description: 'Compact this thread' }
    this.commands([compact])
    // Optional inventory RPCs can fail independently. They cannot start a turn.
    void this.pipe
      .rpc('skills/list', { cwds: [cwd] })
      .then((data) => {
        const skills = items(data.data?.[0]?.skills).filter((s) => identifier(s.name) && s.enabled !== false)
        this.commands([
          compact,
          ...skills.map((s) => ({
            name: '$' + s.name,
            description: typeof s.description === 'string' ? s.description : s.name,
          })),
        ])
      })
      .catch(() => {})
    void this.pipe
      .rpc('mcpServerStatus/list', { threadId: this.id })
      .then((data) =>
        this.resources({
          mcp: items(data.data).map((s) => ({ name: s.name, status: s.runtimeStatus ?? 'unknown' })),
        }),
      )
      .catch(() => {})
    void this.pipe
      .rpc('hooks/list', { cwds: [cwd] })
      .then((data) =>
        this.resources({
          hooks: items(data.data?.[0]?.hooks).map((h) => h.eventName ?? h.event),
        }),
      )
      .catch(() => {})
    void this.pipe
      .rpc('config/read', { includeLayers: false, cwd })
      .then((data) => {
        const roles = data.config?.agents
        if (isPacket(roles)) this.resources({ agents: Object.keys(roles).filter((k) => isPacket(roles[k])) })
      })
      .catch(() => {})
  }
  protected async start(blocks: ContentBlock[]) {
    const threadId = this.id
    this.lastMessage = undefined
    this.streamed.clear()
    this.tools.clear()
    this.interrupted.clear()
    this.manualCompact =
      blocks.length === 1 && blocks[0]?.type === 'text' && blocks[0].text.trim() === '/compact'
    if (this.manualCompact) {
      this.compact('in_progress')
      await this.pipe.rpc('thread/compact/start', { threadId })
      return
    }
    const input = blocks
      .map(content)
      .map((block) =>
        typeof block === 'string'
          ? { type: 'text', text: block, text_elements: [] }
          : { type: 'image', url: 'data:' + block.mimeType + ';base64,' + block.data },
      )
    const turn = this.turn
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
  private async approval(method: string, p: Packet) {
    const current = this.current(p) && !!this.turn
    const id = p.itemId
    if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' }
    if (method === 'item/tool/requestUserInput') {
      const qs = items(p.questions)
      if (!current || !qs.length || qs.some((q) => !identifier(q.id) || q.isSecret)) return { answers: {} }
      const properties = Object.fromEntries(
        qs.map((q, i) => [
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
      const result = await this.ask(p.threadId, id, 'Codex', {
        type: 'object',
        properties,
        required: Object.keys(properties),
      })
      return {
        answers:
          result && this.current(p)
            ? Object.fromEntries(
                qs.map((q, i) => [
                  q.id,
                  { answers: typeof result['q' + i] === 'string' ? [result['q' + i]] : [] },
                ]),
              )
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
          (await this.allow(call, p.threadId)) &&
          this.current(p) &&
          this.tools.get(JSON.stringify([p.threadId, call.toolCallId])) === call
        )
          return { action: 'accept', content: {}, _meta: null }
        return { action: 'decline', content: null, _meta: null }
      }
      const result =
        current && p.mode === 'form' && isPacket(p.requestedSchema)
          ? await this.ask(p.threadId, undefined, p.message, p.requestedSchema)
          : undefined
      return result && this.current(p)
        ? { action: 'accept', content: result, _meta: null }
        : { action: 'decline', content: null, _meta: null }
    }
    if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') {
      if (
        !current ||
        !identifier(id) ||
        (Array.isArray(p.availableDecisions) && !p.availableDecisions.includes('accept'))
      )
        return { decision: 'decline' }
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
      const ok = await this.allow(toolCall, p.threadId)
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
    if (item.type === 'contextCompaction' && owner === this.id)
      this.compact(complete ? 'completed' : 'in_progress')
    const call = tool(item)
    if (!call) return
    if (!this.tools.has(key)) {
      this.update({ sessionUpdate: 'tool_call', ...call, status: 'in_progress' }, owner)
      this.tools.set(key, call)
    }
    if (complete) {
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
      this.update(
        {
          sessionUpdate: 'tool_call_update',
          toolCallId: item.id,
          status: error ? 'failed' : 'completed',
          ...(outcome && { _meta: { 'dsh/outcome': outcome } }),
          rawOutput:
            item.type === 'commandExecution'
              ? { output: item.aggregatedOutput, exitCode: item.exitCode, durationMs: item.durationMs }
              : toolOutput(item.result?.content, item.type === 'mcpToolCall' ? item.result : undefined),
        },
        owner,
      )
      this.tools.delete(key)
    }
  }
  private event(m: Packet) {
    if (!identifier(m.method) || !isPacket(m.params)) return
    const p = m.params,
      id = p.threadId
    if (m.id !== undefined) {
      void this.approval(m.method, p)
        .then((result) =>
          this.pipe.send(
            result
              ? { id: m.id, result }
              : { id: m.id, error: { code: -32601, message: 'Unsupported request' } },
          ),
        )
        .catch(() => this.close())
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
      this.turns.delete(id)
      const state =
        turn.status === 'completed' ? 'end_turn' : turn.status === 'interrupted' ? 'cancelled' : 'error'
      if (id !== this.id) {
        this.child(id, 'Agent', undefined, state, false, undefined, { result: this.childAnswers.get(id) })
        this.childAnswers.delete(id)
        return
      }
      if (state === 'error') throw failed()
      if (state === 'end_turn' && this.lastMessage) this.cursor(turn.id, this.lastMessage)
      if (this.manualCompact && state === 'end_turn' && this.turn?.compact) this.compact('completed')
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
        if (id === this.id) this.usage(p.tokenUsage?.last?.totalTokens, p.tokenUsage?.modelContextWindow)
        break
      case 'thread/compacted':
        if (id === this.id && this.turn?.compact) this.compact('completed')
        break
    }
  }
}
