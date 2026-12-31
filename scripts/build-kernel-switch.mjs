import assert from 'node:assert/strict'
import { copyFile, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Apply only after the standalone companion has been built. A separately installed
// provider keeps its original session contract and can still use linked branches.
export async function buildKernelSwitch(dest) {
  const base = join(dest, 'lib/host/composition')
  await copyFile(new URL('./kernel-switch.mjs', import.meta.url), join(base, 'kernel-switch.mjs'))
  await copyFile(new URL('./kernel-activity.mjs', import.meta.url), join(base, 'kernel-activity.mjs'))
  async function adapt(name, changes, imports = '') {
    const file = join(base, name + '.js')
    let text = await readFile(file, 'utf8')
    for (const [marker, replacement] of changes) {
      assert.equal(text.split(marker).length, 2, 'Unexpected bundled ACP switch hook: ' + marker)
      text = text.replace(marker, replacement)
    }
    await writeFile(file, imports + text)
  }
  await adapt(
    'installed-profile-registry',
    [
      [
        'const profileAdapters = new Map();',
        `$&
    const bridgeSwitch = sidecar && createKernelSwitch(ctx, sidecar, profileAdapters, {
        ownsProvider, select: selectSessionModel, persisted: hasPersistedKernelSelection,
        compatible: acpLaunchFingerprintsCompatible, recovery: toRecoveryState,
    });
    if (bridgeSwitch) ctx.provide('agentBridgeKernelSwitch', bridgeSwitch);`,
      ],
      [
        'return session.requestHeader()?.config.provider;',
        `return bridgeSwitch?.active(sessionId)?.provider ?? session.requestHeader()?.config.provider;`,
      ],
      [
        'return (await ownedSidecar?.hasDurableActivityOwner(sessionId)) ?? false;',
        'return journalOwner(ownedSidecar, sessionId);',
      ],
      [
        `if (await input.sidecar.hasDurableActivityOwner(input.sessionId))
        return 'owned';
    const binding = await input.sidecar.readLatestBinding(input.sessionId);`,
        `if (await journalOwner(input.sidecar, input.sessionId)) return 'owned';
    const binding = await input.sidecar.readLatestBinding(input.sessionId);`,
      ],
      [
        'liveProvider = sessionStore?.get(sessionId)?.requestHeader()?.config.provider;',
        'liveProvider = bridgeSwitch?.active(sessionId)?.provider ?? sessionStore?.get(sessionId)?.requestHeader()?.config.provider;',
      ],
      [
        'return bindings.filter((entry) => entry.binding.provider === provider).length;',
        `return bindings.filter((entry) => entry.binding.provider === provider).length + (bridgeSwitch?.count(provider) ?? 0);`,
      ],
      [
        'listBoundProviders: () => sidecar.listBoundProviders(),',
        'listBoundProviders: async () => [...new Set([...(await sidecar.listBoundProviders()), ...(bridgeSwitch?.providers() ?? [])])],',
      ],
    ],
    `import { createKernelSwitch,hasPersistedKernelSelection } from './kernel-switch.mjs';
import { journalOwner } from './kernel-activity.mjs';
import { selectSessionModel } from './session-model-selection.js';
import { acpLaunchFingerprintsCompatible } from '../../domain/session/launch-fingerprint.js';
import { toRecoveryState } from '../../persistence/binding-records.js';
`,
  )
  await adapt('backend-guard', [
    [
      'const previous = session.requestHeader()?.config.provider;',
      `$&
            const slot = projectionCtx.get('agentBridgeKernelSwitch', false)?.gate(agent, modelSelection);
            if (slot === 'blocked') throw backendChangeRequiresNewSession(projectionCtx);`,
    ],
    [
      'if (session.header.origin === undefined &&',
      "if (slot !== 'new' && slot !== 'resume' && session.header.origin === undefined &&",
    ],
    [
      'const previous = session.requestHeader()?.config ?? null;',
      `const slot = projectionCtx.get('agentBridgeKernelSwitch', false)?.gate(payload.agent, resolved);
            if (slot === 'blocked') throw backendChangeRequiresNewSession(projectionCtx);
            const previous = slot === 'new' ? null : slot === 'resume' ? resolved : session.requestHeader()?.config ?? null;`,
    ],
    [
      'if (previous === null && !facts.priorSemanticHistory)',
      "if (previous === null && (slot === 'new' || !facts.priorSemanticHistory))",
    ],
  ])
  // Treat return to the saved named model as a continuation. Keep the adapter's
  // dispatch-time model confirmation. The stock context-capacity exception only
  // applies to an authorized external route whose own runtime owns its budget.
  await adapt('named-model-compaction', [
    [
      'const switchable = (agent, target) => {',
      `const externalSwitch = (agent, target) =>
            ownsProvider(target.provider) &&
            ['resume', 'new'].includes(ctx.get('agentBridgeKernelSwitch', false)?.gate(agent, target));
        $&`,
    ],
    [
      '!switchable(step.agent, step.modelSelection))',
      '!switchable(step.agent, step.modelSelection) && !externalSwitch(step.agent, step.modelSelection))',
    ],
    [
      'const continuation = previous?.provider === target.provider &&\n                    previous.model === target.model &&',
      'const continuation = (externalSwitch(agent, target) || (previous?.provider === target.provider && previous.model === target.model)) &&',
    ],
    [
      'if (switching && captured?.carrier === this)',
      'if ((switching || externalSwitch(agent, target)) && captured?.carrier === this)',
    ],
  ])
  // A native import or fork applies solely to the first owning route. A switch
  // may create a different route only after the source has been durably bound.
  await adapt('profile-adapter', [
    [
      'const durableSidecar = self.sidecar;',
      `$&
            const kernelOwner = self.hostRoot?.get('agents', false)?.get(sessionKey);
            const slot = kernelOwner && self.hostRoot.get('agentBridgeKernelSwitch', false)?.gate(kernelOwner, options);
            if (slot === 'blocked') throw LlmError.fromFailure({code:'ACP_BACKEND_RECOVERY_REQUIRED', message:'请先确认会话的内核绑定。'});
            const independent = slot === 'new';`,
    ],
    ['const undeliveredStart = !forceBlank &&', 'const undeliveredStart = !independent && !forceBlank &&'],
    [
      'const ordinaryFork = session?.header?.isSeeded &&',
      'const ordinaryFork = !independent && session?.header?.isSeeded &&',
    ],
    [
      'if (!forceBlank &&\n                        session?.header?.isSeeded &&',
      'if (!independent && !forceBlank &&\n                        session?.header?.isSeeded &&',
    ],
    [
      'if (!forceBlank && !forked && session?.header?.isSeeded === true',
      'if (!independent && !forceBlank && !forked && session?.header?.isSeeded === true',
    ],
    [
      "if (!forceBlank && sessionKey.startsWith('session-bridge-native-'))",
      "if (!independent && !forceBlank && sessionKey.startsWith('session-bridge-native-'))",
    ],
  ])
}
