import type {} from '@deepseek-ai/dsh-config-editor'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-typert-registry'
import * as adapter from '#bridge-acp'
import { TYPERT } from '#bridge-acp-typert'
import { createProfiles } from './profiles.ts'

export { Config } from '#bridge-acp'
export type BridgeConfig = Parameters<typeof adapter.apply>[1] & { kernels?: { get(): unknown } }

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeReload: { refresh(): void }
    bridgeProfiles: ReturnType<typeof createProfiles>
  }
}

export async function applyAdapter(ctx: Context, config: BridgeConfig, profiles: ReturnType<typeof createProfiles>) {
  ctx.effect(() => ctx.typert.register(TYPERT as Parameters<typeof ctx.typert.register>[0]))
  await adapter.apply(ctx, { ...config, agents: profiles.agents })
  profiles.warmup()
}
