import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createRequire } from 'node:module'
import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { eventObserver } from './fixtures/event-observer.ts'
import { freshSession } from './fixtures/session.ts'
import { Context } from '@deepseek-ai/cordis'
import { SessionId, buildSessionHeader, checkSessionLog } from '@deepseek-ai/dsh-session'
import { Session } from '@deepseek-ai/dsh-session-store'
import { historyRows, pendingHistory, SessionHistory } from '../src/host/history.ts'
import { scanHistory, visibleText } from '../src/host/history-files.ts'
import { historyPage, historyRequest, historyResult, type HistoryRequest } from '../src/shared/history.ts'
import type { NativeHost } from '../src/host/runtime.ts'

async function project(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'bridge-history-')))
  t.after(() => rm(home, { force: true, recursive: true }))
  const cwd = join(home, 'workspace')
  await mkdir(cwd)
  const roots = new Map([[cwd, 'w']])
  const write = async (name: string, ...rows: unknown[]) => {
    const path = join(home, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, rows.map((r) => JSON.stringify(r) + '\n').join(''))
    return path
  }
  const claude = {
    type: 'user',
    cwd,
    sessionId: 'claude-a',
    message: { role: 'user', content: '如何优化？' },
  }
  return { home, cwd, roots, write, claude }
}

test('native history only carries visible user and assistant text; reads four formats and confines paths', async (t) => {
  const { home, cwd, roots, write, claude } = await project(t)
  await write(
    '.claude/projects/work/a.jsonl',
    claude,
    { ...claude, isMeta: true, message: { role: 'user', content: 'private meta' } },
    {
      ...claude,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', text: 'private thought' },
          { type: 'tool_use', text: 'private args' },
          { type: 'text', text: '修复完成' },
        ],
      },
    },
    {
      ...claude,
      message: { role: 'user', content: [{ type: 'tool_result', content: 'private tool result' }] },
    },
  )
  const external = await write('outside.jsonl', { ...claude, sessionId: 'other' })
  await symlink(external, join(home, '.claude/projects/work/link.jsonl'))
  await write('.claude/projects/work/wrong.jsonl', { ...claude, sessionId: 'bad', cwd: join(cwd, '..') })
  await write('.claude/projects/work/child.jsonl', { ...claude, sessionId: 'child', isSidechain: true })
  await write(
    '.pi/agent/sessions/data/x.jsonl',
    { type: 'session', id: 'pi-a', cwd },
    { type: 'message', message: { role: 'system', content: 'private system' } },
    {
      type: 'message',
      message: {
        role: 'user',
        content: [
          { type: 'text', text: '继续 Pi' },
          { type: 'image', text: 'private image' },
        ],
      },
    },
  )
  await write(
    '.codex/sessions/2026/12/01/rollout-x.jsonl',
    { type: 'session_meta', payload: { id: 'codex-a', cwd } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'private duplicate' } },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'user',
        content: [
          { type: 'input_text', text: '# AGENTS.md instructions\nprivate rules' },
          { type: 'input_text', text: '继续 Codex' },
          { type: 'input_image', text: 'private data' },
        ],
      },
    },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'commentary',
        content: [{ type: 'output_text', text: 'private commentary' }],
      },
    },
    {
      type: 'response_item',
      payload: {
        type: 'message',
        role: 'assistant',
        phase: 'final_answer',
        content: [{ type: 'output_text', text: 'OK' }],
      },
    },
  )
  const dbpath = join(home, '.local/share/opencode/opencode.db')
  await mkdir(dirname(dbpath), { recursive: true })
  const db = new DatabaseSync(dbpath)
  db.exec(
    'CREATE TABLE session(id, directory, time_updated,parent_id,time_archived); CREATE TABLE message(id,session_id,time_created,data); CREATE TABLE part(id,message_id,session_id,time_created,data)',
  )
  db.prepare('INSERT INTO session VALUES (?,?,?,null,null)').run('open-a', cwd, Date.now())
  db.prepare('INSERT INTO message VALUES (1,?,1,?)').run('open-a', JSON.stringify({ role: 'user' }))
  for (const [i, part] of [
    { type: 'text', text: '继续 OpenCode' },
    { type: 'tool', text: 'private inputs' },
    { type: 'text', synthetic: true, text: 'private prompt' },
  ].entries()) {
    db.prepare('INSERT INTO part VALUES (?,1,?,1,?)').run(i, 'open-a', JSON.stringify(part))
  }
  db.close()
  const { files, warning } = await scanHistory(home, roots)
  assert.equal(warning, '')
  const results = Object.fromEntries(
    [...files.values()].map((f) => [f.snapshot.agent, f.snapshot.messages.map((m) => m.text)]),
  )
  assert.deepEqual(results, {
    claude: ['如何优化？', '修复完成'],
    pi: ['继续 Pi'],
    codex: ['继续 Codex', 'OK'],
    opencode: ['继续 OpenCode'],
  })
  assert.doesNotMatch(JSON.stringify([...files.values()].map((f) => f.snapshot)), /private/)
  assert.equal((await scanHistory(home, new Map())).files.size, 0)
})

