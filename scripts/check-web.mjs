// Optional browser test. Run the installed DSH Web entry under a new disposable
// home. Only the two local synthetic ACP peers are configured. No real CLI login.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import {
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
  mkdirSync,
  copyFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'
import { parse, stringify } from 'yaml'
import { setTimeout as wait } from 'node:timers/promises'

const require = createRequire(import.meta.url)
const deps = process.argv[2]
assert(deps, 'Pass an npm prefix with @deepseek-ai/dsh and playwright-core')
const cli = resolve(deps, 'node_modules/@deepseek-ai/dsh/lib/bin.js')
const { chromium } = require(resolve(deps, 'node_modules/playwright-core'))
const version = require('../plugins/agent-bridge/package.json').version
const pkg = resolve('dist/dsh-agent-bridge-' + version + '.tgz')
assert(existsSync(cli) && existsSync(pkg), 'Install Web test dependencies and pack the plugin first.')
const root = mkdtempSync(join(tmpdir(), 'bridge-web-'))
const home = join(root, 'home')
const dsh = join(home, '.dsh')
const env = {
  HOME: home,
  USERPROFILE: home,
  DSH_HOME: dsh,
  DSH_TELEMETRY_DISABLED: '1',
  PATH: process.env.PATH,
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
let web, browser, page
try {
  mkdirSync(home)
  const local = join(root, 'bridge.tgz')
  copyFileSync(pkg, local)
  const fixture = join(root, 'fixture.mjs')
  copyFileSync(resolve('test/fixture.mjs'), fixture)
  execFileSync(process.execPath, [cli, 'plugin', '--profile', 'web', 'add', local, '--save-exact'], {
    cwd: root,
    env,
    stdio: 'ignore',
    timeout: 180000,
  })
  if (process.platform !== 'win32') {
    writeFileSync(join(root, 'opencode'), '#!/bin/sh\nexec "' + process.execPath + '" "' + fixture + '"\n', {
      mode: 0o700,
    })
    env.PATH = root + delimiter + env.PATH
  }
  const patch = join(dsh, 'profiles/web/cordis.patch.yml')
  const rows = existsSync(patch) ? (parse(readFileSync(patch, 'utf8')) ?? []) : []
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
  if (process.platform !== 'win32')
    rows.at(-1).config.agents[managedId] = { name: 'Local OpenCode', command: 'opencode', args: ['acp'] }
  writeFileSync(patch, stringify(rows))
  web = spawn(process.execPath, [cli, 'web', '--no-open', '--host', '127.0.0.1', '--port', '0'], {
    env,
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  for (const stream of [web.stdout, web.stderr])
    stream.on('data', (data) => {
      if (output.length < 64000) output += data
    })
  for (let i = 0; i < 600 && web.exitCode === null && !output.includes('http://127.0.0.1:'); i++)
    await wait(100)
  const url = output.match(/http:\/\/127\.0\.0\.1:\d+\S*/)?.[0]
  assert(url, 'Isolated DSH did not start')
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    env,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
  })
  page = await browser.newPage({ viewport: { width: 1200, height: 816 }, locale: 'zh-CN' })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.name))
  page.setDefaultTimeout(12000)
  await page.goto(url).catch(() => {
    throw Error('Could not open the isolated Web session')
  })
  const button = (name) => page.getByRole('button', { name, exact: true }).first()
  const tip = (label) =>
    page.getByRole('tooltip').filter({ hasText: label }).first().waitFor({ timeout: 2700 })
  await button('继续').click()
  const picker = page.locator('button[aria-label^="选择内核，"]').first()
  if (!(await picker.isVisible())) {
    const add = page.getByRole('button', { name: /^新会话/ }).first()
    await add.or(picker).first().waitFor()
    if (!(await picker.isVisible())) await add.click()
  }
  await picker.waitFor()
  const pick = async (id, confirm) => {
    await picker.click()
    const input = page.locator('[data-search-field] input:visible').last()
    await input.fill('Lab')
    const clear = page.locator('[data-search-field] button:visible').last()
    await clear.hover()
    await tip('清除搜索')
    await input.fill('')
    const group = page
      .locator('button:visible')
      .filter({ hasText: 'Lab ' + id + ' · ACP' })
      .last()
    await group.hover()
    await tip('Lab ' + id)
    await group.click()
    await page.locator('button:visible .sab-model-name').last().click()
    if (confirm) {
      await button(confirm).click()
      await page.getByRole('dialog', { name: '切换内核' }).waitFor({ state: 'hidden', timeout: 3800 })
    }
    console.log('Selected', id)
    await page
      .locator('button[aria-label^="选择内核，"]')
      .filter({ hasText: 'Lab ' + id })
      .waitFor()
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
  await pick('one')
  const one = await send('hello 1', 0)
  assert.match(one, /^Reply-one-/)
  await pick('two', '在此切换')
  const two = await send('hello 2', 1)
  assert.match(two, /^Reply-two-/)
  assert.notEqual(one.slice(10), two.slice(10))
  await pick('one', '返回原线程')
  assert.equal(await send('hello 3', 2), one)
  assert.equal(await page.getByText('Agent 活动暂时不可用。', { exact: false }).count(), 0)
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
  // installed plugin settings, then return from the sidebar.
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
  const advanced = button('高级设置')
  await advanced.focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Shift+Tab')
  await tip('查看连接协议')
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
  await button('插件').click()
  await button('Agent 内核').click()
  await button('编辑 Lab edited').waitFor()
  await button('添加自定义 ACP').click()
  await editor.getByLabel('显示名称').fill('Lab three')
  await editor.getByLabel('启动命令').fill(process.execPath)
  await editor.getByLabel('启动参数').fill(fixture + '\n--smoke-three')
  await save()
  await button('编辑 Lab three').waitFor()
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
    await button('禁用配置').click()
    await manager.getByText('已禁用', { exact: true }).waitFor()
    assert.equal(settings().agents[managedId].disabled, true)
    await product.locator('..').getByRole('button', { name: '启用', exact: true }).click()
    await button('禁用配置').waitFor()
    assert.equal(settings().agents[managedId].disabled, false)
    await button('移除配置').click()
    await button('确认移除配置').click()
    await button('确认移除配置').waitFor({ state: 'hidden' })
    assert(!settings().agents[managedId])
  }
  assert.deepEqual(errors, [])
  console.log('Both entry points reached Agent Bridge, preserving hidden configuration through edits.')
} finally {
  await browser?.close()
  if (web && web.exitCode === null) {
    web.kill()
    for (let i = 0; i < 40 && web.exitCode === null && web.signalCode === null; i++) await wait(100)
    if (web.exitCode === null && web.signalCode === null) web.kill('SIGKILL')
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 4 })
}
