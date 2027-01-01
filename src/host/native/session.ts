import { randomUUID } from 'node:crypto'
import type {
  ContentBlock,
  McpServer,
  PromptResponse,
  SessionConfigOption,
  SessionUpdate,
  ToolCall,
  PermissionOption,
  AvailableCommand,
} from '@agentclientprotocol/sdk/unstable'
import { failed, identifier, invalid, items, type NativeProcess, type Packet } from './transport.ts'
import { NativeRequestError } from '#bridge-acp'
import type { NativeAccess, NativeEvidence, NativeLaunch as Launch } from '#bridge-acp'

export type Model = { images?: boolean; name: string; value: string; efforts?: string[]; defaultEffort?: string }

export function content(block: ContentBlock) {
  if (block.type === 'text') return block.text
  if (block.type === 'resource_link') return block.uri
  if (block.type === 'resource' && 'text' in block.resource) return block.resource.text
  if (block.type === 'image' && /^image\/(png|jpeg|gif|webp)$/.test(block.mimeType)) return block
  throw invalid()
}

// Pass only the bridge's opaque correlation token. The host checks it
// against the live MCP lease before joining a tool observation to execution.
export function toolOutput(content: unknown, result?: Packet) {
  const token = result?._meta?.['dsh/call']
  return identifier(token) ? { content, _meta: { 'dsh/call': token } } : content
}

export function httpServers(servers: readonly McpServer[]) {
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
  questions: Set<string>
  controller: AbortController
  compact?: string
}