test('credentials and hidden content are removed before preview and indexing', () => {
  const safe = visibleText(
    'test API_KEY: sk-' +
      'x'.repeat(32) +
      '\nPassword: hunter42\nAuthorization: Bearer demoexample123\nhttps://jd:nottell@host/\n<thinking>hidden</thinking>\n-----BEGIN OPENSSH PRIVATE KEY-----\nprivatematerial',
  )
  assert.doesNotMatch(safe, /xxxx|hunter42|demoexample|nottell|hidden|privatematerial/)
  assert.equal(visibleText('<system-reminder>private</system-reminder>'), '')
  assert.equal(visibleText('ordinary response'), 'ordinary response')
  assert.equal(historyRequest.safeParse({ action: 'list', path: '/any' }).success, false)
  assert.equal(
    historyRequest.safeParse({ action: 'preview', workspace: 'w', id: '../../etc/passwd' }).success,
    false,
  )
})

test('sort, paging and filters honor workspace, agent, date and message matches', async (t) => {
  const { home, roots, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  const one = [...(await scanHistory(home, roots)).files.values()][0]!
  const entries = Array.from({ length: historyPage + 2 }, (_, i) => ({
    ...one,
    updated: i,
    snapshot: {
      ...one.snapshot,
      id: String(i),
      messages: [{ role: 'assistant' as const, text: 'Match body' }],
    },
  }))
  const page = (q: Partial<Extract<HistoryRequest, { action: 'list' }>>) =>
    historyRows(entries, { action: 'list', ...q }, new Map([['1', 'known']]), new Set(['known']))
  assert.equal(page({}).rows.length, historyPage)
  assert.equal(page({ agent: 'codex' }).total, 0)
  assert.equal(page({ workspace: 'other' }).total, 0)
  assert.equal(page({ since: 1, before: 5, query: 'mAtCh' }).total, 4)
  const last = page({ offset: historyPage })
  assert.deepEqual(
    last.rows.map((x) => x.updated),
    [1, 0],
  )
  assert.equal(last.rows[0]?.archived, true)
})

function historyProfiles() {
  const ids = new Map([
    ['claude/acp', 'acp-claude'],
    ['claude/native', 'acp-claude-native'],
    ['codex/acp', 'acp-codex'],
  ])
  return {
    ids,
    target({ kernel, route }: { kernel: string; route: string }, account: string) {
      assert.equal(account, 'default')
      const provider = ids.get(kernel + '/' + route)
      return provider && { provider, kernel, route, account, available: true }
    },
    lookup(route: string) {
      const key = [...ids].find(([, provider]) => provider === route)?.[0]
      return key && { kernel: key.split('/')[0], account: 'default', available: true }
    },
    commandScope(id: string) {
      const key = [...ids].find(([, provider]) => provider === 'acp-' + id)?.[0]
      return key && { kernel: key.split('/')[0] }
    },
  }
}

function fakeHost(cwd: string, home: string, bound: boolean | string = false, parked = false) {
  // Use the session-store's own in-memory data implementation, avoiding any
  // writes to the local DSH database or starts of the user's installed CLIs.
  const { ArraySessionData } = createRequire(import.meta.resolve('@deepseek-ai/dsh-session-store'))(
    '@deepseek-ai/dsh-session-data',
  )
  const sessions: Session[] = []
  const selected: unknown[] = []
  const workspace = {
    id: 'w',
    defaultEnvironmentId: 'env',
    title: 'Workspace',
    sessionIds: bound ? ['live'] : ([] as string[]),
  }
  const archived: string[] = []
  type Step = (event: unknown, next: () => Promise<unknown>) => Promise<{ messages: unknown[] }>
  let before!: Step
  let verifier!: Context['agentBridgeHistory']
  const agents = new Map<string, { session: Session }>()
  const profiles = historyProfiles()
  const ctx = {
    agents,
    provide: (_key: string, value: Context['agentBridgeHistory']) => {
      verifier = value
    },
    on: (event: string, listener: Step) => {
      if (event === 'agent/pre-step') before = listener
    },
    get: (key: string) =>
      key === 'bridgeProfiles'
        ? profiles
        : key === 'agentBridgeKernelSwitch' && parked
          ? { active: () => true, parked: () => [{ provider: bound, nativeId: 'claude-a' }] }
          : key === 'dshHomePath'
            ? (subdir: string) => join(home, subdir)
            : key === 'bridgeAcp' && bound
              ? {
                  recoverySnapshot: async () => ({
                    dshSessionId: 'live',
                    acpSessionId: parked ? 'other' : 'claude-a',
                    provider: parked ? 'acp-codex' : bound === true ? 'acp-claude' : bound,
                  }),
                }
              : undefined,
    llm: { resolveCallConfig: async () => {} },
    workspaceRegistry: {
      list: () => [workspace],
      archivedSessionIds: archived,
      environments: {
        mainDirectory: (id: string) => {
          assert.equal(id, 'env')
          return cwd
        },
      },
    },
    sessionController: {
      create: async ({ sessionId: id }: { sessionId: SessionId }) => {
        workspace.sessionIds.push(id)
        const log = checkSessionLog(id, buildSessionHeader(id), [], undefined, 'snapshot')
        sessions.push(
          Session.fromData(new ArraySessionData(log, { getState: () => undefined }), { mode: 'create' }),
        )
        agents.set(id, { session: sessions.at(-1)! })
        return { sessionId: id }
      },
    },
  } as unknown as Context
  const host = {
    models: async () => ['m'],
    agent: async (id: string) => ({
      session: agents.get(id)?.session,
      model: { select: (s: unknown) => selected.push(s) },
    }),
    rename: async () => {},
  } as unknown as NativeHost
  const service = new SessionHistory(ctx, host, home)
  const run = async (q: HistoryRequest) => historyResult.parse(await service.run(q))
  const prepare = async () => {
    const list = await run({ action: 'list' })
    assert(list.kind === 'list')
    const id = list.rows[0]!.id
    const view = await run({ action: 'preview', id, workspace: 'w' })
    assert(view.kind === 'preview')
    return { action: 'import', id, workspace: 'w', revision: view.revision, model: 'm' } as const
  }
  const send = async (text: string, kind = 'owner', rpcId = 'test', provider = 'acp-claude') => {
    const session = sessions[0]!
    const input = { source: { kind: 'user', rpcId, principal: { kind } }, content: [{ type: 'text', text }] }
    const event = {
      agent: { id: session.id, session },
      step: 1,
      modelSelection: { provider },
      signal: new AbortController().signal,
    }
    const decision = await before(event, async () => ({ kind: 'enter', messages: [input] }))
    assert.deepEqual(decision.messages.at(-1), input)
    return decision.messages
  }
  return { ctx, sessions, archived, selected, run, prepare, send, verifier, profiles, host }
}

test('native continuation is idempotent, rechecks the writer and never injects a history excerpt', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  const folder = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  await write('.claude/projects/' + folder + '/' + sessionId + '.jsonl', { ...claude, sessionId })
  const { run, prepare, sessions, archived, send, verifier } = fakeHost(cwd, home)
  const request = { ...(await prepare()), action: 'resume' } as const
  const occupy = () => write('.claude/sessions/' + process.pid + '.json', { sessionId, pid: process.pid })
  const path = await occupy()
  assert.equal((await run(request)).kind, 'error')
  assert.equal(sessions.length, 0)
  await rm(path)
  const [first, ...others] = await Promise.all(Array.from({ length: 8 }, () => run(request)))
  assert(first?.kind === 'opened')
  for (const result of others) assert.deepEqual(first, result)
  assert.deepEqual(await run(request), first)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0]!.snapshotEvents().length, 1)
  assert.equal((await send('next')).length, 1)
  assert.equal(await verifier.verify(first.sid, 'acp-codex', cwd), undefined)
  assert.equal(await verifier.verify(first.sid, 'acp-claude', home), undefined)
  assert.equal(await verifier.verify(first.sid, 'acp-claude', cwd), sessionId)
  await occupy()
  assert.equal(await verifier.verify(first.sid, 'acp-claude', cwd), undefined)
  await rm(path)
  archived.push(first.sid)
  assert.equal(await verifier.verify(first.sid, 'acp-claude', cwd), undefined)
})

