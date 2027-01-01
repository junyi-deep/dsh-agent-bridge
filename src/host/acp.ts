import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-typert-registry'
import * as adapter from '#bridge-acp'
import { TYPERT } from '#bridge-acp-typert'
import { nativeDriver } from '#bridge-native'
import { tmpdir } from 'node:os'
import { initialChoice, profileFor } from './kernel-config.ts'
import { bridges } from './local-agents.ts'
import { launchAgent } from './acp-defaults.ts'
import { createProfiles } from './profiles.ts'

export { Config } from '#bridge-acp'
export type BridgeConfig = Parameters<typeof adapter.apply>[1] & {
  kernels?: { get(): unknown }
  invalidAgents?: { get(): readonly string[] }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeReload: {
      refresh(): void
      ownsProvider(provider: string): boolean
      conflicts(): string[]
    }
    bridgeProfiles: ReturnType<typeof createProfiles>
  }
}

export function registrationIssues(ctx: Context, config: BridgeConfig) {
  const invalid = config.invalidAgents?.get() ?? []
  const occupied = ctx.get('agentBridgeReload', false)?.conflicts() ?? []
  const issues: string[] = []
  if (invalid.length) issues.push(invalid.length + ' 项配置无效，已暂停。请修复启动命令和参数。')
  if (occupied.length) {
    const profiles = config.agents.get()
    const names = occupied.slice(0, 2).map((id) => profiles[id]?.name?.slice(0, 48) || '自定义内核')
    issues.push(names.join('、') + ' 的注册名已被占用。请重新创建冲突的配置或停用占用该名称的插件。')
  }
  return issues.join(' ') || undefined
}

export async function applyAdapter(
  ctx: Context,
  config: BridgeConfig,
  profiles: ReturnType<typeof createProfiles>,
) {
  ctx.effect(() => ctx.typert.register(TYPERT as Parameters<typeof ctx.typert.register>[0]))
  await adapter.apply(ctx, { ...config, agents: profiles.agents }, nativeDriver)
  // Use the same isolated, prompt-free session probe as model discovery.
  // No temporary provider is registered or saved while a candidate is tested.
  profiles.manager.verifyConnection = async (kernel, route, bin, signal, account) => {
    const host = adapter.resolveSubprocessSeam(ctx)
    if (!host.ok) throw Error('Subprocess service unavailable')
    const choice = initialChoice(kernel)
    if (account) {
      choice.accounts = [account]
      choice.active = account.id
    }
    const spec = profileFor({ ...choice, route })
    const variable = bridges.get(spec.command)?.variable
    const env: Record<string, string> = { DISABLE_AUTOUPDATER: '1', OPENCODE_DISABLE_AUTOUPDATE: '1' }
    if (account) env.DSH_BRIDGE_ACCOUNT_OPTIONS = JSON.stringify({ ...account, label: 'Bridge' })
    if (route === 'acp' && variable) env[variable] = bin
    const nativeKernel =
      route === 'native' && (kernel === 'claude' || kernel === 'codex') ? kernel : undefined
    const launch = nativeKernel
      ? { command: bin, args: [], env }
      : launchAgent({
          ...spec,
          command: kernel === 'opencode' || kernel === 'agy' ? bin : spec.command,
          env,
        })
    const probe = await adapter.AcpClientConnection.probe(
      {
        nativeKernel,
        argv: [launch.command, ...launch.args],
        env: launch.env,
        cwd: tmpdir(),
        subprocess: { ...host.seam, nativeDriver },
      },
      { signal },
    )
    const model = probe.configOptions?.find((option) => option.category === 'model')
    return {
      model: model?.type === 'select' ? model.currentValue : undefined,
      permissions: probe.permissionReadback ? 'readable' : 'unknown',
      catalog: !!probe.configOptions?.some(
        (option) =>
          option.category === 'model' &&
          option.type === 'select' &&
          option.options.length > 0 &&
          option.description !== 'Incomplete model list',
      ),
    }
  }
  profiles.warmup()
}
