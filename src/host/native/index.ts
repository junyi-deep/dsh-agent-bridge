import type { NativeDriverFactory } from '#bridge-acp'
import { providerEnvironment } from '../manager-accounts.ts'
import { account } from '../../shared/manager.ts'
import { applyKernelEnvironment, kernelRuntime } from '../manager.ts'
import { ClaudeSession } from './claude.ts'
import { CodexSession } from './codex.ts'

// Pass only explicit overrides to DSH. It owns the scrubbed parent environment.
// An isolated identity also removes inherited provider configuration. Account
// metadata and credentials never become CLI arguments or session event data.
export const nativeDriver: NativeDriverFactory = (kernel, launch, overrides) => {
  const Driver = kernel === 'claude' ? ClaudeSession : CodexSession
  const { DSH_BRIDGE_ACCOUNT_OPTIONS: metadata, ...explicit } = overrides
  const env: NodeJS.ProcessEnv = explicit
  if (metadata) {
    const record = account.parse(JSON.parse(metadata))
    if (record.id !== 'default') {
      const runtime = kernelRuntime(kernel, undefined, record.id, {
        route: 'native',
        active: record.id,
        accounts: [record],
      })
      if (runtime.keyEnv) env[runtime.keyEnv] = process.env[runtime.keyEnv]
      applyKernelEnvironment(kernel, runtime, env)
      for (const name of Object.keys(process.env)) {
        if (providerEnvironment.test(name) && !Object.hasOwn(env, name)) env[name] = undefined
      }
    }
  }
  return new Driver({ ...launch, spawn: (args) => launch.spawn(args, env) })
}