test('a DSH listener sees a history import commit without replaying tools or sending responses to the model', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write(
    '.claude/projects/w/a.jsonl',
    claude,
    {
      ...claude,
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'old', name: 'Bash', input: { command: 'private' } }],
      },
    },
    {
      ...claude,
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'old', content: 'private' }] },
    },
  )
  const ctx = new Context()
  const { plugin, events, activity } = eventObserver()
  const listener = ctx.plugin(plugin)
  await listener
  t.after(() => listener.dispose())
  const committed: string[] = []
  ctx.on('session/event', (_, event) => {
    committed.push(event.type)
  })
  const sessionIds: string[] = []
  ctx.provide('bridgeProfiles', historyProfiles() as never)
  ctx.provide('workspaceRegistry', {
    list: () => [{ id: 'w', title: 'test', sessionIds, defaultEnvironmentId: 'env' }],
    environments: { mainDirectory: () => cwd },
    archivedSessionIds: [],
  } as never)
  ctx.provide('llm', { resolveCallConfig: async () => ({}) } as never)
  let session: Session | undefined
  ctx.provide('sessionController', {
    create: async ({ sessionId }: { sessionId: string }) => {
      session = await freshSession(t, ctx, sessionId)
      sessionIds.push(sessionId)
      return { sessionId }
    },
  } as never)
  const service = new SessionHistory(
    ctx,
    {
      models: async () => ['m'],
      agent: async () => ({ session, model: { select() {} } }),
      rename: async () => {},
    } as unknown as NativeHost,
    home,
  )
  const list = await service.run({ action: 'list' })
  assert(list.kind === 'list')
  const id = list.rows[0]!.id
  const view = await service.run({ action: 'preview', id, workspace: 'w' })
  assert(view.kind === 'preview')
  assert.doesNotMatch(JSON.stringify(view), /private/)
  const request = { action: 'import', id, workspace: 'w', revision: view.revision, model: 'm' } as const
  const first = await service.run(request)
  assert.equal(first.kind, 'opened')
  assert.deepEqual(await service.run(request), first)
  assert.equal(committed.length, 1)
  assert.deepEqual(events, [])
  assert.deepEqual(activity, [])
})

