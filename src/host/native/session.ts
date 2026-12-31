import { randomUUID } from 'node:crypto'
import type {
  AgentContext,
  ClientCapabilities,
  ContentBlock,
  McpServer,
  PromptResponse,
  SessionConfigOption,
  SessionUpdate,
  ToolCall,
  AvailableCommand,
} from '@agentclientprotocol/sdk/unstable'
import { failed, identifier, invalid, type NativeProcess, type Packet } from './transport.ts'

export type Launch = {
  cli: string
  cwd: string
  client: AgentContext
  capabilities: ClientCapabilities
  servers: McpServer[]
  source?: string
  fork?: boolean
  cursor?: string
  replay?: boolean
}
export type Model = { name: string; value: string; efforts?: string[]; defaultEffort?: string }

export function content(block: ContentBlock) {
  if (block.type === 'text') return block.text
  if (block.type === 'resource_link') return block.uri
  if (block.type === 'resource' && 'text' in block.resource) return block.resource.text
  if (block.type === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(block.mimeType)) return block
  throw invalid()
}

export function httpServers(servers: McpServer[]) {
  return servers.map((server) => {
    if (
      !('type' in server) ||
      server.type !== 'http' ||
      !identifier(server.name) ||
      !/^http:\/\/127\.0\.0\.1:\d+\//.test(server.url) ||
      server.headers.length
    )
      throw invalid()
    return { name: server.name, url: server.url }
  })
}

type Turn = ReturnType<typeof Promise.withResolvers<PromptResponse>> & {
  controller: AbortController
  compact?: string
}

