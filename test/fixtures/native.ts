import { createRequire } from 'node:module'
import type { spawn as spawnProcess } from 'node:child_process'
import type { NativeDriverFactory, openKernelConnection } from '#bridge-acp'

const spawn: typeof spawnProcess = createRequire(import.meta.url)('cross-spawn')

// Provide DSH's managed process boundary with real pipes. Tests run with an
// explicit environment and a controllable model or CLI on the other end.
export function nativeSpec(
  nativeKernel: 'claude' | 'codex',
  cli: string,
  cwd: string,
  nativeDriver: NativeDriverFactory,
  host: NodeJS.ProcessEnv = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot },
): Parameters<typeof openKernelConnection>[0] {
  return {
    nativeKernel,
    argv: [cli],
    cwd,
    env: {},
    subprocess: {
      nativeDriver,
      localExecution: true,
      async resolveExecutable(command) {
        return command
      },
      spawn({ argv, env, cwd }) {
        const child = spawn(argv[0]!, argv.slice(1), { cwd, env: { ...host, ...env }, stdio: 'pipe' })
        const done = new Promise<{ exitCode: number | null; signal: string | null }>((resolve, reject) => {
          child.once('error', reject)
          child.once('close', (exitCode, signal) => resolve({ exitCode, signal }))
        })
        return {
          stdin: child.stdin,
          stdout: child.stdout,
          stderr: child.stderr,
          done,
          terminate() {
            child.kill('SIGKILL')
          },
          async waitForExit() {
            await done
            return true
          },
        }
      },
    },
  }
}