test('double import uses one real DSH session record; it is not a fabricated turn and enters context once', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  const { run, prepare, sessions, selected, archived, send } = fakeHost(cwd, home)
  const request = await prepare()
  assert.equal((await run({ ...request, model: 'other' })).kind, 'error')
  assert.equal((await run({ ...request, workspace: 'different' })).kind, 'error')
  const answers = await Promise.all([run(request), run(request)])
  assert.equal(answers[0]?.kind, 'opened')
  assert.deepEqual(answers[0], answers[1])
  assert.deepEqual(await run(request), answers[0])
  assert.equal(sessions.length, 1)
  assert.deepEqual(selected, [{ provider: 'acp-claude', model: 'm' }])
  const session = sessions[0]!
  assert.equal(session.deriveMessages().length, 0)
  assert.equal(pendingHistory(session, 'acp-pi'), undefined)
  assert.equal((await send('/help')).length, 1)
  assert.equal((await send('native command', 'owner', 'bridge-command-1')).length, 1)
  assert.equal((await send('read', 'guest')).length, 1)
  const first = await send('继续')
  assert.equal(first.length, 2)
  assert.match(JSON.stringify(first[0]), /如何优化/)
  const notice = pendingHistory(session, 'acp-claude')
  assert(notice)
  assert.match(JSON.stringify(notice.content), /如何优化/)
  session.append('user/message', notice, { surfaceOp: 'append' })
  assert.equal(pendingHistory(session, 'acp-claude'), undefined)
  assert.equal((await send('继续')).length, 1)
  archived.push(session.id)
  assert.equal((await run(request)).kind, 'error')
})

