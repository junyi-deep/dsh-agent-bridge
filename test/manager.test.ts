import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as pause } from 'node:timers/promises'
import { KernelManager, kernelRuntime, applyKernelEnvironment } from '../src/host/manager.ts'
import {
  managerRequest,
  type KernelId,
  type ManagerRequest,
  type ManagerView,
} from '../src/shared/manager.ts'
import { external, externalCli } from '../src/host/manager-process.ts'
import { resolvedProfile } from '../src/host/managed-profiles.ts'
import { stateFor, save } from '../src/host/manager-store.ts'

const win = process.platform === 'win32'
const binary = (name: string) => name + (win ? (name === 'claude' ? '.exe' : '.cmd') : '')
const row = (view: ManagerView, kernel: KernelId) => view.rows.find((x) => x.kernel === kernel)!
async function issue(manager: KernelManager, request: Exclude<ManagerRequest, { action: 'list' }>) {
  const current = row(await manager.request({ action: 'list' }), request.kernel)
  return manager.request({ ...request, expectedActive: current.active, expectedRevision: current.revision })
}
async function addAndSelect(manager: KernelManager, request: Extract<ManagerRequest, { action: 'add' }>) {
  const added = await issue(manager, request)
  if (added.error) return added
  return issue(manager, {
    action: 'select',
    kernel: request.kernel,
    id: row(added, request.kernel).accounts.at(-1)!.id,
  })
}
function command(path: string, source: string) {
  if (win && path.endsWith('claude.exe')) {
    // Windows discovers only a native Claude executable. Node consumes
    // --version before NODE_OPTIONS preloads, so put the script before
    // the probe flags, just as the other platforms' launchers do.
    writeFileSync(path + '.cjs', source)
    writeFileSync(
      path + '.cs',
      `using System.Diagnostics;
class Launcher {
  static int Main(string[] flags) {
    var script = System.Reflection.Assembly.GetExecutingAssembly().Location + ".cjs";
    var start = new ProcessStartInfo(@"${process.execPath}", (char)34 + script + (char)34 + " " + string.Join(" ", flags));
    start.UseShellExecute = false;
    using (var child = Process.Start(start)) {
      child.WaitForExit();
      return child.ExitCode;
    }
  }
}`,
    )
    const compiler = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
    execFileSync(compiler, ['/nologo', '/out:' + path, path + '.cs'])
    return
  }
  if (win) {
    writeFileSync(path + '.cjs', source)
    writeFileSync(path, '@echo off\r\n"' + process.execPath + '" "%~f0.cjs" %*\r\n')
  } else
    writeFileSync(
      path,
      '#!/bin/sh\nexec "' +
        process.execPath +
        '" -e ' +
        "'" +
        source.replaceAll("'", "'\\''") +
        '\' -- "$@"\n',
      { mode: 0o700 },
    )
}
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'DSH 管理测试 '))
  const root = join(dir, 'bridge')
  const env: NodeJS.ProcessEnv = {
    HOME: dir,
    USERPROFILE: dir,
    LOCALAPPDATA: dir,
    APPDATA: dir,
    PATH: dir,
    TMPDIR: dir,
  }
  if (win) {
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
      PATHEXT: process.env.PATHEXT,
    })
  }
  let settings: Record<string, unknown> = { aiApproval: false }
  const config = {
    read: () => settings,
    async edit(change: (value: Record<string, unknown>) => Record<string, unknown>) {
      settings = change(structuredClone(settings))
    },
  }
  const manager = new KernelManager(root, env, config)
  manager.verifyConnection = async () => ({ permissions: 'readable', catalog: true })
  t.after(async () => {
    await manager.dispose()
    rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  })
  async function settled(kernel: KernelId) {
    for (let i = 0; i < 400; i++) {
      const item = row(await manager.request({ action: 'list' }), kernel)
      if (!item.busy && !item.checkingAccount) return item
      await pause(20)
    }
    throw Error('timeout')
  }
  return { dir, root, env, manager, settled, config }
}

test('manager rejects shell input, unrelated secret names, invalid dispatch, and unexpected paths', () => {
  for (const input of [
    { action: 'install', kernel: 'npm' },
    { action: 'install', kernel: 'claude', path: 'owned-by-user' },
    { action: 'add', kernel: 'claude', provider: 'kimi', keyEnv: 'GITHUB_TOKEN', label: 'bad' },
    { action: 'add', kernel: 'codex', provider: 'kimi', model: 'k3"\nbase_url = "bad', label: 'bad' },
    { action: 'add', kernel: 'codex', provider: 'kimi', label: 'sk-private-item' },
    { action: 'forget', kernel: 'claude', id: '../default' },
    { action: 'route', kernel: 'pi', route: 'native' },
  ])
    assert.equal(managerRequest.safeParse(input).success, false)
})

test('isolated accounts persist, preserve original thread homes, and never fall back to a different account', async (t) => {
  const { manager } = fixture(t)
  const kernel = 'codex'
  assert.deepEqual(manager.runtime(kernel).env, {})
  const account = row(
    await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' }),
    kernel,
  )
  assert.equal(account.accounts.length, 2)
  const path = manager.runtime(kernel, account.active).env.CODEX_HOME!
  writeFileSync(join(path, 'auth.json'), 'retained-test-file')
  assert.equal(managerRequest.safeParse({ action: 'forget', kernel, id: account.active }).success, false)
  await issue(manager, { action: 'route', kernel, route: 'native' })
  await issue(manager, { action: 'select', kernel, id: 'default' })
  assert.equal(manager.runtime(kernel).route, 'native')
  assert.deepEqual(manager.runtime(kernel).env, {})
  assert.equal(manager.runtime(kernel, account.active).env.CODEX_HOME, path)
  assert.throws(() => manager.runtime(kernel, 'not-an-account'))
  assert.equal(readFileSync(join(path, 'auth.json'), 'utf8'), 'retained-test-file')
})

