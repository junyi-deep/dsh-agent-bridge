import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import { realpathSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
const root = process.argv[2]
const load = (name) => import(pathToFileURL(resolve(root, 'lib', name)))
const { ChildSessions, childService } = await load('host/subagent/bridge-children.mjs')
// Use the development host only for peer dependencies that DSH injects at
// runtime. All ACP modules and its SDK below come from the package under test.
const peers = import.meta.url
const adapter = pathToFileURL(realpathSync(resolve(root, 'lib'))).href + '/'
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.startsWith('@deepseek-ai/') && context.parentURL?.startsWith(adapter))
      return next(name, { ...context, parentURL: peers })
    return next(name, context)
  },
})
const { AcpSessionRuntime } = await load('runtime/session/session-runtime.js')
const { ExternalSubagentProjector, publishColdChild } = await load('host/subagent/external-projector.js')
hooks.deregister()
const children = new ChildSessions('dsh', 'claude')
const stdin = new PassThrough(),
  stdout = new PassThrough()
const closed = Promise.withResolvers()
const close = () => {
  stdout.end()
  closed.resolve({ exitCode: 0, signal: null })
}
stdin.on('end', close)
const send = (value) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\n')
const update = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } })
const announce = (owner, sessionId, state, extras = {}) =>
  update(owner, { sessionUpdate: 'subagent_update', sessionId, state, ...extras })
const ask = (id, sessionId) =>
  send({
    id,
    method: 'session/request_permission',
    params: {
      sessionId,
      toolCall: { toolCallId: 'tool' },
      options: [{ optionId: 'no', name: 'Reject', kind: 'reject_once' }],
    },
  })
const reviewed = []
const runtime = new AcpSessionRuntime({
  bridgeChildren: children,
  cwd: process.cwd(),
  subprocess: {
    spawn: () => ({
      stdin,
      stdout,
      stderr: new PassThrough(),
      done: closed.promise,
      terminate: close,
      waitForExit: async () => true,
    }),
  },
  prepareLaunch: () => ({ argv: ['agent'] }),
  onPermissionRequest: async (params) => {
    assert.equal((await service.list('dsh')).find((row) => row.title === 'Claude')?.waitingFor, 'approval')
    reviewed.push([params.sessionId, params.toolCall.title])
    return { outcome: { outcome: 'selected', optionId: 'no' } }
  },
})
const session = {}
const owner = {
  runtimeForSession: () => runtime,
  sessionOf: () => session,
  runtimeOwners: new WeakMap([[runtime, session]]),
}
const service = childService(new Map([['claude', owner]]))
let prompt
const decisions = new Map()
const cancellations = []
const running = { state: 'running' },
  done = { state: 'idle', stopReason: 'end_turn' }
const block = (text) => ({ type: 'text', text })
const lines = createInterface({ input: stdin })
lines.on('line', (line) => {
  const { method, id, params, result } = JSON.parse(line)
  if (method === 'initialize') {
    assert.deepEqual(params.clientCapabilities.subagents, {})
    assert.equal(params.clientCapabilities._meta?.jetbrains, undefined)
    send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  } else if (method === 'session/new') send({ id, result: { sessionId: 'root' } })
  else if (method === 'session/prompt') {
    prompt = id
    announce('root', 'a', running, { title: 'Claude', capabilities: { cancel: {} } })
    announce('a', 'b', running, { title: 'Nested', capabilities: { cancel: {} } })
    for (const sessionId of ['root', 'a', 'b'])
      update(sessionId, {
        sessionUpdate: 'tool_call',
        toolCallId: 'tool',
        title: sessionId,
        status: 'pending',
      })
    ask('denied', 'other')
    ask('permission', 'a')
  } else if (method === 'session/cancel') {
    cancellations.push(params.sessionId)
    announce('a', 'b', { state: 'idle', stopReason: 'cancelled' })
    update('a', { sessionUpdate: 'tool_call_update', toolCallId: 'tool', status: 'completed' })
    const reply = {
      sessionUpdate: 'session_message',
      senderSessionId: 'a',
      recipientSessionId: 'root',
      messageId: 'report',
      content: [block('Done')],
    }
    update('a', { ...reply, recipientMessageId: 'copy' })
    update('root', { ...reply, messageId: 'copy', senderMessageId: 'report' })
    announce('root', 'a', done)
    send({ id: prompt, result: { stopReason: 'end_turn' } })
  } else if (!method) {
    decisions.set(id, result)
    if (decisions.size === 2) {
      const [a, b] = children.list()
      assert.equal(b.parentId, a.id)
      assert(b.canCancel)
      void service.cancel('dsh', b.id)
    }
  }
})
try {
  const timeout = setTimeout(() => {
    throw new Error('No ACP child response')
  }, 6000)
  await runtime.prompt([block('test')], () => {}, AbortSignal.timeout(4000))
  clearTimeout(timeout)
  assert.deepEqual(reviewed, [['a', 'a']])
  assert.equal(decisions.get('denied').outcome.outcome, 'cancelled')
  assert.equal(decisions.get('permission').outcome.optionId, 'no')
  assert.deepEqual(cancellations, ['b'])
  const [a, b] = children.list()
  assert.equal(a.state, 'completed')
  assert.equal(b.state, 'cancelled')
  assert.equal(a.messages[0].status, 'completed')
  assert.equal(a.messages[1].text, 'Done')
  assert.equal(a.messages.length, 2)
  assert.equal(children.projections()[0].result.text, 'Done')
} finally {
  await runtime.close()
  lines.close()
}