test('an existing ACP binding wins and a changed external preview never imports silently', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const path = await write('.claude/projects/w/a.jsonl', claude)
  const linked = fakeHost(cwd, home, true)
  assert.deepEqual(await linked.run(await linked.prepare()), { kind: 'opened', sid: 'live' })
  assert.equal(linked.sessions.length, 0)
  const fresh = fakeHost(cwd, home)
  const request = await fresh.prepare()
  await appendFile(
    path,
    JSON.stringify({ ...claude, message: { role: 'user', content: 'new message' } }) + '\n',
  )
  assert.equal((await fresh.run(request)).kind, 'error')
  assert.equal(fresh.sessions.length, 0)
})

test('default direct profiles keep active and parked owners, never adopting a custom account with the same ID', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  for (const parked of [true, false]) {
    const linked = fakeHost(cwd, home, 'acp-claude-native', parked)
    assert.deepEqual(await linked.run(await linked.prepare()), { kind: 'opened', sid: 'live' })
    assert.equal(linked.sessions.length, 0)
    const account = fakeHost(
      cwd,
      home,
      'acp-claude-native-account-00000000-0000-0000-0000-000000000001',
      parked,
    )
    const list = await account.run({ action: 'list' })
    assert(list.kind === 'list')
    assert.equal(list.rows[0]?.sid, undefined)
  }
})

test('history preview and pending excerpt stay with the exact local profile, even after recreation', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  const { profiles, run, prepare, selected, send } = fakeHost(cwd, home)
  const old = 'acp-p-2b363685-16f2-4320-9777-45bb1dad671e'
  const replacement = 'acp-p-634e3d97-5443-4099-b993-c02d506a528f'
  profiles.ids.set('claude/acp', old)
  const stale = await prepare()
  profiles.ids.set('claude/acp', replacement)
  assert.equal((await run(stale)).kind, 'error')
  assert.equal((await run(await prepare())).kind, 'opened')
  assert.deepEqual(selected, [{ provider: replacement, model: 'm' }])
  await assert.rejects(send('next', 'owner', 'test', old))
  assert.equal((await send('next', 'owner', 'test', replacement)).length, 2)
  profiles.commandScope = () => undefined
  await assert.rejects(send('next', 'owner', 'test', replacement))
  profiles.ids.delete('claude/acp')
  await assert.rejects(send('next', 'owner', 'test', replacement))
})