test('Kimi provider routes only selected credentials in child processes, CC Switch keeps CLI configuration', async (t) => {
  const { dir, config, env, manager, settled } = fixture(t)
  env.KIMI_WORK_API_KEY = 'isolated-value'
  env.KIMI_API_KEY = 'other-value'
  env.ANTHROPIC_AUTH_TOKEN = 'legacy-value'
  env.OPENAI_API_KEY = 'legacy-openai'
  for (const kernel of ['claude', 'codex'] as const) {
    command(join(dir, binary(kernel)), 'process.exit(1)')
    const input = {
      action: 'add',
      kernel,
      provider: 'kimi-global',
      label: 'Kimi Work',
      keyEnv: 'KIMI_WORK_API_KEY',
    } as const
    const result = await addAndSelect(manager, input)
    assert.equal(result.error, undefined)
    const runtime = manager.runtime(kernel)
    assert.equal((await settled(kernel)).auth, 'configured')
    delete env.KIMI_WORK_API_KEY
    await manager.request({ action: 'list', accounts: 'refresh' })
    assert.equal((await settled(kernel)).auth, 'signed-out')
    env.KIMI_WORK_API_KEY = 'isolated-value'
    const view = JSON.stringify({ runtime, result, settings: config.read() })
    assert.doesNotMatch(view, /isolated-value|other-value|legacy-value/)
    const child = { ...env }
    applyKernelEnvironment(kernel, runtime, child)
    assert.equal(child.ANTHROPIC_AUTH_TOKEN, undefined)
    assert.equal(child.OPENAI_API_KEY, undefined)
    assert.equal(child[kernel === 'codex' ? 'KIMI_API_KEY' : 'ANTHROPIC_API_KEY'], 'isolated-value')
    const path = runtime.env.CLAUDE_CONFIG_DIR ?? runtime.env.CODEX_HOME!
    if (kernel === 'claude') {
      assert.equal(child.ANTHROPIC_BASE_URL, 'https://api.kimi.ai/coding/')
      assert.equal(child.ANTHROPIC_DEFAULT_HAIKU_MODEL, 'k3.2-flash')
    } else {
      const config = readFileSync(join(path, 'config.toml'), 'utf8')
      assert.match(config, /model_provider = "kimi"/)
      assert.match(config, /api\.kimi\.ai\/coding\/v1/)
      assert.doesNotMatch(config, /isolated-value/)
    }
    assert.throws(() => applyKernelEnvironment(kernel, runtime, {}), /Kimi/)
    const file = join(path, 'kimi.key')
    writeFileSync(file, 'test-only-local-key', { mode: 0o600 })
    const fallback: NodeJS.ProcessEnv = {}
    applyKernelEnvironment(kernel, runtime, fallback)
    assert.ok(Object.values(fallback).includes('test-only-local-key'))
    if (!win) {
      chmodSync(file, 0o644)
      assert.throws(() => applyKernelEnvironment(kernel, runtime, {}))
    }
    const switched = await addAndSelect(manager, {
      action: 'add',
      kernel,
      label: 'CC Switch',
      provider: 'cc-switch',
    })
    assert.equal(switched.error, undefined)
    assert.equal((await settled(kernel)).auth, 'unknown')
    env[kernel === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = dir
    writeFileSync(join(dir, kernel === 'codex' ? 'config.toml' : 'settings.json'), '')
    await manager.request({ action: 'list', accounts: 'refresh' })
    assert.equal((await settled(kernel)).auth, 'configured')
    const local = manager.runtime(kernel)
    assert.deepEqual(local.env, {})
    const cleaned: NodeJS.ProcessEnv = { ...env, CLAUDE_CONFIG_DIR: dir }
    applyKernelEnvironment(kernel, local, cleaned)
    assert.equal(cleaned.CLAUDE_CONFIG_DIR, dir)
    assert.equal(cleaned.ANTHROPIC_AUTH_TOKEN, undefined)
  }
})

test('external install is never updated, taken over, or removed; failed diagnostics can be retried', async (t) => {
  const { dir, manager, settled } = fixture(t)
  const kernel = 'codex'
  const file = join(dir, binary(kernel))
  command(
    file,
    'console.log(process.argv.includes("--version")?"codex-cli 0.123.1":"Logged in using ChatGPT private@example.org")',
  )
  for (const action of ['install', 'update', 'uninstall'] as const) {
    await issue(manager, { action, kernel })
    const state = await settled(kernel)
    assert.equal(state.installation, 'external')
    assert.match(state.detail!, /托管/)
    assert.ok(existsSync(file))
  }
  let fail = true
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    assert.equal(url, 'https://auth.openai.com/')
    assert.equal(init.method, 'HEAD')
    assert.equal(init.headers, undefined)
    if (fail) throw Object.assign(Error('private@example.org'), { cause: { code: 'ENOTFOUND' } })
    return new Response(null, { status: 401 })
  })
  await issue(manager, { action: 'diagnose', kernel })
  const failed = await settled(kernel)
  assert.equal(failed.network, 'failed')
  assert.equal(failed.auth, 'signed-in')
  assert.match(failed.detail!, /DNS/)
  assert.equal(failed.version, '0.123.1')
  assert.doesNotMatch(JSON.stringify(failed), /private|@example/)
  fail = false
  await issue(manager, { action: 'diagnose', kernel })
  assert.equal((await settled(kernel)).network, 'ok')
})

test('login uses the active isolated directory, allows cancellation, and never returns CLI output', async (t) => {
  const { dir, manager, settled, env } = fixture(t)
  const kernel = 'codex'
  command(
    join(dir, binary(kernel)),
    `
    const fs=require('node:fs'),path=require('node:path')
    if(process.argv.includes('--version')) console.log('codex-cli 1.0.0')
    else if(process.argv.includes('status')) console.log('Logged in using ChatGPT')
    else if(process.env.SLOW) setTimeout(()=>{},15000)
    else {
      fs.writeFileSync(path.join(process.env.CODEX_HOME,'proof'),'authorized')
      console.error('browser-token-do-not-forward')
    }
  `,
  )
  await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' })
  env.SLOW = '1'
  await issue(manager, { action: 'login', kernel })
  assert.ok((await issue(manager, { action: 'login', kernel })).error)
  await issue(manager, { action: 'cancel', kernel })
  assert.match((await settled(kernel)).detail!, /取消/)
  delete env.SLOW
  await issue(manager, { action: 'login', kernel })
  const completed = await settled(kernel)
  assert.equal(completed.auth, 'signed-in')
  assert.doesNotMatch(JSON.stringify(completed), /browser-token/)
  assert.ok(existsSync(join(manager.runtime(kernel).env.CODEX_HOME!, 'proof')))
})

