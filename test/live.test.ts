import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, symlink } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { boundNativeIds, LiveMailbox } from '../src/host/live.ts'
import type { LiveAdapter, LivePeer, LiveResult } from '../src/host/live-adapter.ts'
import { liveResponse } from '../src/shared/live.ts'

function fixture(t: TestContext) {
  const ctl = new AbortController()
  t.after(() => ctl.abort())
  const peer: LivePeer = {
    id: randomUUID(),
    cwd: '/private/work/foo',
    instance: randomUUID(),
    name: 'worker',
    status: 'idle',
  }
  const another = { ...peer, id: randomUUID(), instance: randomUUID(), cwd: '/other/bar' }
  const blocked = new Set<string>()
  const sessions = new Set(['a', 'b'])
  const done = Promise.withResolvers<LiveResult>()
  const sent: { id: string; text: string; signal: AbortSignal }[] = []
  let peers = [another, peer]
  const a: LiveAdapter = {
    engine: 'codex',
    async discover() {
      return peers
    },
    async send(p, text, signal, progress) {
      sent.push({ id: p.id, text, signal })
      progress('queued')
      return done.promise
    },
  }
  const mailbox = new LiveMailbox(
    [a],
    (sid) => (sessions.has(sid) ? { cwd: peer.cwd } : undefined),
    async () => blocked,
    ctl.signal,
  )
  async function run(input: object) {
    return liveResponse.parse(await mailbox.run({ sid: 'a', ...input }))
  }
  async function find(query = '') {
    const result = await run({ action: 'find', query })
    assert.equal(result.kind, 'choices')
    return result.rows
  }
  async function send(pin: string, text = 'hi', sid = 'a') {
    return run({ action: 'send', pin, text, sid })
  }
  async function read(sid = 'a') {
    const result = await run({ action: 'read', sid })
    assert.equal(result.kind, 'deliveries')
    return result.rows
  }
  return {
    peer,
    another,
    ctl,
    blocked,
    sessions,
    done,
    sent,
    find,
    send,
    read,
    run,
    replace: (list: LivePeer[]) => {
      peers = list
    },
  }
}
test('local picker ranks current workspace, excludes bindings and withholds full path, UUID and endpoint', async (t) => {
  const f = fixture(t)
  const list = await f.find()
  assert.deepEqual(
    list.map((x) => x.folder),
    ['foo', 'bar'],
  )
  assert.equal((await f.find('CODEX ' + f.peer.id.slice(-8))).length, 1)
  for (const hidden of [f.peer.id, f.peer.cwd, f.peer.instance])
    assert(!JSON.stringify(list).includes(hidden))
  f.blocked.add(f.peer.id)
  assert.equal((await f.find()).length, 1)
  assert.equal((await f.send(list[0]!.pin)).kind, 'error')
  assert.equal(f.sent.length, 0)
})
test('live chip is scoped to one composer and process, cannot be replaced by path, ID or pasted name', async (t) => {
  const f = fixture(t)
  const pin = (await f.find())[0]!.pin
  assert.equal((await f.send(pin, 'hi', 'b')).kind, 'error')
  assert.equal((await f.send(f.peer.id)).kind, 'error')
  assert.equal((await f.run({ action: 'send', pin, text: 'hi', path: '/tmp/other' })).kind, 'error')
  for (const question of ['   ', 'hi\x00', '[[bridge-delegate:bogus]]', 'dsh-session:x', 'a'.repeat(5001)]) {
    assert.equal((await f.send(pin, question)).kind, 'error')
  }
  f.replace([{ ...f.peer, instance: randomUUID() }])
  assert.equal((await f.send(pin)).kind, 'error')
  assert.equal(f.sent.length, 0)
})
test('disappeared target, duplicate native ID or archived source never dispatch', async (t) => {
  for (const failure of ['gone', 'duplicate', 'archived']) {
    const f = fixture(t)
    const pin = (await f.find())[0]!.pin
    if (failure === 'gone') f.replace([])
    if (failure === 'duplicate') f.replace([f.peer, { ...f.peer, instance: 'other' }])
    if (failure === 'archived') f.sessions.clear()
    assert.equal((await f.send(pin)).kind, 'error')
    assert.equal(f.sent.length, 0)
  }
})
test('concurrent send, timeout, replay and dismissal never send twice or mix up the recipient', async (t) => {
  const f = fixture(t)
  const pin = (await f.find())[0]!.pin
  const a = f.send(pin),
    b = f.send(pin)
  assert.equal((await b).kind, 'error')
  assert.equal((await a).kind, 'deliveries')
  assert.equal((await f.read())[0]?.phase, 'queued')
  assert.deepEqual(await f.read('b'), [])
  await f.run({ action: 'dismiss', pin })
  assert.equal((await f.read()).length, 1)
  assert.equal((await f.send((await f.find())[0]!.pin)).kind, 'error')
  f.done.reject(Error('private address'))
  await tick()
  const result = (await f.read())[0]!
  assert.equal(result.phase, 'unknown')
  assert(!result.text.includes('private'))
  assert.equal((await f.send(pin)).kind, 'deliveries')
  assert.equal((await f.send(pin, 'different')).kind, 'error')
  await f.run({ action: 'dismiss', pin, sid: 'b' })
  assert.equal((await f.read()).length, 1)
  await f.run({ action: 'dismiss', pin })
  assert.deepEqual(await f.read(), [])
  assert.equal((await f.send(pin)).kind, 'error')
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0]!.id, f.peer.id)
})
test('a real reply is bounded and plain text, shutdown aborts other listeners', async (t) => {
  const f = fixture(t)
  const rows = await f.find()
  await f.send(rows[0]!.pin)
  f.done.resolve({ phase: 'reply', text: '<tool>raw</tool>' + 'n'.repeat(20000) })
  await tick()
  const result = (await f.read())[0]!
  assert.equal(result.phase, 'reply')
  assert.match(result.text, /^<tool>raw/)
  assert(result.text.length < 16100)
  const g = fixture(t)
  await g.send((await g.find())[0]!.pin)
  g.ctl.abort()
  assert(g.sent[0]!.signal.aborted)
  assert.equal((await g.run({ action: 'read' })).kind, 'error')
})
test('native exclusion uses only ACP IDs from the existing sidecar and refuses symlinks', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'bridge-live-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  assert.equal((await boundNativeIds(dir)).size, 0)
  const name = join(dir, 'sidecar.sqlite')
  const db = new DatabaseSync(name)
  db.exec("CREATE TABLE bindings(acp_session_id TEXT); INSERT INTO bindings VALUES ('test')")
  db.close()
  assert.deepEqual([...(await boundNativeIds(dir))], ['test'])
  if (process.platform === 'win32') return
  await rm(name)
  await symlink('missing', name)
  await assert.rejects(boundNativeIds(dir))
})