test('preview binds direct default-account choice to a revision and original thread, including excerpt consent', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  const folder = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  await write('.claude/projects/' + folder + '/' + sessionId + '.jsonl', { ...claude, sessionId })
  for (const action of ['resume', 'import'] as const) {
    const { run, prepare, verifier, selected, sessions, send } = fakeHost(cwd, home)
    const base = await prepare()
    const { id, workspace } = base
    const view = await run({ action: 'preview', id, workspace, direct: true })
    assert(view.kind === 'preview' && view.native && view.direct && view.alternate)
    assert.notEqual(view.revision, base.revision)
    assert.equal((await run({ ...base, action, direct: true })).kind, 'error')
    const result = await run({ ...base, action, direct: true, revision: view.revision })
    assert(result.kind === 'opened')
    assert.deepEqual(selected, [{ provider: 'acp-claude-native', model: 'm' }])
    assert.deepEqual(await run(base), result)
    assert.equal(sessions.length, 1)
    if (action === 'resume') {
      assert.equal(await verifier.verify(result.sid, 'acp-claude', cwd), undefined)
      assert.equal(await verifier.verify(result.sid, 'acp-claude-native', cwd), sessionId)
      await assert.rejects(send('next'))
      assert.equal((await send('next', 'owner', 'test', 'acp-claude-native')).length, 1)
    } else {
      assert.equal(pendingHistory(sessions[0]!, 'acp-claude'), undefined)
      assert.equal((await send('next', 'owner', 'test', 'acp-claude-native')).length, 2)
    }
  }
})

test('bounded preview keeps both sides of the latest long exchange without accepting attachments', async (t) => {
  const { home, roots, write, claude } = await project(t)
  await write('.claude/projects/w/long.jsonl', claude, {
    ...claude,
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'x'.repeat(14000) },
        { type: 'tool_use', text: 'hidden' },
      ],
    },
  })
  const { files } = await scanHistory(home, roots)
  const snapshot = [...files.values()][0]!.snapshot
  assert.equal(snapshot.truncated, true)
  assert.deepEqual(
    snapshot.messages.map((m) => m.role),
    ['user', 'assistant'],
  )
  assert.ok(JSON.stringify(snapshot.messages).length < 12000)
  assert.doesNotMatch(JSON.stringify(snapshot.messages), /hidden/)
})

test('Pi history follows the active branch instead of disclosing abandoned siblings', async (t) => {
  const { home, roots, write, cwd } = await project(t)
  await write(
    '.pi/agent/sessions/data/fork.jsonl',
    { type: 'session', id: 'pi-fork', cwd },
    { type: 'message', id: 'q', parentId: null, message: { role: 'user', content: '问题' } },
    { type: 'message', id: 'old', parentId: 'q', message: { role: 'assistant', content: 'private branch' } },
    { type: 'message', id: 'new', parentId: 'q', message: { role: 'assistant', content: '当前回答' } },
  )
  const { files } = await scanHistory(home, roots)
  assert.deepEqual(
    [...files.values()][0]?.snapshot.messages.map((m) => m.text),
    ['问题', '当前回答'],
  )
})

test('history offers every model once and binds a model-specific preview to its real owner', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  await write('.claude/projects/' + cwd.replace(/[^a-zA-Z0-9]/g, '-') + '/' + sessionId + '.jsonl', {
    ...claude,
    sessionId,
  })
  const { host, run, prepare, selected } = fakeHost(cwd, home)
  host.models = async (provider) =>
    provider === 'acp-claude-native' ? ['shared', 'fast'] : ['shared', 'plus']
  const { id, workspace, revision } = await prepare()
  const preview = await run({ action: 'preview', id, workspace, model: 'fast' })
  assert(preview.kind === 'preview')
  assert.equal(preview.defaultRecipient, true)
  assert.deepEqual(preview.models.sort(), ['fast', 'plus', 'shared'])
  assert(preview.direct)
  assert.notEqual(preview.revision, revision)
  const result = await run({
    action: 'import',
    id,
    workspace,
    model: 'fast',
    revision: preview.revision,
    direct: preview.direct,
  })
  assert.equal(result.kind, 'opened')
  assert.deepEqual(selected, [{ provider: 'acp-claude-native', model: 'fast' }])
})

