import { usesChinese } from './language.ts'
import { beginBatch, report } from './delegation-history.ts'
import { type Receipt, type RecipientFlags, recipientLabel } from '../shared/delegation-history.ts'
import { cleanReport } from './delegations.ts'
import { delegationInput } from '../shared/delegation-input.ts'
import { createHash } from 'node:crypto'
import { names } from '../shared/schema.ts'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import type { NativeHost } from './runtime.ts'

export type Grant = RecipientFlags & {
  sid: string
  provider: string
  model: string
  expires: number
  target?: string
  key?: string
  label?: string
  workspace?: string
  copies?: number
  rpcId?: string
}

type Choice = Pick<Grant, 'provider' | 'model'>
export const changed = '委派目标、账号或工作区已变化，请重新选择模型。'
export function recipient(ctx: Context, { provider, model }: Choice, workspace: string) {
  const directory = ctx.get('bridgeProfiles', false)
  const profile = directory?.lookup?.(provider)
  const custom =
    !profile && provider.startsWith('acp-') ? directory?.agents?.get()[provider.slice(4)] : undefined
  const identity = profile ? [profile.kernel, profile.accountProvider, profile.account] : [provider]
  const key = createHash('sha256')
    .update(JSON.stringify([workspace, provider, profile?.id, identity, model, custom]))
    .digest('hex')
  const label = profile
    ? [names[profile.kernel], profile.label || profile.account.slice(-8)].join(' · ')
    : custom?.name || (provider.startsWith('acp-') ? '外部内核' : 'DSH · ' + provider)
  const automaticModel = ['dsh-acp:current-config', 'dsh-acp:agent-managed'].includes(model)
  const display = automaticModel ? '跟随内核默认' : model
  return {
    key,
    label: label + ' · ' + display,
    target: JSON.stringify([...identity, model]),
    ...(automaticModel && { automaticModel: true }),
    ...(profile?.account === 'default' && profile.label === '本机默认' && { defaultAccount: true }),
    ...(!profile && !custom?.name && provider.startsWith('acp-') && { external: true }),
  }
}

export const restricted = '无法确认受委派内核能执行主会话的只读或规划限制。请在当前内核完成此任务。'
export async function verify(ctx: Context, host: Pick<NativeHost, 'models'>, grant: Grant) {
  const { provider, model, workspace } = grant
  const directory = ctx.get('bridgeProfiles', false)
  // DSH copies the explicit host sandbox. A separately started kernel
  // cannot be assumed to enforce the lead's own read-only or plan setting.
  const parent = ctx.agents.get(grant.sid as Agent['id'])?.model.current()?.provider
  if (parent && provider.startsWith('acp-')) {
    const access = await ctx
      .get('agentBridgePermissions', false)
      ?.request({ sid: grant.sid, provider: parent })
    if (
      [access?.requested, access?.actual].some(
        (mode) => mode?.sandbox === 'readOnly' || mode?.mode === 'plan',
      )
    )
      throw Error(restricted)
  }
  const verified = await directory?.manager?.verifyRecipient?.(provider)
  if (
    !workspace ||
    !ctx.workspaceRegistry
      .list()
      .some((w) => w.id === workspace && w.sessionIds.some((id) => id === grant.sid)) ||
    ctx.workspaceRegistry.archivedSessionIds.some((id) => id === grant.sid) ||
    (verified &&
      (!verified.available ||
        verified.provider !== provider ||
        (directory?.target && directory.target(verified)?.account !== verified.account))) ||
    !(await host.models(provider)).includes(model) ||
    recipient(ctx, grant, workspace).key !== grant.key
  )
    throw Error(changed)
}

export function kernelTarget(ctx: Context) {
  const provider = ctx.subagents.getProvider('spawn')
  return provider?.capabilities.agentOptions && !provider.inheritsParentContext ? provider.name : undefined
}

// Only owner-issued, session-bound single-use chips authorize starting a child.
// Seeing a model name, an old transcript, or an @mention in a tool result cannot launch one.
export function takeGrants(sid: string, text: string, grants: Map<string, Grant>, rpcId?: string) {
  const keys = Array.from(text.matchAll(/\[\[bridge-delegate:([a-f0-9-]{36})\]\]/g), (m) => m[1]!)
  const unique = choices(sid, keys, grants, rpcId)
  for (const k of keys) grants.delete(k)
  return unique
}

export function reserve(sid: string, keys: string[], grants: Map<string, Grant>, rpcId?: string) {
  choices(sid, keys, grants, rpcId)
  if (!rpcId) return
  // Waiting in the DSH queue may outlive chip serialization. Only the
  // already admitted request may use this extension. Verify again at spawn.
  for (const key of keys) {
    const grant = grants.get(key)!
    grant.rpcId = rpcId
    grant.expires = Date.now() + 24 * 60 * 60_000
  }
}