test('engine shortcuts filter by the runtime even if another session title contains the same text', async (t) => {
  const ctl = new AbortController()
  t.after(() => ctl.abort())
  const adapters: LiveAdapter[] = (['codex', 'claude'] as const).map((engine) => ({
    engine,
    async discover() {
      return [
        {
          id: randomUUID(),
          instance: randomUUID(),
          cwd: '/work',
          name: 'review codex and cc',
          status: 'idle',
        },
      ]
    },
    async send() {
      throw Error('discovery must not send')
    },
  }))
  const box = new LiveMailbox(
    adapters,
    () => ({ cwd: '/work' }),
    async () => new Set(),
    ctl.signal,
  )
  for (const query of ['cc', 'CC', 'ClaudeCode', 'codex']) {
    const actual = await box.run({ action: 'find', sid: 'current', query })
    assert.equal(actual.kind, 'choices')
    assert.deepEqual(
      actual.rows.map((r) => r.engine),
      [query === 'codex' ? 'codex' : 'claude'],
    )
  }
})

test('重启后可核对外部投递，未决结果标记未知，正文与目标名称不落盘且不重发', async (t) => {
  const store = new Map<string, unknown>()
  const ctl = new AbortController()
  t.after(() => ctl.abort())
  const peer: LivePeer = {
    id: randomUUID(),
    cwd: '/outside/project',
    instance: randomUUID(),
    name: 'private title',
    status: 'idle',
  }
  let sent = 0
  const adapter: LiveAdapter = {
    engine: 'claude',
    discover: async () => [peer],
    async send(_, _text, signal, progress) {
      sent++
      progress('queued')
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Error('offline'))))
    },
  }
  const open = () =>
    new LiveMailbox(
      [adapter],
      () => ({ cwd: '/source/project' }),
      async () => new Set(),
      ctl.signal,
      {
        get: (id) => store.get(id) as never,
        put: async (id, rows) => {
          store.set(id, structuredClone(rows))
        },
      },
    )
  const box = open()
  const result = await box.run({ action: 'find', sid: 'one', query: '' })
  assert(result.kind === 'choices' && result.rows[0]?.crossProject)
  const req = { action: 'send', sid: 'one', pin: result.rows[0].pin, text: 'private body' }
  await box.run(req)
  const restart = open()
  const receipts = await restart.run({ action: 'read', sid: 'one' })
  assert(receipts.kind === 'deliveries')
  assert.equal(receipts.rows[0]?.phase, 'unknown')
  assert.equal(receipts.rows[0]?.target.badge, peer.id.slice(-8))
  assert.doesNotMatch(JSON.stringify([...store]), /private|outside/)
  assert.equal((await restart.run(req)).kind, 'error')
  assert.equal(sent, 1)
  await restart.run({ action: 'dismiss', sid: 'one', pin: req.pin })
  assert.deepEqual(await open().run({ action: 'read', sid: 'one' }), { kind: 'deliveries', rows: [] })
})

test('区分无匹配、已绑定和来源不可用，收件人改名后旧选项失效', async (t) => {
  const f = fixture(t)
  const target = (await f.find())[0]!
  f.replace([{ ...f.peer, name: 'changed' }])
  assert.equal((await f.send(target.pin)).kind, 'error')
  assert.equal(f.sent.length, 0)
  f.blocked.add(f.peer.id)
  const linked = await f.run({ action: 'find', query: 'changed' })
  assert(linked.kind === 'choices' && linked.warning?.includes('绑定'))
  const ctl = new AbortController()
  t.after(() => ctl.abort())
  const unavailable = new LiveMailbox(
    [
      {
        engine: 'codex',
        discover: async () => {
          throw Error('hidden')
        },
        send: async () => {
          throw Error()
        },
      },
    ],
    () => ({}),
    async () => new Set(),
    ctl.signal,
  )
  const response = await unavailable.run({ action: 'find', sid: 's', query: '' })
  assert(response.kind === 'choices' && response.warning?.includes('不可用'))
  assert(!JSON.stringify(response).includes('hidden'))
})
