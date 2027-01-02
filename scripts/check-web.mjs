// Optional browser test. Run the installed DSH Web entry under a new disposable
// home. Test only local synthetic App Server, Stream JSON and ACP peers. No real CLI login.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  rmSync,
  existsSync,
  mkdirSync,
  copyFileSync,
  symlinkSync,
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'
import { setTimeout as wait } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const deps = process.argv[2]
const languageOnly = process.argv.includes('--locale')
const approval = process.argv.includes('--approval')
const restart = approval || process.argv.includes('--restart')
const coexist = restart || languageOnly || process.argv.includes('--coexist')
const teamOnly = process.argv.includes('--team')
if (restart) {
  assert(
    !teamOnly && !languageOnly && process.platform !== 'win32',
    'Run each restart case separately on macOS.',
  )
}
assert(deps, 'Pass an npm prefix with @deepseek-ai/dsh and playwright-core')
const cli = resolve(deps, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const { chromium } = require(resolve(deps, 'node_modules/playwright-core'))
const version = require('../plugins/agent-bridge/package.json').version
const pkg = resolve('dist/dsh-agent-bridge-' + version + '.tgz')
assert(existsSync(cli) && existsSync(pkg), 'Install Web test dependencies and pack the plugin first.')
const root = realpathSync(mkdtempSync(join(tmpdir(), 'bridge-web-')))
const override = join(root, 'workspace.yml')
const documentsDirectory = join(root, 'Documents')
const workspace = join(documentsDirectory, 'deepseek-harness/default-workspace')
const home = join(root, 'home')
const dsh = join(home, '.dsh')
const env = {
  HOME: home,
  USERPROFILE: home,
  DSH_HOME: dsh,
  DSH_TELEMETRY_DISABLED: '1',
  PATH: process.platform === 'win32' ? root : [root, '/usr/bin', '/bin'].join(delimiter),
  XDG_CONFIG_HOME: join(home, '.config'),
  XDG_CACHE_HOME: join(home, '.cache'),
  XDG_DATA_HOME: join(home, '.local/share'),
  APPDATA: join(home, 'AppData/Roaming'),
  LOCALAPPDATA: join(home, 'AppData/Local'),
  TMPDIR: root,
  TEMP: root,
  TMP: root,
  LANG: 'zh_CN.UTF-8',
  SHELL: process.env.SHELL,
  SystemRoot: process.env.SystemRoot,
  ComSpec: process.env.ComSpec,
}
let web, browser, page, restartPort, restartingService
const errors = []
const button = (name) => page.getByRole('button', { name, exact: true }).first()
const sessionMenu = () => page.locator('[data-bridge-permissions] button.sab-trigger')
const permissionItem = (name) => page.locator('.sab-access-list').getByRole('menuitem', { name, exact: true })
const tip = (label) => page.getByRole('tooltip').filter({ hasText: label }).first().waitFor({ timeout: 2700 })
const read = (file) =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    : []
const requests = () => read(join(root, 'requests.jsonl'))

// DSH can dismiss a dialog opened before the workspace finishes restoring
// the session, when the onboarding coordinator first becomes active.
const sessionReady = () => page.locator('[contenteditable=true]:visible').last().waitFor()
const modelTrigger = () =>
  page.locator('[data-slot="conversation.input.model"] button[aria-haspopup="menu"]:visible').first()
const openModels = async () => {
  const trigger = modelTrigger()
  await trigger.waitFor()
  await page.locator('button[aria-label^="选择内核，"]').waitFor({ state: 'detached' })
  await trigger.click()
  const menu = page.locator('[data-model-menu]')
  await menu.waitFor()
  if ((await menu.getAttribute('role')) === 'menu') await menu.getByRole('menuitem').first().click()
  await menu.locator('[data-menu-group]').first().waitFor()
  return menu
}
const selectGroup = async (menu, name) => {
  const group = menu
    .locator('[data-menu-group]')
    .filter({ has: page.locator('[data-menu-group-heading]').filter({ hasText: name }) })
    .first()
  const option = group.getByRole('menuitemradio').first()
  await option.waitFor()
  const provider = await option.locator('[data-provider-id]').getAttribute('data-provider-id')
  assert(provider)
  await option.hover()
  await tip(name)
  await option.click()
  await menu.waitFor({ state: 'hidden' })
  return provider
}
const selectedProvider = (provider) =>
  modelTrigger()
    .locator('[data-provider-id="' + provider + '"]')
    .waitFor()
const settingsDialog = () => page.getByRole('dialog', { name: '设置', exact: true })
async function openSettings() {
  await button('账号菜单')
    .click({ timeout: 2500 })
    .catch(async (error) => {
      const prompt = page.getByRole('dialog').last()
      if (!(await prompt.isVisible())) throw error
      if (!(await prompt.getByText('开始使用', { exact: true }).isVisible())) throw error
      await page.keyboard.press('Escape')
      await prompt.waitFor({ state: 'hidden' })
      await button('账号菜单').click()
    })
  await page.getByText('设置', { exact: true }).last().click()
  await settingsDialog().waitFor()
}
async function openKernels() {
  await button('账号菜单').waitFor()
  assert.equal(await button('Agent 内核').count(), 0)
  await openSettings()
  const entry = settingsDialog().getByRole('button', { name: 'Agent 内核', exact: true })
  await entry.hover()
  await tip('管理内核、账号和历史会话')
  await entry.click()
  await settingsDialog().getByRole('region', { name: '内核管理' }).waitFor()
}
async function closeSettings() {
  await page.keyboard.press('Escape')
  await settingsDialog().waitFor({ state: 'hidden' })
}

function checkObservation(protocol, turns) {
  const all = read(join(dsh, 'events.jsonl'))
  const calls = all.filter((e) => e.protocol === protocol)
  assert.equal(calls.length, turns.length * 2 + Number(protocol === 'app-server'))
  const sessionId = calls[0].sessionId
  assert(sessionId)
  const session = all.filter((e) => e.sessionId === sessionId)
  assert.equal(new Set(calls.map((e) => e.callId)).size, turns.length)
  assert(!all.slice(all.indexOf(session[0])).some((e) => e.type.startsWith('tools/')))
  assert(!session.some((e) => e.type === 'tool/call' || e.type === 'tool/result'))
  for (const turn of turns) {
    const observed = session.filter((e) => e.turn === turn)
    const late = protocol === 'app-server' && turn === 2
    if (late) {
      assert.equal(observed.at(-1).state, 'failed')
      assert.equal(observed.at(-1).callId, observed[1].callId)
    }
    const events = late ? observed.slice(0, -1) : observed
    assert.deepEqual(
      events.map((e) => e.state ?? e.type),
      [
        'turn/start',
        'in_progress',
        late ? 'unknown' : 'completed',
        'assistant/message',
        'turn/end',
      ],
    )
    assert.equal(events[1].origin, 'kernel')
    assert(events[1].callId)
    assert.equal(events[1].callId, events[2].callId)
    const start = session.indexOf(events[0])
    assert(session.slice(start, session.indexOf(events[1])).some((e) => e.type === 'user/message'))
  }
  console.log('Independent DSH observer verified', protocol, 'session and native tool events.')
}

async function start(keepBrowser = false) {
  // A GUI install can discover CLIs outside PATH. Hide those paths even
  // on developer Macs with real authorized CLIs in the Homebrew prefix.
  const fallback = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
    .flatMap((dir) => ['claude', 'codex', 'pi', 'opencode', 'agy'].map((id) => join(dir, id)))
    .filter(existsSync)
  const isolate = []
  if (process.platform === 'darwin' || (fallback.length && process.platform !== 'win32')) {
    assert.equal(process.platform, 'darwin', 'Use a clean Web runner without global kernel CLIs')
    isolate.push(
      '/usr/bin/sandbox-exec',
      '-p',
      '(version 1)(allow default)' +
        '(deny file-write* (subpath ' +
        JSON.stringify(homedir()) +
        '))' +
        '(deny file-read* (subpath ' +
        JSON.stringify(join(homedir(), 'Documents')) +
        ') ' +
        fallback.map((p) => '(literal "' + p + '")').join(' ') +
        ')',
    )
  }
  const [exe, ...args] = [...isolate, process.execPath]
  web = spawn(
    exe,
    [
      ...args,
      cli,
      '--profile',
      'web',
      '--patch',
      override,
      '--no-open',
      '--host',
      '127.0.0.1',
      '--port',
      restartPort ?? '0',
    ],
    {
      env,
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  )
  let output = ''
  for (const stream of [web.stdout, web.stderr])
    stream.on('data', (data) => {
      if (output.length < 64000) output += data
    })
  for (let i = 0; i < 600 && web.exitCode === null && !output.includes('http://127.0.0.1:'); i++)
    await wait(100)
  const url = output.match(/http:\/\/127\.0\.0\.1:\d+\S*/)?.[0]
  assert(url, 'Isolated DSH did not start')
  // Draft state may be scoped to the browser profile and Web origin.
  // Reuse both while restarting DSH in this disposable environment.
  if (restart) restartPort ??= new URL(url).port
  if (!keepBrowser) {
    const launch = {
      channel: 'chrome',
      headless: true,
      env,
      args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
    }
    const context = { viewport: { width: 1200, height: 816 }, locale: 'zh-CN' }
    if (restart) {
      browser = await chromium.launchPersistentContext(join(root, 'browser'), { ...launch, ...context })
      page = browser.pages()[0] ?? (await browser.newPage())
    } else {
      browser = await chromium.launch(launch)
      page = await (await browser.newContext(context)).newPage()
    }
    page.on('pageerror', (e) => errors.push(e.name))
    page.on('console', (event) => {
      // DSH catches rendering failures at the slot boundary, so they do not
      // raise pageerror. Keep only the first line to omit bundle URLs and stacks.
      if (event.type() !== 'error') return
      // The old tab retries its expired socket and requests while DSH
      // is deliberately offline. Still fail on every render or JS error.
      if (
        restartingService &&
        (event
          .text()
          .startsWith(`WebSocket connection to 'ws://127.0.0.1:${restartPort}/api/remote.mux' failed:`) ||
          /^Failed to load resource: (net::ERR_|the server responded with a status of 401)/.test(
            event.text(),
          ))
      )
        return
      errors.push(event.text().split('\n', 1)[0].slice(0, 200))
    })
    page.setDefaultTimeout(30000)
  }
  await page.goto(url).catch(() => {
    throw Error('Could not open the isolated Web session')
  })
  restartingService = false
}
async function stop(keepBrowser = false) {
  restartingService = keepBrowser
  if (!keepBrowser) await browser?.close()
  if (web && web.exitCode === null) {
    web.kill()
    for (let i = 0; i < 40 && web.exitCode === null && web.signalCode === null; i++) await wait(100)
    if (web.exitCode === null && web.signalCode === null) web.kill('SIGKILL')
  }
}
validation: try {
  mkdirSync(home)
  // macOS and Windows resolve Documents via the OS, independently of HOME.
  // Override only the host workspace policy, leaving Bridge unconfigured.
  writeFileSync(
    override,
    stringify([
      {
        id: 'workspace-controller',
        name: '@deepseek-ai/dsh-api-workspace-controller',
        config: { documentsDirectory },
      },
    ]),
  )
  const local = join(root, 'bridge.tgz')
  copyFileSync(pkg, local)
  const fixture = join(root, 'fixture.mjs')
  copyFileSync(resolve('test/fixture.mjs'), fixture)
  const plugin = (...args) =>
    execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', ...args], {
      cwd: root,
      env: { ...env, PATH: process.env.PATH },
      stdio: 'ignore',
      timeout: 180000,
    })
  const install = (file) => plugin('add', file, '--save-exact')
  if (process.argv.includes('--downstream')) {
    const { installDownstream, checkDownstream } = await import('./check-downstream.mjs')
    installDownstream(root, local, plugin)
    await start()
    await checkDownstream({ root, workspace, page, button, sessionReady, openModels, read })
    assert.deepEqual(errors, [])
    break validation
  }
  install(local)
  if (process.platform !== 'win32') symlinkSync(process.execPath, join(root, 'node'))
  await start()
  // No plugin configuration has been written. DSH shows a dismissible
  // account prompt when no provider is ready.
  await button('继续').click()
  await page.getByText('开始使用', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert(existsSync(workspace), 'DSH must initialize its default workspace inside the disposable root')
  await openKernels()
  const review = settingsDialog().getByRole('region', { name: 'AI 辅助审批' })
  await review.getByText('已关闭', { exact: true }).waitFor()
  assert.equal(await review.getByRole('button', { name: '启用审查' }).isDisabled(), true)
  if (process.argv.includes('--interaction')) {
    for (const width of [390, 1200]) {
      await page.setViewportSize({ width, height: 816 })
      // Tauri wraps the settings slot in an auto-height page, unlike DSH Web.
      // Reproduce that layout without changing the host or its live slot tree.
      const layout = await page.locator('.sab-frame').evaluate((frame) => {
        const host = document.createElement('div')
        host.dataset.slot = 'settings.content'
        host.style.cssText = 'position:fixed;inset:0 0 auto;height:340px;overflow:auto;visibility:hidden'
        const content = document.createElement('div')
        content.style.cssText = 'padding-top:28px;box-sizing:border-box'
        const copy = frame.cloneNode(true)
        content.append(copy)
        host.append(content)
        document.body.append(host)
        try {
          const header = copy.querySelector('header')
          const panel = copy.querySelector('[role=tabpanel]:not([hidden])')
          const top = header.getBoundingClientRect().top
          panel.scrollTop = 120
          return {
            panelScrolled: panel.scrollTop > 0,
            outerOverflow: host.scrollHeight - host.clientHeight,
            headerMoved: header.getBoundingClientRect().top !== top,
          }
        } finally {
          host.remove()
        }
      })
      assert.deepEqual(layout, { panelScrolled: true, outerOverflow: 0, headerMoved: false })
      const checkboxes = await review.getByRole('checkbox').evaluateAll((inputs) =>
        inputs.map((input) => {
          const box = input.getBoundingClientRect()
          const label = input.closest('label')
          const text = document.createRange()
          text.selectNodeContents(label.lastChild)
          const start = text.getClientRects()[0]
          return { left: box.left, width: box.width, gap: start.left - box.right }
        }))
      assert(checkboxes.length >= 2)
      for (const box of checkboxes)
        assert(box.left === checkboxes[0].left && box.width <= 22 && box.gap >= 4 && box.gap <= 12,
          JSON.stringify({ width, checkboxes }))
    }
  }
  const management = page.getByRole('region', { name: '内核管理' })
  await management.getByRole('button', { name: '安装', exact: true }).first().waitFor()
  assert.equal(await management.getByText('未安装', { exact: true }).count(), 5)
  assert.equal(await management.getByRole('button', { name: '安装', exact: true }).count(), 5)
  await button('保存').hover()
  await tip('将选中的内核和模型')
  console.log('Fresh install shows only installation actions, no installed kernels.')
  await stop()
  if (!teamOnly && process.platform !== 'win32') {
    writeFileSync(
      join(root, 'opencode'),
      '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.19.6; exit; fi\nexec "' +
        process.execPath +
        '" "' +
        fixture +
        '"\n',
      {
        mode: 0o700,
      },
    )
    // Install the observer separately, after the clean first boot.
    const dir = join(root, 'package')
    mkdirSync(dir)
    const name = 'bridge-web-observer'
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({
        name,
        version: '1.0.0',
        type: 'module',
        main: './index.mjs',
        ...(coexist && {
          exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
        }),
        dsh: {
          bundle: { patch: './cordis.patch.yml' },
          ...(coexist && {
            client: {
              platform: 'web',
              immediately: true,
              inject: ['@deepseek-ai/dsh-client-ui-conversation'],
            },
          }),
        },
      }),
    )
    writeFileSync(join(dir, 'cordis.patch.yml'), stringify([{ insert: [{ id: name, name, config: {} }] }]))
    copyFileSync(resolve('test/fixtures/web-observer.mjs'), join(dir, 'index.mjs'))
    if (coexist) copyFileSync(resolve('test/fixtures/web-coexistence.js'), join(dir, 'client.js'))
    execFileSync('tar', ['-czf', 'observer.tgz', 'package'], { cwd: root })
    install(join(root, 'observer.tgz'))
    mkdirSync(join(root, 'node_modules'))
    symlinkSync(
      resolve('node_modules/@modelcontextprotocol'),
      join(root, 'node_modules/@modelcontextprotocol'),
    )
    for (const name of ['codex', 'claude']) {
      const peer = join(root, 'web-' + name + '.mjs')
      copyFileSync(resolve('test/fixtures/web-' + name + '.mjs'), peer)
      writeFileSync(join(root, name), '#!/bin/sh\nexec "' + process.execPath + '" "' + peer + '" "$@"\n', {
        mode: 0o700,
      })
    }
    await start()
    await sessionReady()
    if (coexist) {
      for (let i = 0; i < 2; i++) {
        await page.getByText('Independent model', { exact: true }).waitFor()
        await page.getByText('Independent permission', { exact: true }).waitFor()
        await page.getByText('Third-party context', { exact: true }).waitFor()
        assert.equal(await page.locator('button[aria-label^="选择内核，"]').count(), 0)
        await page.keyboard.press('Alt+j')
        await modelTrigger().waitFor()
        if (!i) await page.keyboard.press('Alt+j')
      }
      assert.deepEqual(errors, [])
      console.log('Independent controls, third-party usage and automatic restoration verified.')
      await openKernels()
      const codex = () => page.locator('[data-kernel="codex"]')
      await codex().getByText('已登录', { exact: true }).waitFor()
      await codex().getByRole('button', { name: 'Codex', exact: true }).click()
      if (languageOnly) {
        await codex().getByText('诊断摘要', { exact: true }).click()
        const preview = codex().locator('details[open] pre')
        assert.match(await preview.innerText(), /Codex/)
        await button('添加自定义 ACP').click()
        const name = page.getByLabel('显示名称', { exact: true })
        await name.fill('保存')
        await name.press('Alt+e')
        await button('Agent kernels').waitFor({ timeout: 4000 })
        const english = page.getByLabel('Display name', { exact: true })
        assert.equal(await english.inputValue(), '保存')
        assert(await english.evaluate((field) => document.activeElement === field))
        const settings = page.locator('.sab-frame')
        assert.doesNotMatch(await settings.innerText(), /\p{Script=Han}/u)
        assert.match(await preview.innerText(), /Codex/)
        await button('Copy diagnostic summary').waitFor()
        const command = page.getByLabel('Launch command', { exact: true })
        await command.fill('my-tool')
        await page.getByLabel('Launch arguments', { exact: true }).fill('--secret=example')
        await button('Save profile').click()
        await settings.getByText(/Use the kernel’s credential store/).waitFor()
        await page.mouse.move(10, 10)
        await button('Save profile').hover()
        await tip('Save launch settings and check the new connection')
        await page.keyboard.press('Alt+f')
        await page.locator('html[lang^="fr"]').waitFor()
        await button('Agent kernels').waitFor()
        assert.equal(await english.inputValue(), '保存')
        await page.keyboard.press('Alt+z')
        await button('Agent 内核').waitFor()
        assert.equal(await name.inputValue(), '保存')
        await settings.getByText(/请使用内核自己的凭据存储/).waitFor()
        await settings
          .getByRole('form', { name: '自定义 ACP 配置' })
          .getByRole('button', { name: '取消' })
          .click()
        await page.getByRole('tab', { name: '历史会话' }).click()
        const search = page.getByLabel('搜索本机历史', { exact: true })
        await search.fill('管理内核')
        await search.press('Alt+e')
        const history = page.getByLabel('Search local history', { exact: true })
        assert.equal(await history.inputValue(), '管理内核')
        assert(await history.evaluate((field) => document.activeElement === field))
        await button('Clear search').focus()
        await tip('Clear search')
        await button('Clear search').click()
        await page.getByRole('button', { name: 'Filter kernels, All kernels' }).waitFor()
        await page.keyboard.press('Alt+z')
        await closeSettings()
        const models = await openModels()
        await page.keyboard.press('Alt+e')
        const model = models.locator('[data-menu-group]').first().getByRole('menuitemradio').first()
        await model.hover()
        await tip('Choose model ·')
        const provider = await selectGroup(models, 'Codex')
        await selectedProvider(provider)
        await page.keyboard.press('Alt+z')
        await sessionMenu().click()
        const preset = page.locator('.sab-host-permissions button[aria-label]').first()
        await preset.hover()
        await preset.focus()
        await tip('访问模式，当前')
        await page.keyboard.press('Alt+e')
        await page.getByText('DSH tool permissions', { exact: true }).waitFor()
        const label = await preset.getAttribute('aria-label')
        assert(label && !/\p{Script=Han}/u.test(label))
        assert(await preset.evaluate((field) => document.activeElement === field))
        await tip(label)
        assert.equal(requests().length, 0)
        assert.deepEqual(errors, [])
        console.log('DSH live language switch, English fallback, draft, focus and tooltip verified.')
        break validation
      }
      await button('添加账号').click()
      await page.getByLabel('账号名称', { exact: true }).fill('Lifecycle')
      await button('登录后设为默认').click()
      await codex().getByText('当前账号 · Lifecycle', { exact: true }).waitFor()
      await page
        .locator('[data-kernel="opencode"]')
        .getByRole('button', { name: 'OpenCode', exact: true })
        .click()
      await button('禁用内核').click()
      await page.getByText('已禁用', { exact: true }).waitFor()
      await closeSettings()
      await button('新建会话').click()
      const target = await selectGroup(await openModels(), 'Lifecycle')
      await selectedProvider(target)
      const submitOnce = async (n, text = 'Lifecycle-' + n) => {
        await page.locator('[contenteditable=true]:visible').last().click()
        if (text) await page.keyboard.insertText(text)
        await page.keyboard.press('Enter')
        await page
          .getByText(/^Web-reply-/)
          .nth(n - 1)
          .waitFor()
        await button('停止生成').waitFor({ state: 'hidden' })
        assert.equal(requests().length, n)
        return requests().at(-1)
      }
      await page.keyboard.press('Alt+j')
      await page.getByText('Independent permission', { exact: true }).waitFor()
      await button('引用会话与查看时间线').click()
      const details = page.getByRole('dialog', { name: '引用会话', exact: true })
      await details.locator('button[aria-label^="选择内核，"]').waitFor()
      await details.getByRole('button', { name: '权限', exact: true }).click()
      await permissionItem('工作区编辑').click()
      await page.locator('.sab-access-list').waitFor({ state: 'hidden' })
      if (await details.isVisible()) await button('关闭会话面板').click()
      const first = await submitOnce(1)
      assert.equal(first.sandbox.type, 'workspaceWrite')
      const sessionId = read(join(dsh, 'events.jsonl')).find((e) => e.type === 'turn/start')?.sessionId
      assert(sessionId)
      const reopen = async () => {
        await sessionReady()
        const row = page.locator('[data-row-key="session:' + sessionId + '"]').first()
        await row.click({ timeout: 2000 }).catch(async (error) => {
          if (!(await page.getByText('开始使用', { exact: true }).isVisible())) throw error
          await page.keyboard.press('Escape')
          await row.click()
        })
        await page
          .getByText(/^Web-reply-/)
          .first()
          .waitFor()
      }
      if (approval) {
        const composer = page.locator('[contenteditable=true]:visible').last()
        await page.keyboard.press('Alt+j')
        await selectedProvider(target)
        await composer.click()
        await page.keyboard.insertText('web-approval')
        await page.keyboard.press('Enter')
        await page.getByText('Web pending response', { exact: true }).first().waitFor()
        await composer.click()
        await page.keyboard.insertText('web-queued')
        await page.keyboard.press('Enter')
        const queue = page.locator('[data-queue-dock]').filter({ hasText: 'web-queued' })
        await queue.waitFor({ timeout: 5000 })
        await page
          .getByRole('status')
          .filter({ hasText: /已排队/ })
          .first()
          .waitFor({ timeout: 8000 })
        // The built-in permission form replaces the composer, so arrange
        // the simulated kernel request only after the queue is visible.
        writeFileSync(join(root, 'ask-for-approval'), '')
        const prompt = page.getByText('本会话允许', { exact: true })
        await prompt.waitFor({ timeout: 7000 })
        assert.equal(requests().length, 2)
        assert.deepEqual(read(join(root, 'decisions.jsonl')), [])
        await stop(true)
        await start(true)
        await reopen()
        await page.getByText('web-approval', { exact: true }).first().waitFor()
        await page.getByText('待复核', { exact: true }).first().click()
        await page
          .getByRole('dialog', { name: '消息投递' })
          .getByText(/上次请求结果未确认/)
          .waitFor()
        const changes = read(join(dsh, 'inbox.jsonl')).filter((entry) => entry.sessionId === sessionId)
        if (!(await queue.isVisible())) {
          // A ready agent's driver can explicitly discard pending work at
          // shutdown. Never infer cancellation from an empty queue alone.
          const last = changes.at(-1)
          assert(last?.canceled && last.removed === 1 && last.added === 0)
          console.log('LIMIT: DSH canceled the queued message during service shutdown.')
        }
        assert.equal(await prompt.count(), 0)
        assert.equal(requests().length, 2)
        assert.equal(requests().at(-1).threadId, first.threadId)
        assert.equal(requests().at(-1).account, first.account)
        assert(!read(join(root, 'decisions.jsonl')).some((r) => r.decision?.startsWith('accept')))
        assert.deepEqual(errors, [])
        console.log('Interrupted approval retired. No approval accepted, no additional kernel requests.')
        break validation
      }
      if (restart) {
        // DSH CLI has no desktop menu. Restart just the Web process with the
        // same browser tab, then repeat with both processes freshly launched.
        const composer = () => page.locator('[contenteditable=true]:visible').last()
        await composer().click()
        await page.keyboard.insertText('Unsent restart draft')
        await composer().filter({ hasText: 'Unsent restart draft' }).waitFor()
        await composer().blur()
        await wait(1500)
        const checkSession = async (state) => {
          await reopen()
          await page.getByText('Third-party context', { exact: true }).waitFor()
          await composer().filter({ hasText: 'Unsent restart draft' }).waitFor({ timeout: 4000 })
          const enabled = state === 'enabled' || state === 'reinstalled'
          await openSettings()
          assert.equal(
            await settingsDialog().getByRole('button', { name: 'Agent 内核', exact: true }).count(),
            enabled ? 1 : 0,
          )
          await closeSettings()
          assert.equal(requests().length, 1)
          assert.deepEqual(errors, [])
        }
        const compare = async (state) => {
          for (const keepBrowser of [true, false]) {
            await stop(keepBrowser)
            await start(keepBrowser)
            await checkSession(state)
            console.log('Web restart:', state, keepBrowser ? 'same tab' : 'new browser')
          }
        }
        await compare('enabled')
        await button('插件').click()
        await button('dsh-agent-bridge').click()
        const toggle = (checked) =>
          page.getByRole('switch', { name: '启用 dsh-agent-bridge', exact: true, checked })
        await toggle(true).click()
        await toggle(false).waitFor()
        await compare('disabled')
        await button('插件').click()
        await button('dsh-agent-bridge').click()
        await toggle(false).click()
        await toggle(true).waitFor()
        await stop()
        plugin('remove', 'dsh-agent-bridge')
        await start()
        await checkSession('absent')
        await compare('absent')
        await stop()
        install(local)
        await start()
        await checkSession('reinstalled')
        await compare('reinstalled')
        await page.keyboard.press('Alt+j')
        await selectedProvider(target)
        const second = await submitOnce(2, '')
        assert.equal(second.threadId, first.threadId)
        assert.equal(second.account, first.account)
        assert.equal(second.sandbox.type, 'workspaceWrite')
        assert.match(JSON.stringify(second.input), /Unsent restart draft/)
        await composer().click()
        await page.keyboard.insertText('web-hold')
        await page.keyboard.press('Enter')
        await page.getByText('Web pending response', { exact: true }).first().waitFor()
        await stop(true)
        await start(true)
        await reopen()
        await page.getByText('web-hold', { exact: true }).first().waitFor()
        await page.getByText('Third-party context', { exact: true }).waitFor()
        assert.equal(requests().length, 3)
        assert.deepEqual(errors, [])
        console.log('Explicit submission resumed once, interrupted task was not replayed on reopen.')
        break validation
      }
      await stop()
      plugin('remove', 'dsh-agent-bridge')
      await start()
      await reopen()
      await page.getByText('Third-party context', { exact: true }).waitFor()
      assert.equal(requests().length, 1)
      await stop()
      install(local)
      await start()
      await reopen()
      await page.getByText('Independent permission', { exact: true }).waitFor()
      await page.keyboard.press('Alt+j')
      await selectedProvider(target)
      await openKernels()
      await codex().getByText('已登录', { exact: true }).waitFor()
      await codex().getByRole('button', { name: 'Codex', exact: true }).click()
      await codex().getByText('当前账号 · Lifecycle', { exact: true }).waitFor()
      await page.getByText('已禁用', { exact: true }).waitFor()
      assert.equal(requests().length, 1)
      await closeSettings()
      const second = await submitOnce(2)
      assert.equal(second.threadId, first.threadId)
      assert.equal(second.account, first.account)
      assert.equal(second.sandbox.type, 'workspaceWrite')
      assert.deepEqual(errors, [])
      await button('插件').click()
      await button('dsh-agent-bridge').click()
      await page.getByText(/会话运行中 0 · 排队 0 · 后台成员 0 · 管理操作 0/).waitFor()
      console.log(
        'Same package reinstall preserved disabled choice, visible history, account, permission preference and thread.',
      )
      break validation
    }
    await openKernels()
    const codexRow = () => page.locator('[data-kernel="codex"]')
    await codexRow().getByText('已登录', { exact: true }).waitFor()
    await codexRow().getByRole('button', { name: 'Codex', exact: true }).click()
    if (process.argv.includes('--permission-reopen')) {
      await closeSettings()
      await selectGroup(await openModels(), 'Claude Code')
      await page.locator('[contenteditable=true]:visible').last().click()
      await page.keyboard.insertText('Web tool activity')
      await page.keyboard.press('Enter')
      await page.getByText('Web Stream JSON reply', { exact: true }).waitFor()
      await button('停止生成').waitFor({ state: 'hidden' })
      await sessionMenu().click()
      await permissionItem('Agent 命令').click()
      await page.getByText('Web command directory fixture', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      await stop()
      const style = process.env.DSH_TEST_CLAUDE_STYLE_TGZ
      if (style) {
        const theme = join(root, 'theme.tgz')
        copyFileSync(style, theme)
        install(theme)
      }
      await start()
      await sessionReady()
      const reply = page.getByText('Web Stream JSON reply', { exact: true })
      if (!(await reply.isVisible()))
        await page.getByText('Web tool activity', { exact: true }).first().click()
      await reply.waitFor()
      const slot = page.locator('[data-slot="conversation.input.permission"]')
      if (style) {
        await page.locator('body[data-dsh-claude-style]').waitFor()
        await slot.locator('.dsh-claude-perm-container').waitFor({ state: 'attached' })
      }
      const menu = sessionMenu()
      await menu.waitFor()
      assert.equal(await slot.getByRole('button').count(), 1)
      await menu.hover()
      await tip('设置内核权限')
      await menu.click()
      await permissionItem('跳过内核确认').waitFor()
      const list = page.locator('.sab-access-list')
      const position = await list.boundingBox()
      const trigger = await menu.boundingBox()
      assert(position && trigger && position.y + position.height <= trigger.y + 1)
      assert.equal(await page.locator('[data-acp-agent-menu-trigger]:visible').count(), 0)
      await permissionItem('跳过内核确认').click()
      await permissionItem('确认开启高权限').waitFor()
      await page.keyboard.press('Escape')
      await list.waitFor({ state: 'hidden' })
      await menu.click()
      await permissionItem('跳过内核确认').waitFor()
      await page.getByRole('button', { name: /^访问模式，当前/ }).click()
      await page.getByText('仅可查看', { exact: true }).last().click()
      await page.getByRole('button', { name: /^访问模式，当前/ }).filter({ hasText: '仅可查看' }).waitFor()
      await page.getByRole('button', { name: /^访问模式，当前/ }).click()
      await page.getByText('完全权限', { exact: true }).last().click()
      await page.getByText('确认启用完全权限？', { exact: true }).waitFor()
      await button('取消').click()
      await page.getByText('确认启用完全权限？', { exact: true }).waitFor({ state: 'hidden' })
      if (await menu.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Escape')
      await list.waitFor({ state: 'detached' })
      await page.setViewportSize({ width: 390, height: 540 })
      await menu.waitFor()
      await menu.press('ArrowUp')
      await permissionItem('规划').waitFor()
      const mobile = await list.boundingBox()
      assert(mobile && mobile.x >= 0 && mobile.x + mobile.width <= 390 && mobile.y >= 0 && mobile.y + mobile.height <= 540)
      await permissionItem('规划').click()
      await list.waitFor({ state: 'hidden' })
      await menu.click()
      await permissionItem('规划').waitFor()
      await permissionItem('规划').locator('svg').waitFor()
      await page.getByRole('button', { name: /^访问模式，当前/ }).filter({ hasText: '仅可查看' }).waitFor()
      assert.deepEqual(errors, [])
      console.log('Reopened Claude chat exposes kernel and DSH permissions through one control.')
      break validation
    }
    if (process.argv.includes('--interaction')) {
      const historyDir = join(home, '.claude/projects/web')
      mkdirSync(historyDir, { recursive: true })
      writeFileSync(
        join(historyDir, 'search-test.jsonl'),
        JSON.stringify({
          type: 'user',
          cwd: workspace,
          sessionId: 'search-test',
          message: { role: 'user', content: 'search test' },
        }) + '\n',
      )
      const panel = settingsDialog()
      const history = panel.getByRole('tab', { name: '历史会话' })
      const settingsTab = panel.getByRole('tab', { name: '内核设置' })
      const kernel = panel.getByRole('button', { name: /^新会话默认内核/ })
      await panel.getByRole('button', { name: /^新会话默认内核/, disabled: false }).waitFor()
      const saved = await kernel.getAttribute('aria-label')
      const save = button('保存')
      assert(await save.isDisabled())
      await page.keyboard.press('Tab')
      await save.focus()
      assert(await save.evaluate((el) => el === document.activeElement))
      await tip('请选择可用的内核和模型')
      await page.keyboard.press('Enter')
      await page.keyboard.press('Space')
      assert(await save.isDisabled())
      await kernel.click()
      const choices = page.getByRole('menuitem')
      await choices
        .filter({ hasText: saved.includes('Codex') ? 'Claude Code' : 'Codex' })
        .first()
        .click()
      const draft = await kernel.getAttribute('aria-label')
      assert.notEqual(saved, draft)
      // The selected kernel loads its permission controls above diagnostics.
      // Wait for that layout change before positioning the pointer.
      const defaults = panel.getByRole('button', { name: '默认内核权限', disabled: false })
      await defaults.click()
      await permissionItem('此账号的所有工作区').click()
      await permissionItem('当前工作区').click()
      await permissionItem(draft.includes('Codex') ? '只读审查' : '规划').click()
      await permissionItem('保存长期默认值').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.sab-access-list').waitFor({ state: 'hidden' })
      const workspaceChoice = panel.getByRole('button', { name: /^默认权限适用的工作区/ })
      await workspaceChoice.click()
      const checkCaptions = async () => {
        const rows = page.locator('[role=menuitem] .sab-agent-choice > span')
        await rows.first().waitFor()
        const clipped = await rows.evaluateAll((spans) =>
          spans.filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.textContent),
        )
        assert.deepEqual(clipped, [])
        await page.keyboard.press('Escape')
        await rows.first().waitFor({ state: 'hidden' })
      }
      await checkCaptions()
      assert.equal(await kernel.getAttribute('aria-label'), draft)
      const diagnostic = codexRow().getByText('诊断摘要', { exact: true })
      await diagnostic.hover({ timeout: 3000 })
      await tip('诊断摘要')
      await diagnostic.click()
      const preview = codexRow().locator('details[open] pre')
      assert.match(await preview.innerText(), /Codex/)
      assert.doesNotMatch(await preview.innerText(), /\/Users|\/tmp|\.dsh|acp-|Bearer/)
      await button('复制诊断摘要').hover()
      await tip('只复制上方内容')
      await button('添加账号').click()
      await panel.getByRole('button', { name: /^选择账号来源/ }).click()
      await checkCaptions()
      console.log('Permission workspace and account source labels fit. Settings scroll below the tabs.')
      const name = page.getByLabel('账号名称', { exact: true })
      await name.fill('Local draft')
      const light = await kernel.evaluate((el) => getComputedStyle(el).color)
      await page.emulateMedia({ colorScheme: 'dark' })
      await page.waitForFunction(
        (color) => {
          const el = document.querySelector('.sab-defaults button')
          return el && getComputedStyle(el).color !== color
        },
        light,
        { timeout: 3500 },
      )
      assert(await name.evaluate((el) => document.activeElement === el))
      await page.emulateMedia({ colorScheme: 'light' })
      await history.click()
      const query = panel.getByLabel('搜索本机历史')
      await query.fill('search test')
      await settingsTab.click()
      await kernel.waitFor()
      assert.equal(await kernel.getAttribute('aria-label'), draft)
      assert.equal(await name.inputValue(), 'Local draft')
      await panel.getByText('未保存', { exact: true }).waitFor()
      await history.click()
      assert.equal(await query.inputValue(), 'search test')
      const item = panel.getByRole('button', { name: /Claude Code · search test/ })
      await item.click()
      await button('返回历史搜索结果').waitFor()
      await page.keyboard.press('Escape')
      await item.waitFor({ timeout: 2500 })
      assert(await item.evaluate((el) => el === document.activeElement))
      await closeSettings()
      await openKernels()
      await codexRow().getByText('已登录', { exact: true }).waitFor()
      await panel.getByRole('button', { name: saved, exact: true }).waitFor()
      assert.equal(requests().length, 0)
      assert.deepEqual(errors, [])
      console.log('Settings drafts and history filters survived tabs and reset on close.')
      await kernel.click()
      await choices.filter({ hasText: 'Codex' }).first().click()
      const model = panel.getByRole('button', { name: /^默认模型/ })
      await model.click()
      await choices.filter({ hasText: 'web-probe' }).first().click()
      await save.click()
      await panel.getByText('已保存新会话默认内核和模型', { exact: true }).waitFor()
      await closeSettings()
      await openKernels()
      await panel.getByRole('button', { name: /^默认模型，web-probe/ }).waitFor()
      assert((await kernel.getAttribute('aria-label')).includes('Codex'))
      await closeSettings()
      await button('新建会话').click()
      const menu = await openModels()
      const search = menu.getByRole('searchbox')
      await search.focus()
      await page.mouse.move(1, 1)
      await page.keyboard.press('ArrowDown')
      const active = await search.getAttribute('aria-activedescendant')
      assert(active)
      const row = menu.locator('[id="' + active + '"]')
      const caption = await row.innerText()
      await tip(caption)
      const hover = menu.getByRole('menuitemradio').filter({ hasNotText: caption }).first()
      await hover.hover()
      await tip(await hover.innerText())
      await page.mouse.move(1, 1)
      await page.keyboard.press('ArrowUp')
      assert(await search.evaluate((el) => el === document.activeElement))
      await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
      assert(await menu.isVisible())
      await search.dispatchEvent('compositionstart')
      await search.dispatchEvent('compositionend')
      await search.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 })
      await search.dispatchEvent('keyup', { key: 'Enter' })
      assert(await search.isVisible(), 'IME commit must not select a model')
      await search.fill('web')
      const clear = search.locator('../..').getByRole('button')
      await clear.focus()
      await tip(await clear.getAttribute('aria-label'))
      await search.focus()
      await clear.hover()
      await tip(await clear.getAttribute('aria-label'))
      await clear.click()
      assert.equal(await search.inputValue(), '')
      assert.equal(requests().length, 0)
      assert.deepEqual(errors, [])
      console.log('Native model menu active descendant followed keyboard navigation, IME and search clear.')
      await page.keyboard.press('Escape')
      if (await menu.isVisible()) await page.keyboard.press('Escape')
      await menu.waitFor({ state: 'hidden' })
      const device = await page.context().newCDPSession(page)
      await page.setViewportSize({ width: 480, height: 356 })
      const input = page.locator('[contenteditable=true]:visible').last()
      await input.click()
      await page.keyboard.insertText('@scroll-')
      await page.getByText(/委派模型 · 发送后启动 DSH 子代理/).first().waitFor({ timeout: 5000 })
      await page.mouse.move(1, 1)
      for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowDown')
      await wait(280)
      const selected = page.getByRole('option', { selected: true }).filter({ hasText: /scroll-/ })
      const activeModel = (await selected.innerText({ timeout: 2000 })).match(/scroll-\d+/)?.[0]
      assert(activeModel)
      const hint = page.getByRole('tooltip').filter({ hasText: activeModel })
      await hint.waitFor({ timeout: 1500 })
      const box = await hint.boundingBox()
      assert(box && box.x >= 0 && box.y >= 0 && box.x + box.width <= 480 && box.y + box.height <= 356)
      await page.keyboard.press('Escape')
      await input.fill('')
      await page.setViewportSize({ width: 1200, height: 816 })
      console.log('Long keyboard hints followed the active delegation through scrolling in a short window.')
      // Exercise the CSS viewport and device scale of 150% zoom without
      // changing the user's Chrome profile.
      await device.send('Emulation.setDeviceMetricsOverride', {
        width: 800,
        height: 544,
        deviceScaleFactor: 1.5,
        mobile: false,
      })
      const link = button('引用会话与查看时间线')
      await link.hover()
      await tip('引用会话与查看时间线')
      const tooltip = await page
        .getByRole('tooltip')
        .filter({ hasText: '引用会话与查看时间线' })
        .first()
        .boundingBox()
      assert(
        tooltip &&
          tooltip.x >= 0 &&
          tooltip.y >= 0 &&
          tooltip.x + tooltip.width <= 800 &&
          tooltip.y + tooltip.height <= 544,
      )
      await device.send('Emulation.clearDeviceMetricsOverride')
      await page.setViewportSize({ width: 390, height: 740 })
      await device.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
      await link.waitFor({ timeout: 3000 })
      const hit = await link.boundingBox()
      assert(hit && hit.height >= 40 && hit.width >= 40, JSON.stringify(hit))
      await device.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: hit.x + hit.width / 2, y: hit.y + hit.height / 2 }],
      })
      await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      const details = page.getByRole('dialog', { name: '引用会话', exact: true })
      await details.waitFor({ timeout: 3000 })
      const rect = await details.boundingBox()
      assert(rect && rect.x >= 0 && rect.x + rect.width <= 390)
      await page.keyboard.press('Escape')
      await details.waitFor({ state: 'hidden' })
      assert(await link.evaluate((el) => document.activeElement === el))
      console.log('Narrow touch targets, panel bounds and keyboard focus return verified.')
      break validation
    }
    const activeAccount = async (label) => {
      await codexRow()
        .getByText('当前账号 · ' + label, { exact: true })
        .waitFor()
        .catch(async (error) => {
          console.log('Synthetic account row', await codexRow().innerText(), errors)
          throw error
        })
      assert.doesNotMatch(await codexRow().innerText(), /ACP|App Server|Stream JSON/)
    }
    await activeAccount('本机默认')
    await page.locator('[data-kernel="claude"]').getByText('已登录', { exact: true }).waitFor()
    assert.equal(await page.getByRole('button', { name: /检查账号|检查状态/ }).count(), 0)
    const signedOut = join(root, 'signed-out')
    writeFileSync(signedOut, '')
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await codexRow().locator('.sab-manager-row').getByRole('button', { name: '登录' }).waitFor()
    rmSync(signedOut)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await codexRow().getByText('已登录', { exact: true }).waitFor()
    assert.equal(requests().length, 0)
    console.log('Account checks followed external sign-out and sign-in without a click or model turn.')
    await button('添加账号').click()
    await page.getByLabel('账号名称', { exact: true }).fill('Reserve')
    await button('仅添加并登录').click()
    await activeAccount('本机默认')
    await codexRow().getByText('Reserve · 已登录', { exact: true }).waitFor()
    assert.equal(requests().length, 0)
    for (const alias of ['Alpha', 'Beta']) {
      await button('添加账号').click()
      await page.getByLabel('账号名称', { exact: true }).fill(alias)
      await button('登录后设为默认').click()
      await activeAccount(alias)
      await codexRow().getByText('已登录', { exact: true }).waitFor()
    }
    const choice = page.getByRole('button', { name: /^选择默认账号，/ })
    await choice.click()
    await page.keyboard.press('ArrowDown')
    await tip('选择默认账号')
    await page.getByText('Alpha', { exact: true }).last().click()
    await activeAccount('Alpha')
    await page
      .locator('[data-kernel="opencode"]')
      .getByRole('button', { name: 'OpenCode', exact: true })
      .click()
    await button('禁用内核').click()
    await page.getByText('已禁用', { exact: true }).waitFor()
    await stop()
    await start()
    await sessionReady()
    await openKernels()
    await codexRow().getByRole('button', { name: 'Codex', exact: true }).click()
    await activeAccount('Alpha')
    await page.getByText('已禁用', { exact: true }).waitFor()
    await closeSettings()
    console.log('Codex default and disabled OpenCode persisted after restart.')
    await button('新建会话').click()
    const codexMenu = await openModels()
    await codexMenu.locator('[data-menu-group-heading]').filter({ hasText: 'Alpha' }).waitFor()
    assert.doesNotMatch(await codexMenu.innerText(), /Beta|ACP|App Server|Stream JSON/)
    const alpha = await selectGroup(codexMenu, 'Alpha')
    await selectedProvider(alpha)
    assert.match(await modelTrigger().innerText(), /Codex · Alpha · web-probe/)
    assert.doesNotMatch(await modelTrigger().getAttribute('aria-label'), /ACP|App Server|Stream JSON/)
    const searchModel = async (term, key) => {
      const menu = await openModels()
      const field = menu.locator('input').first()
      await field.fill('Codex')
      await menu.getByRole('menuitemradio').filter({ hasText: 'web-fast' }).waitFor()
      await field.fill(term)
      await menu.getByRole('menuitemradio').filter({ hasText: term }).waitFor()
      await field.press(key)
      await menu.waitFor({ state: 'hidden' }).catch(async (error) => {
        console.log('Search outcome', await menu.innerText(), await page.getByRole('alert').allTextContents())
        throw error
      })
      await modelTrigger().filter({ hasText: term }).waitFor()
    }
    await searchModel('web-large', 'Enter')
    await searchModel('web-fast', 'Tab')
    const composer = page.locator('[contenteditable=true]:visible').last()
    const send = async (text) => {
      await composer.click()
      if (text) await page.keyboard.insertText(text)
      await page.keyboard.press('Enter')
    }

    const reply = async (n) => {
      await page
        .getByText(/^Web-reply-/)
        .nth(n - 1)
        .waitFor()
      await button('停止生成').waitFor({ state: 'hidden' })
      assert.equal(requests().length, n)
      return requests().at(-1)
    }
    assert.equal(requests().length, 0)
    const access = sessionMenu()
    const hostPermission = page.getByRole('button', { name: /^访问模式，当前/ })
    await access.waitFor()
    assert.equal(await hostPermission.count(), 0)
    await access.hover()
    await tip('设置内核权限')
    await page.mouse.move(4, 4)
    await page.keyboard.press('Tab')
    await access.focus()
    await tip('设置内核权限')
    await access.click()
    await hostPermission.click()
    await page.getByText('仅可查看', { exact: true }).last().click()
    await hostPermission.filter({ hasText: '仅可查看' }).waitFor()
    await permissionItem('自定义审批和文件访问…').click()
    await permissionItem('从不询问').click()
    await permissionItem('只读').click()
    await permissionItem('应用设置').click()
    await permissionItem('确认开启高权限').waitFor()
    await permissionItem('返回').click()
    await permissionItem('工作区编辑').click()
    await access.waitFor()
    await page.locator('.sab-access-list').waitFor({ state: 'hidden' })
    if (process.argv.includes('--delivery')) {
      await page
        .locator('input[type=file][multiple]')
        .last()
        .setInputFiles({
          name: 'pixel.png',
          mimeType: 'image/png',
          buffer: Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64',
          ),
        })
      await page.getByRole('button', { name: /^发送/, disabled: false }).first().waitFor({ timeout: 8000 })
    }
    writeFileSync(signedOut, '')
    await send('Alpha private message')
    await page
      .getByText(/请在内核设置中登录该独立账号/)
      .first()
      .waitFor()
      .catch(async (error) => {
        console.log(
          'Synthetic admission',
          await page.locator('body').innerText(),
          requests().length,
          await page.getByRole('alert').allInnerTexts(),
          errors,
        )
        throw error
      })
    assert.equal(requests().length, 0)
    assert.equal((await composer.innerText()).trim(), 'Alpha private message')
    rmSync(signedOut)
    await send()
    const first = await reply(1)
    assert(first.account)
    assert.equal(first.approvalPolicy, 'on-request')
    assert.equal(first.sandbox.type, 'workspaceWrite')
    await access.click()
    await hostPermission.filter({ hasText: '仅可查看' }).waitFor()
    await page.getByText(/已核实 · 按需询问 · 工作区写入/).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(first.model, 'web-fast')

    const account = button('会话账号')
    const selectDefault = async (name) => {
      await openKernels()
      await codexRow().getByRole('button', { name: 'Codex', exact: true }).click()
      await page.getByRole('button', { name: /^选择默认账号，/ }).click()
      await page.getByText(name, { exact: true }).last().click()
      await activeAccount(name)
      await closeSettings()
      assert.equal(await account.count(), 0)
    }

    if (process.argv.includes('--delivery')) {
      assert.equal(first.input.filter((block) => block.type === 'image').length, 1)
      await send('web-hold')
      await page.getByText('Web pending response', { exact: true }).first().waitFor()
      assert.equal(
        await page.locator('.sab-trigger > [role=status]').count(),
        0,
        'Normal processing should not add a delivery button to the composer',
      )
      await send('web-pending')
      await page.locator('[data-queue-dock]').filter({ hasText: 'web-pending' }).waitFor()
      await page
        .getByRole('status')
        .filter({ hasText: /已排队/ })
        .first()
        .waitFor({ timeout: 5000 })
      await selectDefault('Beta')
      await send('web-next-account')
      await button('不带历史继续')
        .click({ timeout: 8000 })
        .catch(async (e) => {
          console.log('Queue observation', requests().length, await page.locator('body').innerText(), errors)
          throw e
        })
      await page
        .getByRole('status')
        .filter({ hasText: /已排队 · 2/ })
        .first()
        .waitFor({ timeout: 7000 })
        .catch(async (e) => {
          console.log('Queue count', requests().length, await page.locator('body').innerText(), errors)
          throw e
        })
      const applyRestriction = process.argv.includes('--permission-stop')
      if (applyRestriction) {
        await access.click()
        await permissionItem('只读审查').click()
        await permissionItem('停止任务后应用').click()
      } else {
        await button('停止生成').click()
      }
      await page
        .getByText('队列暂停', { exact: true })
        .first()
        .click({ timeout: 10000 })
        .catch(async (e) => {
          console.log('Stop observation', requests().length, await page.locator('body').innerText(), errors)
          throw e
        })
      const delivery = page.getByRole('dialog', { name: '消息投递' })
      await delivery.getByText(/不会撤销/).waitFor()
      assert.deepEqual(await delivery.getByRole('listitem').allTextContents(), [
        'Codex · Alpha · web-fast',
        'Codex · Beta · web-fast',
      ])
      assert.equal(requests().length, 2)
      // DSH keeps a message's ID when editing its text. A confirmation
      // must expire even when another tab leaves the queue count unchanged.
      await delivery.getByRole('button', { name: /清空队列/ }).click()
      await delivery.getByRole('button', { name: /确认清空/ }).waitFor()
      const other = await page.context().newPage()
      await other.goto(page.url())
      const dock = other.locator('[data-queue-dock]')
      await dock.getByRole('button', { expanded: false }).click({ timeout: 6000 })
      const queued = dock.getByRole('listitem').filter({ hasText: 'web-pending' })
      await queued.hover()
      await queued.getByRole('button', { name: '编辑排队消息' }).click()
      await dock.getByRole('textbox').fill('web-pending-edited')
      await dock.getByRole('button', { name: '保存排队消息' }).click()
      await dock.getByText('web-pending-edited', { exact: true }).waitFor()
      await delivery.getByRole('button', { name: /清空队列.*2/ }).waitFor({ timeout: 4500 })
      await other.close()
      await button('继续队列').click()
      await page
        .getByText(/^Web-reply-/)
        .nth(2)
        .waitFor({ timeout: 12000 })
        .catch(async (e) => {
          console.log('Resume observation', requests().length, await page.locator('body').innerText(), errors)
          throw e
        })
      assert.equal(requests().length, 4)
      assert.notEqual(requests()[3].account, first.account)
      assert.equal(requests()[3].model, first.model)
      assert.match(JSON.stringify(requests()[3].input), /web-next-account/)
      assert.doesNotMatch(
        JSON.stringify(requests()[3].input),
        /web-pending|Alpha private message|Web pending response/,
      )
      assert.equal(requests()[2].account, first.account)
      if (applyRestriction) assert.equal(requests()[2].sandbox.type, 'readOnly')
      assert.equal(requests()[2].model, first.model)
      assert.match(JSON.stringify(requests()[2].input), /web-pending-edited/)
      await page.reload()
      await sessionReady()
      await button('引用会话与查看时间线').click()
      await button('查看会话时间线').click()
      await page
        .getByRole('dialog', { name: '会话时间线' })
        .getByText(/未完成/)
        .first()
        .waitFor({ timeout: 7000 })
      assert.deepEqual(errors, [])
      console.log(
        'Web stopped the active turn, retained the queue, and delivered both queued turns once in order to Alpha and Beta on explicit resume.',
      )
      break validation
    }

    await composer.click()
    await page.keyboard.insertText('/webqa')
    const skills = page.getByRole('option').filter({ hasText: '$webqa' })
    await skills.nth(1).waitFor({ timeout: 5000 })
    const sources = await skills.allTextContents()
    assert.equal(sources.length, 2)
    assert(sources.some((s) => s.includes('repo')))
    assert(sources.some((s) => s.includes('user')))
    assert(sources.every((s) => s.includes('同名技能')))
    await skills.nth(1).hover()
    await tip('同名技能无法指定来源')
    await page.keyboard.press('Escape')
    await composer.focus()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Backspace')
    assert.equal((await composer.innerText()).trim(), '')
    assert.equal(requests().length, 1)
    console.log('Distinct Codex skill sources and ambiguity hints are visible without a model request.')

    // Choose Beta once. No model turn, even when dismissing the transfer prompt.
    await selectDefault('Beta')
    assert.equal(requests().length, 1)
    await send('Beta no history')
    const dialog = page.getByRole('dialog', { name: '交接对话摘录' })
    await dialog.getByText('交接对话摘录').waitFor()
    await dialog.getByText(/Alpha · 独立登录.*→ Beta · 独立登录/).waitFor()
    await dialog.getByText(/Codex · 建立独立线程/).waitFor()
    await dialog.getByText(/预览摘录/).click()
    await dialog.locator('pre').filter({ hasText: 'Alpha private message' }).waitFor()
    assert.doesNotMatch(await dialog.innerText(), /acp-p-|isolated|native|ACP|App Server|Stream JSON/)
    assert.equal(requests().length, 1)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal((await composer.innerText()).trim(), 'Beta no history')
    await send()
    await button('不带历史继续').click()
    const second = await reply(2)
    assert(second.account)
    assert.notEqual(second.account, first.account)
    assert.notEqual(second.threadId, first.threadId)
    assert.match(JSON.stringify(second.input), /Beta no history/)
    assert.doesNotMatch(JSON.stringify(second.input), /Alpha private message/)
    assert(!JSON.stringify(second.input).includes(first.text))
    const corrected = () => read(join(dsh, 'events.jsonl')).some(
      (event) => event.protocol === 'app-server' && event.turn === 2 && event.state === 'failed',
    )
    for (let i = 0; i < 100 && !corrected(); i++) await wait(50)
    assert(corrected(), 'The late tool result must reach the original trace')
    const trajectory = async () => {
      await page.getByText('轨迹', { exact: true }).first().click()
      const tools = page.locator('tr[data-kind=tool]')
      await tools.nth(1).waitFor({ timeout: 5000 })
      const calls = await tools.evaluateAll((rows) =>
        rows.map((row) => {
          let header = row
          while (header && !header.hasAttribute('data-turn-start')) header = header.previousElementSibling
          return [
            header?.querySelector('[aria-label^="第 "]')?.getAttribute('aria-label'),
            row.hasAttribute('data-error'),
          ]
        }),
      )
      assert.deepEqual(calls, [
        ['第 1 轮', false],
        ['第 2 轮', true],
      ])
      await page.getByText('对话', { exact: true }).first().click()
    }
    await trajectory()
    const beforeReopen = read(join(dsh, 'events.jsonl')).length
    await page.reload()
    await sessionReady()
    await page.getByText(second.text, { exact: true }).waitFor()
    await trajectory()
    assert.equal(read(join(dsh, 'events.jsonl')).length, beforeReopen)
    assert.equal(requests().length, 2)
    console.log(
      'Reused tool ID kept one success in turn 1 and one failure in turn 2 before and after reload.',
    )
    // Only Beta's interval may be shared when resuming Alpha.
    await selectDefault('Alpha')
    assert.equal(requests().length, 2)
    await send('Back on Alpha')
    await dialog.getByText(/Beta .*→ Alpha/).waitFor()
    await dialog.getByText(/恢复已绑定线程/).waitFor()
    await button('记住此方向 · 所有会话').click()
    const third = await reply(3)
    assert.equal(third.account, first.account)
    assert.equal(third.threadId, first.threadId)
    assert.match(JSON.stringify(third.input), /Beta no history/)
    assert(!JSON.stringify(third.input).includes(first.text))
    await button('引用会话与查看时间线').click()
    await button('查看会话时间线').click()
    await page
      .getByRole('dialog', { name: '会话时间线' })
      .getByText(/已将对话摘录加入请求/)
      .waitFor()
    await button('从这里创建分支').click()
    const branchDialog = page.getByRole('dialog', { name: '从这里创建分支' })
    await branchDialog
      .getByText(/Back on Alpha/)
      .first()
      .waitFor()
    await branchDialog.getByRole('button', { name: /分支同步文字摘录/ }).click()
    await button('创建无历史分支').waitFor()
    assert.equal(await branchDialog.getByText(/Back on Alpha/).count(), 0)
    await button('取消').click()
    assert.equal(requests().length, 3)
    await openKernels()
    const revoke = button('撤销 · Beta → Alpha')
    await revoke.hover()
    await tip('停止自动传递对话摘录')
    await revoke.click()
    await revoke.waitFor({ state: 'hidden' })
    await closeSettings()
    console.log('Kernel defaults, scoped transfer and revocation from Settings passed.')
    await selectDefault('Beta')
    assert.equal(requests().length, 3)
    await send('Retained draft')
    await button('不带历史继续').click()
    const fourth = await reply(4)
    assert.equal(fourth.threadId, second.threadId)
    assert.equal(fourth.account, second.account)
    assert.match(JSON.stringify(fourth.input), /Retained draft/)
    assert.doesNotMatch(JSON.stringify(fourth.input), /Back on Alpha|Alpha private message/)
    console.log('The same chat followed three kernel default changes and resumed Beta in place.')
    checkObservation('app-server', [1, 2, 3, 4])
    await searchModel('web-large', 'Enter')
    await send('web-child-test')
    const fifth = await reply(5)
    assert.equal(fifth.threadId, fourth.threadId)
    assert.equal(fifth.model, 'web-large')
    await button('原生会话 · 子代理、上下文和分支').click()
    const child = page.locator('.sab-child button[aria-expanded]').first()
    await child.hover()
    await tip('查看子代理消息与工具')
    await child.click()
    await page
      .locator('article[data-state=completed]')
      .getByText(/Web child answer/)
      .first()
      .waitFor()
    await page
      .getByText(/已回传父任务/)
      .first()
      .waitFor()
    await button('返回父任务').focus()
    await tip('收起子代理并返回父任务')
    await button('返回父任务').click()
    assert.equal(await child.getAttribute('aria-expanded'), 'false')
    await button('关闭原生会话面板').click()
    console.log('Native Codex child activity, disclosure and reply verified.')
    await button('新建会话').click()
    // Wait for the previous session's composer to unmount. Its picker
    // remains clickable while DSH creates and activates the blank session.
    await page.getByText(fifth.text, { exact: true }).waitFor({ state: 'hidden' })
    assert.equal(await account.count(), 0)
    const readDefault = () =>
      parse(readFileSync(join(dsh, 'profiles/web/cordis.patch.yml'), 'utf8')).filter(
        (r) => r.name === '@deepseek-ai/dsh-agent-default-model' || r.id === 'agent-default-model',
      )
    const initialDefault = readDefault()
    const claudeProvider = await selectGroup(await openModels(), 'Claude Code')
    await selectedProvider(claudeProvider)
    const modelMenu = page.getByRole('button', { name: /^选择模型，当前.*推理等级/ }).first()
    await modelMenu.click()
    const nativeMenu = page.locator('[data-model-menu]')
    await nativeMenu.locator('[data-model-menu-pane="agent-team"]').waitFor()
    await nativeMenu.getByText('成员与人工询问', { exact: true }).waitFor()
    assert.equal(await nativeMenu.locator('[data-model-menu-pane="agent-team"]').count(), 1)
    await nativeMenu.getByText('成员与人工询问', { exact: true }).click()
    const interaction = nativeMenu.locator('[data-acp-delegation] select').first()
    await nativeMenu
      .getByText(/共享任务板/)
      .first()
      .waitFor()
    await interaction.selectOption('team')
    await nativeMenu
      .getByText(/关闭团队后仍/)
      .first()
      .waitFor()
    await interaction.selectOption('')
    await nativeMenu
      .getByText(/仅主会话可询问/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    if (!(await nativeMenu.isVisible())) await modelMenu.click()
    await nativeMenu.getByRole('menuitem', { name: /推理等级/ }).click()
    await nativeMenu.getByRole('menuitemradio').filter({ hasText: /^高$/ }).click()
    await page.keyboard.press('Escape')
    await modelMenu.filter({ hasText: '高' }).waitFor()
    await access.click()
    await permissionItem('自动接受编辑').click()
    await page.locator('.sab-access-list').waitFor({ state: 'hidden' })
    await send('Web tool activity')
    await page.getByText('Web Stream JSON reply', { exact: true }).waitFor()
    await button('停止生成').waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
    assert.deepEqual(read(join(root, 'claude-mode.jsonl')), ['acceptEdits'])
    assert.deepEqual(read(join(root, 'effort.jsonl')), ['high'])
    await button('原生会话 · 子代理、上下文和分支').click()
    await page.getByRole('progressbar', { name: '内核上下文用量' }).waitFor()
    await page.getByText(/内核上下文 7.8%/).waitFor()
    await page.getByText(/内核估算/).waitFor()
    await page.getByText(/内核已确认 high/).waitFor()
    await page.getByText('已核实的用量', { exact: true }).click()
    await page.getByText(/本轮 · 15,600 tokens/).waitFor()
    await page.getByText(/DSH 会话 · 15,600 tokens/).waitFor()
    await button('关闭原生会话面板').click()
    assert.equal(await account.count(), 0)
    console.log('Native DSH effort selection reached Stream JSON. Team controls and context fallback passed.')
    const events = () => read(join(dsh, 'events.jsonl'))
    const observed = events()
    const pipeline = observed.filter((e) => e.type.startsWith('tools/'))
    assert.deepEqual(
      pipeline.map((e) => e.type),
      ['tools/pre-execute', 'tools/execute', 'tools/post-execute', 'tools/result'],
    )
    const activity = observed.filter((e) => e.protocol === 'stream-json')
    assert.deepEqual(
      activity.map((e) => [e.origin, e.state]),
      [
        ['kernel', 'in_progress'],
        ['kernel', 'failed'],
        ['mcp', 'in_progress'],
        ['dsh', 'completed'],
      ],
    )
    const [shell, failure, goal, receipt] = activity
    assert(shell.callId && goal.callId && receipt.hostCallId)
    assert.equal(shell.callId, failure.callId)
    assert.equal(goal.callId, receipt.callId)
    assert.notEqual(shell.callId, goal.callId)
    assert(pipeline.every((e) => e.callId === receipt.hostCallId))
    assert(activity.every((e) => e.sessionId === shell.sessionId && e.turn === 1))
    assert(observed.indexOf(goal) < observed.indexOf(pipeline[0]))
    assert(observed.indexOf(receipt) > observed.indexOf(pipeline.at(-1)))
    const sessionEvents = observed.filter((e) => e.sessionId === shell.sessionId)
    assert(sessionEvents.some((e) => e.type === 'user/message'))
    assert.deepEqual(
      sessionEvents.filter((e) => e.type !== 'user/message').map((e) => e.state ?? e.type),
      ['turn/start', 'in_progress', 'failed', 'in_progress', 'completed', 'assistant/message', 'turn/end'],
    )
    console.log('Stream JSON reported a failed native command and a single correlated DSH tool execution.')

    await modelMenu.click()
    await nativeMenu.getByRole('menuitem', { name: /推理等级/ }).click()
    await nativeMenu.getByRole('menuitemradio').filter({ hasText: /^中$/ }).click()
    await page.keyboard.press('Escape')
    await modelMenu.filter({ hasText: '中' }).waitFor()
    await wait(600)
    assert.deepEqual(
      readDefault(),
      initialDefault,
      'A session effort change must not change the profile default',
    )
    const dirHistory = join(home, '.claude/projects/web')
    mkdirSync(dirHistory, { recursive: true })
    const snapshot = [
      ['user', 'Web history question'],
      ['assistant', [{ type: 'tool_use', name: 'Bash', id: 'past', input: { command: 'hidden-command' } }]],
      ['user', [{ type: 'tool_result', tool_use_id: 'past', content: 'hidden-output' }]],
      ['assistant', 'Web history answer'],
    ].map(([type, content]) =>
      JSON.stringify({ type, cwd: workspace, sessionId: 'web-history', message: { role: type, content } }),
    )
    writeFileSync(join(dirHistory, 'web-history.jsonl'), snapshot.join('\n') + '\n')
    const localHistory = button('从本机历史继续')
    await localHistory.focus()
    await tip('从本机历史继续')
    await localHistory.click()
    await page.getByRole('button', { name: /^筛选来源账号/ }).waitFor()
    const historyRow = page.getByRole('button', { name: /Claude Code · Web history question/ })
    await historyRow.click()
    await page.getByText('Web history answer', { exact: true }).waitFor()
    assert.doesNotMatch(await page.locator('body').innerText(), /hidden-command|hidden-output/)
    await button('导入并打开').click()
    await settingsDialog().waitFor({ state: 'hidden' })
    await selectedProvider(claudeProvider)
    const imported = events().slice(observed.length)
    assert.deepEqual(
      imported.map((e) => e.type),
      ['plugin:dsh-agent-bridge/history'],
    )
    assert(imported[0].sessionId && imported[0].sessionId !== shell.sessionId)
    await openKernels()
    await page.getByRole('tab', { name: '历史会话' }).click()
    await historyRow.click()
    await button('打开会话').click()
    await settingsDialog().waitFor({ state: 'hidden' })
    await selectedProvider(claudeProvider)
    assert.deepEqual(events().slice(observed.length), imported)
    assert.deepEqual(read(join(root, 'claude-turns.jsonl')), [1])
    console.log('Import and reopen committed one excerpt without replaying a turn or tool.')

    await stop()
  }
  // Replace only the temporary profile's Bridge row for the custom ACP
  // scenario. Keep DSH's onboarding setting and the independent observer.
  const patch = join(dsh, 'profiles/web/cordis.patch.yml')
  const rows = parse(readFileSync(patch, 'utf8')).filter((r) => r.id !== 'dsh-agent-bridge')
  const marker = 'bridge-web-test-hidden-value'
  rows.push({
    id: 'dsh-agent-bridge',
    name: 'dsh-agent-bridge',
    config: {
      agents: Object.fromEntries(
        ['one', 'two'].map((id) => [
          id,
          {
            name: 'Lab ' + id,
            command: process.execPath,
            args: [fixture, '--smoke-' + id],
            ...(id === 'one' && { env: { BRIDGE_SMOKE_MARKER: marker } }),
          },
        ]),
      ),
    },
  })
  const managedId = 'p-193ed9bd-9c26-439f-aea9-d8d7d621f29f'
  if (!teamOnly && process.platform !== 'win32')
    rows.at(-1).config.agents[managedId] = { name: 'Local OpenCode', command: 'opencode', args: ['acp'] }
  writeFileSync(patch, stringify(rows))
  await start()
  const picker = modelTrigger()
  if (!(await picker.isVisible())) {
    const add = page.getByRole('button', { name: /^新建会话/ }).first()
    await add.or(picker).first().waitFor()
    if (!(await picker.isVisible())) await add.click()
  }
  await sessionReady()
  const pick = async (id, confirm) => {
    const provider = await selectGroup(await openModels(), 'Lab ' + id)
    if (confirm) {
      await button(confirm).click()
      await page.getByRole('dialog', { name: '切换内核' }).waitFor({ state: 'hidden', timeout: 3800 })
    }
    await selectedProvider(provider)
    console.log('DSH model picker selected', id)
  }
  const send = async (text, n) => {
    await page.locator('[contenteditable=true]:visible').last().click()
    await page.keyboard.insertText(text)
    await page.keyboard.press('Enter')
    const result = page.getByText(/^Reply-(one|two)-[a-f0-9-]+$/).nth(n)
    await result.waitFor()
    await wait(1000)
    return result.innerText()
  }
  async function delegation(input) {
    await input.click()
    await page.keyboard.insertText('@two')
    await page
      .getByText(/委派模型 · 发送后启动 DSH 子代理/)
      .first()
      .waitFor()
    const target = page.getByText(/^Lab two · /).first()
    await target.hover()
    await tip('共享工作区')
    await target.click()
    await page.locator('[data-composer-chip="bridge-thread"]').first().waitFor()
    await page.keyboard.insertText(' @two')
    await target.click()
    await page.locator('[data-composer-chip="bridge-thread"]').nth(1).waitFor()
    await page.keyboard.insertText(' shared review')
    await page.keyboard.press('Enter')
    await page
      .getByText(/已委派给 Lab two/)
      .first()
      .waitFor()
    await button('停止生成').waitFor({ state: 'hidden' })
    await button('引用会话与查看时间线').click()
    await button('查看会话时间线').click()
    await page
      .getByText(/主模型汇总已完成/)
      .first()
      .waitFor()
    await page
      .getByText(/执行 完成 · 结果核验 完成/)
      .first()
      .waitFor()
    const deliveries = readFileSync(join(root, 'delegation.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    assert.equal(deliveries.length, 2)
    assert.deepEqual(deliveries[0], { receiver: 'two', history: false, childAnswer: false })
    assert.equal(deliveries[1].receiver, teamOnly ? 'one' : 'three')
    assert.equal(deliveries[1].childAnswer, true)
    await button('查看委派子会话').hover()
    await tip('查看委派子会话')
    await button('查看委派子会话').click()
    await page
      .getByText(/^Reply-two-[a-f0-9-]+$/)
      .first()
      .waitFor()
    console.log(
      'Two matching chips launched one isolated task. Parent received its verified reply and the original child opened.',
    )
  }
  await pick('one')
  if (teamOnly) {
    await send('hello 1', 0)
    await delegation(page.locator('[contenteditable=true]:visible').last())
    assert.deepEqual(errors, [])
    break validation
  }
  if (process.platform !== 'win32') {
    const composer = page.locator('[contenteditable=true]:visible').last()
    await composer.click()
    await page.keyboard.insertText('hello 1')
    await page.keyboard.press('Enter')
    await button('不再附加摘录')
      .waitFor({ timeout: 6000 })
      .catch(async (error) => {
        console.log(
          'Changed recipient UI',
          await page.getByRole('alert').allTextContents(),
          (await page.locator('body').innerText()).slice(-500),
        )
        throw error
      })
    assert.equal((await composer.innerText()).trim(), 'hello 1')
    await button('不再附加摘录').click()
    await button('不再附加摘录').waitFor({ state: 'hidden' })
    await composer.fill('')
    console.log('Changed history recipient kept the draft pending explicit exclusion.')
  }
  const one = await send('hello 1', 0)
  assert.match(one, /^Reply-one-/)
  // Cancelling a selection through the native menu must never commit a
  // provisional route, dispatch a message or erase the active draft.
  const original = await picker.locator('[data-provider-id]').getAttribute('data-provider-id')
  const input = page.locator('[contenteditable=true]:visible').last()
  await input.click()
  await page.keyboard.insertText('draft')
  await selectGroup(await openModels(), 'Lab two')
  await page
    .getByRole('dialog', { name: '切换内核' })
    .getByRole('button', { name: '取消', exact: true })
    .click()
  await selectedProvider(original)
  assert.equal((await input.innerText()).trim(), 'draft')
  await input.fill('')
  await pick('two', '在此切换')
  const two = await send('hello 2', 1)
  assert.match(two, /^Reply-two-/)
  assert.notEqual(one.slice(10), two.slice(10))
  await pick('one', '返回原线程')
  assert.equal(await send('hello 3', 2), one)
  assert.equal(await page.getByText('Agent 活动暂时不可用。', { exact: false }).count(), 0)
  if (process.platform !== 'win32') checkObservation('acp', [2, 3])
  console.log('DSH Web switched A → B → A and resumed the original thread.')
  const panel = button('原生会话 · 子代理、上下文和分支')
  await panel.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tip('原生会话')
  await panel.click()
  await page.getByRole('region', { name: '工具活动' }).waitFor()
  await button('80%').click()
  await page.locator('button[aria-pressed=true]').filter({ hasText: '80%' }).waitFor()
  await button('关闭原生会话面板').click()
  assert.equal(await send('hello 4', 3), one)
  await page
    .getByText(/^Compact-one-/)
    .first()
    .waitFor()
  await wait(600)
  assert.equal(await page.getByText(/^Compact-one-/).count(), 1)
  console.log('Web tool activity, hover, focus and opt-in automatic compaction passed.')

  // Both entry points must expose the same manager. Edit through DSH's
  // installed plugin settings, then return from the Settings dialog.
  await button('插件').click()
  await button('dsh-agent-bridge').click()
  const launch = button('打开 Agent 内核')
  await launch.hover()
  await tip('管理本机内核')
  await launch.click()
  const manager = page.getByRole('region', { name: '内核管理' })
  await manager.waitFor()
  const codex = manager.getByRole('button', { name: 'Codex', exact: true })
  await codex.hover()
  await tip('展开Codex')
  await codex.click()
  const advanced = button('高级诊断与账号管理')
  await advanced.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tip('管理账号名称或诊断连接')
  // Dispatch a real touch after desktop hover checks. A touch-only context
  // would suppress hover tooltips for the entire Web session.
  const device = await page.context().newCDPSession(page)
  await device.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  await advanced.scrollIntoViewIfNeeded()
  const rect = await advanced.boundingBox()
  assert(rect)
  await device.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }],
  })
  await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await device.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await page.getByRole('button', { name: /为Codex选择连接协议/ }).waitFor()
  const settings = () =>
    parse(readFileSync(patch, 'utf8')).find((row) => row.id === 'dsh-agent-bridge').config
  const before = settings()
  const editor = page.getByRole('form', { name: '自定义 ACP 配置' })
  await button('编辑 Lab one').click()
  assert(!((await editor.textContent()) ?? '').includes(marker))
  await editor.getByLabel('显示名称').fill('Lab edited')
  const save = async () => {
    await editor.getByRole('button', { name: '保存配置' }).click()
    await editor.waitFor({ state: 'hidden' })
  }
  await save()
  before.agents.one.name = 'Lab edited'
  assert.deepEqual(settings(), before)
  await closeSettings()
  await openKernels()
  await button('编辑 Lab edited').waitFor()
  await button('添加自定义 ACP').click()
  await editor.getByLabel('显示名称').fill('Lab staging')
  await editor.getByLabel('启动命令').fill('codex-acp')
  await editor.getByText(/内置适配器.*Codex/).waitFor()
  await editor.getByLabel('启动命令').fill(process.execPath)
  await editor.getByText('启动目标 · ' + process.execPath, { exact: true }).waitFor()
  await editor.getByLabel('启动参数').fill(fixture + '\n--smoke-staging')
  await save()
  await button('禁用 Lab staging').click()
  await button('启用 Lab staging').click()
  await button('检查 Lab staging').click()
  await button('编辑 Lab staging').click()
  await editor.getByLabel('显示名称').fill('Lab three')
  await editor.getByLabel('启动参数').fill(fixture + '\n--smoke-three')
  await button('确认更换程序').click()
  await editor.waitFor({ state: 'hidden' })
  await button('编辑 Lab three').waitFor()
  await button('启用 Lab staging').waitFor()
  const launches = Object.entries(settings().agents)
  const priorLaunch = launches.find(([, agent]) => agent.name === 'Lab staging')
  const nextLaunch = launches.find(([, agent]) => agent.name === 'Lab three')
  assert(priorLaunch && nextLaunch && priorLaunch[1].disabled && !nextLaunch[1].disabled)
  assert.notEqual(priorLaunch[0], nextLaunch[0])
  await button('移除 Lab staging').click()
  await button('确认移除').click()
  await button('确认移除').waitFor({ state: 'hidden' })
  await button('编辑 Lab staging').waitFor({ state: 'hidden' })
  assert(!settings().agents[priorLaunch[0]])
  assert.ok(
    Object.values(settings().agents).some(
      (a) =>
        a.name === 'Lab three' &&
        a.command === process.execPath &&
        a.args[0] === fixture &&
        a.args[1] === '--smoke-three',
    ),
  )
  if (process.platform !== 'win32') {
    const product = manager.getByRole('button', { name: 'OpenCode', exact: true })
    await product.click()
    await button('禁用内核').click()
    await manager.getByText('已禁用', { exact: true }).waitFor()
    assert.equal(settings().agents[managedId].disabled, true)
    await product.locator('..').getByRole('button', { name: '启用', exact: true }).click()
    await button('禁用内核').waitFor()
    assert.equal(settings().agents[managedId].disabled, false)
    await button('移除配置').click()
    await button('确认移除配置').click()
    await button('确认移除配置').waitFor({ state: 'hidden' })
    assert(!settings().agents[managedId])
  }
  await closeSettings()
  const name = 'dsh-agent-bridge'
  const toggle = (checked) => page.getByRole('switch', { name: '启用 ' + name, exact: true, checked })
  await toggle(true).click()
  await toggle(false).waitFor()
  await button('打开 Agent 内核').waitFor({ state: 'hidden' })
  await openSettings()
  assert.equal(await button('Agent 内核').count(), 0)
  await closeSettings()
  await toggle(false).click()
  await toggle(true).waitFor()
  await button('打开 Agent 内核').waitFor()
  await openKernels()
  assert.equal(await page.getByRole('button', { name: 'Agent 内核', exact: true }).count(), 1)
  await closeSettings()
  await button('新建会话').click()
  await sessionReady()
  const lab = await selectGroup(await openModels(), 'Lab three')
  await selectedProvider(lab)
  for (const [action, outcome] of [
    ['拒绝', '未执行'],
    ['允许一次', '已允许一次'],
  ]) {
    await input.click()
    await page.keyboard.insertText('BRIDGE_PERMISSION')
    await page.keyboard.press('Enter')
    await button(action).click()
    await page.getByText(outcome, { exact: true }).last().waitFor()
    await button('停止生成').waitFor({ state: 'hidden' })
  }
  await page
    .getByText(/已完成，用时/)
    .first()
    .click()
  await page.getByText('本地审批测试', { exact: true }).first().click()
  await button('在轨迹中查看本次调用').click()
  await page.getByText('第 1 轮 · 消息', { exact: true }).waitFor()
  const approvals = page.locator('tr[data-kind=tool]')
  await approvals.nth(1).waitFor()
  for (const [index, approval] of ['拒绝一次', '允许一次'].entries()) {
    const row = approvals.nth(index)
    if (index) await row.click()
    await page.getByText('第 ' + (index + 1) + ' 轮 · 消息', { exact: true }).waitFor()
    assert.match(await row.innerText(), new RegExp('DSH 审批.*' + approval + '.*等待审批 [0-9]+ ms'))
  }
  await page.getByText('对话', { exact: true }).first().click()
  await button('引用会话与查看时间线').click()
  await page.getByLabel('搜索可引用的会话').waitFor()
  await button('关闭会话面板').click()
  await delegation(input)
  await stop()

  // dsh plugin forwards to the package manager. Remove and add the very
  // same local archive, keeping the profile's existing settings in place.
  plugin('remove', name)
  await start()
  await button('插件').click()
  await button('添加插件').waitFor()
  assert.equal(await button(name).count(), 0)
  await openSettings()
  assert.equal(await button('Agent 内核').count(), 0)
  await stop()
  install(local)
  await start()
  await sessionReady()
  await button('插件').click()
  await button(name).click()
  await button('打开 Agent 内核').click()
  await button('编辑 Lab edited').waitFor()
  assert.equal(await page.getByRole('region', { name: '内核管理' }).count(), 1)
  assert.equal(await page.getByRole('button', { name: 'Agent 内核', exact: true }).count(), 1)
  console.log('Disabled, re-enabled, uninstalled and reinstalled the local package in the same Web profile.')
  assert.deepEqual(errors, [])
  console.log('Both entry points reached Agent Bridge, preserving hidden configuration through edits.')
} finally {
  await stop()
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
