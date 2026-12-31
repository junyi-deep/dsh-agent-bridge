/**
 * Additive ACP composition root. DSH owns the AgentLoop, native ModelPicker,
 * and conversation surface, including model search and selection.
 * This plugin also contributes ACP LLM routes and its existing settings/
 * sidecar services through public seams.
 */
import type { NativeDriverFactory } from '../../runtime/session/native-driver.ts'
import type { Context } from '@deepseek-ai/cordis'
import { Config } from './config.ts'
export { Config }
import { installInstalledProfileRegistry } from './installed-profile-registry.ts'
import { warnOnHostVersionMismatch } from './host-version.ts'
import { watchSessionTool } from '../tools/optional-session-tool.ts'
import { installHandoffHistory } from '../tools/handoff-history.ts'

// Wait for the host-owned seams before creating routes. This avoids freezing a
// missing sessions/subprocess service during an early composition pass.
// Attachment storage is required because ACP image capability is only true
// when DSH can read its durable image references.  Waiting for this seam at
// composition time prevents a health probe from freezing a false
// `promptImage: unsupported` result before the host finishes booting.
export const inject = ['llm', 'sessions', 'subprocess', 'dshHomePath', 'attachments', 'sessionProjections']

export async function apply(ctx: Context, config: Config, nativeDriver?: NativeDriverFactory): Promise<void> {
  warnOnHostVersionMismatch(ctx)
  await installInstalledProfileRegistry(ctx, config, { installRemote: true, nativeDriver })
  await watchSessionTool(ctx, ctx, () => config.handoffHistoryTool?.get() !== false, installHandoffHistory)
}

export { installInstalledProfileRegistry } from './installed-profile-registry.ts'
