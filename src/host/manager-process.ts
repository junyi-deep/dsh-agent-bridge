import type { spawn as spawnType } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { delimiter, isAbsolute, join } from 'node:path'
import { bridges, cliCandidates, findCli, windowsPath } from './local-agents.ts'
import type { KernelId } from '../shared/manager.ts'
import { ManagerError } from './manager-store.ts'

// Use cross-spawn for npm .cmd launchers. Commands and argument lists in this
// module are constants or derived from host-owned absolute installation paths.
const spawn = createRequire(import.meta.url)('cross-spawn') as typeof spawnType

// Discovery and launch must agree, including GUI hosts with a stale PATH.
// Never make another kernel's private installation a place to find this one.
function candidates(kernel: KernelId, host: NodeJS.ProcessEnv, explicitPath: boolean) {
  const win = process.platform === 'win32'
  const env = win
    ? Object.fromEntries(Object.entries(host).map(([key, value]) => [key.toUpperCase(), value]))
    : host
  const variable = [...bridges.values()].find((b) => b.cli === kernel)?.variable
  const command = variable ? env[variable] : undefined
  const path = env.PATH ?? ''
  const files = cliCandidates(kernel, command || kernel, path)
  if (explicitPath || command) return files
  const home = win ? env.USERPROFILE : env.HOME
  if (win) {
    const allowed = windowsPath({ ...env, PATH: '' })
      .split(delimiter)
      .filter((dir) => {
        if (/[/\\]agy[/\\]bin$/i.test(dir)) return kernel === 'agy'
        if (/[/\\]\.opencode[/\\]bin$/i.test(dir)) return kernel === 'opencode'
        return true
      })
    files.push(...cliCandidates(kernel, kernel, allowed.join(delimiter)))
  } else {
    if (home && isAbsolute(home)) {
      files.push(join(home, '.local', 'bin', kernel))
      if (kernel === 'opencode') files.push(join(home, '.opencode', 'bin', kernel))
    }
    if (host === process.env) files.push(join('/opt/homebrew/bin', kernel), join('/usr/local/bin', kernel))
  }
  return [...new Set(files)]
}

export function externalCli(kernel: KernelId, host: NodeJS.ProcessEnv = process.env, explicitPath = false) {
  for (const file of candidates(kernel, host, explicitPath)) {
    try {
      if (!statSync(file).isFile()) continue
      accessSync(file, constants.X_OK)
      return file
    } catch {}
  }
}

export async function external(kernel: KernelId, host: NodeJS.ProcessEnv, explicitPath = false) {
  for (const file of candidates(kernel, host, explicitPath)) {
    try {
      if (!(await stat(file)).isFile()) continue
      await access(file, constants.X_OK)
      return file
    } catch {}
  }
}

export function childEnvironment(host: NodeJS.ProcessEnv) {
  const env = {
    ...host,
    DISABLE_AUTOUPDATER: '1',
    OPENCODE_DISABLE_AUTOUPDATE: '1',
    NO_COLOR: '1',
  } as NodeJS.ProcessEnv
  if (process.platform === 'win32') {
    for (const key of Object.keys(env)) if (key.toUpperCase() === 'PATH') delete env[key]
    env.PATH = windowsPath(host)
  }
  return env
}

export async function run(
  bin: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  timeout = 15000,
) {
  signal.throwIfAborted()
  const stop = AbortSignal.any([signal, AbortSignal.timeout(timeout)])
  // A private POSIX process group contains only this launch and attached
  // helpers. Detached terminals and already-running clients remain independent.
  const group = process.platform !== 'win32'
  const child = spawn(bin, args, {
    cwd,
    env,
    detached: group,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let text = ''
  let stdout = ''
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8')
    stream.on('data', (data: string) => {
      if (stream === child.stdout && stdout.length < 16384) stdout += data.slice(0, 16384 - stdout.length)
      if (text.length < 16384) text += data.slice(0, 16384 - text.length)
    })
  }
  const abort = () => {
    // On Windows a .cmd shim creates a second process. Terminate the
    // requested job tree so cancellation cannot leave npm or a login alive.
    if (
      process.platform === 'win32' &&
      env.SystemRoot &&
      isAbsolute(env.SystemRoot) &&
      child.pid &&
      child.exitCode === null
    ) {
      const kill = spawn(
        join(env.SystemRoot, 'System32', 'taskkill.exe'),
        ['/PID', String(child.pid), '/T', '/F'],
        { windowsHide: true, stdio: 'ignore' },
      )
      kill.once('error', () => child.kill('SIGKILL'))
      kill.once('exit', (code) => {
        if (code !== 0) child.kill('SIGKILL')
      })
    } else if (group && child.pid) {
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch {
        child.kill('SIGKILL')
      }
    } else child.kill('SIGKILL')
  }
  stop.addEventListener('abort', abort, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(new ManagerError('无法启动命令行工具，请检查可执行权限。')))
      child.once('close', resolve)
    })
    if (stop.aborted) throw new ManagerError('命令行操作超时，请检查网络或本机授权窗口后重试。')
    return { code, text, stdout }
  } finally {
    stop.removeEventListener('abort', abort)
  }
}