test('独立副本和原生续接分别防重，来源变化不覆盖副本，也不静默续接', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  const path = await write(
    '.claude/projects/' + cwd.replace(/[^a-zA-Z0-9]/g, '-') + '/' + sessionId + '.jsonl',
    { ...claude, sessionId },
  )
  const { run, prepare, sessions, verifier } = fakeHost(cwd, home)
  const request = await prepare()
  const first = await run(request)
  const view = await run({ action: 'preview', id: request.id, workspace: 'w' })
  assert(view.kind === 'preview' && view.native)
  const resume = { ...request, action: 'resume' as const, revision: view.revision }
  const original = await run(resume)
  assert(original.kind === 'opened')
  assert.notDeepEqual(first, original)
  assert.deepEqual(await run(resume), original)
  const copy = { ...request, copy: '00000000-0000-4000-8000-000000000001' }
  const another = await run(copy)
  assert(another.kind === 'opened')
  assert.deepEqual(await run(copy), another)
  assert.equal(sessions.length, 3)
  await appendFile(
    path,
    JSON.stringify({ ...claude, sessionId, message: { role: 'user', content: 'external change' } }) + '\n',
  )
  assert.equal(await verifier.verify(original.sid, 'acp-claude', cwd), undefined)
  assert.doesNotMatch(JSON.stringify(pendingHistory(sessions[0]!, 'acp-claude')), /external change/)
  await run({ action: 'list', refresh: true })
  const updated = await run({ action: 'preview', workspace: 'w', id: request.id })
  assert(updated.kind === 'preview' && updated.renew)
  assert.deepEqual(await run({ ...resume, renew: true, revision: updated.revision }), original)
  assert.equal(await verifier.verify(original.sid, 'acp-claude', cwd), sessionId)
})

test('较早正文检索按账号隔离，重合工作区必须可分别选择，搜索不扩大复制范围', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const messages = Array.from({ length: 45 }, (_, i) => ({
    ...claude,
    message: { role: 'user', content: i === 2 ? 'old needle' : 'question ' + i },
  }))
  await write('.claude/projects/w/a.jsonl', claude)
  await write('accounts/work/projects/w/a.jsonl', ...messages)
  const { run, profiles, ctx } = fakeHost(cwd, home)
  Object.assign(profiles, {
    historySources: () => [
      {
        agent: 'claude',
        account: 'work',
        label: 'Work',
        directory: join(home, 'accounts/work'),
        active: false,
      },
    ],
  })
  const [a] = ctx.workspaceRegistry.list()
  Object.assign(ctx.workspaceRegistry, { list: () => [a, { ...a, id: 'second', title: 'Second' }] })
  const list = await run({
    action: 'list',
    agent: 'claude',
    account: 'work',
    query: 'old needle',
    deep: true,
  })
  assert(list.kind === 'list')
  assert.deepEqual(list.rows.map((r) => r.workspace).sort(), ['second', 'w'])
  assert.match(list.rows[0]!.excerpt, /old needle/)
  const preview = await run({ action: 'preview', id: list.rows[0]!.id, workspace: 'second' })
  assert(preview.kind === 'preview')
  assert.equal(preview.snapshot.workspace, 'second')
  assert.doesNotMatch(JSON.stringify(preview.snapshot.messages), /old needle/)
  assert.equal(preview.native, undefined)
  const local = await run({ action: 'list', agent: 'claude', account: 'default', workspace: 'second' })
  assert(local.kind === 'list')
  assert.notEqual(local.rows[0]!.id, list.rows[0]!.id)
})

test('同名且同路径的工作区须能区分，另一个工作区不能绕过现有原生绑定', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  const { run, ctx } = fakeHost(cwd, home, true)
  const [a] = ctx.workspaceRegistry.list()
  Object.assign(ctx.workspaceRegistry, { list: () => [a, { ...a, id: 'second', sessionIds: [] }] })
  const list = await run({ action: 'list' })
  assert(list.kind === 'list')
  assert.equal(new Set(list.workspaces.map((w) => w.label)).size, 2)
  const preview = await run({ action: 'preview', id: list.rows[0]!.id, workspace: 'second' })
  assert(preview.kind === 'preview')
  assert.equal(preview.row.sid, 'live')
  assert.equal(preview.row.boundWorkspace, 'w')
})

