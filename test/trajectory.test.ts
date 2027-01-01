import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type {
  ConversationNodeDefinition,
  ConversationStartMatch,
} from '@deepseek-ai/dsh-client-ui-conversation/client'
import { z } from 'zod'
import { Context } from '@deepseek-ai/cordis'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { freshSession } from './fixtures/session.ts'
import { eventObserver } from './fixtures/event-observer.ts'
import { toolTrace } from '../src/shared/tool-trace.ts'
import { BridgeResources } from '../src/host/bridge-resources.ts'

async function fixture(t: TestContext) {
  const ctx = new Context()
  const session = await freshSession(t, ctx, 'trace')
  const observer = eventObserver()
  const listener = ctx.plugin(observer.plugin)
  await listener
  t.after(() => listener.dispose())
  ctx.provide('agents', { get: () => ({ session }) } as never)
  const resources = new BridgeResources(ctx)
  const runtime = {}
  const prompt = (turn: number) =>
    resources.prompt(
      { sessionId: session.id, provider: 'acp-synthetic', protocol: 'acp', turn },
      runtime,
      () => true,
    )
  const records = async () =>
    (await session.readEvents()).flatMap((event) => {
      const record = pluginRecordOf(event)
      return record?.type === 'plugin:dsh-agent-bridge/tool' ? [toolTrace.parse(record.data)] : []
    })
  return { session, prompt, records, ...observer }
}

test('DSH logs each tool with the observed call identity across turns beyond the live window', async (t) => {
  const { session, prompt, records, activity, events } = await fixture(t)
  for (const turn of [1, 2]) {
    const trace = prompt(turn)
    for (let i = 0; i < 70; i++) {
      const call = {
        sessionUpdate: 'tool_call',
        toolCallId: 'private-id-' + i,
        kind: 'execute',
        name: 'shell',
        rawInput: { command: 'git diff /private/file' },
      }
      trace.observe({ ...call, status: 'in_progress' })
      const result = {
        ...call,
        status: turn === 2 ? 'failed' : 'completed',
        rawOutput: { output: 'private-result' },
      }
      trace.observe(result)
      trace.observe(result)
    }
    trace.settle()
  }
  const rows = await records()
  assert.equal(rows.length, 280)
  assert.equal(new Set(rows.map((row) => row.callId)).size, 140)
  assert.deepEqual(
    rows.map(({ turn, callId, state }) => [turn, callId, state]),
    activity.map((e) => [e.turn, e.callId, e.state]),
  )
  assert.doesNotMatch(JSON.stringify(rows), /private|rawInput|rawOutput/)
  assert.equal(rows.at(-1)?.state, 'failed')
  assert.equal(rows.at(-1)?.name, 'shell')
  assert.deepEqual(events, [])
  assert.equal((await session.readEvents()).length, rows.length)
})

test('a late receipt corrects only the unsettled call in its original prompt, without reviving a settled prompt', async (t) => {
  const { prompt, records, activity } = await fixture(t)
  const previous = prompt(1)
  const call = { sessionUpdate: 'tool_call', toolCallId: 'reused', kind: 'read', status: 'in_progress' }
  previous.observe(call)
  previous.settle()
  const next = prompt(2)
  next.observe(call)
  previous.observe({ ...call, status: 'completed' })
  previous.observe({ ...call, status: 'failed' })
  previous.observe({ ...call, toolCallId: 'unrelated' })
  next.observe({ ...call, status: 'failed' })
  const rows = await records()
  assert.deepEqual(
    rows.map(({ turn, state }) => [turn, state]),
    [
      [1, 'in_progress'],
      [1, 'unknown'],
      [2, 'in_progress'],
      [1, 'completed'],
      [2, 'failed'],
    ],
  )
  assert.equal(rows[0]?.callId, rows[3]?.callId)
  assert.notEqual(rows[0]?.callId, rows[4]?.callId)
  assert.deepEqual(
    rows.map((row) => row.callId),
    activity.map((row) => row.callId),
  )
})

test('approval records are attached to their tool, separate from the executor result and stripped of input', async (t) => {
  const { prompt, records, activity } = await fixture(t)
  const trace = prompt(2)
  const call = {
    sessionUpdate: 'tool_call',
    toolCallId: 'private-run',
    kind: 'execute',
    name: 'shell',
    rawInput: { command: 'private' },
  }
  trace.observe({ ...call, status: 'pending' })
  const finish = trace.approval(call)
  trace.observe({ ...call, status: 'in_progress' })
  finish?.('allow_once', 'native-question')
  trace.observe({ ...call, status: 'failed', rawOutput: { durationMs: 321, exitCode: 1 } })
  trace.settle()
  const rows = await records()
  assert.deepEqual(
    activity.map((e) => e.state),
    ['pending', 'in_progress', 'failed'],
  )
  assert.equal(new Set(rows.map((row) => row.callId)).size, 1)
  assert.equal(rows[1]?.state, 'pending')
  assert.equal(rows[1]?.approval?.decision, 'waiting')
  const last = rows.at(-1)!
  assert.equal(last.state, 'failed')
  assert.equal(last.durationMs, 321)
  assert.equal(last.exit, 1)
  assert.equal(last.approval!.decision, 'allow_once')
  assert.equal(last.approval!.via, 'native-question')
  assert.ok(last.approval!.waitMs! >= 0)
  assert.doesNotMatch(JSON.stringify(rows), /private/)
})