export abstract class NativeSession {
  id = ''
  protected pipe!: NativeProcess
  protected turn?: Turn
  private busy = false
  private closed = false
  protected models: Model[] = []
  protected model = ''
  protected effort?: string
  protected childIds = new Set<string>()
  constructor(protected launch: Launch) {}
  abstract ready(): Promise<void>
  protected abstract start(blocks: ContentBlock[]): Promise<void>
  abstract cancel(id: string): Promise<void>
  protected async selectModel(_value: string) {}
  get configOptions(): SessionConfigOption[] {
    const options: SessionConfigOption[] = [
      {
        type: 'select',
        category: 'model',
        id: 'model',
        name: 'Model',
        currentValue: this.model,
        options: this.models.map(({ name, value }) => ({ name, value })),
      },
    ]
    const efforts = this.models.find((m) => m.value === this.model)?.efforts
    if (efforts?.length && this.effort && efforts.includes(this.effort))
      options.push({
        type: 'select',
        category: 'thought_level',
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        currentValue: this.effort,
        options: efforts.map((value) => ({ name: value, value })),
      })
    return options
  }
  async configure(id: string, value: unknown) {
    if (this.busy || this.turn || this.closed || !identifier(value)) throw invalid()
    this.busy = true
    try {
      if (id === 'model') {
        const model = this.models.find((m) => m.value === value)
        if (!model) throw invalid()
        if (value !== this.model) {
          await this.selectModel(value)
          this.model = value
          this.effort = model.defaultEffort
        }
      } else if (
        id === 'reasoning_effort' &&
        this.models.find((m) => m.value === this.model)?.efforts?.includes(value)
      ) {
        this.effort = value
      } else throw invalid()
      return { configOptions: this.configOptions }
    } finally {
      this.busy = false
    }
  }
  protected update(update: SessionUpdate, sessionId = this.id) {
    if (this.closed || !sessionId) return
    void this.launch.client.notify('session/update', { sessionId, update }).catch(() => this.close())
  }
  protected commands(commands: AvailableCommand[]) {
    this.update({ sessionUpdate: 'available_commands_update', availableCommands: commands.slice(0, 512) })
  }
  protected resources(data: Packet) {
    this.update({ sessionUpdate: 'session_info_update', _meta: { 'dsh/resources': data } })
  }
  protected text(text: string, messageId: string, sessionId = this.id, user = false) {
    if (text && typeof text === 'string')
      this.update(
        {
          sessionUpdate: user ? 'user_message_chunk' : 'agent_message_chunk',
          content: { type: 'text', text },
          messageId,
        },
        sessionId,
      )
  }
  protected cursor(cursorId: string, messageId: string) {
    if (this.launch.capabilities.session?.cursors)
      this.update({
        sessionUpdate: 'cursor_update',
        cursorId,
        anchor: { type: 'agent_message', position: 'after', messageId },
        capabilities: { fork: {} },
      })
  }
  protected usage(used: number, size: number) {
    if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(size) && size > 0)
      this.update({ sessionUpdate: 'usage_update', used, size })
  }
  protected compact(status: 'completed' | 'in_progress' | 'cancelled' | 'failed') {
    if (!this.turn || (status === 'in_progress' && this.turn.compact)) return
    const compactionId = this.turn.compact ?? randomUUID()
    this.turn.compact = status === 'in_progress' ? compactionId : undefined
    if (this.launch.capabilities.session?.compaction)
      this.update({ sessionUpdate: 'compaction_update', compactionId, status })
  }
  protected child(
    id: string,
    name: string,
    task: string | undefined,
    state: 'running' | 'end_turn' | 'cancelled' | 'error',
    cancel = false,
    owner = this.id,
  ) {
    if (
      !this.launch.capabilities.subagents ||
      !identifier(id) ||
      id === owner ||
      id === this.id ||
      (owner !== this.id && !this.childIds.has(owner))
    )
      return
    if (!this.childIds.has(id) && this.childIds.size >= 64) return
    this.childIds.add(id)
    this.update(
      {
        sessionUpdate: 'subagent_update',
        sessionId: id,
        title: name,
        description: task,
        capabilities: cancel ? { cancel: {} } : null,
        state: state === 'running' ? { state } : { state: 'idle', stopReason: state },
      },
      owner,
    )
  }
  owns(id: string) {
    return this.id === id || this.childIds.has(id)
  }
  protected async allow(toolCall: ToolCall, sessionId: string, cancel?: AbortSignal) {
    const turn = this.turn
    if (!turn || !this.owns(sessionId) || turn.controller.signal.aborted) return false
    try {
      const result = await this.launch.client.request(
        'session/request_permission',
        {
          sessionId,
          toolCall,
          options: [
            { optionId: 'yes', kind: 'allow_once', name: 'Allow once' },
            { optionId: 'no', kind: 'reject_once', name: 'Deny' },
          ],
        },
        {
          cancellationSignal: cancel
            ? AbortSignal.any([turn.controller.signal, cancel])
            : turn.controller.signal,
          stopWaitingOnCancel: true,
        },
      )
      return (
        this.turn === turn &&
        !cancel?.aborted &&
        !turn.controller.signal.aborted &&
        result.outcome.outcome === 'selected' &&
        result.outcome.optionId === 'yes'
      )
    } catch {
      return false
    }
  }
  protected async ask(
    sessionId: string,
    toolCallId: string | undefined,
    message: string,
    schema: Packet,
    cancel?: AbortSignal,
  ) {
    const turn = this.turn
    if (
      !turn ||
      !this.owns(sessionId) ||
      !this.launch.capabilities.elicitation?.form ||
      turn.controller.signal.aborted
    )
      return
    try {
      const result = await this.launch.client.request(
        'elicitation/create',
        {
          mode: 'form',
          sessionId,
          toolCallId,
          message,
          requestedSchema: schema,
        },
        {
          cancellationSignal: cancel
            ? AbortSignal.any([turn.controller.signal, cancel])
            : turn.controller.signal,
          stopWaitingOnCancel: true,
        },
      )
      if (
        this.turn === turn &&
        !cancel?.aborted &&
        !turn.controller.signal.aborted &&
        result.action === 'accept'
      )
        return result.content as Record<string, unknown> | undefined
    } catch {
      /* Missing or invalid replies never authorize an operation. */
    }
  }
  prompt(blocks: ContentBlock[]) {
    if (this.busy || this.turn || this.closed || !blocks.length) throw invalid()
    const turn = (this.turn = {
      ...Promise.withResolvers<PromptResponse>(),
      controller: new AbortController(),
    })
    void this.start(blocks).catch(() => {
      if (this.turn === turn) this.close()
    })
    return turn.promise
  }
  protected finish(response: PromptResponse) {
    const turn = this.turn
    if (!turn) return
    if (turn.compact) this.compact(response.stopReason === 'cancelled' ? 'cancelled' : 'failed')
    turn.controller.abort()
    this.turn = undefined
    turn.resolve(response)
  }
  protected fail() {
    this.closed = true
    this.turn?.controller.abort()
    this.turn?.reject(failed())
    this.turn = undefined
  }
  close() {
    this.fail()
    return this.pipe?.close()
  }
}
