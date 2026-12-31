// pnpm can retain the previous profile's copy of dsh-session-store through
// the adapter's optional peers. Only DSH may supply the Session class. Keep
// the upstream directory layout for its workers, subprocesses and registry.
import assert from 'node:assert/strict'
import { cp, readdir, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { codexRestoreIssue, codexRestoreMessage } from './acp-recovery.mjs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const pkg = require('../package.json')
const manifest = require.resolve('@zaimokuza/dsh-acp-adapter/package.json')
const root = dirname(manifest)
const { name, version, type, engines, license, dependencies } = require(manifest)
assert.equal(pkg.devDependencies[name], version)
for (const [key, spec] of Object.entries(dependencies)) assert.equal(pkg.dependencies[key], spec, key)
const dest = 'lib/acp'
await rm(dest, { recursive: true, force: true })
await mkdir(dest, { recursive: true })
for (const file of ['assets', 'LICENSE']) await cp(join(root, file), join(dest, file), { recursive: true })
await writeFile(
  join(dest, 'package.json'),
  JSON.stringify({ name, version, type, engines, license }, null, 2) + '\n',
)
await cp(join(root, 'lib'), join(dest, 'lib'), {
  recursive: true,
  filter: (file) =>
    !file.endsWith('.map') &&
    !['client.js', 'types', 'typert.remote-client.js'].some((entry) => file === join(root, 'lib', entry)),
})

const { buildCommandBridge } = await import('./acp-command-bridge.mjs')
await buildCommandBridge(root, dest)
const { buildMcpBridge } = await import('./acp-mcp-bridge.mjs')
await buildMcpBridge(root, dest)
const registry = join(dest, 'lib/host/composition/installed-profile-registry.js')
function insert(text, anchor, replacement) {
  assert.equal(text.split(anchor).length, 2, 'Unexpected ACP adapter binding: ' + anchor)
  return text.replace(anchor, replacement)
}
for (const [file, before, after] of [
  ['persistence/sidecar.js', "dshHomePath('dsh-acp')", "dshHomePath('dsh-agent-bridge')"],
  ['host/composition/index.js', 'import { installLegacySettingsImport } from "./legacy-settings.js";', ''],
  ['host/composition/index.js', '    installLegacySettingsImport(ctx);', ''],
  [
    'host/composition/index.js',
    `    ctx.inject(['settings'], (child) => {
        child.effect(() => child.settings.configure({ auto: false }, ctx.fiber));
    });`,
    '',
  ],
  [
    'host/composition/config.js',
    '    agents: AgentsSchema.default({}).volatile(),',
    '    kernels: z.any().volatile(),\n    invalidAgents: z.array(z.string()).volatile(),\n    agents: AgentsSchema.default({}).volatile(),',
  ],
  [
    'host/composition/config.js',
    `    for (const [id, raw] of Object.entries(rawAgents))
        agents[id] = agentConfigOf(id, raw);
    assertSingletonRuntimes(agents);
    return {`,
    `    const invalidAgents = [];
    for (const [id, raw] of Object.entries(rawAgents)) {
        try {
            agents[id] = agentConfigOf(id, raw);
        } catch (error) {
            if (!(error instanceof TypeError)) throw error;
            invalidAgents.push(/^[a-z][a-z0-9-]{0,48}$/.test(id) ? id : 'ID');
        }
    }
    return {
        kernels: value.kernels, invalidAgents,`,
  ],
  [
    'contract/agent-config.js',
    "export const ACP_SETTINGS_NS = 'dsh-acp-adapter';",
    "export const ACP_SETTINGS_NS = 'dsh-agent-bridge';",
  ],
  [
    'remote/rename-agent.js',
    "options.id === ACP_SETTINGS_NS && options.name === '@zaimokuza/dsh-acp-adapter'",
    "options.id === ACP_SETTINGS_NS && options.name === 'dsh-agent-bridge'",
  ],
]) {
  const path = join(dest, 'lib', file)
  await writeFile(path, insert(await readFile(path, 'utf8'), before, after))
}
await rm(join(dest, 'lib/host/composition/legacy-settings.js'))
// Codex refuses concurrent writers and provider changes on the original
// thread. Preserve the binding and present a precise setup error. Do not
// reinterpret a later prompt error, retry a turn, or rebind a blank thread.
const connection = join(dest, 'lib/protocol/v1/connection.js')
await writeFile(
  connection,
  insert(
    await readFile(connection, 'utf8'),
    'export function isRetryableAcpSessionLock(error) {',
    `$&
    if (error instanceof acp.RequestError && error.code === -32600 && error.data?.reason === 'thread_active_writer')
        return true;`,
  ),
)
const recoveryFile = join(dirname(registry), 'profile-recovery.js')
const recoverySource = insert(
  await readFile(recoveryFile, 'utf8'),
  'export function retryableRestoreMessage(error, locale, unsent) {',
  `$&
    if (error instanceof AcpClientError && error.cause instanceof RequestError) {
        const hint = codexRestoreMessage(error.cause, locale, unsent);
        if (hint) return hint;
    }`,
)
await writeFile(
  recoveryFile,
  codexRestoreIssue.toString() + '\n' + codexRestoreMessage.toString() + '\n' + recoverySource,
)
await cp('scripts/claude-settings.mjs', join(dirname(registry), 'claude-settings.mjs'))
let source = "import { ClaudeSettings } from './claude-settings.mjs';\n" + (await readFile(registry, 'utf8'))
source = insert(
  source,
  'profileAdapters.set(id, routeAdapter);',
  `$&
                    if (localExecution && config.args?.[1] === 'claude-agent-acp' && !config.args?.[2]?.startsWith('--dsh-bridge=')) {
                        routeAdapter.satSettings = new ClaudeSettings(routeAdapter,
                            route => ctx.emit('llm/models-updated', route),
                            message => ctx.logger.warn(message));
                        routeAdapter.satSettings.start();
                    }`,
)
source = insert(
  source,
  "ctx.on('session/event', (session, event) => {",
  `$&
        if (event.type === 'turn/start')
            for (const adapter of profileAdapters.values()) adapter.satSettings?.begin(session.id);`,
)
const controls = join(dirname(registry), 'session-controls.js')
const mode = insert(
  await readFile(controls, 'utf8'),
  'markConfirmedUserModeForRestore(sessionId, runtime) {\n        if (runtime.cancelledSessionRefreshPending !== true)',
  'markConfirmedUserModeForRestore(sessionId, runtime, settingsChanged = false) {\n        if (!settingsChanged && runtime.cancelledSessionRefreshPending !== true)',
)
await writeFile(
  controls,
  insert(
    mode,
    'selection.agentSessionId !== runtime.cancelledSessionRefreshBindingId',
    'selection.agentSessionId !== (settingsChanged ? runtime.acpSessionId : runtime.cancelledSessionRefreshBindingId)',
  ),
)
// 0.4 natively projects an interrupted dispatch only while idle. Keep its
// compare-and-swap recovery path intact, including explicit launcher retries.
assert.match(source, /sidecar\.readRecoveryState\(sessionId, idle \? 'idle' : undefined\)/)
source = insert(
  source,
  "ctx.on('loader/volatile-update', refreshConfig);",
  `$&
    ctx.provide('agentBridgeReload', {
        refresh: refreshConfig, ownsProvider,
        conflicts: () => Object.keys(agents).filter(id => isForeignProvider(acpRouteId(id))),
    });`,
)
source = insert(
  source,
  'filter(([id, config]) => retiredAgentReason(id, config) === undefined));',
  'filter(([id, config]) => retiredAgentReason(id, config) === undefined && !isForeignProvider(acpRouteId(id))));',
)
await writeFile(registry, source)
const adapter = join(dest, 'lib/host/composition/profile-adapter.js')
let profile = await readFile(adapter, 'utf8')
// The retry action crosses a separate RPC boundary. Store only our static
// hint on the recovery record, never a provider error or executable path.
for (const [stage, receiver] of [
  ['retry', 'this'],
  ['session restore', 'self'],
]) {
  const marker = 'const detail = `ACP ' + stage + ' failed:'
  profile = insert(
    profile,
    marker,
    'const detail = (codexRestoreIssue(error?.cause) && retryableRestoreMessage(error, hostLocale(' +
      receiver +
      '.hostRoot), false)) ?? `ACP ' +
      stage +
      ' failed:',
  )
}
profile = insert(
  profile,
  "code: recovery.kind === 'session-lost' ? recovery.code : 'ACP_RETRY_FAILED',",
  "code: recovery.kind === 'session-lost' ? recovery.code : codexRestoreIssue(error?.cause) ?? 'ACP_RETRY_FAILED',",
)
const remoteErrors = join(dest, 'lib/remote/errors.js')
await writeFile(
  remoteErrors,
  insert(
    await readFile(remoteErrors, 'utf8'),
    "if (error instanceof LlmError && error.code === 'ACP_SESSION_CWD_UNAVAILABLE')",
    `if (error instanceof LlmError && (error.code === 'ACP_CODEX_SESSION_IN_USE' || error.code === 'ACP_CODEX_PROVIDER_CHANGED'))
            throw acpRemoteFailure('resume-conflict', error.message, error);
        $&`,
  ),
)
profile = insert(profile, 'async closeOwnedResources() {', '$&\n        this.satSettings?.close();')
profile = insert(
  profile,
  'async prepareCall(provider, model, signal) {',
  '$&\n        this.satSettings?.scan();',
)
profile = insert(
  profile,
  'const runtimeKey = `${sessionKey}:${generation.id}`;',
  `$&
            if (self.satSettings && admissionProof && self.runtimes.has(runtimeKey))
                await self.satSettings.beforeUse(sessionKey, self.runtimes.get(runtimeKey), admissionProof);`,
)
profile = insert(
  profile,
  'await this.recovery.restoreBinding(sessionId, runtime, binding, signal, { requireFreshConfig: true });',
  `if (this.satSettings) {
                    this.satSettings.scan();
                    await this.satSettings.beforeUse(sessionId, runtime);
                    await assertRuntime();
                }
                $&`,
)
profile = insert(
  profile,
  'code: auth ? error.code : recovery.code,',
  'code: auth ? error.code : codexRestoreIssue(error.cause) ?? recovery.code,',
)
assert.match(profile, /this\.sidecar\.blockUnconfirmedAutoResume\(sessionId\)/)
await writeFile(adapter, codexRestoreIssue.toString() + '\n' + profile)

import { installResourceCapture } from './acp-resources.mjs'
await installResourceCapture(dest)

const { patchNativeHistory } = await import('./acp-native.mjs')
await writeFile(adapter, patchNativeHistory(await readFile(adapter, 'utf8')))
const { buildChildSessions } = await import('./build-child-sessions.mjs')
await buildChildSessions(dest)
const { buildRuntimeBridge } = await import('./acp-runtime-bridge.mjs')
await buildRuntimeBridge(dest)

const { buildKernelSwitch } = await import('./build-kernel-switch.mjs')
await buildKernelSwitch(dest)
const { buildProfileIdentity } = await import('./build-profile-identity.mjs')
await buildProfileIdentity(dest)

for (const path of await readdir(join(dest, 'lib'), { recursive: true })) {
  if (!path.endsWith('.js')) continue
  const file = join(dest, 'lib', path)
  const text = await readFile(file, 'utf8')
  let next = text.replaceAll('dshAcp', 'bridgeAcp')
  if (path === 'typert.host.js')
    next = next.replaceAll('@zaimokuza/dsh-acp-adapter', 'dsh-agent-bridge.protocol')
  if (text !== next) await writeFile(file, next)
}