// Codex streams the child answer, unlike the paired Claude handback above.
// The user-facing transcript survives reconnect. A stale transport never does.
const journal = new Map()
const storage = {
  async upsertActivity(record) {
    journal.set(record.activityId, record)
  },
  async activitySnapshot(sid) {
    return [...journal.values()].filter((record) => record.dshSessionId === sid)
  },
}
const tracker = new ChildSessions('dsh', 'codex', storage)
const connect = () => ({
  isTransportAvailable: true,
  cancel: () => {
    throw Error('Stale cancel')
  },
})
const connection = connect()
tracker.startPrompt(connection, 'root', 1)
const accept = (sessionId, update, replay = false) => tracker.accept({ sessionId, update }, replay)
const patch = (sessionId, extra, replay = false) =>
  accept('root', { sessionUpdate: 'subagent_update', sessionId, ...extra }, replay)
const chunk = (sessionId, text) =>
  accept(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'shared', content: block(text) })
for (const id of ['a', 'b']) {
  patch(id, { title: id })
  patch(id, { state: running })
  patch(id, { capabilities: { cancel: {} } })
}
patch('b', { capabilities: { cancel: null } })
const [first, second] = tracker.list()
assert.equal(first.canCancel, true)
assert.equal(second.canCancel, false)
assert.equal(await tracker.cancel(second.id), false)
accept('b', { sessionUpdate: 'subagent_update', sessionId: 'a', state: done }) // no reparent
assert.equal(tracker.list()[0].state, 'running')
accept('a', { sessionUpdate: 'session_message_chunk', messageId: 'task', content: block('Check') })
accept('a', {
  sessionUpdate: 'session_message',
  messageId: 'task',
  senderSessionId: 'root',
  recipientSessionId: 'a',
})
chunk('a', 'A')
chunk('b', 'sk-' + 'X'.repeat(30))
chunk('a', 'A')
patch('a', { state: done })
accept('root', {
  sessionUpdate: 'session_message',
  messageId: 'final-copy',
  senderSessionId: 'a',
  recipientSessionId: 'root',
  content: [block('AA')],
})
assert.deepEqual(
  tracker.list()[0].messages.map((row) => row.text),
  ['Check', 'AA'],
)
patch('b', { state: { state: 'unknown' } })
const [result] = tracker.projections()
assert.equal(result.task.text, 'Check')
assert.equal(result.result.text, 'AA')
assert.equal(tracker.projections().length, 1)
result.projected('session-dsh-acp-test')
assert.equal(tracker.projections().length, 0)
tracker.endPrompt()
tracker.close(connection)
const recovered = await childService(new Map(), storage).list('dsh')
assert(!JSON.stringify(recovered).includes('X'.repeat(30)))
assert.equal(recovered.find((x) => x.id === first.id).sessionId, 'session-dsh-acp-test')
assert.equal(recovered.find((x) => x.id === second.id).state, 'interrupted')
assert.equal(
  recovered.some((x) => x.canCancel),
  false,
)
assert.deepEqual(await childService(new Map(), storage).list('other'), [])
tracker.begin(connect(), 'root')
patch('a', { state: running, capabilities: { cancel: {} } }, true)
assert.equal(await tracker.cancel(first.id), false)
assert.equal(tracker.list()[0].state, 'interrupted')
const replayRuntime = {
  options: { bridgeChildren: tracker },
  connection: tracker.connection,
  acpSessionId: 'root',
}
const replayService = childService(
  new Map([
    [
      'codex',
      {
        runtimeForSession: () => replayRuntime,
        sessionOf: () => session,
        runtimeOwners: new WeakMap([[replayRuntime, session]]),
      },
    ],
  ]),
  storage,
)
assert.deepEqual(await replayService.list('dsh'), recovered)
chunk('a', 'old')
patch('a', { state: done }, true)
patch('a', { state: done })
assert.deepEqual(tracker.projections(), [])
patch('a', { state: running })
assert.equal(tracker.list()[0].canCancel, false)
patch('a', { state: done }, true)
assert.equal(tracker.list()[0].state, 'running')
chunk('a', 'second')
patch('a', { state: done })
assert.equal(tracker.projections()[0].result.text, 'second')
// Simulate a parent ending before background work. The resulting cold DSH
// one-shot catalog must be readable, never duplicated or rewritten by repair.
{
  const root = 'session-parent'
  const records = new Map(),
    sessions = new Map()
  const deleted = new Set()
  const memory = {
    isSessionDeleted(id) {
      return deleted.has(id)
    },
    async upsertActivity(record) {
      records.set(record.dshSessionId, record)
      return record
    },
    async activitySnapshot(id) {
      return [records.get(id)]
    },
    async listProjectedSubagentActivities() {
      return [...records.values()]
    },
  }
  const persistence = {
    async create(header) {
      assert(!sessions.has(header.id))
      const events = []
      const handle = {
        header,
        async read() {
          return { events }
        },
        async append(next) {
          events.push(...next)
        },
        async flush() {},
        [Symbol.asyncDispose]() {},
      }
      sessions.set(header.id, handle)
      return handle
    },
    async open(id) {
      return sessions.get(id)
    },
    async stat(id) {
      return id === root ? { header: { id, cwd: process.cwd() } } : sessions.get(id)
    },
  }
  const projector = new ExternalSubagentProjector(persistence, memory, async (header, label) => {
    if (header.parentSession !== root) await publishColdChild(memory, persistence, header, label)
  })
  const stream = new ChildSessions(root, 'claude')
  stream.startPrompt({ isTransportAvailable: true }, 'root', 1)
  const frame = (sessionId, update) => stream.accept({ sessionId, update })
  const state = (parent, sessionId, value) =>
    frame(parent, {
      sessionUpdate: 'subagent_update',
      sessionId,
      state: { state: value, ...(value === 'idle' ? { stopReason: 'end_turn' } : {}) },
    })
  const end = (parent, sessionId) => {
    frame(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } })
    state(parent, sessionId, 'idle')
  }
  state('root', 'first', 'running')
  state('first', 'nested', 'running')
  stream.endPrompt()
  let batch
  stream.afterPrompt((rows) => {
    batch = rows
  })
  end('first', 'nested')
  await Promise.resolve()
  assert.equal(batch, undefined)
  end('root', 'first')
  await Promise.resolve()
  assert.equal(batch.length, 2)
  for (const row of batch) {
    const { childSessionId } = await projector.project(row, {
      profileId: 'claude',
      bindingGeneration: 1,
      rootAcpSessionId: 'root',
      parentDshSessionId: row.parentProjection() ?? root,
      parentDelegationDepth: row.depth - 1,
      parentCwd: process.cwd(),
      flushParent: async () => true,
    })
    row.projected(childSessionId)
  }
  const [parent, leaf] = stream.list()
  assert.equal((await sessions.get(parent.sessionId).read()).events[7].data.childId, leaf.sessionId)
  assert.equal(sessions.get(leaf.sessionId).header.parentSession, parent.sessionId)
  assert.deepEqual(await projector.repairInterrupted(), { committed: 2, repaired: 0, conflicted: 0 })
  assert.equal((await sessions.get(parent.sessionId).read()).events.length, 8)
  const probe = { ...sessions.get(leaf.sessionId).header, id: 'session-dsh-acp-' + '0'.repeat(32) }
  const writer = sessions.get(parent.sessionId)
  const read = writer.read.bind(writer)
  writer.read = async () => {
    const snapshot = await read()
    deleted.add(probe.id)
    return snapshot
  }
  await publishColdChild(memory, persistence, probe, 'removed')
  assert(deleted.has(probe.id))
  assert.equal((await read()).events.length, 8)
  await projector.close()
}

