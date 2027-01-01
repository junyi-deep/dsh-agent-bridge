import { usesChinese } from './language.ts'
import { feedback } from '../shared/feedback.ts'
import { incompleteModel } from '../shared/model-catalog.ts'
import { workspaceDirectories } from './workspace-directories.ts'
import type {} from '@deepseek-ai/dsh-user-approval/types'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-workspace'
import type {} from '@deepseek-ai/dsh-subagent'
import type { SessionId, SessionEvent } from '@deepseek-ai/dsh-session'
import { randomUUID } from 'node:crypto'
import type { Catalog, Command } from '../shared/schema.ts'
import { cleanReport } from './delegations.ts'
import { need, quotaUntil } from './session-utils.ts'
import type { AgentBridgeV1, TurnVerdict } from '../shared/bridge.ts'

export interface Output {
  quotaUntil?: number
  failureHint?: string
  status: 'completed' | 'failed' | 'unknown' | 'cancelled'
  text: string
  tokens: number
  proof: string
}
function textParts(content: readonly { type: string; text?: string }[]) {
  return content
    .filter((p) => p.type === 'text')
    .map((p) => p.text)
    .join('\n')
}
// pi-acp may concatenate buildStartupInfo() and the answer in a single block.
// Strip its generated sections, not the entire block or an ordinary list answer.
function withoutPiStartup(value: string) {
  const header = /^pi v\d+\.\d+\.\d+[^\n]*\r?\n---(?:\r?\n|$)/i.exec(value)
  if (!header) return value
  const lines = value.slice(header[0].length).split(/\r?\n/)
  let i = 0
  while (i < lines.length) {
    if (!lines[i]?.trim()) {
      i++
      continue
    }
    if (lines[i] === '---' && lines[i + 1]?.startsWith('New version available: v')) {
      i += 2
      continue
    }
    if (!/^## (Context|Skills|Extensions|Prompts|Prompt templates)$/.test(lines[i]!)) break
    i++
    while (/^\s*- /.test(lines[i] ?? '')) i++
  }
  return lines.slice(i).join('\n')
}
export function deliveryText(content: readonly { type: string; text?: string }[]) {
  const clean = content
    .filter(
      (p) =>
        p.type === 'text' &&
        !/^> \*\*Warning:\*\* Auto mode's built-in safety check/.test(p.text?.trim() ?? ''),
    )
    .map((p) => withoutPiStartup(p.text || ''))
    .filter(Boolean)
  return cleanReport(clean.join('\n').trim())
}
export function route(s: string) {
  return s.startsWith('acp-') ? s : 'dsh'
}
export function readTurn(events: readonly SessionEvent[], messageId: string): Output {
  const index = events.findIndex((e) => e.type === 'user/message' && e.data.id === messageId)
  const checks = new Set<string>()
  const out: Output = { status: 'unknown', text: '', tokens: 0, proof: '' }
  if (index < 0) return out
  let denied: 'failed' | 'cancelled' | undefined
  for (const e of events.slice(index + 1)) {
    if (e.type === 'user/message' && e.data.source.kind === 'user')
      return { ...out, status: 'unknown', text: '本轮还有其他人工输入，需核对结果' }
    if (e.type === 'approval/decided' && e.data.outcome !== 'allowed-once') {
      denied = e.data.outcome === 'cancelled' ? 'cancelled' : 'failed'
    }
    if (e.type === 'assistant/message') {
      const usage = e.data.usage
      if (usage) out.tokens += (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0)
      out.text = deliveryText(e.data.message.content).trim().slice(-12000) || out.text
    }
    if (e.type === 'tool/call' && ['bash', 'pwsh', 'run_code'].includes(e.data.name))
      checks.add(e.data.callId)
    if (e.type === 'tool/result') {
      const v = e.data.message
      if (!v.isError && checks.has(v.toolCallId)) out.proof = textParts(v.content).slice(-4000)
    }
    if (e.type === 'turn/end') {
      if (denied) return withheld(out, denied)
      if (e.data.reason.kind === 'error') {
        const until = quotaUntil(e.data.reason.error, e.time)
        if (until !== undefined) out.quotaUntil = until
        // Only structured errors may describe dispatch. Never echo agent output
        // or infer that an in-flight prompt is safe to repeat.
        switch (e.data.reason.error.code) {
          case 'ACP_CODEX_SESSION_IN_USE':
            out.failureHint = '原会话被其他 Codex 客户端占用，消息未发送。请在那边关闭这条会话后重试。'
            break
          case 'ACP_CODEX_PROVIDER_CHANGED':
            out.failureHint = '无法使用原 Codex 服务商，消息未发送。请核对原会话的服务商配置及策略。'
            break
          case 'ACP_CLAUDE_SIGN_IN_REQUIRED':
            out.failureHint = 'Claude Code 未登录，消息未发送。请登录或配置 API 后重发。'
            break
          case 'ACP_AUTH_REQUIRED':
            out.failureHint = '请先完成登录。如有「恢复选项」，请重新连接原会话并核对上次结果。'
            break
          case 'ACP_RECOVERY_REQUIRED':
            out.failureHint = '请打开「恢复选项」，重新连接原会话并核对上次结果。'
            break
        }
      }
      out.status =
        e.data.reason.kind === 'completed'
          ? 'completed'
          : e.data.reason.kind === 'aborted'
            ? 'cancelled'
            : 'failed'
      if (out.status !== 'completed') {
        out.proof = ''
        out.text =
          out.failureHint ??
          (out.status === 'cancelled' ? '原生会话已中止本轮操作。' : '原生回合执行失败，请查看原生对话。')
      }
      break
    }
  }
  return out
}

function withheld(out: Output, status: 'failed' | 'cancelled' | 'unknown'): Output {
  return {
    status,
    tokens: out.tokens,
    proof: '',
    text:
      status === 'unknown'
        ? '无法核对本轮工具授权，请查看原生对话。'
        : '本轮有操作未获批准，请核对原生对话。',
  }
}

export function checkedOutput(out: Output, verdict: TurnVerdict) {
  if (out.status === 'unknown' || out.status === 'cancelled' || verdict === 'verified') return out
  if (verdict === 'unknown' && out.status === 'failed') return out
  return withheld(out, verdict)
}

export class NativeHost {
  constructor(
    private ctx: Context,
    private signal: AbortSignal,
  ) {}
  private bridge(): AgentBridgeV1 | undefined {
    const bridge = this.ctx.get('agentBridgeV1', false)
    return bridge?.version === 1 ? bridge : undefined
  }
  resolveSelection(provider: string, models: readonly string[], preference?: string) {
    if (route(provider) === 'dsh') return preference || models[0]
    return this.bridge()?.resolveSelection(provider, models, preference)
  }
  async canDispatch(provider: string, sid: string) {
    if (route(provider) === 'dsh') return true
    const bridge = this.bridge()
    if (!bridge?.describe(provider)) return false
    try {
      // Bring an idle, blank DSH session back into the host directory before
      // asking Bridge to distinguish "not yet bound" from a missing session.
      if (!this.ctx.sessions.get(sid as SessionId)) await this.agent(sid)
      return (await bridge.canDispatch(provider, sid)) && !!bridge.describe(provider)
    } catch {
      return false
    }
  }
  defaultModel() {
    return this.ctx.agentDefaultModel.currentSelection()
  }
  async catalog(includePending = true): Promise<Catalog> {
    const { workspaceRegistry: ws, sessionController: ctrl } = this.ctx
    const { items } = await ctrl.list({}, this.signal)
    const dirs = workspaceDirectories(ws)
    const zh = usesChinese(this.ctx)
    const owner = new Map(dirs.flatMap((w) => w.sessionIds.map((id) => [id, w.id] as const)))
    const bridge = this.bridge()
    const providers: Catalog['providers'] = this.ctx.llm.listProviders().map((p) => {
      const row = { id: p.id, name: p.name || p.id }
      if (route(p.id) === 'dsh') return { ...row, engine: 'dsh' }
      const info = bridge?.describe(p.id)
      return info
        ? { ...row, engine: info.engine }
        : { ...row, unavailable: feedback('请启用 Agent Bridge 并检查内核配置', zh) }
    })
    const directory = new Map(providers.map((p) => [p.id, p]))
    const sessions = items.map((r) => {
      const proj = r.projections?.values as
        | {
            title?: { title?: string } | string
            modelSelection?: { next?: { provider: string; model: string } }
          }
        | undefined
      const selection = proj?.modelSelection?.next ?? this.ctx.agents.get(r.sessionId)?.model.current()
      const provider = selection?.provider ?? ''
      const info = directory.get(provider)
      const unavailable =
        route(provider) !== 'dsh' && !info
          ? feedback('外部内核未连接，请检查 Agent Bridge', zh)
          : info?.unavailable
      const title = typeof proj?.title === 'string' ? proj.title : proj?.title?.title
      return {
        id: r.sessionId,
        wid: owner.get(r.sessionId) ?? dirs.find((d) => d.path === r.cwd)?.id ?? '',
        title: title || (zh ? '会话 ' : 'Chat ') + r.sessionId.slice(-8),
        provider,
        ...(info?.engine && { engine: info.engine }),
        ...(unavailable && { unavailable }),
        model: selection?.model ?? '',
        running: r.running,
        blank: r.blank,
        archived: ws.archivedSessionIds.includes(r.sessionId),
        pending: 0,
        child: r.origin === 'subagent',
      }
    })
    if (includePending)
      await Promise.all(
        sessions
          .filter((r) => r.running)
          .map(async (r) => {
            const st = await ctrl.state({ sessionId: r.id }, this.signal).catch(() => null)
            r.pending = st?.pendingInput.length ?? 0
          }),
      )
    return {
      sessions,
      workspaces: dirs.map((w) => ({ id: w.id, path: w.path, title: w.title || w.path })),
      providers,
    }
  }
  async models(provider: string) {
    return (await this.ctx.llm.listModels(provider)).filter((m) => !incompleteModel(m)).map((m) => m.id)
  }
  async create(q: Command) {
    const ctrl = this.ctx.sessionController
    const workspaceId = need(
      this.ctx.workspaceRegistry.list().find((w) => w.id === q.workspace),
      '工作区不存在',
    ).id
    const provider = q.provider
    const external = provider && route(provider) !== 'dsh'
    if (external) need(this.bridge()?.describe(provider), '请先连接对应的 Agent Bridge 内核')
    const model = !provider
      ? undefined
      : external
        ? this.resolveSelection(provider, await this.models(provider), q.model)
        : q.model || (await this.models(provider))[0]
    if (provider) {
      need(model, '此内核没有可用模型，请检查内核连接和登录状态')
      await this.ctx.llm.resolveCallConfig({ provider, model: need(model) })
    }
    if (external) need(this.bridge()?.describe(provider), '外部内核已断开，请重新连接')
    const { sessionId } = await ctrl.create({
      workspaceId,
      sessionId: ('session-' + randomUUID()) as SessionId,
    })
    const found = await ctrl.resolveAgent(sessionId)
    if ('error' in found) throw found.error
    if (provider && model) found.agent.model.select({ provider, model })
    if (q.title) await ctrl.rename({ sessionId, title: q.title })
    return sessionId
  }
  async agent(id: string) {
    const sid = id as SessionId
    need(!this.ctx.workspaceRegistry.archivedSessionIds.includes(sid), '会话已归档')
    const found = await this.ctx.sessionController.resolveAgent(sid)
    if ('error' in found) throw found.error
    return found.agent
  }
  async rename(id: string, title: string) {
    const result = await this.ctx.sessionController.rename({ sessionId: id as SessionId, title })
    if (result && typeof result === 'object' && 'error' in result) throw result.error
  }
  async result(id: string, events: readonly SessionEvent[], messageId: string, provider?: string) {
    const out = readTurn(events, messageId)
    if (!provider?.startsWith('acp-')) return out
    if (out.status === 'unknown' || out.status === 'cancelled') return out
    const verdict = await this.bridge()
      ?.verifyTurn(id, messageId, provider)
      .catch(() => 'unknown' as const)
    return checkedOutput(out, verdict ?? 'unknown')
  }
}