export async function cliVersion(bin: string, cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const { text, code } = await run(bin, ['--version'], cwd, env, signal)
  const version = /(?:^|[\s:v])(\d{1,5}\.\d{1,5}\.\d{1,10})(?!\d)/i.exec(text)?.[1]
  if (code !== 0 || !version) throw new ManagerError('CLI 版本检查失败，请检查系统架构和二进制权限。')
  return version
}

// Interactive providers own the terminal and the credential prompt. We do
// not display, capture or relay credentials, browser tokens or device codes.
export async function interactive(
  bin: string,
  kernel: 'opencode' | 'pi',
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
) {
  const args = kernel === 'pi' ? [] : ['auth', 'login']
  const failed = '未能打开系统终端，请从终端登录后返回 DSH。'
  if (process.platform === 'darwin') {
    const command =
      'on run argv\ntell application "Terminal"\nactivate\ndo script "cd " & quoted form of item 1 of argv & " && exec " & quoted form of item 2 of argv & " ' +
      args.join(' ') +
      '"\nend tell\nend run'
    const result = await run('/usr/bin/osascript', ['-e', command, cwd, bin], cwd, env, signal)
    if (result.code !== 0) throw new ManagerError(failed)
  } else if (process.platform === 'win32') {
    if (!env.SystemRoot || !isAbsolute(env.SystemRoot)) throw new ManagerError(failed)
    const ps = join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const cmd =
      '$ErrorActionPreference="Stop"; Start-Process -FilePath $env:DSH_LOGIN_CLI' +
      (args.length ? ' -ArgumentList "auth","login"' : '')
    const result = await run(
      ps,
      ['-NoProfile', '-NonInteractive', '-Command', cmd],
      cwd,
      { ...env, DSH_LOGIN_CLI: bin },
      signal,
    )
    if (result.code !== 0) throw new ManagerError(failed)
  } else {
    for (const cli of ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm']) {
      const term = await findCli({ cli }, {}, env)
      if (!term) continue
      const child = spawn(term, [cli === 'gnome-terminal' ? '--' : '-e', bin, ...args], {
        cwd,
        env,
        detached: true,
        stdio: 'ignore',
      })
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => {
          child.unref()
          resolve()
        })
        child.once('error', () => reject(new ManagerError(failed)))
      })
      return
    }
    throw new ManagerError(failed)
  }
}

// A help probe exercises the installed executable without starting a model
// turn. Pre-release builds and incomplete flag sets stay on the ACP route.
export async function firstRoute(
  kernel: KernelId,
  bin: string,
  cwd: string,
  host: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<{ route: 'acp' | 'native'; version: string }> {
  const env = childEnvironment(host)
  const version = await run(bin, ['--version'], cwd, env, signal)
  const number = /\b\d{1,5}\.\d{1,5}\.\d{1,10}\b/.exec(version.text)?.[0]
  if (version.code !== 0 || !number) throw new ManagerError('CLI 版本检查失败。')
  if (kernel !== 'codex' && kernel !== 'claude') return { route: 'acp', version: number }
  const stable =
    kernel === 'codex'
      ? /^(?:codex-cli|codex) (?:0\.1\d{2}|[1-9]\d*\.\d+)\.\d+$/i
      : /^2\.\d+\.\d+ \(Claude Code\)$/i
  if (!stable.test(version.stdout.trim())) return { route: 'acp', version: number }
  const flags =
    kernel === 'codex'
      ? ['--listen', 'stdio://']
      : [
          '--input-format',
          '--output-format',
          'stream-json',
          '--include-partial-messages',
          '--permission-prompt-tool',
        ]
  try {
    const help = await run(bin, kernel === 'codex' ? ['app-server', '--help'] : ['--help'], cwd, env, signal)
    if (help.code === 0 && flags.every((flag) => help.text.includes(flag)))
      return { route: 'native', version: number }
  } catch {
    // The CLI is installed but could not confirm the direct protocol.
  }
  return { route: 'acp', version: number }
}