// Two runs of a native child can reuse both the tool ID and its name.
const cycles = new ChildSessions('cycles', 'codex', storage)
const childConnection = connect()
cycles.startPrompt(childConnection, 'parent', 1)
const childUpdate = (update) => cycles.accept({ sessionId: 'child', update })
const state = (state) =>
  cycles.accept({
    sessionId: 'parent',
    update: { sessionUpdate: 'subagent_update', sessionId: 'child', state },
  })
for (const outcome of ['rejected', 'cancelled']) {
  state(running)
  childUpdate({ sessionUpdate: 'tool_call', title: 'shell', toolCallId: 'repeat', status: 'in_progress' })
  childUpdate({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'repeat',
    status: 'failed',
    _meta: { 'dsh/outcome': outcome },
  })
  state(done)
}
assert.deepEqual(
  cycles.list().map((row) => [row.cycle, row.messages.map((message) => message.status)]),
  [
    [0, ['rejected']],
    [1, ['cancelled']],
  ],
)
state(running)
childUpdate({ sessionUpdate: 'tool_call', title: 'shell', toolCallId: 'repeat', status: 'in_progress' })
state(done)
assert.equal(cycles.list().at(-1).messages.at(-1).status, 'unknown')
childUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'repeat', status: 'completed' })
assert.equal(cycles.list().at(-1).messages.at(-1).status, 'completed')
for (const text of ['answer 1', 'answer 2']) {
  state(running)
  childUpdate({ sessionUpdate: 'agent_message_chunk', content: block(text) })
  state(done)
  const [observed] = cycles.projections(true)
  assert.equal(observed.result.text, text)
  observed.projected('history-' + text)
}
cycles.close(childConnection)
const reopened = await childService(new Map(), storage).list('cycles')
assert.deepEqual(reopened.flatMap((c) => (c.sessionId ? [c.sessionId] : [])).sort(), [
  'history-answer 1',
  'history-answer 2',
])
assert(!reopened.some((c) => c.canCancel))

