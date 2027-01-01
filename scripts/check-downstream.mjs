import assert from 'node:assert/strict'
import { existsSync, writeFileSync, readFileSync, mkdirSync, cpSync, symlinkSync, rmSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

// Opt-in DSH Web characterization. Only copy the named package distributions.
// Never load a real DSH profile, its settings, sessions or account environment.
export function installDownstream(root, local, plugin) {
  assert.equal(process.platform, 'darwin')
  const dir = process.argv[process.argv.indexOf('--downstream') + 1]
  assert(dir, 'Pass the installed plugin package directory after --downstream')
  const staging = join(root, 'package')
  const archives = [local]
  const pack = (name) => {
    const file = join(root, name + '.tgz')
    execFileSync('tar', ['-czf', file, 'package'], { cwd: root })
    archives.push(file)
    rmSync(staging, { recursive: true })
  }
  for (const [name, version] of Object.entries({
    'dsh-context': '0.103.0',
    'dsh-rewind-plugin': '0.30.3',
    'dsh-super-agent-team': '0.14.1',
  })) {
    const src = resolve(dir, name)
    const manifest = JSON.parse(readFileSync(join(src, 'package.json')))
    assert.equal(manifest.name, name)
    assert.equal(manifest.version, version)
    mkdirSync(staging)
    for (const entry of ['package.json', 'cordis.patch.yml', 'lib', 'locale', 'icon.svg', 'assets']) {
      if (existsSync(join(src, entry))) cpSync(join(src, entry), join(staging, entry), { recursive: true })
    }
    pack(name)
  }
  const name = 'bridge-downstream-probe'
  mkdirSync(staging)
  writeFileSync(
    join(staging, 'package.json'),
    JSON.stringify({
      name,
      version: '1.0.0',
      type: 'module',
      exports: { '.': './index.mjs', './client': './client.js', './package.json': './package.json' },
      dsh: {
        bundle: { patch: './cordis.patch.yml' },
        client: { platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-api-remotes'] },
      },
    }),
  )
  writeFileSync(join(staging, 'cordis.patch.yml'), JSON.stringify([{ insert: [{ name, id: name }] }]))
  cpSync('test/fixtures/downstream-model.mjs', join(staging, 'index.mjs'))
  writeFileSync(
    join(staging, 'client.js'),
    `window.__ModuleLoader__.load({
      id: '${name}',
      factory() {
        return {
          name: '${name}',
          inject: ['remote'],
          apply(ctx) {
            ctx.inject(['remote.superAgentTeam'], scope => {
              window.teamProbe = scope.remote.superAgentTeam
            })
          }
        }
      }
    })`,
  )
  pack(name)
  plugin('add', ...archives, '--save-exact')
  symlinkSync(process.execPath, join(root, 'node'))
  mkdirSync(join(root, 'node_modules'))
  symlinkSync(resolve('node_modules/@modelcontextprotocol'), join(root, 'node_modules/@modelcontextprotocol'))
  for (const file of ['web-claude.mjs', 'downstream-claude.mjs'])
    cpSync('test/fixtures/' + file, join(root, file))
  writeFileSync(
    join(root, 'claude'),
    '#!/bin/sh\nexec "' +
      process.execPath +
      '" "' +
      join(root, 'web-claude.mjs') +
      '" "$@" --downstream-probe\n',
    { mode: 0o700 },
  )
}

export async function checkDownstream({ root, workspace, page, button, sessionReady, openModels, read }) {
  await button('继续').click()
  await sessionReady()
  assert(existsSync(workspace))
  await page.waitForFunction(() => !!window.teamProbe)
  const rpc = async (action, req = {}) => {
    const r = await page.evaluate(([a, b]) => window.teamProbe[a](b), [action, req])
    assert(r.ok)
    if (action === 'command') assert(r.value.ok, r.value.note)
    return r.value
  }
  const snap = () => rpc('snapshot')
  assert.equal((await snap()).pluginVersion, '0.14.1')
  const post = async (path, body) => {
    const r = await page.evaluate(
      async ([path, body]) =>
        (
          await fetch('./api/' + path, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
          })
        ).json(),
      [path, body],
    )
    assert(r.ok, path)
    return r.value
  }
  async function open(model, text) {
    const menu = await openModels()
    await menu.getByText(model, { exact: true }).click()
    const composer = page.locator('[contenteditable=true]:visible').last()
    await composer.fill(text)
    await composer.press('Enter')
    await page
      .getByText(text === 'start' ? 'PROOF42' : 'Writes complete', { exact: true })
      .first()
      .waitFor()
    await button('停止生成').waitFor({ state: 'hidden' })
    const row = (await snap()).sessions.find((s) =>
      model === 'Fixture model' ? s.provider === 'fixture' : s.provider.startsWith('acp-'),
    )
    assert(row)
    const { id: team } = await rpc('command', {
      action: 'team',
      sid: row.id,
      workspace: row.wid,
      title: model,
    })
    return { team, sid: row.id }
  }
  async function check(target, title, command) {
    const { id } = await rpc('command', {
      action: 'task',
      ...target,
      title,
      review: 'check',
      proof: 'PROOF42',
      flag: true,
    })
    if (command) {
      await button('允许一次').waitFor()
      await page.getByText(command, { exact: true }).first().waitFor()
      await button('允许一次').click()
    }
    for (let i = 0; i < 100; i++) {
      const task = (await snap()).data.teams.find((t) => t.id === target.team).tasks.find((t) => t.id === id)
      if (['done', 'review', 'failed', 'unknown'].includes(task.phase)) {
        console.log(title, task.phase, task.note)
        return task
      }
      await wait(180)
    }
    assert.fail(title + ' did not settle')
  }

  const host = await open('Fixture model', 'start')
  const success = await check(host, 'host-ok', 'printf PROOF42')
  assert.equal(success.phase, 'done')
  assert.equal(success.proof, 'PROOF42')
  const failure = await check(host, 'host-fail', 'printf PROOF42; exit 7')
  const commands = async ({ sid }) => post('dsh-context/commands', { sessionId: sid })
  const direct = await commands(host)
  const events = () => read(join(root, 'home/.dsh/probe.jsonl'))
  const jobs = events().filter((e) => e.type === 'job/settled' && e.sessionId === host.sid)
  assert.equal(jobs.length, 2)
  assert.equal(direct.total, 2)
  assert.deepEqual(
    direct.commands.map(({ tool, cmd, exit, status }) => [tool, cmd, exit, status]),
    [
      ['bash', 'printf PROOF42', 0, 'completed'],
      ['bash', 'printf PROOF42; exit 7', 7, 'failed'],
    ],
  )
  for (const [i, { start, end }] of direct.commands.entries()) {
    assert.equal(start, jobs[i].start)
    assert.equal(end, jobs[i].end)
    assert(end >= start)
    console.log('dsh-context bash', i + 1, end - start, 'ms')
  }
  if (failure.phase === 'done') {
    assert.match(failure.proof, /PROOF42.*\[exit code: 7\]/s)
    assert.equal(
      events().find((e) => e.seq === direct.commands[1].resultSeq && e.sessionId === host.sid).error,
      false,
    )
    console.warn('LIMIT: Super Agent Team accepted stdout despite exit 7 in the DSH-only control.')
  }
  await button('新建会话').click()
  await sessionReady()
  await page.getByText('轨迹', { exact: true }).first().waitFor({ state: 'hidden' })
  const file = (name) => join(workspace, name + '.txt')
  for (const f of ['host', 'kernel']) writeFileSync(file(f), 'before')
  const kernel = await open('Claude test', 'kernel-write')
  const contents = () => ['host', 'kernel'].map((f) => readFileSync(file(f), 'utf8'))
  assert.deepEqual(contents(), ['after', 'after'])
  const sessionId = kernel.sid
  const { candidates } = await post('dsh-rewind/candidates', { sessionId })
  const target = { sessionId, seq: candidates[0].seq }
  const { headSeq, files } = await post('dsh-rewind/v1/preview', target)
  assert.deepEqual(files.changes, [{ path: file('host'), action: 'restore' }])
  const restored = await post('dsh-rewind/v1/commit', { ...target, headSeq, mode: 'files' })
  assert.deepEqual(restored.files.restored, [file('host')])
  assert.deepEqual(contents(), ['before', 'after'])
  console.log('Rewind restored the MCP write only.')
  for (const title of ['kernel-ok', 'kernel-fail', 'no-tool']) {
    const task = await check(kernel, title)
    assert.equal(task.phase, 'review')
    assert.equal(task.result, 'PROOF42')
    assert.equal(task.proof, '')
  }
  const outcomes = () => read(join(root, 'outcomes'))
  assert.deepEqual(outcomes(), [
    { status: 0, stdout: 'PROOF42' },
    { status: 7, stdout: 'PROOF42' },
  ])
  assert.equal((await commands(kernel)).total, 0)
  const before = events()
  assert(!before.some((e) => e.sessionId === kernel.sid && e.type === 'tool/result'))
  await page.reload()
  await sessionReady()
  await page.waitForFunction(() => !!window.teamProbe)
  assert.deepEqual(await commands(host), direct)
  assert.equal((await commands(kernel)).total, 0)
  assert.deepEqual(events(), before)
  assert.equal(outcomes().length, 2)
  console.log('Reopen preserved DSH counts and timings. No kernel commands counted or replayed.')
}