function choices(sid: string, keys: string[], grants: Map<string, Grant>, rpcId?: string) {
  if (!keys.length) return []
  if (new Set(keys).size !== keys.length || keys.length > 4) throw Error('一次最多委派四个模型，请重新选择。')
  const chosen = keys.map((k) => {
    const grant = grants.get(k)
    if (!grant || grant.sid !== sid || (grant.rpcId && grant.rpcId !== rpcId) || grant.expires <= Date.now())
      throw Error('委派已过期，请重新选择模型。')
    return grant
  })
  const seen = new Map<string, Grant>()
  for (const grant of chosen) {
    const target = grant.target || JSON.stringify([grant.provider, grant.model])
    if (!seen.has(target) || (seen.get(target)?.copies ?? 1) < (grant.copies ?? 1)) seen.set(target, grant)
  }
  const unique = [...seen.values()].flatMap((grant) => Array<Grant>(grant.copies ?? 1).fill(grant))
  if (unique.length > 4) throw Error('一次最多委派四份任务，请重新选择。')
  return unique
}
export async function redeem(
  ctx: Context,
  host: Pick<NativeHost, 'result'> & Partial<Pick<NativeHost, 'models'>>,
  agent: Agent,
  input: UserMessage,
  grants: Map<string, Grant>,
  signal: AbortSignal,
) {
  const task = delegationInput(input.content)
  if (!task) return
  if (!task.prompt || !task.original) throw Error(task.error)
  const { prompt, original } = task
  const provider = kernelTarget(ctx)
  if (!provider || agent.session.header.origin === 'subagent') throw Error('无法从此会话发起委派。')
  const rpcId = input.source.kind === 'user' && 'rpcId' in input.source ? input.source.rpcId : undefined
  const chosen = takeGrants(agent.id, original, grants, rpcId)
  const batch = beginBatch(agent)
  const outputs: Receipt[] = chosen.map((g) => ({
    name: g.label || g.provider + ' · ' + g.model,
    ...(g.automaticModel && { automaticModel: true }),
    ...(g.defaultAccount && { defaultAccount: true }),
    ...(g.external && { external: true }),
    execution: 'queued',
    status: 'paused',
    body: 'unknown',
  }))
  async function execute(g: Grant, index: number) {
    const out = outputs[index]!
    let child: Awaited<ReturnType<typeof ctx.subagents.startActivation>>
    const save = () => batch.save(index, out)
    const dispose = () => {
      if (out.stopRequested) return
      out.stopRequested = true
      void child.dispose().catch(() => {})
      save()
    }
    try {
      signal.throwIfAborted()
      out.execution = 'running'
      out.status = 'unknown'
      save()
      child = await ctx.subagents.startActivation({
        parent: agent,
        provider: provider!,
        delivery: 'caller',
        signal,
        prompt: [{ type: 'text', text: prompt }],
        agentOptions: { provider: g.provider, model: g.model },
        label: (recipientLabel(out.name, out, usesChinese(ctx)) + ' · ' + prompt).slice(0, 100),
      })
      out.child = child.childId
      signal.addEventListener('abort', dispose, { once: true })
      if (signal.aborted) dispose()
      else save()
      const result = await child.result
      out.execution = result.stopReason
      if (result.stopReason !== 'completed') {
        out.status = result.stopReason
        return
      }
      if (!child.messageId) return
      const { events } = await ctx.sessionQuery.readSession(child.childId)
      const checked = await host.result(child.childId, events, child.messageId, g.provider)
      out.status = checked.status
      if (checked.status === 'completed') {
        const text = cleanReport(checked.text)
        out.text = text.slice(0, 5000)
        out.body = text.length > 5000 ? 'truncated' : text ? 'full' : 'empty'
      } else out.body = 'withheld'
    } catch {
      if (out.execution === 'running') out.execution = 'unknown'
      out.status = 'unknown'
    } finally {
      signal.removeEventListener('abort', dispose)
      save()
    }
  }
  for (const [index, g] of chosen.entries()) {
    if (
      signal.aborted ||
      (index > 0 && ['unknown', 'blocked', 'paused'].includes(outputs[index - 1]!.status))
    ) {
      outputs[index]!.execution = 'not-started'
      batch.save(index, outputs[index]!)
      continue
    }
    if (g.key) {
      try {
        await verify(ctx, host as NativeHost, g)
      } catch {
        const out = outputs[index]!
        out.execution = 'not-started'
        out.status = 'blocked'
        batch.save(index, out)
        if (!index) throw Error(changed)
        continue
      }
    }
    // Never hold the parent open for an unresponsive child. Its own promise
    // still records late evidence without injecting a new parent message.
    const stop = Promise.withResolvers<void>()
    const aborted = () => stop.resolve()
    signal.addEventListener('abort', aborted, { once: true })
    try {
      await Promise.race([execute(g, index), stop.promise])
    } finally {
      signal.removeEventListener('abort', aborted)
    }
  }
  signal.throwIfAborted()
  return {
    id: batch.id,
    label: usesChinese(ctx)
      ? '委派回执 · ' + outputs.filter((x) => x.status === 'completed').length + '/' + chosen.length + ' 完成'
      : 'Delegation · ' +
        outputs.filter((x) => x.status === 'completed').length +
        '/' +
        chosen.length +
        ' completed',
    message: {
      ...input,
      content: [
        {
          type: 'text' as const,
          text:
            '已委派给 ' +
            outputs.map((o) => o.name).join('、') +
            '，请汇总执行结果，勿重复执行。任务：' +
            prompt,
        },
      ],
    },
    result: report(outputs),
  }
}