test('a final page alone restores the approved tool under its original turn with localized evidence', async (t) => {
  const { installTrajectory } = await import('../src/client/trajectory.ts')
  const { prompt, session, activity } = await fixture(t)
  const trace = prompt(3)
  const call = { sessionUpdate: 'tool_call', toolCallId: 'private', kind: 'execute', name: 'shell' }
  trace.observe({ ...call, status: 'pending' })
  trace.approval(call)?.('allow_once', 'native-question')
  trace.observe({ ...call, status: 'failed', rawOutput: { durationMs: 10 } })
  const events = await session.readEvents()
  const event = events.at(-1)!
  const views = new Map<string, unknown>()
  const ctx = new Context()
  ctx.provide('locale', { getLocale: () => ({ active: 'en' }) } as never)
  ctx.provide('uiConversation', {
    events: {
      register(definition: ConversationNodeDefinition) {
        const match = definition.match(event)
        assert.equal(match?.role, 'start')
        const start: ConversationStartMatch = { event, location: { kind: 'unresolved' }, role: match.role }
        const context = {
          key: definition.kind,
          id: match.id,
          kind: definition.kind,
          matches: [start],
          start,
          current: new Map(),
          state: undefined,
        }
        const state = definition.start(context, start, { previous: () => undefined })
        const view = definition.buildViewNode?.({ ...context, state })
        assert.equal(view?.target, 'trajectory')
        const { kind } = z.object({ kind: z.string() }).parse(view.data)
        views.set(kind, view.data)
        return () => views.delete(kind)
      },
    },
  } as never)
  installTrajectory(ctx)
  const { node } = z
    .object({ node: z.object({ turn: z.number(), blocks: z.array(z.object({ callId: z.string() })) }) })
    .parse(views.get('node'))
  const { root } = z
    .object({
      root: z.object({
        callId: z.string(),
        isError: z.boolean(),
        content: z.array(z.object({ text: z.string() })),
      }),
    })
    .parse(views.get('tool'))
  assert.equal(node.turn, 3)
  assert.equal(node.blocks.length, 1)
  assert.equal(node.blocks[0]!.callId, root.callId)
  assert.equal(root.isError, true)
  assert.match(root.content[0]!.text, /Human confirmation.*Allow once/)
  assert.match(root.content[0]!.text, /Execution time 10 ms/)
  assert.equal(activity.length, 2)
})

test('an explicit tool survives preview eviction, an unanswered request and untrusted display labels', async (t) => {
  const { prompt, records } = await fixture(t)
  const trace = prompt(1)
  const call = {
    sessionUpdate: 'tool_call',
    kind: 'think',
    toolCallId: 'first',
    title: 'private',
    name: 'sk-secret',
  }
  trace.observe({ ...call, status: 'pending' })
  const lateDecision = trace.approval(call)
  for (let i = 0; i < 65; i++)
    trace.observe({ sessionUpdate: 'tool_call', toolCallId: String(i), status: 'completed', kind: 'read' })
  trace.settle()
  lateDecision?.('allow_once', 'native-question')
  const rows = await records()
  const last = rows.at(-1)!
  assert.equal(last.state, 'unknown')
  assert.equal(last.kind, 'think')
  assert.equal(last.approval?.decision, 'unknown')
  assert.equal(last.callId, rows[0]!.callId)
  assert.equal(last.started, rows[0]!.started)
  assert.doesNotMatch(JSON.stringify(rows), /private|sk-secret/)
})

test('native grant scope and withdrawal remain distinct from one-time selection and user cancellation', async (t) => {
  const { prompt, records } = await fixture(t)
  const trace = prompt(3)
  for (const decision of ['allow_turn', 'allow_session', 'withdrawn', 'expired']) {
    const call = { toolCallId: decision, kind: 'other', name: 'request_permissions' }
    trace.approval(call)?.(decision)
  }
  const actual = (await records()).map((r) => r.approval?.decision).filter((d) => d && d !== 'waiting')
  assert.deepEqual(actual, ['allow_turn', 'allow_session', 'withdrawn', 'expired'])
})