test('managed install verifies, rolls back failed updates, protects owned metadata and preserves user files', async (t) => {
  const { dir, root, manager, settled, env } = fixture(t)
  const kernel = 'pi'
  let registrations = 0
  manager.onInstalled = async () => {
    registrations++
    throw Error('test-private-reason')
  }
  const npm = join(dir, binary('npm'))
  command(
    npm,
    `
    if(!process.argv.includes('--ignore-scripts')||!process.argv.includes('@earendil-works/pi-coding-agent@latest')) process.exit(1)
    const fs=require('node:fs')
    fs.mkdirSync('node_modules/.bin',{recursive:true})
    const value=process.env.FAIL?'invalid':process.env.VER
    const bin=process.platform==='win32'?'pi.cmd':'pi'
    fs.writeFileSync('node_modules/.bin/'+bin,(bin==='pi'?'#!/bin/sh\\n':'@')+'echo '+value+'\\n',{mode:0o700})
  `,
  )
  env.VER = '1.0.0'
  const history = join(dir, '.pi')
  mkdirSync(history)
  writeFileSync(join(history, 'session'), 'user history')
  async function perform(action: 'install' | 'uninstall' | 'update') {
    await issue(manager, { action, kernel })
    return settled(kernel)
  }
  const state = await perform('install')
  assert.equal(state.installation, 'managed', state.detail)
  assert.equal(registrations, 1)
  assert.match(state.detail!, /自动注册/)
  const original = kernelRuntime(kernel, root).executable!
  assert.ok(existsSync(original))
  let waiting = false
  manager.waitForIdle = async (_kernel, signal) => {
    waiting = true
    await pause(10000, undefined, { signal })
  }
  await issue(manager, { action: 'update', kernel })
  assert.equal(waiting, true)
  assert.equal(kernelRuntime(kernel, root).executable, original)
  await issue(manager, { action: 'cancel', kernel })
  assert.match((await settled(kernel)).detail!, /取消/)
  manager.waitForIdle = undefined
  env.FAIL = '1'
  assert.match((await perform('update')).detail!, /版本/)
  assert.equal(kernelRuntime(kernel, root).executable, original)
  delete env.FAIL
  manager.beforePublish = (candidate) => {
    assert.equal(candidate, 'pi')
    throw Error('busy')
  }
  for (const action of ['update', 'uninstall'] as const) {
    assert.match((await perform(action)).detail!, /等待/)
    assert.equal(kernelRuntime(kernel, root).executable, original)
    assert.ok(existsSync(original))
  }
  manager.beforePublish = undefined
  rmSync(original)
  const missing = row(await manager.request({ action: 'list' }), kernel)
  assert.equal(missing.installation, 'managed')
  assert.equal(missing.repair, true)
  assert.match(missing.detail!, /修复托管程序/)
  env.VER = '2.0.0'
  assert.equal((await perform('update')).version, '2.0.0')
  assert.equal(existsSync(original), false)
  const id = stateFor(root, kernel).installed!.id
  const owner = join(root, 'cli', kernel, id, '.dsh-agent-bridge')
  const current = kernelRuntime(kernel, root).executable!
  const confirmed = await manager.request({
    action: 'uninstall',
    kernel,
    expectedActive: state.active,
    expectedRevision: state.revision,
  })
  assert.match(confirmed.error!, /已变化/)
  assert.ok(existsSync(current))
  writeFileSync(owner, 'unowned')
  await perform('uninstall')
  assert.ok(existsSync(current))
  writeFileSync(owner, kernel + '/' + id)
  assert.equal((await perform('uninstall')).installation, 'missing')
  assert.equal(existsSync(current), false)
  assert.equal(readFileSync(join(history, 'session'), 'utf8'), 'user history')
  manager.onInstalled = async () => manager.activate(row(await manager.request({ action: 'list' }), kernel))
  const enabled = await perform('install')
  const profileId = enabled.profileId!
  assert.ok(profileId)
  for (const action of ['disable', 'remove'] as const) {
    assert.equal((await issue(manager, { action, kernel, profileId })).error, undefined)
    assert.equal((await perform('uninstall')).installation, 'missing')
    const reinstalled = await perform('install')
    assert.equal(reinstalled.installation, 'managed')
    assert.equal(reinstalled.profileId, undefined)
    assert.equal(manager.target(reinstalled), undefined)
  }
})

test('a mismatched agy artifact or off-domain release cannot be installed', async (t) => {
  const { manager, settled } = fixture(t)
  const kernel = 'agy'
  let host = 'https://storage.googleapis.com/antigravity-public/antigravity-cli/test'
  let downloads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/manifests/')) return Response.json({ url: host, sha512: '0'.repeat(128) })
    downloads++
    return new Response('invalid')
  })
  for (const reason of [/SHA-512/, /清单/]) {
    await issue(manager, { action: 'install', kernel })
    const state = await settled(kernel)
    assert.equal(state.installation, 'missing')
    assert.match(state.detail!, reason)
    host = 'https://example.org/file'
  }
  assert.equal(downloads, 1)
})

test('stale edits and redirected state directories cannot replace a newer profile', async (t) => {
  const { root, dir } = fixture(t)
  const old = stateFor(root, 'codex')
  save(root, 'codex', old)
  assert.throws(() => save(root, 'codex', old), /刷新/)
  assert.ok(stateFor(root, 'codex').revision)
  const alias = join(dir, 'link')
  symlinkSync(root, alias, win ? 'junction' : 'dir')
  assert.throws(() => stateFor(alias, 'codex'), /管理目录/)
})

test('receipt replacement with a directory link cannot remove an unrelated tree', async (t) => {
  const { dir, root, manager, settled } = fixture(t)
  const kernel = 'pi'
  const id = '00a18bef-6810-4be9-92c4-65738f615be9'
  const outside = join(dir, 'unmanaged')
  mkdirSync(outside, { mode: 0o700 })
  const file = join(outside, 'keep')
  writeFileSync(file, 'retained')
  writeFileSync(join(outside, '.dsh-agent-bridge'), kernel + '/' + id)
  mkdirSync(join(root, 'cli', kernel), { recursive: true, mode: 0o700 })
  symlinkSync(outside, join(root, 'cli', kernel, id), win ? 'junction' : 'dir')
  save(root, kernel, { ...stateFor(root, kernel), installed: { id, version: '1.0.0' } })
  await issue(manager, { action: 'uninstall', kernel })
  assert.match((await settled(kernel)).detail!, /异常/)
  assert.equal(readFileSync(file, 'utf8'), 'retained')
  assert.equal(stateFor(root, kernel).installed?.id, id)
})

test('Claude auth status decodes only the JSON stream and never publishes account details', async (t) => {
  const { manager, dir, settled } = fixture(t)
  command(
    join(dir, binary('claude')),
    `
    if(process.argv.includes('--version')) console.log('2.1.358 (Claude Code)')
    else if(process.argv.includes('--json')){
      console.error('warning: fake-private-detail')
      console.log(JSON.stringify({loggedIn:true,email:'fake-private-detail'}))
    }
    else process.exit(1)
  `,
  )
  await issue(manager, { action: 'status', kernel: 'claude' })
  const item = await settled('claude')
  assert.equal(item.auth, 'signed-in')
  assert.equal(item.version, '2.1.358')
  assert.doesNotMatch(JSON.stringify(item), /fake-private/)
})

test('a stale manager view cannot authorize a different account, even after switching away and back', async (t) => {
  const { dir, root, config, env, manager } = fixture(t)
  const kernel = 'codex'
  const second = new KernelManager(root, env, config)
  t.after(() => second.dispose())
  command(join(dir, binary(kernel)), 'throw Error("must not run")')
  const saved = row(
    await addAndSelect(manager, { action: 'add', kernel, label: 'Isolated', provider: 'isolated' }),
    kernel,
  )
  const stale = {
    action: 'login',
    kernel,
    expectedActive: saved.active,
    expectedRevision: saved.revision,
  } as const
  assert.match((await manager.request({ action: 'login', kernel })).error!, /已变化/)
  await issue(second, { action: 'select', kernel, id: 'default' })
  assert.match((await manager.request(stale)).error!, /已变化/)
  await issue(second, { action: 'select', kernel, id: saved.active })
  assert.match((await manager.request(stale)).error!, /已变化/)
  const current = row(await manager.request({ action: 'list' }), kernel)
  assert.equal(current.busy, undefined)
  assert.equal(current.auth, 'unknown')
  assert.equal(current.active, saved.active)
})