test('独立账号只能按其托管路径原生续接，首发前默认账号变化须重新选择', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  const directory = join(home, 'accounts/work')
  const folder = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  await write('accounts/work/projects/' + folder + '/' + sessionId + '.jsonl', { ...claude, sessionId })
  const { profiles, run, verifier, send } = fakeHost(cwd, home)
  let active = true
  const local = historyProfiles()
  Object.assign(profiles, {
    historySources: () => [{ agent: 'claude', account: 'work', label: 'Work', directory, active }],
    target: (input: { kernel: string; route: string }, account: string) =>
      account === 'work'
        ? { provider: 'acp-work', kernel: 'claude', persistent: true, available: true, account }
        : local.target(input, account),
    lookup: (provider: string) =>
      provider === 'acp-work'
        ? { account: 'work', kernel: 'claude', persistent: true, available: true }
        : local.lookup(provider),
    commandScope: (id: string) =>
      id === 'work' ? { kernel: 'claude', projectOnly: true } : local.commandScope(id),
  })
  const list = await run({ action: 'list', account: 'work' })
  assert(list.kind === 'list')
  const id = list.rows[0]!.id
  const view = await run({ action: 'preview', workspace: 'w', id })
  assert(view.kind === 'preview' && view.native)
  const original = await run({ action: 'resume', workspace: 'w', id, revision: view.revision, model: 'm' })
  assert(original.kind === 'opened')
  assert.equal(await verifier.verify(original.sid, 'acp-work', cwd), sessionId)
  active = false
  assert.equal(await verifier.verify(original.sid, 'acp-work', cwd), undefined)
  await assert.rejects(send('hello', 'owner', '1', 'acp-work'))
})

test('更换首发目标时保留草稿，明确不带摘录后不再附加原账号历史', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  await write('.claude/projects/w/a.jsonl', claude)
  const { prepare, run, send, sessions } = fakeHost(cwd, home)
  const result = await run(await prepare())
  assert(result.kind === 'opened')
  await assert.rejects(send('draft', 'owner', 'q', 'acp-codex'))
  assert.deepEqual(await run({ action: 'skip', sid: result.sid }), result)
  assert.equal((await send('draft', 'owner', 'q', 'acp-codex')).length, 1)
  assert.equal((await send('draft', 'owner', 'q', 'acp-claude')).length, 1)
  assert.equal(sessions.length, 1)
})

test('损坏的本机来源单独提示，原生续接必须复核可见摘录以外的变化', async (t) => {
  const { home, cwd, write, claude } = await project(t)
  const sessionId = '00112233-4455-4677-8899-aabbccddeeff'
  const folder = cwd.replace(/[^a-zA-Z0-9]/g, '-')
  const path = await write('.claude/projects/' + folder + '/' + sessionId + '.jsonl', {
    ...claude,
    sessionId,
  })
  const malformed = await write('.pi/agent/sessions/w/partial.jsonl')
  await appendFile(malformed, '{"type":"session"')
  const { run, prepare, verifier } = fakeHost(cwd, home)
  const result = await run({ action: 'list' })
  assert(result.kind === 'list' && result.total === 1 && result.warning.includes('部分'))
  const clean = await run({ action: 'list', agent: 'claude' })
  assert(clean.kind === 'list' && !clean.warning)
  const request = await prepare()
  const opened = await run({ ...request, action: 'resume' })
  assert(opened.kind === 'opened')
  await appendFile(path, JSON.stringify({ ...claude, sessionId, isMeta: true }) + '\n')
  assert.equal(await verifier.verify(opened.sid, 'acp-claude', cwd), undefined)
})