export abstract class NativeSession {
  id = ''
  protected pipe!: NativeProcess
  protected turn?: Turn
  private busy = false
  private closed = false
  protected incompleteCatalog = false
  protected models: Model[] = []
  protected model = ''
  protected effort?: string
  protected childIds = new Map<string, string>()
  private settledChildren = new Set<string>()
  constructor(protected launch: Launch) {}
  abstract ready(): Promise<void>
  protected actual: NativeAccess = {}
  protected identity?: string
  private quota?: NativeEvidence['quota']
  protected limits(limits: Packet[]) {
    if (!this.identity) return
    const at = Date.now()
    const windows = limits.flatMap(({ usedPercent, windowDurationMins: minutes, resetsAt }) => {
      if (
        !Number.isFinite(usedPercent) ||
        usedPercent < 0 ||
        usedPercent > 100 ||
        !Number.isSafeInteger(minutes) ||
        minutes <= 0
      )
        return []
      if (
        resetsAt != null &&
        (!Number.isSafeInteger(resetsAt) || resetsAt * 1000 <= at || resetsAt > 8640000000000)
      )
        return []
      return [{ remaining: 100 - usedPercent, minutes, ...(resetsAt && { reset: resetsAt * 1000 }) }]
    })
    this.quota = windows.length ? { at, windows } : undefined
  }
  nativePermissions(): NativeEvidence {
    return {
      actual: { ...this.actual },
      identity: this.identity,
      ...(this.identity && this.quota && { quota: this.quota }),
    }
  }
  protected async setPermissions(_choice: NativeAccess) {
    throw invalid()
  }
  async applyNativePermissions(choice: NativeAccess) {
    if (this.busy || this.turn || this.closed) throw invalid()
    this.busy = true
    try {
      await this.setPermissions(choice)
      return this.nativePermissions()
    } finally {
      this.busy = false
    }
  }
  protected abstract start(blocks: ContentBlock[]): Promise<void>
  abstract cancel(id: string): Promise<void>
  protected async selectModel(model: Model) {
    return model.defaultEffort
  }
  // Codex sends effort with turn/start. Stateful drivers must confirm the
  // change before we publish the new value in the model directory.
  protected async selectEffort(_value: string) {}
  get configOptions(): SessionConfigOption[] {
    const options: SessionConfigOption[] = [
      {
        type: 'select',
        category: 'model',
        id: 'model',
        name: 'Model',
        currentValue: this.model,
        ...(this.incompleteCatalog && { description: 'Incomplete model list' }),
        options: this.models.map(({ name, value, images }) => ({ name, value, ...(images !== undefined && { _meta: { 'dsh/images': images } }) })),
      },
    ]
    const efforts = this.models.find((m) => m.value === this.model)?.efforts
    // The ACP value is required even when the native driver did not give
    // a default. Empty is never selectable or sent as an effort.
    if (efforts?.length)
      options.push({
        type: 'select',
        category: 'thought_level',
        id: 'reasoning_effort',
        name: 'Reasoning effort',
        currentValue: this.effort && efforts.includes(this.effort) ? this.effort : '',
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
          this.effort = await this.selectModel(model)
          this.model = value
        }
      } else if (
        id === 'reasoning_effort' &&
        this.models.find((m) => m.value === this.model)?.efforts?.includes(value)
      ) {
        await this.selectEffort(value)
        this.effort = value
      } else throw invalid()
      return { configOptions: this.configOptions }
    } finally {
      this.busy = false
    }
  }
  protected update(update: SessionUpdate, sessionId = this.id) {
    if (this.closed || !sessionId) return
    this.launch.update({ sessionId, update })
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
    if (this.launch.cursors)
      this.update({
        sessionUpdate: 'cursor_update',
        cursorId,
        anchor: { type: 'agent_message', position: 'after', messageId },
        capabilities: { fork: {} },
      })
  }
  protected usage(used: number, size: number, estimate = false) {
    if (Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(size) && size > 0)
      this.update({
        sessionUpdate: 'usage_update',
        used,
        size,
        ...(estimate && { _meta: { 'dsh/estimate': true } }),
      })
  }
  protected compact(status: 'completed' | 'in_progress' | 'cancelled' | 'failed') {
    if (!this.turn || (status === 'in_progress' && this.turn.compact)) return
    const compactionId = this.turn.compact ?? randomUUID()
    this.turn.compact = status === 'in_progress' ? compactionId : undefined
    this.update({ sessionUpdate: 'compaction_update', compactionId, status })
  }
  protected child(
    id: string,
    name: string,
    task: string | undefined,
    state: 'running' | 'end_turn' | 'cancelled' | 'error',
    cancel = false,
    owner = this.childIds.get(id) ?? this.id,
    evidence: { result?: string; model?: string; returned?: boolean } = {},
  ) {
    if (
      !this.launch.children ||
      !identifier(id) ||
      id === owner ||
      id === this.id ||
      (owner !== this.id && !this.childIds.has(owner))
    )
      return
    if (this.childIds.has(id) && this.childIds.get(id) !== owner) return
    this.childIds.set(id, owner)
    this.settledChildren.delete(id)
    if (state !== 'running') {
      this.settledChildren.add(id)
      // Evict only retired leaves. A live grandchild still needs its parent address.
      for (const candidate of this.settledChildren) {
        if (this.settledChildren.size <= 64) break
        if ([...this.childIds.values()].includes(candidate)) continue
        this.childIds.delete(candidate)
        this.settledChildren.delete(candidate)
      }
    }
    this.update(
      {
        sessionUpdate: 'subagent_update',
        _meta: { 'dsh/child': evidence },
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
  protected translate(zh: string, en: string) {
    const preference = this.launch.zh
    return (typeof preference === 'function' ? preference() : preference) ? zh : en
  }
  protected async questions(
    sessionId: string,
    id: string,
    kernel: 'Claude Code' | 'Codex',
    questions: Packet[],
    cancel: AbortSignal,
  ) {
    const key = JSON.stringify([sessionId, id])
    const seen = this.turn?.questions
    if (!seen || seen.has(key) || !identifier(id) || cancel.aborted || seen.size >= 1024) return
    seen.add(key)
    const ids = questions.map((q) => kernel === 'Claude Code' ? q.question : q.id)
    if (new Set(ids).size !== questions.length) return
    const properties: Packet = {}
    const required: string[] = []
    for (const [i, q] of questions.entries()) {
      const key = 'q' + i
      if (!identifier(q.question)) return
      const options = items(q.options).map(({ label, description }) => ({
        const: label,
        title: label,
        description,
      }))
      if (q.options != null && (!Array.isArray(q.options) || q.options.length !== options.length)) return
      if (options.some((o) => !identifier(o.const)) || new Set(options.map((o) => o.const)).size !== options.length) return
      if (!options.length) {
        properties[key] = { type: 'string', title: q.question }
      } else {
        properties[key] = q.multiSelect
          ? { type: 'array', title: q.question, items: { type: 'string', anyOf: options }, minItems: 1 }
          : { type: 'string', title: q.question, oneOf: options }
        if (kernel === 'Claude Code' || q.isOther) {
          properties[key + '_custom'] = { type: 'string' }
          continue
        }
      }
      required.push(key)
    }
    const result = await this.ask(
      sessionId,
      id,
      kernel,
      { type: 'object', properties, required },
      cancel,
      true,
    )
    if (!result) return
    const answers: string[][] = []
    for (const [i, q] of questions.entries()) {
      const value = result['q' + i]
      const list: unknown[] = Array.isArray(value) ? value : value === undefined ? [] : [value]
      const choices = items(q.options)
      const answer: string[] = []
      for (const item of list) {
        if (
          typeof item !== 'string' ||
          !item.trim() ||
          (choices.length && !choices.some((o) => o.label === item))
        )
          return
        answer.push(item)
      }
      const custom = result['q' + i + '_custom']
      if (typeof custom === 'string' && custom.trim() && (kernel === 'Claude Code' || q.isOther))
        answer.push(custom)
      if (!answer.length || new Set(answer).size !== answer.length || (!q.multiSelect && answer.length > 1)) return
      answers.push(answer)
    }
    return answers
  }
  protected async allow(toolCall: ToolCall, sessionId: string, cancel?: AbortSignal) {
    return (
      (await this.decide(
        toolCall,
        sessionId,
        [
          { optionId: 'yes', kind: 'allow_once', name: this.translate('仅允许一次', 'Allow once') },
          { optionId: 'no', kind: 'reject_once', name: this.translate('拒绝', 'Deny') },
        ],
        cancel,
      )) === 'yes'
    )
  }
  protected async decide(
    toolCall: ToolCall,
    sessionId: string,
    options: PermissionOption[],
    cancel?: AbortSignal,
  ) {
    const turn = this.turn
    if (!turn || !this.owns(sessionId) || turn.controller.signal.aborted || cancel?.aborted) return
    try {
      const result = await this.launch.permission(
        { sessionId, toolCall, options },
        cancel ? AbortSignal.any([turn.controller.signal, cancel]) : turn.controller.signal,
      )
      if (
        this.turn === turn &&
        !cancel?.aborted &&
        !turn.controller.signal.aborted &&
        result.outcome.outcome === 'selected'
      ) {
        const selected = result.outcome.optionId
        if (options.some((option) => option.optionId === selected)) return selected
      }
    } catch {
      // A withdrawn or invalid reply does not authorize execution.
    }
  }
  protected async ask(
    sessionId: string,
    toolCallId: string | undefined,
    message: string,
    schema: Packet,
    cancel?: AbortSignal,
    question = false,
  ) {
    const turn = this.turn
    if (!turn || !this.owns(sessionId) || turn.controller.signal.aborted) return
    try {
      const result = await this.launch.ask(
        {
          mode: 'form',
          sessionId,
          toolCallId,
          message,
          requestedSchema: schema,
          ...(question && { _meta: { 'dsh/nativeQuestion': true } }),
        },
        cancel ? AbortSignal.any([turn.controller.signal, cancel]) : turn.controller.signal,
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
      questions: new Set<string>(),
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
    if (turn.compact && response.stopReason === 'cancelled') this.compact('cancelled')
    turn.controller.abort()
    this.turn = undefined
    turn.resolve(response)
  }
  protected blocked(reason: 'auth' | 'rate' | 'quota' | 'billing') {
    const turn = this.turn
    if (!turn) return
    const message = {
      auth: this.translate('登录已失效，请重新登录。', 'Sign in again to continue.'),
      rate: this.translate('请求暂时受限，请稍后重试。', 'Temporarily rate limited. Try again later.'),
      quota: this.translate('账号额度已耗尽，请检查账号详情。', 'Account quota exhausted. Check account details.'),
      billing: this.translate('账号计费异常，请检查账号详情。', 'Billing issue. Check account details.'),
    }[reason]
    turn.controller.abort()
    this.turn = undefined
    turn.reject(new NativeRequestError(reason === 'auth' ? -32000 : -32003, message, { reason }))
  }
  protected fail() {
    if (!this.closed) this.launch.disconnect()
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
