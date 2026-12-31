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
import { stateFor, save } from '../src/host/manager-store.ts'

const win = process.platform === 'win32'
const binary = (name: string) => name + (win ? '.cmd' : '')
const row = (view: ManagerView, kernel: KernelId) => view.rows.find((x) => x.kernel === kernel)!
async function issue(manager: KernelManager, request: Exclude<ManagerRequest, { action: 'list' }>) {
  const current = row(await manager.request({ action: 'list' }), request.kernel)
  return manager.request({ ...request, expectedActive: current.active, expectedRevision: current.revision })
}
function command(path: string, source: string) {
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
  if (win)
    Object.assign(env, {
      SystemRoot: process.env.SystemRoot,
      ComSpec: process.env.ComSpec,
      PATHEXT: process.env.PATHEXT,
    })
  const manager = new KernelManager(root, env)
  t.after(() => {
    manager.dispose()
    rmSync(dir, { recursive: true, force: true })
  })
  async function settled(kernel: KernelId) {
    for (let i = 0; i < 400; i++) {
      const item = row(await manager.request({ action: 'list' }), kernel)
      if (!item.busy) return item
      await pause(20)
    }
    throw Error('timeout')
  }
  return { dir, root, env, manager, settled }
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
  const { root, manager } = fixture(t)
  const kernel = 'codex'
  assert.deepEqual(kernelRuntime(kernel, root).env, {})
  const account = row(
    await issue(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' }),
    kernel,
  )
  assert.equal(account.accounts.length, 2)
  const path = kernelRuntime(kernel, root, account.active).env.CODEX_HOME!
  writeFileSync(join(path, 'auth.json'), 'retained-test-file')
  assert.equal(managerRequest.safeParse({ action: 'forget', kernel, id: account.active }).success, false)
  await issue(manager, { action: 'route', kernel, route: 'native' })
  await issue(manager, { action: 'select', kernel, id: 'default' })
  assert.equal(kernelRuntime(kernel, root).route, 'native')
  assert.deepEqual(kernelRuntime(kernel, root).env, {})
  assert.equal(kernelRuntime(kernel, root, account.active).env.CODEX_HOME, path)
  assert.throws(() => kernelRuntime(kernel, root, 'not-an-account'))
  assert.equal(readFileSync(join(path, 'auth.json'), 'utf8'), 'retained-test-file')
})

test('Kimi provider routes only selected credentials in child processes, CC Switch keeps CLI configuration', async (t) => {
  const { dir, root, env, manager } = fixture(t)
  env.KIMI_WORK_API_KEY = 'isolated-value'
  env.KIMI_API_KEY = 'other-value'
  env.ANTHROPIC_AUTH_TOKEN = 'legacy-value'
  env.OPENAI_API_KEY = 'legacy-openai'
  for (const kernel of ['claude', 'codex'] as const) {
    const input = {
      action: 'add',
      kernel,
      provider: 'kimi-global',
      label: 'Kimi Work',
      keyEnv: 'KIMI_WORK_API_KEY',
    } as const
    const result = await issue(manager, input)
    assert.equal(result.error, undefined)
    const runtime = kernelRuntime(kernel, root)
    const view = JSON.stringify({ runtime, result }) + readFileSync(join(root, kernel + '.json'), 'utf8')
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
    const switched = await issue(manager, {
      action: 'add',
      kernel,
      label: 'CC Switch',
      provider: 'cc-switch',
    })
    assert.equal(switched.error, undefined)
    const local = kernelRuntime(kernel, root)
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
  const { root, dir, manager, settled, env } = fixture(t)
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
  await issue(manager, { action: 'add', kernel, provider: 'isolated', label: 'Work' })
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
  assert.ok(existsSync(join(kernelRuntime(kernel, root).env.CODEX_HOME!, 'proof')))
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
  assert.match(missing.detail!, /更新修复/)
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
  save(root, 'codex', { ...old, route: 'native' })
  assert.throws(() => save(root, 'codex', old), /刷新/)
  assert.equal(stateFor(root, 'codex').route, 'native')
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

test(
  'Claude auth status decodes only the JSON stream and never publishes account details',
  { skip: win },
  async (t) => {
    const { manager, dir, settled } = fixture(t)
    command(
      join(dir, 'claude'),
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
  },
)

test('a stale manager view cannot authorize a different account, even after switching away and back', async (t) => {
  const { dir, root, env, manager } = fixture(t)
  const kernel = 'codex'
  const second = new KernelManager(root, env)
  t.after(() => second.dispose())
  command(join(dir, binary(kernel)), 'throw Error("must not run")')
  const saved = row(
    await issue(manager, { action: 'add', kernel, label: 'Isolated', provider: 'isolated' }),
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