// Retain every live control under pressure and flag gaps in stored previews.
const many = new ChildSessions('many', 'codex', storage)
const ctl = connect()
many.startPrompt(ctl, 'root', 1)
for (let i = 0; i < 70; i++)
  many.accept({
    sessionId: 'root',
    update: {
      sessionUpdate: 'subagent_update',
      sessionId: 'worker-' + i,
      state: running,
      capabilities: { cancel: {} },
    },
  })
assert.equal(many.list().filter((row) => row.canCancel).length, 70)
many.accept({
  sessionId: 'worker-69',
  update: { sessionUpdate: 'agent_message_chunk', content: block('A'.repeat(10000)) },
})
many.accept({
  sessionId: 'root',
  update: { sessionUpdate: 'subagent_update', sessionId: 'worker-69', state: done },
})
many.close(ctl)
const persisted = await childService(new Map(), storage).list('many')
assert.equal(persisted.length, 70)
assert.equal(persisted.find((row) => row.state === 'completed').partial, true)
assert(!persisted.some((row) => row.canCancel))
const delayed = new ChildSessions('late', 'codex', storage)
delayed.startPrompt(connect(), 'root', 1)
const announceLate = (state, more = {}) =>
  delayed.accept({
    sessionId: 'root',
    update: { sessionUpdate: 'subagent_update', sessionId: 'worker', state, _meta: { 'dsh/child': more } },
  })
announceLate(running, { model: 'preview' })
delayed.accept({
  sessionId: 'worker',
  update: { sessionUpdate: 'agent_message_chunk', content: block('progress') },
})
announceLate(done)
assert.equal(delayed.projections().length, 0)
assert.equal(delayed.list()[0].body, 'empty')
const late = []
delayed.afterPrompt((rows) => late.push(...rows))
announceLate(done, { result: 'final' })
await Promise.resolve()
announceLate(done, { result: 'final' })
await Promise.resolve()
assert.deepEqual(
  late.map((row) => row.result.text),
  ['final'],
)
assert.deepEqual(
  delayed.list()[0].messages.map((msg) => msg.text),
  ['progress', 'final'],
)
assert.equal(delayed.list()[0].model, 'preview')

// Reopened runtimes may restart their prompt ordinal at the same value.
// A historical cancellation handle must never address a new activation.
const reused = new ChildSessions('cycles', 'codex', storage)
reused.startPrompt(connect(), 'parent', 1)
reused.accept({
  sessionId: 'parent',
  update: {
    sessionUpdate: 'subagent_update',
    sessionId: 'child',
    state: running,
    capabilities: { cancel: {} },
  },
})
assert(!reopened.some((old) => old.id === reused.list()[0].id))

reused.accept({
  sessionId: 'missing-parent',
  update: {
    sessionUpdate: 'subagent_update',
    sessionId: 'stray',
    title: 'Unlinked',
    state: running,
    capabilities: { cancel: {} },
  },
})
const stray = reused.list().find((item) => item.title === 'Unlinked')
assert.equal(stray?.canCancel, false)
assert(stray?.parentId && !reused.list().some((row) => row.id === stray.parentId))
assert.equal(reused.requestRoot('stray'), undefined)

console.log('ACP v1 child sessions, handback, nested cancellation, review isolation and replay checks passed')