test('probe and launch agree on explicit PATH, CLI overrides and kernel-specific fallback directories', async (t) => {
  const { dir, env } = fixture(t)
  const bin = join(dir, '.local', 'bin')
  const alternate = join(dir, '.opencode', 'bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(alternate, { recursive: true })
  const codex = join(bin, binary('codex'))
  const opencode = join(alternate, binary('opencode'))
  for (const file of [codex, opencode, join(alternate, binary('pi'))]) command(file, 'process.exit(0)')
  for (const lookup of [external, externalCli]) {
    assert.equal(await lookup('codex', env), codex)
    assert.equal(await lookup('opencode', env), opencode)
    assert.equal(await lookup('pi', env), undefined)
    assert.equal(await lookup('codex', { ...env, PATH: '' }, true), undefined)
    assert.equal(await lookup('codex', { ...env, PATH: bin }, true), codex)
    assert.equal(await lookup('codex', { ...env, CODEX_PATH: join(dir, 'absent') }), undefined)
    assert.equal(await lookup('codex', { ...env, CODEX_PATH: codex, PATH: '' }, true), codex)
  }
})

test('first discovery saves only working CLIs and leaves an explicit empty selection untouched', async (t) => {
  const { manager, dir, config } = fixture(t)
  command(join(dir, binary('pi')), 'console.log("pi 1.2.3")')
  command(join(dir, binary('opencode')), 'process.exit(2)')
  await manager.discover()
  const saved = config.read()
  assert.equal(saved.aiApproval, false)
  const ids = Object.keys(saved.agents as object)
  assert.equal(ids.length, 1)
  assert.match(ids[0]!, /^p-[a-f0-9-]+$/)
  const selected = row(await manager.request({ action: 'list' }), 'pi')
  assert.equal(selected.profileId, ids[0])
  assert.equal(selected.route, 'acp')
  await config.edit((current) => ({ ...current, agents: {} }))
  await manager.discover()
  assert.deepEqual(config.read().agents, {})
})

test('discovery prefers a stable native CLI with working protocol switches only on first configuration', async (t) => {
  const { manager, dir, config, root, env } = fixture(t)
  const codex = join(dir, binary('codex'))
  command(
    codex,
    'console.log(process.argv.includes("--version")?"codex-cli 0.125.0":"Usage: codex app-server --listen stdio://")',
  )
  command(join(dir, binary('opencode')), 'console.log("1.1.1")')
  command(
    join(dir, binary('claude')),
    'console.log(process.argv.includes("--version")?"2.1.358 (Claude Code)":"--input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool")',
  )
  await manager.discover()
  const list = await manager.request({ action: 'list' })
  assert.equal(row(list, 'codex').route, 'native')
  assert.equal(row(list, 'claude').route, 'native')
  assert.equal(row(list, 'opencode').route, 'acp')
  const id = row(list, 'codex').profileId
  assert.ok(id)
  command(codex, 'process.exit(1)')
  const restarted = new KernelManager(root, env, config)
  t.after(() => restarted.dispose())
  await restarted.discover()
  const current = row(await restarted.request({ action: 'list' }), 'codex')
  assert.equal(current.route, 'native')
  assert.equal(current.profileId, id)
})

test('an account switch publishes configuration and provider together or leaves dispatch unchanged', async (t) => {
  const { manager, dir, root, config } = fixture(t)
  command(join(dir, binary('codex')), 'console.log("codex-cli 0.125.0-beta.3")')
  await manager.discover()
  const kernel = 'codex'
  const before = row(await manager.request({ action: 'list' }), kernel)
  assert.equal(before.route, 'acp')
  const work = row(
    await addAndSelect(manager, { action: 'add', kernel, label: 'Work', provider: 'isolated' }),
    kernel,
  )
  assert.notEqual(work.active, before.active)
  assert.notEqual(work.profileId, before.profileId)
  assert.equal(existsSync(join(root, 'codex.json')), false)
  assert.equal(manager.target(before)?.account, work.active)
  assert.equal(manager.lookup('acp-' + work.profileId)?.label, 'Work')
  assert.equal(manager.lookup('acp-' + before.profileId)?.label, '本机默认')
  assert.equal(manager.lookup('acp-' + before.profileId)?.account, 'default')
  assert.equal(manager.lookup('acp-' + before.profileId)?.persistent, false)
  assert.equal(manager.target(before)?.persistent, true)
  config.edit = async (change) => {
    change(structuredClone(config.read()))
    throw Error('denied')
  }
  const failed = await issue(manager, { action: 'select', kernel, id: 'default' })
  assert.ok(failed.error)
  assert.equal(row(failed, kernel).active, work.active)
  assert.equal(manager.target(before)?.provider, 'acp-' + work.profileId)
})

test('disabled and deleted profiles stay absent, a renamed profile keeps its identity, and damaged siblings survive repair', async (t) => {
  const { manager, dir, config } = fixture(t)
  command(join(dir, binary('codex')), 'console.log("codex-cli 0.125.0")')
  command(join(dir, binary('pi')), 'console.log("pi 1.0.0")')
  await manager.discover()
  const kernel = 'codex'
  const selected = row(await manager.request({ action: 'list' }), kernel)
  const id = selected.profileId!
  const saved = config.read() as {
    agents: Record<string, { name: string; disabled?: boolean }>
    kernels: Record<string, unknown>
  }
  saved.kernels.pi = 'broken'
  saved.agents[id]!.name = 'Work'
  await manager.discover()
  assert.equal(manager.target(selected)?.id, id)
  saved.agents[id]!.disabled = true
  await manager.discover()
  assert.equal(manager.target(selected), undefined)
  delete saved.agents[id]
  await manager.discover()
  assert.equal(manager.target(selected), undefined)
  const list = await manager.request({ action: 'list' })
  assert.ok(row(list, 'pi').detail)
  await manager.activate(row(list, kernel))
  assert.equal((config.read().kernels as Record<string, unknown>).pi, 'broken')
  assert.ok(manager.target(selected))
  assert.notEqual(manager.target(selected)?.id, id)
  assert.equal(manager.lookup('acp-' + id), undefined)
})

test('a default account switch keeps both earlier ACP and native conversations on their original protocol', async (t) => {
  const { manager, dir } = fixture(t)
  command(
    join(dir, binary('codex')),
    'console.log(process.argv.includes("--version")?"codex-cli 0.125.0":"--listen stdio://")',
  )
  await manager.discover()
  const kernel = 'codex'
  const native = row(await manager.request({ action: 'list' }), kernel)
  const acp = row(await issue(manager, { action: 'route', kernel, route: 'acp' }), kernel)
  const next = row(
    await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' }),
    kernel,
  )
  assert.equal(manager.target(native)?.account, next.active)
  assert.equal(manager.target(native)?.route, 'native')
  assert.equal(manager.target(acp)?.account, next.active)
  assert.equal(manager.target(acp)?.route, 'acp')
  assert.equal(manager.target(native, 'default')?.id, native.profileId)
  assert.equal(manager.target(acp, 'default')?.id, acp.profileId)
})

test('an edit racing profile removal cannot silently recreate the removed identity', async (t) => {
  const { manager, dir, config } = fixture(t)
  command(join(dir, binary('codex')), 'console.log("codex-cli 0.126.0")')
  await manager.discover()
  const kernel = 'codex'
  const before = row(await manager.request({ action: 'list' }), kernel)
  await config.edit((data) => ({ ...data, agents: {} }))
  const result = await manager.request({
    action: 'route',
    kernel,
    route: 'native',
    expectedActive: before.active,
    expectedRevision: before.revision,
  })
  assert.ok(result.error)
  assert.deepEqual(config.read().agents, {})
  assert.equal(row(result, kernel).profileId, undefined)
})

test('profile removal and disabling survive restarts and switches without deleting the account or reusing an ID', async (t) => {
  const { manager, dir, config, root, env } = fixture(t)
  command(join(dir, binary('codex')), 'console.log("codex-cli 0.126.0")')
  await manager.discover()
  const kernel = 'codex'
  const work = row(
    await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' }),
    kernel,
  )
  const profileId = work.profileId!
  const disabled = await issue(manager, { action: 'disable', kernel, profileId })
  assert.equal(disabled.error, undefined)
  assert.equal(row(disabled, kernel).profileId, undefined)
  assert.equal(manager.lookup('acp-' + profileId)?.available, false)
  await manager.activate(row(disabled, kernel))
  assert.equal(manager.target(work)?.id, profileId)
  const path = manager.runtime(kernel, work.active).env.CODEX_HOME!
  writeFileSync(join(path, 'proof'), 'retained')
  const removed = await issue(manager, { action: 'remove', kernel, profileId })
  assert.equal(removed.error, undefined)
  assert.equal(manager.lookup('acp-' + profileId), undefined)
  const second = new KernelManager(root, env, config)
  t.after(() => second.dispose())
  await second.discover()
  await issue(second, { action: 'select', kernel, id: 'default' })
  const after = row(await issue(second, { action: 'select', kernel, id: work.active }), kernel)
  assert.equal(after.profileId, undefined)
  assert.equal(second.target(after), undefined)
  assert.equal(readFileSync(join(path, 'proof'), 'utf8'), 'retained')
  await second.activate(after)
  assert.ok(second.target(after))
  assert.notEqual(second.target(after)?.id, profileId)
})

test('renaming an account preserves both protocol identities while deleting and recreating it does not', async (t) => {
  const { manager } = fixture(t)
  const kernel = 'codex'
  await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' })
  const before = row(await issue(manager, { action: 'route', kernel, route: 'native' }), kernel)
  const id = before.active
  const renamed = row(await issue(manager, { action: 'rename', kernel, id, label: 'Office' }), kernel)
  assert.equal(renamed.accounts.find((a) => a.id === id)?.label, 'Office')
  assert.equal(renamed.active, id)
  assert.deepEqual(renamed.profiles, before.profiles)
  assert.equal(
    (await issue(manager, { action: 'deleteAccount', kernel, id })).error?.includes('默认账号'),
    true,
  )
  await issue(manager, { action: 'select', kernel, id: 'default' })
  const removed = row(await issue(manager, { action: 'deleteAccount', kernel, id }), kernel)
  assert.ok(!removed.accounts.some((a) => a.id === id))
  assert.ok(!removed.profiles?.some((a) => a.account === id))
  const next = row(
    await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Office' }),
    kernel,
  )
  assert.notEqual(next.active, id)
  assert.ok(!before.profiles?.some((p) => p.id === next.profileId))
})

test('passive account checks coalesce, never lock edits and discard a late result for the previous identity', async (t) => {
  const { manager, dir, settled } = fixture(t)
  const kernel = 'codex'
  const log = join(dir, 'checks')
  const release = join(dir, 'release')
  const done = join(dir, 'done')
  command(
    join(dir, binary(kernel)),
    `
    const fs = require('node:fs')
    if (process.argv.slice(-2).join(' ') !== 'login status') process.exit(2)
    const isolated = !!process.env.CODEX_HOME
    fs.appendFileSync(${JSON.stringify(log)}, isolated ? 'B' : 'A')
    if (isolated) process.exit(1)
    const timer = setInterval(() => {
      if (!fs.existsSync(${JSON.stringify(release)})) return
      clearInterval(timer)
      fs.writeFileSync(${JSON.stringify(done)}, 'ok')
    }, 10)
  `,
  )
  assert.equal(row(await manager.request({ action: 'list' }), kernel).checkingAccount, undefined)
  const check = () => manager.request({ action: 'list', accounts: 'refresh' })
  const [first, second] = await Promise.all([check(), check()])
  for (const view of [first, second]) {
    assert.equal(row(view, kernel).checkingAccount, true)
    assert.equal(row(view, kernel).busy, undefined)
    assert.equal(row(view, 'claude').checkingAccount, undefined)
  }
  for (let i = 0; !existsSync(log) && i < 200; i++) await pause(20)
  assert.equal(readFileSync(log, 'utf8'), 'A')
  const result = await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' })
  assert.equal(result.error, undefined)
  assert.equal((await settled(kernel)).auth, 'signed-out')
  writeFileSync(release, '')
  for (let i = 0; !existsSync(done) && i < 200; i++) await pause(20)
  assert.ok(existsSync(done))
  await pause(80)
  const poll = row(await manager.request({ action: 'list', accounts: 'ensure' }), kernel)
  assert.equal(poll.auth, 'signed-out')
  assert.ok(!poll.checkingAccount)
  assert.equal(readFileSync(log, 'utf8'), 'AB')
  await issue(manager, { action: 'select', kernel, id: 'default' })
  assert.equal((await settled(kernel)).auth, 'signed-in')
  assert.equal(readFileSync(log, 'utf8'), 'ABA')
})

test('an inconclusive login check stays quiet until a fresh visit or focus', async (t) => {
  const { manager, dir, settled } = fixture(t)
  const kernel = 'claude'
  const flag = join(dir, 'ready')
  command(
    join(dir, binary(kernel)),
    `
    if (!process.argv.includes('--json')) process.exit(2)
    console.log(require('node:fs').existsSync(${JSON.stringify(flag)}) ? '{"loggedIn":true}' : 'unsupported')
  `,
  )
  await manager.request({ action: 'list', accounts: 'refresh' })
  assert.equal((await settled(kernel)).auth, 'unknown')
  writeFileSync(flag, '')
  const poll = await manager.request({ action: 'list', accounts: 'ensure' })
  assert.ok(!row(poll, kernel).checkingAccount)
  await manager.request({ action: 'list', accounts: 'refresh' })
  assert.equal((await settled(kernel)).auth, 'signed-in')
})

test('first discovery verifies a native handshake, falls back to verified ACP only, and never reprobes a saved route', async (t) => {
  const { manager, dir } = fixture(t)
  for (const kernel of ['codex', 'claude'])
    command(
      join(dir, binary(kernel)),
      kernel === 'codex'
        ? 'console.log(process.argv.includes("--version")?"codex-cli 0.180.0":"--listen stdio://")'
        : 'console.log(process.argv.includes("--version")?"2.1.358 (Claude Code)":"--input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool")',
    )
  const attempts: string[] = []
  manager.verifyConnection = async (kernel, route) => {
    attempts.push(kernel + '/' + route)
    if (kernel !== 'codex' || route !== 'acp') throw Error('failed initialization')
    return { permissions: 'unknown', catalog: true }
  }
  await manager.discover()
  const list = await manager.request({ action: 'list' })
  assert.equal(row(list, 'codex').route, 'acp')
  assert.ok(row(list, 'codex').profileId)
  assert.equal(row(list, 'claude').profileId, undefined)
  assert.deepEqual(
    attempts.filter((a) => a.startsWith('codex')),
    ['codex/native', 'codex/acp'],
  )
  attempts.length = 0
  await manager.discover()
  assert.deepEqual(attempts, ['claude/native', 'claude/acp'])
})

test('the management page can refresh an initial list captured before handshake completion', async (t) => {
  const { manager, dir } = fixture(t)
  command(join(dir, binary('pi')), 'console.log("pi 1.2.3")')
  const started = Promise.withResolvers<void>()
  const connected = Promise.withResolvers<void>()
  manager.verifyConnection = async () => {
    started.resolve()
    await connected.promise
    return { permissions: 'unknown', catalog: true }
  }
  const discovery = manager.discover()
  await started.promise
  try {
    const pending = await manager.request({ action: 'list' })
    assert.equal(pending.discovering, true)
    assert.equal(row(pending, 'pi').profileId, undefined)
  } finally {
    connected.resolve()
    await discovery
  }
  const ready = await manager.request({ action: 'list' })
  assert.ok(!ready.discovering)
  assert.ok(row(ready, 'pi').profileId)
})

test('later installs publish independently while a slow sibling checks, respecting prior opt-outs', async (t) => {
  const { manager, dir, config } = fixture(t)
  command(join(dir, binary('pi')), 'console.log("pi 1.2.3")')
  await manager.discover()
  const previous = row(await manager.request({ action: 'list' }), 'pi')
  await issue(manager, { action: 'disable', kernel: 'pi', profileId: previous.profileId! })
  for (const name of ['codex', 'opencode']) command(join(dir, binary(name)), 'console.log("1.2.3")')
  const slow = Promise.withResolvers<void>()
  manager.verifyConnection = async (kernel) => {
    if (kernel === 'opencode') await slow.promise
    return { permissions: 'unknown', catalog: true }
  }
  const discovery = manager.discover()
  try {
    for (let i = 0; i < 100 && !manager.target({ kernel: 'codex', route: 'acp' }); i++) await pause(15)
    const interim = await manager.request({ action: 'list' })
    assert.ok(row(interim, 'codex').profileId)
    assert.equal(row(interim, 'opencode').profileId, undefined)
    assert.equal(row(interim, 'pi').profileId, undefined)
    command(join(dir, binary('agy')), 'console.log("1.2.3")')
    await manager.request({ action: 'list', accounts: 'refresh' })
    for (let i = 0; i < 120 && !manager.target({ kernel: 'agy', route: 'acp' }); i++) await pause(20)
    assert.ok(manager.target({ kernel: 'agy', route: 'acp' }))
    assert.equal(row(await manager.request({ action: 'list' }), 'agy').version, '1.2.3')
    assert.equal(config.read().aiApproval, false)
  } finally {
    slow.resolve()
    await discovery
  }
  assert.ok(row(await manager.request({ action: 'list' }), 'opencode').profileId)
})

test('a stable direct handshake with unknown permissions yields to verified access controls, without moving saved connections', async (t) => {
  const { manager, dir } = fixture(t)
  command(
    join(dir, binary('codex')),
    'console.log(process.argv.includes("--version")?"codex-cli 0.126.0":"--listen stdio://")',
  )
  manager.verifyConnection = async (_, route) => ({
    permissions: route === 'acp' ? 'readable' : 'unknown',
    catalog: true,
  })
  await manager.discover()
  const saved = row(await manager.request({ action: 'list' }), 'codex')
  assert.equal(saved.route, 'acp')
  assert.equal(saved.permissions, 'readable')
  assert.equal(saved.catalog, true)
  assert.ok(saved.profileId)
})

test('preparing and logging into a backup is isolated, and login-and-select commits only a fresh success', async (t) => {
  const { dir, manager, env, root, config, settled } = fixture(t)
  const kernel = 'codex'
  command(
    join(dir, binary(kernel)),
    `
    const fs=require('fs')
    if(process.argv.includes('--version')) console.log('codex-cli 0.127.0')
    else if(process.argv.includes('status')) {
      if(process.env.FAIL) process.exit(1)
      console.log('Logged in using ChatGPT')
    } else if(process.env.CODEX_HOME){
      fs.writeFileSync(process.env.CODEX_HOME+'/authorized','ok')
      if(process.env.SLOW) setTimeout(()=>{},500)
    } else process.exit(1)
  `,
  )
  await manager.discover()
  const initial = row(await manager.request({ action: 'list' }), kernel)
  const created = row(
    await issue(manager, { action: 'add', kernel, label: 'Backup', provider: 'isolated', purpose: 'login' }),
    kernel,
  )
  assert.equal(created.active, 'default')
  const id = created.accounts.at(-1)!.id
  const logged = await settled(kernel)
  assert.ok(existsSync(join(manager.runtime(kernel, id).env.CODEX_HOME!, 'authorized')))
  assert.equal(logged.active, 'default')
  assert.equal(logged.profileId, initial.profileId)
  assert.equal(logged.checked?.id, id)
  assert.equal(logged.checked?.auth, 'signed-in')
  const switchLogin = () => issue(manager, { action: 'login', kernel, accountId: id, selectAfter: true })
  env.FAIL = '1'
  await switchLogin()
  assert.equal((await settled(kernel)).active, 'default')
  delete env.FAIL
  env.SLOW = '1'
  const other = new KernelManager(root, env, config)
  t.after(() => other.dispose())
  await switchLogin()
  await issue(other, { action: 'select', kernel, id: 'default' })
  assert.equal((await settled(kernel)).active, 'default')
  await switchLogin()
  await issue(manager, { action: 'cancel', kernel })
  assert.equal((await settled(kernel)).active, 'default')
  delete env.SLOW
  await switchLogin()
  assert.equal((await settled(kernel)).active, id)
})

test('focus during an account check schedules exactly one fresh check, invalid login blocks dispatch until repaired', async (t) => {
  const { manager, dir, settled } = fixture(t)
  const kernel = 'codex'
  const log = join(dir, 'status'),
    flag = join(dir, 'unlock')
  command(
    join(dir, binary(kernel)),
    `
  const fs=require('fs')
  if(process.argv.includes('--version'))console.log('codex-cli 0.127.0')
  if(process.argv.includes('status')){
    const path=${JSON.stringify(log)}
    const ok=fs.existsSync(${JSON.stringify(flag)})
    fs.appendFileSync(path,'S')
    if(!ok)setTimeout(()=>process.exit(0),700)
    else process.exit(1)
  }`,
  )
  await manager.discover()
  rmSync(log, { force: true })
  const check = () => manager.request({ action: 'list', accounts: 'refresh' })
  await check()
  for (let i = 0; !existsSync(log) && i < 300; i++) await pause(10)
  writeFileSync(flag, '')
  await Promise.all([check(), check()])
  const expired = await settled(kernel)
  assert.equal(expired.auth, 'signed-out')
  assert.equal(manager.target(expired), undefined)
  assert.equal(readFileSync(log, 'utf8'), 'SS')
  rmSync(flag)
  await check()
  const restored = await settled(kernel)
  assert.equal(restored.auth, 'signed-in')
  assert.equal(manager.target(restored)?.id, expired.profileId)
})

test('same Claude identity can renew, but changed recipients retire both routes before dispatch, including after restart', async (t) => {
  const { manager, dir, root, config, env } = fixture(t)
  const kernel = 'claude'
  env.USERNAME_TEST = 'first@test.example'
  command(
    join(dir, binary(kernel)),
    `
 if(process.argv.includes('--version')) console.log('2.1.358 (Claude Code)')
 else if(process.argv.includes('--json')) console.log(JSON.stringify({loggedIn:true,email:process.env.USERNAME_TEST,orgId:'private-org'}))
 else console.log('--input-format stream-json --output-format stream-json --include-partial-messages --permission-prompt-tool')
 `,
  )
  await manager.discover()
  await issue(manager, { action: 'route', kernel, route: 'acp' })
  const original = manager.target({ kernel, route: 'acp' })!
  assert.equal((await manager.verifyRecipient(original.provider))?.id, original.id)
  const native = manager.target({ kernel, route: 'native' })!
  const restarted = new KernelManager(root, env, config)
  t.after(() => restarted.dispose())
  assert.equal((await restarted.verifyRecipient(native.provider))?.id, native.id)
  env.USERNAME_TEST = 'new@test.example'
  await assert.rejects(restarted.verifyRecipient(native.provider), /接收方/)
  assert.equal(restarted.lookup(native.provider), undefined)
  assert.equal(restarted.lookup(original.provider), undefined)
  const changed = restarted.target(original)!
  assert.notEqual(changed.id, original.id)
  assert.doesNotMatch(JSON.stringify(config.read()), /test.example|private-org/)
  delete env.USERNAME_TEST
  await assert.rejects(restarted.verifyRecipient(changed.provider), /接收方/)
  const opaque = restarted.target(original)!
  assert.notEqual(opaque.id, changed.id)
  assert.equal((await restarted.verifyRecipient(opaque.provider))?.id, opaque.id)
  await issue(restarted, { action: 'changedIdentity', kernel, id: 'default' })
  assert.notEqual(restarted.target(original)?.id, opaque.id)
})

test('kernel disable covers inactive accounts and both routes, survives selection edits and restores binding IDs', async (t) => {
  const { manager, dir, root, env, config } = fixture(t)
  const kernel = 'codex'
  command(join(dir, binary(kernel)), 'console.log("codex-cli 0.125.0")')
  await manager.discover()
  await issue(manager, { action: 'route', kernel, route: 'native' })
  const ready = row(
    await addAndSelect(manager, { action: 'add', kernel, label: 'Work', provider: 'isolated' }),
    kernel,
  )
  assert.equal(ready.profiles?.length, 4)
  const disabled = row(
    await issue(manager, { action: 'disable', kernel, profileId: ready.profileId! }),
    kernel,
  )
  assert.ok(disabled.profiles?.every((p) => p.disabled))
  const restarted = new KernelManager(root, env, config)
  t.after(() => restarted.dispose())
  await restarted.discover()
  const selected = row(await issue(restarted, { action: 'select', kernel, id: 'default' }), kernel)
  assert.equal(restarted.target(ready), undefined)
  await restarted.activate(selected)
  for (const profile of ready.profiles!)
    assert.equal(
      restarted.target(profile.route === 'native' ? ready : { kernel, route: 'acp' }, profile.account)?.id,
      profile.id,
    )
})

test('managed updates exercise the staged program, reject incompatible builds, retain rollback and require explicit external adoption', async (t) => {
  const { manager, dir, env, settled, config } = fixture(t)
  const kernel = 'pi'
  command(
    join(dir, binary('npm')),
    `
 const fs=require('fs')
 fs.mkdirSync('node_modules/.bin',{recursive:true})
 fs.writeFileSync('node_modules/.bin/'+(process.platform==='win32'?'pi.cmd':'pi'),(process.platform==='win32'?'@':'#!/bin/sh\\n')+'echo '+process.env.VERSION+'\\n',{mode:0o700})
 `,
  )
  const perform = async (action: 'install' | 'update' | 'uninstall' | 'rollback') => {
    const response = await issue(manager, { action, kernel })
    assert.equal(response.error, undefined)
    return settled(kernel)
  }
  manager.onInstalled = async () => manager.activate(row(await manager.request({ action: 'list' }), kernel))
  env.VERSION = '1.0.0'
  const original = await perform('install')
  const previous = manager.executable(kernel)
  const agent = resolvedProfile(manager, config.read(), original.profileId!, {
    command: 'pi-acp',
    args: [],
    env: {} as Record<string, string>,
  })
  assert.equal(agent?.env.PI_ACP_PI_COMMAND, previous)
  env.VERSION = '2.0.0'
  manager.verifyConnection = async (_k, _r, bin) => {
    assert.notEqual(bin, previous)
    throw Error('incompatible')
  }
  assert.equal((await perform('update')).version, '1.0.0')
  assert.equal(manager.executable(kernel), previous)
  manager.verifyConnection = async () => ({ catalog: true, permissions: 'readable' })
  const updated = await perform('update')
  assert.equal(updated.rollback, '1.0.0', JSON.stringify(updated))
  assert.equal((await perform('rollback')).version, '1.0.0')
  const external = join(dir, binary(kernel))
  command(external, 'console.log("pi 3.0.0")')
  const removed = await perform('uninstall')
  assert.equal(manager.target(original), undefined)
  assert.equal(removed.externalPending, true)
  await manager.activate(removed)
  assert.equal(manager.executable(kernel), external)
  assert.ok(manager.target(original))
  assert.notEqual(manager.target(original)!.id, original.profileId)
  assert.equal(manager.lookup('acp-' + original.profileId), undefined)
})

test('Kimi backup edits verify the effective model and key source in a fresh directory without overwriting user edits', async (t) => {
  const { manager, dir, env } = fixture(t)
  const kernel = 'codex'
  command(join(dir, binary(kernel)), 'console.log("codex-cli 0.125.0")')
  await manager.discover()
  const added = row(
    await issue(manager, { action: 'add', kernel, provider: 'kimi', label: 'Backup' }),
    kernel,
  )
  const id = added.accounts.at(-1)!.id
  const file = join(manager.runtime(kernel, id).env.CODEX_HOME!, 'config.toml')
  writeFileSync(file, '# local edits')
  const save = () =>
    issue(manager, { action: 'editSource', kernel, id, model: 'k3-new', keyEnv: 'KIMI_NEW_API_KEY' })
  assert.ok((await save()).error)
  env.KIMI_NEW_API_KEY = 'example-only'
  manager.verifyConnection = async () => ({ catalog: true, permissions: 'unknown', model: 'other' })
  assert.ok((await save()).error)
  manager.verifyConnection = async (_k, _route, _bin, _signal, account) => ({
    catalog: true,
    permissions: 'unknown',
    model: account?.model,
  })
  const edited = await save()
  assert.equal(edited.error, undefined)
  const saved = row(edited, kernel)
  assert.equal(saved.active, 'default')
  const backup = saved.accounts.at(-1)!
  assert.equal(backup.model, 'k3-new')
  assert.equal(backup.keyEnv, 'KIMI_NEW_API_KEY')
  assert.equal(readFileSync(file, 'utf8'), '# local edits')
  assert.match(
    readFileSync(join(manager.runtime(kernel, backup.id).env.CODEX_HOME!, 'config.toml'), 'utf8'),
    /k3-new/,
  )
})

test('a focus after external installation or repair retries only unpublished kernels and flags actual authentication rejection over local status', async (t) => {
  const { manager, dir, settled } = fixture(t)
  const kernel = 'codex'
  await manager.discover()
  command(join(dir, binary(kernel)), 'console.log("codex-cli 0.126.0")')
  await manager.request({ action: 'list', accounts: 'refresh' })
  for (let i = 0; i < 100 && !manager.target({ kernel, route: 'acp' }); i++) await pause(25)
  const ready = await settled(kernel)
  assert.ok(ready.profileId)
  const provider = 'acp-' + ready.profileId
  manager.recordFailure(provider, 'auth_required')
  await assert.rejects(manager.verifyRecipient(provider), /登录/)
  await manager.request({ action: 'list', accounts: 'refresh' })
  assert.equal((await settled(kernel)).auth, 'signed-out')
  await issue(manager, { action: 'status', kernel })
  assert.equal((await settled(kernel)).auth, 'signed-in')
})

test('compatible discovery reports only a matching advertised mode and never changes access or prompts', async (t) => {
  const { dir } = fixture(t)
  const { AcpClientConnection } = await import('#bridge-acp')
  const { nativeSpec } = await import('./fixtures/native.ts')
  const { nativeDriver } = await import('../src/host/native/index.ts')
  const log = join(dir, 'methods')
  const cli = join(dir, 'peer.cjs')
  writeFileSync(
    cli,
    `
 const input=require('node:readline').createInterface({input:process.stdin})
 input.on('line',line=>{
   const {id,method}=JSON.parse(line)
   require('fs').appendFileSync(${JSON.stringify(log)},method+'\\n')
   const result=method==='initialize'?{protocolVersion:1,agentCapabilities:{}}:{
    sessionId:'probe',configOptions:[{id:'policy',name:'Access',category:'mode',type:'select',currentValue:process.argv[2],options:[{name:'Plan',value:'plan'}]}]
   }
   console.log(JSON.stringify({jsonrpc:'2.0',id,result}))
 })
 `,
  )
  const { nativeKernel, ...base } = nativeSpec('claude', process.execPath, dir, nativeDriver)
  for (const value of ['plan', 'missing']) {
    const probe = await AcpClientConnection.probe({ ...base, argv: [process.execPath, cli, value] })
    assert.equal(probe.permissionReadback, value === 'plan')
  }
  assert.equal(readFileSync(log, 'utf8'), 'initialize\nsession/new\ninitialize\nsession/new\n')
})

test('first discovery waits for a signed-out Codex login before publishing, with no automatic prompt or authorization', async (t) => {
  const { manager, dir, env } = fixture(t)
  const kernel = 'codex'
  command(
    join(dir, binary(kernel)),
    `
   if(process.argv.includes('--version'))console.log('codex-cli 0.127.0')
   else if(process.argv.includes('status')) process.exit(process.env.SIGNED_IN?0:1)
   else if(process.argv.includes('login')) require('fs').writeFileSync(${JSON.stringify(join(dir, 'login-opened'))},'')
 `,
  )
  await manager.discover()
  const loggedOut = row(await manager.request({ action: 'list' }), kernel)
  assert.equal(loggedOut.profileId, undefined)
  assert.equal(loggedOut.auth, 'signed-out')
  env.SIGNED_IN = '1'
  await manager.discover()
  assert.ok(row(await manager.request({ action: 'list' }), kernel).profileId)
  assert.equal(existsSync(join(dir, 'login-opened')), false)
})

test('a fresh submission can verify the same repaired account even when the last status was signed out', async (t) => {
  const { manager, dir, env } = fixture(t)
  const kernel = 'codex'
  command(
    join(dir, binary(kernel)),
    `
   if(process.argv.includes('--version'))console.log('codex-cli 0.126.0')
   else if(process.argv.includes('status')) process.exit(process.env.SIGNED_OUT?1:0)
 `,
  )
  await manager.discover()
  const recipient = manager.target({ kernel, route: 'acp' })!
  env.SIGNED_OUT = '1'
  await assert.rejects(manager.verifyRecipient(recipient.provider), /登录/)
  assert.equal(manager.target(recipient), undefined)
  delete env.SIGNED_OUT
  assert.equal((await manager.verifyDefault(recipient))?.id, recipient.id)
  assert.equal(manager.target(recipient)?.id, recipient.id)
})

test('custom program status returns only valid disabled IDs and omits launch fields and malformed siblings', async (t) => {
  const { manager, config } = fixture(t)
  const hidden = {
    name: 'Lab',
    command: 'example',
    args: ['private-argument'],
    env: { HIDDEN: 'private-value' },
    disabled: true,
  }
  await config.edit((current) => ({
    ...current,
    agents: { lab: hidden, 'invalid id': hidden, active: { ...hidden, disabled: false } },
  }))
  const result = await manager.request({ action: 'list' })
  assert.deepEqual(result.disabledCustom, [{ id: 'lab', name: 'Lab' }])
  assert.doesNotMatch(JSON.stringify(result), /invalid id|private-/)
  await manager.toggleCustom('lab', true)
  assert.deepEqual((await manager.request({ action: 'list' })).disabledCustom, [])
  await assert.rejects(manager.toggleCustom('lab', true))
  await manager.toggleCustom('lab', false)
  assert.deepEqual((config.read().agents as Record<string, unknown>).lab, hidden)
})

for (const helper of [false, true]) {
  const name = helper ? 'login helper sharing the job pipes' : 'owned login process'
  test('shutdown releases the ' + name + ' before another activation', async (t) => {
    const { dir, manager } = fixture(t)
    const kernel = 'codex'
    const ready = join(dir, 'ready.json')
    const login = join(dir, 'login.cjs')
    // Publish from the actual listener, only once the entire record is readable.
    writeFileSync(
      login,
      `
      const fs = require('node:fs')
      const ready = ${JSON.stringify(ready)}
      const server = require('node:net').createServer()
      server.listen(0, '127.0.0.1', () => {
        fs.writeFileSync(ready + '.tmp', JSON.stringify({ pid: process.pid, port: server.address().port }))
        fs.renameSync(ready + '.tmp', ready)
      })
      setTimeout(() => process.exit(0), 15000)
    `,
    )
    command(
      join(dir, binary(kernel)),
      `
      if (process.argv.includes('--version')) console.log('codex-cli 1.0.0')
      else if (process.argv.includes('status')) console.log('Logged in using ChatGPT')
      else if (${helper}) require('node:child_process').spawn(process.execPath, [${JSON.stringify(login)}], {stdio:'inherit'})
      else require(${JSON.stringify(login)})
    `,
    )
    await addAndSelect(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' })
    await issue(manager, { action: 'login', kernel })
    for (let i = 0; i < 250 && !existsSync(ready); i++) await pause(20)
    const { pid, port } = JSON.parse(readFileSync(ready, 'utf8'))
    assert.ok(Number.isInteger(pid) && pid > 0)
    assert.ok(Number.isInteger(port) && port > 0)
    const start = performance.now()
    await manager.dispose()
    assert.ok(performance.now() - start < 5000, 'shutdown must interrupt the job before its normal exit')
    // Reuse the same login callback address immediately, without a retry.
    const replacement = createServer()
    replacement.listen(port, '127.0.0.1')
    await once(replacement, 'listening')
    replacement.close()
    assert.equal(row(await manager.request({ action: 'list' }), kernel).busy, undefined)
    // The OS may still list a dead grandchild until its new parent reaps it.
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0)
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, 'ESRCH')
        return
      }
      await pause(10)
    }
    assert.fail('The login PID was not reaped after shutdown')
  })
}
