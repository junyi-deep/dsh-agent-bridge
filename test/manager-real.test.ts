// Opt-in network test. Official releases, --version, Codex model/list and agy ACP initialize.
// No provider login, model turn, real HOME, history or global package changes.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'
import { findCli } from '../src/host/local-agents.ts'
import { applyKernelEnvironment, kernelRuntime, KernelManager } from '../src/host/manager.ts'
import { changeInstallation } from '../src/host/manager-install.ts'
import { kernelId } from '../src/shared/manager.ts'

async function catalog(root: string, env: NodeJS.ProcessEnv) {
  let settings: Record<string, unknown> = {}
  const manager = new KernelManager(root, env, {
    read: () => settings,
    async edit(change) {
      settings = change(settings)
    },
  })
  const current = (await manager.request({ action: 'list' })).rows.find((row) => row.kernel === 'codex')!
  const result = await manager.request({
    expectedActive: current.active,
    expectedRevision: current.revision,
    action: 'add',
    kernel: 'codex',
    provider: 'kimi-global',
    label: '临时 Kimi',
  })
  assert.equal(result.error, undefined)
  const rt = manager.runtime('codex', result.rows.find((row) => row.kernel === 'codex')!.accounts.at(-1)!.id)
  const cli = { ...env, KIMI_API_KEY: 'test-only' }
  applyKernelEnvironment('codex', rt, cli)
  const child = spawn(rt.executable!, ['app-server'], {
    cwd: root,
    env: cli,
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: 15000,
  })
  const ended = new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve())
    child.once('error', reject)
  })
  const send = (packet: object) => child.stdin.write(JSON.stringify(packet) + '\n')
  try {
    send({ method: 'initialize', id: 1, params: { clientInfo: { name: 'bridge_test', version: '1.0' } } })
    for await (const line of createInterface({ input: child.stdout })) {
      const packet = JSON.parse(line)
      assert.equal(packet.error, undefined)
      if (packet.id === 1) {
        send({ method: 'initialized' })
        send({ method: 'model/list', id: 2, params: {} })
      }
      if (packet.id === 2) {
        assert.ok(packet.result.data.some((x: { id: string }) => x.id === 'k3.2-flash'))
        return
      }
    }
    assert.fail('Codex quit before returning the isolated model list')
  } finally {
    child.kill()
    await ended
    manager.dispose()
  }
}

// Restrict macOS Keychain and browser access in addition to the fresh HOME.
// Never send a prompt or start an OAuth transaction during this test.
async function checkAgy(root: string, env: NodeJS.ProcessEnv) {
  const bin = kernelRuntime('agy', root).executable!
  const policy =
    '(version 1)(allow default)(deny network*)(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.securityd.xpc") (global-name "com.apple.coreservices.launchservicesd"))(deny file-read* file-write* (subpath "/Users"))'
  const mac = process.platform === 'darwin'
  const command = mac ? '/usr/bin/sandbox-exec' : bin
  const args = mac ? ['-p', policy, bin] : []
  const options = {
    cwd: root,
    env: { ...env, BROWSER: '/usr/bin/false', XDG_OPEN: '/usr/bin/false' },
    timeout: 20000,
  }
  if (mac) {
    const status = spawnSync(command, [...args, 'login', '--status'], { ...options, stdio: 'ignore' })
    assert.equal(status.status, 1, 'expected no login in isolated agy')
  }
  const child = spawn(command, [...args, 'acp', '--stdio'], { ...options, stdio: ['pipe', 'pipe', 'ignore'] })
  const ended = new Promise<void>((resolve, reject) => {
    child.once('exit', () => resolve())
    child.once('error', reject)
  })
  try {
    const init = {
      jsonrpc: '2.0',
      method: 'initialize',
      id: 1,
      params: {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: 'bridge_test', version: '1.0.0' },
      },
    }
    child.stdin.write(JSON.stringify(init) + '\n')
    for await (const line of createInterface({ input: child.stdout })) {
      const packet = JSON.parse(line)
      if (packet.id !== 1) continue
      assert.equal(packet.result?.protocolVersion, 1)
      assert.ok(packet.result?.agentCapabilities)
      return
    }
    assert.fail('agy quit before ACP initialize')
  } finally {
    child.kill()
    await ended
  }
}

const selection = process.env.DSH_BRIDGE_REAL_INSTALL
if (selection === '1' || selection === 'agy')
  test('isolated CLI installs and protocol checks', async (t) => {
    const start = mkdtempSync(join(tmpdir(), 'bridge-cli-'))
    t.after(() => rmSync(start, { recursive: true, force: true }))
    const root = join(start, 'managed')
    const bin = join(start, 'bin')
    mkdirSync(bin)
    const npm = await findCli({ cli: 'npm' }, {})
    assert.ok(npm, 'npm must be on PATH')
    const win = process.platform === 'win32'
    const env: NodeJS.ProcessEnv = {
      HOME: start,
      USERPROFILE: start,
      LOCALAPPDATA: start,
      APPDATA: start,
      TMPDIR: start,
      TEMP: start,
      TMP: start,
      NPM_CONFIG_CACHE: join(start, 'cache'),
      NPM_CONFIG_USERCONFIG: join(start, 'npmrc'),
      CLAUDE_CONFIG_DIR: join(start, 'claude'),
      CODEX_HOME: join(start, 'codex'),
      XDG_CONFIG_HOME: join(start, 'config'),
      XDG_DATA_HOME: join(start, 'data'),
      XDG_CACHE_HOME: join(start, 'cache-xdg'),
    }
    if (win) {
      Object.assign(env, {
        SystemRoot: process.env.SystemRoot,
        ComSpec: process.env.ComSpec,
        PATHEXT: process.env.PATHEXT,
      })
      env.PATH = [bin, join(env.SystemRoot!, 'System32')].join(delimiter)
      writeFileSync(join(bin, 'npm.cmd'), '@echo off\r\ncall "' + npm + '" %*\r\n')
      writeFileSync(join(bin, 'node.cmd'), '@echo off\r\n"' + process.execPath + '" %*\r\n')
    } else {
      symlinkSync(process.execPath, join(bin, 'node'))
      symlinkSync(npm, join(bin, 'npm'))
      env.PATH = [bin, '/bin', '/usr/bin'].join(delimiter)
    }
    for (const kernel of kernelId.options) {
      if (selection === 'agy' && kernel !== 'agy') continue
      await changeInstallation(root, kernel, 'install', env, t.signal)
      assert.ok(kernelRuntime(kernel, root).executable)
      if (kernel === 'codex') await catalog(root, env)
      if (kernel === 'agy') await checkAgy(root, env)
      const manager = new KernelManager(root, env)
      const row = (await manager.request({ action: 'list' })).rows.find((item) => item.kernel === kernel)
      manager.dispose()
      assert.equal(row?.installation, 'managed')
      t.diagnostic(kernel + ' ' + row.version)
      await changeInstallation(root, kernel, 'uninstall', env, t.signal)
      assert.equal(kernelRuntime(kernel, root).executable, undefined)
      rmSync(join(start, 'cache'), { recursive: true, force: true })
    }
  })
