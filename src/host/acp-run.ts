import { parseLaunch } from '../shared/profiles.ts'
import { account } from '../shared/manager.ts'
import { kernelRuntime, applyKernelEnvironment } from './manager.ts'
import { accountRuntime } from './manager-accounts.ts'
import { managerRoot } from './manager-store.ts'
import { initialChoice } from './kernel-config.ts'
import { external } from './manager-process.ts'
// This process runs with the profile's actual environment, including changes
// made since the last scan. Resolve again and fail closed before importing ACP.
import { fileURLToPath } from 'node:url'
import { bridges, findCli } from './local-agents.ts'

const command = process.argv[2] ?? ''
const bridge = bridges.get(command)
if (!bridge) throw new Error('Unknown ACP bridge')
const explicit = process.env.DSH_BRIDGE_EXPLICIT_PATH === '1'
delete process.env.DSH_BRIDGE_EXPLICIT_PATH
const mode = parseLaunch(process.argv.slice(3))
const kernel = bridge.cli as 'claude' | 'codex' | 'pi'
if (mode?.route === 'native') throw Error('Native profiles require the host driver')
if (mode && kernel === 'pi') throw Error('Invalid Pi profile')
const override = explicit || !!process.env[bridge.variable]
const metadata = process.env.DSH_BRIDGE_ACCOUNT_OPTIONS
delete process.env.DSH_BRIDGE_ACCOUNT_OPTIONS
const selection =
  mode && mode.account !== 'default'
    ? {
        active: mode.account,
        route: mode.route,
        accounts: [account.parse(JSON.parse(metadata ?? 'null'))],
      }
    : undefined
const runtime = !override
  ? kernelRuntime(kernel, undefined, mode?.account ?? 'default', selection)
  : mode
    ? {
        ...accountRuntime(kernel, managerRoot(), selection ?? initialChoice(kernel), mode.account),
        executable: undefined,
      }
    : undefined
const cli = override
  ? await findCli(bridge, process.env)
  : (runtime?.executable ?? (await external(kernel, process.env)))
if (!cli) throw new Error('Local CLI not found: ' + bridge.cli)
if (mode && runtime) {
  applyKernelEnvironment(kernel, runtime)
  process.argv.splice(3, 1)
}
if (runtime?.executable === cli) process.env.DISABLE_AUTOUPDATER = '1'
process.env[bridge.variable] = cli
const entry =
  command === 'pi-acp'
    ? import.meta.resolve('pi-acp')
    : new URL('../bridges/' + command + '.js', import.meta.url).href
process.argv.splice(1, 2, fileURLToPath(entry))
await import(entry)
