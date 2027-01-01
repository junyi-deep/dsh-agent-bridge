import { test, after, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { Context } from '@deepseek-ai/cordis'
import { defineTool, ToolsService } from '@deepseek-ai/dsh-tools'
import { ToolStep, NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { AgentModel, modelSelectionProjectionDefinition, type Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { buildForkSeed, SessionSeq, type Session, type SessionEvent } from '@deepseek-ai/dsh-session'
import { toolTrace } from '../src/shared/tool-trace.ts'
import { freshSession } from './fixtures/session.ts'
import { eventObserver } from './fixtures/event-observer.ts'
import { BridgeResources } from '../src/host/bridge-resources.ts'
import { KernelManager } from '../src/host/manager.ts'
import { initialChoice, profileFor } from '../src/host/kernel-config.ts'
import { resolvedProfile } from '../src/host/managed-profiles.ts'
import { SessionHistory } from '../src/host/history.ts'
import { Threads } from '../src/host/threads.ts'
import type { NativeHost } from '../src/host/runtime.ts'
import { boundNativeIds } from '../src/host/live.ts'
import { threadsRequest, threadsResult } from '../src/shared/threads.ts'

const root = await realpath(await mkdtemp(join(tmpdir(), 'bridge-kernel-')))
const mod = (name: string) => import(new URL('../lib/acp/lib/' + name, import.meta.url).href)
after(() => rm(root, { recursive: true, force: true }))

const claude = { provider: 'acp-claude', model: 'sonnet' }
const codex = { provider: 'acp-codex', model: 'gpt' }
const local = { provider: 'deepseek', model: 'chat' }
const second = { provider: 'acp-claude-native-account-00112233-4455-4677-8899-aabbccddeeff', model: 'sonnet' }
type Target = typeof claude
const sid = 'chat-original'
const workspaceId = 'test-workspace'
const signal = new AbortController().signal
async function fixture(t: TestContext, sid = 'chat-original') {
  const dbRoot = await mkdtemp(join(root, 'db-'))
  const { createAcpSidecar } = await mod('persistence/sidecar.js')
  const { createKernelSwitch } = await mod('host/composition/kernel-switch.mjs')
  const { selectSessionModel } = await mod('host/composition/session-model-selection.js')
  const { hasPersistedKernelSelection } = await mod('host/composition/kernel-switch.mjs')
  const { acpLaunchFingerprintsCompatible } = await mod('domain/session/launch-fingerprint.js')
  const { toRecoveryState } = await mod('persistence/binding-records.js')
  const { installAcpBackendGuard } = await mod('host/composition/backend-guard.js')

  let store = createAcpSidecar({ root: dbRoot })
  t.after(() => store.dispose())
  const events: SessionEvent[] = []
  let projection: ReturnType<typeof modelSelectionProjectionDefinition.init> = {
    lastUsed: null,
    pending: null,
  }
  const session = {
    id: sid,
    header: { id: sid, isSeeded: false, cwd: dbRoot },
    snapshotEvents: (from = 0, end = events.length) => events.slice(from, end),
    get seq() {
      return events.length
    },
    requestHeader: () => projection.lastUsed && { config: projection.lastUsed },
    append(type: string, data: unknown) {
      const e = { type, data, seq: events.length, time: 1000 + events.length } as unknown as SessionEvent
      events.push(e)
      if (type === 'request/header' || type === 'model/selection')
        projection = modelSelectionProjectionDefinition.apply(projection, e)
    },
  }
  const model = new AgentModel(() => projection, session as unknown as Session, {} as never)
  const inbox = { nextTurn: [] as unknown[], nextStep: [] as unknown[] }
  const agent = { session, model, id: sid, status: 'idle', inbox } as unknown as Agent
  const ctx = new Context()
  const archivedSessionIds: string[] = []
  const children: { kind: string; activity: string }[] = []
  let persisted = true
  const registry = {
    list: () => [{ id: workspaceId, sessionIds: [sid] }],
    archivedSessionIds,
  }
  const services = {
    agents: { get: () => agent, withInitiator: (_: unknown, fn: () => unknown) => fn() },
    sessions: { get: () => session, flush: async () => persisted },
    sessionPersistence: {
      async open() {
        return {
          header: { ...session.header, delegationDepth: 0 },
          read: async (seq: number) => ({ events: events.slice(seq) }),
          [Symbol.asyncDispose]: async () => {},
        }
      },
    },
    sessionQuery: { readSurface: async () => ({ session: session.header, events }) },
    workspaceRegistry: registry,
    subagents: { listDescendants: async () => children },
    llm: { resolveCallConfig: async () => ({}) },
    sessionProjections: {},
    acpSessionFacts: {
      read: () => ({ soleRequestProvider: '', acpReplaySeen: true, priorSemanticHistory: true }),
    },
  }
  for (const [key, value] of Object.entries(services)) ctx.provide(key as never, value as never)
  const fingerprints = new Map<string, object>()
  const profiles = new Map()
  for (const { provider } of [claude, codex, second]) {
    const id = provider.slice(4)
    fingerprints.set(id, { profileId: id, command: 'bridge', args: [id], envKeys: [] })
    profiles.set(id, {
      ownsActiveDispatch: () => false,
      localSettlementStatus: () => undefined,
      recoveryStateFallback: () => undefined,
      runtimeForSession: () => undefined,
      readConfig: () => ({}),
      matchesExecutionHost: () => true,
      sessionControls: { writes: new Map() },
      launchRestores: new Map(),
      pendingRecoveries: new Set(),
      launchFingerprint: () => fingerprints.get(id),
    })
  }
  const ownsProvider = (provider: string) => profiles.has(provider.slice(4))
  const service = () =>
    createKernelSwitch(ctx, store, profiles, {
      ownsProvider,
      select: selectSessionModel,
      persisted: hasPersistedKernelSelection,
      compatible: acpLaunchFingerprintsCompatible,
      recovery: toRecoveryState,
    })
  let api = service()
  ctx.provide('agentBridgeKernelSwitch', new Proxy(api, { get: (_target, key) => api[key] }))
  installAcpBackendGuard(ctx, { sidecar: store, ownsProvider })
  const host = {
    agent: async () => agent,
    catalog: async () => ({
      sessions: [
        {
          id: sid,
          wid: workspaceId,
          title: 'chat',
          ...claude,
          running: false,
          archived: false,
          pending: 0,
          child: false,
        },
      ],
      workspaces: [],
    }),
    models: async () => ['sonnet', 'gpt', 'chat', 'dsh-acp:current-config'],
    resolveSelection: (_provider: string, models: string[], name?: string) =>
      !name ? models[0] : models.includes(name) ? name : undefined,
  } as unknown as NativeHost
  const threads = new Threads(ctx, host, signal, { get: () => undefined, put: async () => {} })
  function accept(target: Target, body: string) {
    session.append('user/message', { source: { kind: 'user' }, content: [{ type: 'text', text: body }] })
    session.append('request/header', { header: { config: target } })
    session.append('assistant/message', {
      message: {
        content: [
          { type: 'thinking', text: 'private' },
          { type: 'text', text: 'ack ' + body },
        ],
      },
    })
    session.append('turn/end', { reason: { kind: 'completed' } })
  }
  async function bind(target: Target, id: string) {
    const profileId = target.provider.slice(4)
    await store.append(sid, {
      kind: 'binding',
      data: {
        provider: target.provider,
        profileId,
        agentSessionId: id,
        workspaceId,
        executionHost: 'local',
        canonicalCwd: dbRoot,
        launchFingerprint: fingerprints.get(profileId),
        agent: { name: profileId },
        protocolVersion: 1,
        capabilityHash: 'hash',
        configHash: 'config',
        generation: 1,
        bindingEpoch: 1,
        committedPromptOrdinal: 1,
        historyBaseSeq: 0,
        establishedAt: 1000,
        dshCommittedSeq: events.length,
      },
    })
    await store.writeRecoveryState({
      dshSessionId: sid,
      kind: 'healthy',
      provider: target.provider,
      acpSessionId: id,
      updatedAt: 1000,
    })
  }
  function request(to: Target) {
    return { sid, from: model.current()!.provider, ...to }
  }
  async function preview(to: Target) {
    const value = await threads.run(threadsRequest.parse({ action: 'switch-preview', ...request(to) }))
    return threadsResult.parse(value)
  }
  async function change(to: Target, share = false, token?: string) {
    const revision = token ?? (await preview(to)).switch?.revision
    return revision
      ? threads.run(threadsRequest.parse({ action: 'switch', ...request(to), revision, share }))
      : { ok: false, note: 'preview failed' }
  }
  async function guard(target: Target) {
    const payload = { agent, signal, messages: [], turn: 1, step: 1, modelSelection: target } as never
    await ctx.waterfall('agent/pre-step', payload, async () => ({ kind: 'enter', messages: [] }))
    return ctx.waterfall('agent/request', payload, async () => target as never)
  }
  accept(claude, 'original')
  await bind(claude, 'native-claude')
  return {
    ctx,
    host,
    agent,
    accept,
    bind,
    change,
    preview,
    model,
    session,
    events,
    archivedSessionIds,
    children,
    threads,
    inbox,
    dbRoot,
    fingerprints,
    guard,
    profiles,
    get api() {
      return api
    },
    get store() {
      return store
    },
    failFlush: () => {
      persisted = false
    },
    reopen() {
      store.dispose()
      store = createAcpSidecar({ root: dbRoot })
      api = service()
    },
  }
}

test('same DSH id, ACP recovery, dormant IDs and opt-in text across multiple providers and restart', async (t) => {
  const f = await fixture(t)
  const binding = (await f.store.readLatestBinding(sid)).binding
  await f.store.append(sid, {
    kind: 'permission',
    data: {
      phase: 'decided',
      requestId: 'q',
      toolCallId: 't',
      outcome: 'cancelled',
      agentSessionId: 'native-claude',
    },
  })
  await f.store.beginDispatch({
    dshSessionId: sid,
    key: 'a',
    state: 'dispatch-uncertain',
    createdAt: 1,
    ...claude,
  })
  await f.store.settleDispatch(sid, 'a')
  assert.equal(f.threads.allowRoute(f.agent, codex, claude.provider), false)
  await assert.rejects(f.guard(codex))
  const switched = await f.change(codex, true)
  assert.equal(switched.ok, true, switched.note)
  assert.deepEqual(f.model.current(), codex)
  assert.equal(f.threads.allowRoute(f.agent, codex, claude.provider), true)
  await f.guard(codex)
  assert.equal(f.threads.allowRoute(f.agent, claude, claude.provider), false)
  await assert.rejects(f.guard(claude))
  assert.equal(await f.store.readLatestBinding(sid), undefined)
  assert.equal(await f.store.readDispatch(sid, 'a'), undefined)
  await assert.rejects(
    f.store.beginDispatch({
      dshSessionId: sid,
      key: 'stale',
      state: 'dispatch-uncertain',
      createdAt: 2,
      ...claude,
    }),
    /ACP_KERNEL_CHANGED/,
  )
  assert.equal(await f.store.readDispatch(sid, 'stale'), undefined)
  assert.deepEqual(await boundNativeIds(f.dbRoot), new Set(['native-claude']))
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'new' }] })
  const prepared = await f.threads.prepare(f.agent, input, signal, codex)
  assert.equal(prepared.extra.length, 1)
  assert.match(JSON.stringify(prepared.extra), /original/)
  assert.doesNotMatch(JSON.stringify(prepared.extra), /private|cancelled|native-claude/)
  f.session.append('user/message', prepared.extra[0])
  assert.equal((await f.threads.prepare(f.agent, input, signal, codex)).extra.length, 0)
  f.accept(codex, 'codex context')
  await f.bind(codex, 'native-codex')
  assert.equal(f.api.gate(f.agent, codex), 'current')
  assert.equal((await f.change(local)).ok, true)
  await f.guard(local)
  f.accept(local, 'DSH context')
  assert.equal((await f.change(second)).ok, true)
  await f.guard(second)
  assert.equal(await f.store.readLatestBinding(sid), undefined)
  assert.equal((await f.threads.prepare(f.agent, input, signal, second)).extra.length, 0)
  f.accept(second, 'account2')
  await f.bind(second, 'native-second')
  f.reopen()
  const next = await f.preview({ ...claude, model: 'new' })
  assert.equal(next.switch?.resume, true)
  assert.equal(next.switch?.model, claude.model)
  assert.doesNotMatch(JSON.stringify(next), /native-claude|launchFingerprint|payload/)
  assert.equal((await f.change(claude, true)).ok, true)
  assert.deepEqual((await f.store.readLatestBinding(sid)).binding, binding)
  assert.equal((await f.store.readDispatch(sid, 'a')).state, 'settled')
  assert.equal((await f.store.readRecoveryState(sid)).acpSessionId, 'native-claude')
  assert.equal(f.store.ensureDb().prepare("SELECT COUNT(*) n FROM audit WHERE kind='permission'").get().n, 1)
  assert.deepEqual(
    await boundNativeIds(f.dbRoot),
    new Set(['native-claude', 'native-codex', 'native-second']),
  )
  const sync = await f.threads.prepare(f.agent, input, signal, claude)
  assert.match(JSON.stringify(sync.extra), /codex context/)
  assert.doesNotMatch(JSON.stringify(sync.extra), /original|private/)
  assert.equal((await f.change(codex)).ok, true)
  assert.equal((await f.threads.prepare(f.agent, input, signal, codex)).extra.length, 0)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-codex')
  f.store.purgeDeletedSessions([sid])
  assert.equal(f.api.active(sid), undefined)
  assert.deepEqual(f.api.parked(sid), [])
})

test('busy, uncertain, changed and archived sessions retain their original authority', async (t) => {
  const f = await fixture(t)
  const token = (await f.preview(codex)).switch!.revision
  f.accept(claude, 'changed history')
  assert.equal((await f.change(codex, true, token)).ok, false)
  f.inbox.nextStep.push({})
  assert.equal((await f.change(codex)).ok, false)
  f.inbox.nextStep.pop()
  f.children.push({ kind: 'child', activity: 'running' })
  assert.equal((await f.change(codex)).ok, false)
  f.children.pop()
  f.profiles.get('claude').sessionControls.writes.set(sid, {})
  assert.equal((await f.change(codex)).ok, false)
  f.profiles.get('claude').sessionControls.writes.clear()
  f.archivedSessionIds.push(sid)
  assert.equal((await f.change(codex)).ok, false)
  f.archivedSessionIds.pop()
  await f.store.beginDispatch({
    dshSessionId: sid,
    key: 'pending',
    state: 'dispatch-uncertain',
    createdAt: 1,
    ...claude,
  })
  assert.equal((await f.preview(codex)).ok, false)
  await f.store.settleDispatch(sid, 'pending')
  await f.store.writeRecoveryState({ kind: 'reconnect-required', dshSessionId: sid, updatedAt: 2 })
  assert.equal((await f.preview(codex)).ok, false)
  assert.deepEqual(f.model.current(), claude)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
})

test('a failed durable selection rolls back without moving the binding or dispatching', async (t) => {
  const f = await fixture(t)
  f.failFlush()
  assert.equal((await f.change(codex)).ok, false)
  assert.deepEqual(f.model.current(), claude)
  assert.equal(f.api.active(sid), undefined)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
})

test('a failed restore rolls back the whole SQLite swap, preserves both profiles and allows retry', async (t) => {
  const f = await fixture(t)
  f.session.header.isSeeded = true
  assert.equal((await f.change(codex)).ok, true)
  f.accept(codex, 'fork route')
  await f.bind(codex, 'codex-child')
  const db = f.store.ensureDb()
  db.exec(`CREATE TRIGGER simulated_write_failure BEFORE INSERT ON bindings
    WHEN NEW.acp_provider_id='acp-claude' BEGIN SELECT RAISE(ABORT,'simulated failure'); END;`)
  assert.equal((await f.change(claude)).ok, false)
  assert.deepEqual(f.model.current(), codex)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'codex-child')
  assert.equal(f.api.parked(sid)[0].nativeId, 'native-claude')
  db.exec('DROP TRIGGER simulated_write_failure')
  assert.equal((await f.change(claude)).ok, true)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
  assert.equal(f.api.parked(sid)[0].nativeId, 'codex-child')
})

test('a new route parked before the first send can later receive the full opt-in excerpt', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.change(codex)).ok, true)
  assert.equal((await f.change(claude)).ok, true)
  f.accept(claude, 'after parking')
  const plan = (await f.preview(codex)).switch
  assert.equal(plan?.resume, false)
  assert.equal(plan?.messages, 4)
  assert.equal((await f.change(codex, true)).ok, true)
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] })
  const prepared = await f.threads.prepare(f.agent, input, signal, codex)
  assert.match(JSON.stringify(prepared.extra), /original/)
  assert.match(JSON.stringify(prepared.extra), /after parking/)
})

test('the original account cannot be resumed under a modified profile or with a missing native id', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.change(codex)).ok, true)
  const old = f.fingerprints.get('claude')
  f.fingerprints.set('claude', { command: 'different' })
  assert.equal((await f.preview(claude)).ok, false)
  f.fingerprints.set('claude', old!)
  assert.equal((await f.change(claude)).ok, true)
  f.store.ensureDb().prepare('DELETE FROM bindings WHERE dsh_session_id=?').run(sid)
  assert.equal(f.api.gate(f.agent, claude), 'blocked')
  assert.equal((await f.preview(codex)).ok, false)
})

test('a restored direct profile registers an exact ordinary fork without consuming the parent binding', async (t) => {
  const f = await fixture(t)
  const target = { provider: 'acp-codex-native', model: 'gpt' }
  const profileId = 'codex-native'
  f.profiles.set(profileId, {
    ...f.profiles.get('codex'),
    launchFingerprint: () => f.fingerprints.get(profileId),
  })
  f.fingerprints.set(profileId, { profileId, command: 'bridge', args: [profileId], envKeys: [] })
  assert.equal((await f.change(target)).ok, true)
  f.session.append('turn/start', {})
  f.session.append('request/header', { header: { config: target } })
  const response = {
    kind: 'dsh-acp',
    version: 1,
    profileId,
    profileGeneration: 1,
    bindingEpoch: 1,
    ownerDshSessionId: sid,
    agentSessionId: 'thread-native',
    committedPromptOrdinal: 1,
    launchFingerprint: 'hash',
  }
  f.session.append('assistant/message', {
    message: {
      source: { kind: 'model', ...target, replayState: { response } },
      content: [{ type: 'text', text: 'direct reply' }],
    },
  })
  const through = f.events.length
  f.session.append('turn/end', { reason: { kind: 'completed' } })
  await f.bind(target, 'thread-native')
  assert.equal((await f.change(claude)).ok, true)
  f.accept(claude, 'after cut')
  assert.equal((await f.change(target)).ok, true)
  const { registerNativeFork } = await mod('host/composition/native-fork.js')
  const child = 'fork-child'
  const sessionIds = [sid]
  let seed: SessionEvent[] = []
  const registrar = {
    sessions: { get: () => undefined },
    sessionQuery: {
      readSession: async (id: string) =>
        id === sid
          ? { session: f.session.header, events: f.events }
          : { session: { id, isSeeded: true }, events: seed, inheritedEventCount: through + 1 },
    },
  }
  const journal = {
    recoverySnapshot: async () => f.store.readRecoveryState(sid),
    backendOf: async () => ({ state: 'established', provider: target.provider, acpBinding: true }),
    nativeForkScope: () => f.store.initializeNativeForkScope(),
    nativeForkUnsupported: async () => false,
    registerNativeFork: (dshSessionId: string, sourceSessionId: string, atSeq: number) =>
      registerNativeFork(registrar, f.store, { dshSessionId, sourceSessionId, atSeq }),
  }
  const childSession = { preset: 'danger-full-access' }
  const permissions = {
    defaultPreset: 'read-only',
    current: (s: typeof childSession) => s.preset,
    set: (s: typeof childSession, preset: string) => {
      s.preset = preset
    },
  }
  const host = {
    agent: async (id: string) =>
      id === sid ? f.agent : { session: childSession, model: { current: () => target } },
  } as unknown as NativeHost
  const ctx = {
    get: (key: string) =>
      key === 'permissionPresets'
        ? permissions
        : key === 'bridgeAcp'
          ? journal
          : key === 'bridgeProfiles'
            ? {
                commandScope: () => ({ kernel: 'codex' }),
                lookup: () => ({ kernel: 'codex', account: 'default', available: true }),
              }
            : undefined,
    workspaceRegistry: { list: () => [{ id: workspaceId, sessionIds }], archivedSessionIds: [] },
    sessionController: {
      fork: async ({ atSeq }: { atSeq: number }) => {
        seed = buildForkSeed(f.events, SessionSeq(atSeq))
        sessionIds.push(child)
        return { sessionId: child }
      },
    },
    agents: f.ctx.agents,
    subagents: f.ctx.subagents,
  } as unknown as Context
  const links = new Map()
  const threads = new Threads(ctx, host, signal, {
    get: (id) => links.get(id),
    put: async (id, value) => {
      links.set(id, value)
    },
  })
  const snapshot = await threads.run({ action: 'native', sid })
  const cut = snapshot.turns?.find((t) => t.seq === through)
  assert(cut)
  const request = {
    action: 'fork' as const,
    sid,
    through,
    revision: cut.revision,
    operation: '00000000-0000-4000-8000-000000000099',
  }
  assert.equal((await threads.run({ ...request, revision: '0'.repeat(64) })).ok, false)
  const result = await threads.run(request)
  assert.equal((await threads.run(request)).sid, child)
  assert.equal(result.sid, child, result.note)
  assert.equal(childSession.preset, 'read-only')
  assert.doesNotMatch(JSON.stringify(seed), /after cut/)
  assert.equal(links.get(child).provider, target.provider)
  assert.deepEqual(await f.store.readNativeFork(child), {
    dshSessionId: child,
    sourceSessionId: sid,
    atSeq: through,
  })
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'thread-native')
})

function managedLaunch(t: TestContext, home: string, id: string, kernel: 'claude' | 'codex') {
  const env = {
    HOME: home,
    USERPROFILE: home,
    CODEX_PATH: process.execPath,
    CLAUDE_CODE_EXECUTABLE: process.execPath,
  }
  const profile = { ...profileFor(initialChoice(kernel)), env: {}, name: 'Custom label' }
  const settings = { agents: { [id]: profile } }
  const manager = new KernelManager(home, env, {
    read: () => settings,
    async edit() {
      throw Error()
    },
  })
  t.after(() => manager.dispose())
  const launch = resolvedProfile(manager, settings, id, profile)
  assert.ok(launch)
  return launch
}

type McpServer = { name: string; url: string }
async function profileStreams(
  t: TestContext,
  f: Awaited<ReturnType<typeof fixture>>,
  mcp?: {
    open(): Promise<unknown>
    invoke(
      server: McpServer,
      emit: (toolCallId: string, status: string, fields?: object) => void,
    ): Promise<void>
  },
  first?: {
    id: string
    kernel: 'claude' | 'codex'
    custom?: boolean
    outcomes?: boolean
    children?: boolean
    setupError?: string
    promptError?: string
    onPrompt?(): Promise<void>
    reportTurnEnd?: boolean
    resumable?: boolean
  },
) {
  const { plugin, events, activity } = eventObserver()
  const listener = f.ctx.plugin(plugin)
  await listener
  t.after(() => listener.dispose())
  // Use the real DSH log for plugin records. The model fixture above simulates
  // only selection and cannot implement Session's private commit boundary.
  const recorder = new Context()
  const session = await freshSession(t, recorder, sid)
  recorder.provide('agents', { get: () => ({ session }) } as never)
  const activityListener = recorder.plugin(plugin)
  await activityListener
  t.after(() => activityListener.dispose())
  f.ctx.provide('agentBridgeResources', new BridgeResources(recorder))
  const { AcpProfileAdapter } = await mod('host/composition/profile-adapter.js')
  const { AcpSessionRuntime } = await mod('runtime/session/session-runtime.js')
  const { ChildSessions } = await mod('host/subagent/bridge-children.mjs')
  const calls: string[] = []
  const exited = new Set<string>()
  const a = { provider: 'acp-' + (first?.id ?? 'nova'), model: 'dsh-acp:current-config' }
  const b = { provider: 'acp-ember', model: 'dsh-acp:current-config' }
  let proof = { turn: 1, step: 1, startSeq: 0, messageIds: [] as string[] }
  const view = {
    identity: f.session,
    header: f.session.header,
    workingDirectory: f.dbRoot,
    publishPlan() {},
    firstTurnAcpRoute: (route: string) => first?.kernel === 'codex' && route === a.provider,
    get seq() {
      return f.session.seq
    },
    get facts() {
      return {
        openSteps: [proof],
        turnOpen: !first?.reportTurnEnd || f.events.at(-1)?.type !== 'turn/end',
        acpReplaySeen: true,
        soleRequestProvider: '',
      }
    },
  }
  const store = f.store
  for (const { provider } of [a, b]) {
    const id = provider.slice(4)
    const peer = first?.id === id ? first.kernel : undefined
    const config =
      peer && !first?.custom
        ? managedLaunch(t, f.dbRoot, id, peer)
        : { command: 'mock-acp', args: [id], env: {} }
    const seam = {
      localExecution: true,
      spawn: () => {
        const stdin = new PassThrough(),
          stdout = new PassThrough(),
          stderr = new PassThrough()
        const completion = Promise.withResolvers<{ exitCode: number; signal: null }>()
        const close = () => {
          exited.add(id)
          stdout.end()
          completion.resolve({ exitCode: 0, signal: null })
        }
        stdin.once('end', close)
        let server: McpServer
        let permission: ((reply: unknown) => void) | undefined
        createInterface({ input: stdin }).on('line', async (line) => {
          const { method, id: rpc, params, result } = JSON.parse(line)
          if (rpc === 'approval') return permission?.(result)
          const send = (body: object) => stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
          const respond = (result: object) => send({ id: rpc, result })
          const report = (toolCallId: string, status: string, fields?: object) =>
            send({
              method: 'session/update',
              params: {
                sessionId: params.sessionId,
                update: {
                  sessionUpdate: status === 'in_progress' ? 'tool_call' : 'tool_call_update',
                  toolCallId,
                  title: 'Read',
                  kind: 'read',
                  status,
                  rawInput: { path: '/private/secret.txt' },
                  ...fields,
                },
              },
            })
          const models = (currentValue: string) => [
            {
              id: 'model',
              category: 'model',
              name: 'Model',
              type: 'select',
              currentValue,
              options: [
                { name: 'Base', value: 'base' },
                { name: 'Pro', value: 'pro' },
              ],
            },
          ]
          if (method === 'initialize') {
            if (first?.setupError) return send({ id: rpc, error: { code: -32603, message: first.setupError } })
            if (params.clientCapabilities.plan) calls.push('plan:' + id)
            respond({
              protocolVersion: 1,
              agentCapabilities: { loadSession: first?.resumable ?? true, mcpCapabilities: { http: true } },
              agentInfo: { name: peer === 'codex' ? '@agentclientprotocol/codex-acp' : id, version: '1' },
            })
          } else if (method === 'session/new') {
            server = params.mcpServers[0]
            calls.push('new:' + id)
            respond({
              sessionId: 'native-' + id,
              configOptions:
                peer === 'codex'
                  ? models('base')
                  : [{ id: 'ultracode', name: 'Ultracode', type: 'boolean', currentValue: false }],
            })
          } else if (method === 'session/set_config_option') {
            calls.push('config:' + params.configId + ':' + params.value)
            respond({ configOptions: models(params.value) })
          } else if (method === 'session/load') {
            calls.push('load:' + params.sessionId)
            report('private-history', 'in_progress')
            respond({})
          } else if (method === 'session/prompt') {
            assert.doesNotMatch(JSON.stringify(params.prompt), /hidden-prior-message/)
            calls.push('prompt:' + params.sessionId)
            await first?.onPrompt?.()
            if (first?.promptError) return send({ id: rpc, error: { code: -32603, message: first.promptError } })
            if (first?.children) {
              const child = 'private-child'
              const update = (sessionId: string, update: object) =>
                send({ method: 'session/update', params: { sessionId, update } })
              const announce = (state: object) =>
                update(params.sessionId, { sessionUpdate: 'subagent_update', sessionId: child, state })
              const call = { toolCallId: 'same', title: 'Read', kind: 'read' }
              report(call.toolCallId, 'in_progress')
              announce({ state: 'running' })
              update(child, { ...call, sessionUpdate: 'tool_call', status: 'pending' })
              await new Promise((resolve) => {
                permission = resolve
                send({
                  id: 'approval',
                  method: 'session/request_permission',
                  params: {
                    sessionId: child,
                    toolCall: call,
                    options: [{ optionId: 'no', kind: 'reject_once', name: 'Reject' }],
                  },
                })
              })
              update(child, { ...call, sessionUpdate: 'tool_call_update', status: 'failed' })
              announce({ state: 'idle', stopReason: 'end_turn' })
              report(call.toolCallId, 'completed')
            } else if (mcp) await mcp.invoke(server, report)
            else {
              report('private-one', 'in_progress')
              report('private-two', 'in_progress')
              report('private-two', 'completed')
              report('private-two', 'completed')
              report('private-one', 'failed')
              report('private-unsettled', 'in_progress')
              report('private-rejected', 'in_progress')
              const answer = await new Promise((resolve) => {
                permission = resolve
                send({
                  id: 'approval',
                  method: 'session/request_permission',
                  params: {
                    sessionId: params.sessionId,
                    toolCall: { toolCallId: 'private-rejected', title: 'Read', kind: 'read' },
                    options: [{ optionId: 'no', kind: 'reject_once', name: 'Reject' }],
                  },
                })
              })
              assert.deepEqual(answer, { outcome: { outcome: 'selected', optionId: 'no' } })
              report('private-rejected', 'failed')
              if (first?.outcomes) {
                for (const outcome of ['cancelled', 'unknown']) {
                  report(outcome, 'in_progress')
                  report(outcome, 'failed', { _meta: { 'dsh/outcome': outcome } })
                  report(outcome, 'failed')
                }
              }
            }
            send({
              method: 'session/update',
              params: {
                sessionId: params.sessionId,
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'ok' },
                },
              },
            })
            respond({ stopReason: 'end_turn' })
          } else if (rpc !== undefined) send({ id: rpc, error: { code: -32601, message: 'unknown' } })
        })
        return {
          stdin,
          stdout,
          stderr,
          done: completion.promise,
          terminate: close,
          waitForExit: async () => true,
        }
      },
    }
    const profile = new AcpProfileAdapter(
      id,
      () => config,
      { ok: true, seam },
      () => view,
      {
        begin: store.beginDispatch.bind(store),
        settle: store.settleDispatch.bind(store),
        read: store.readDispatch.bind(store),
      },
      undefined,
      (options: object) =>
        new AcpSessionRuntime({
          ...options,
          createMcpLease: mcp?.open,
          ...(first?.children && { bridgeChildren: new ChildSessions(sid, first.kernel, store) }),
          onPermissionRequest: async () => ({ outcome: { outcome: 'selected', optionId: 'no' } }),
          prepareLaunch: () => ({ argv: ['mock-acp'] }),
        }),
      store,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      f.ctx,
    )
    f.profiles.set(id, profile)
    t.after(() => profile.close())
  }
  let turn = 1
  async function send(target: Target) {
    if (f.model.current()?.provider !== target.provider) {
      const switched = await f.change(target)
      assert.equal(switched.ok, true, switched.note)
    }
    await f.guard(target)
    const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'test' }] })
    const prior = createUserMessage({
      source: { kind: 'user' },
      content: [{ type: 'text', text: 'hidden-prior-message' }],
    })
    proof = { turn: turn++, step: 1, startSeq: f.events.length, messageIds: [String(input.id)] }
    f.session.append('user/message', input)
    f.session.append('request/header', { header: { config: target } })
    const instance = f.profiles.get(target.provider.slice(4))
    const chunks = []
    for await (const chunk of instance.stream({
      ...target,
      sessionId: sid,
      messages: [prior, input],
      tools: [],
      signal: AbortSignal.timeout(3500),
    })) {
      chunks.push(chunk)
    }
    const end = chunks.at(-1)
    assert.equal(end.type, 'finish')
    assert.equal(end.reason.kind, 'stop', JSON.stringify(end.reason))
    f.session.append('turn/end', { reason: { kind: 'completed' } })
  }
  return { a, b, send, calls, activity, events, store, session, exited }
}

test(
  'two actual ACP profile streams negotiate independently and load the saved peer before the next user request',
  { timeout: 15000 },
  async (t) => {
    const { a, b, send, calls, activity, events, store } = await profileStreams(t, await fixture(t))
    await send(a)
    await send(b)
    await send(a)
    assert.deepEqual(events, [], 'external activity cannot stand in for DSH execution')
    assert.deepEqual(
      activity.map((x) => x.state),
      Array(3)
        .fill([
          'in_progress',
          'in_progress',
          'completed',
          'failed',
          'in_progress',
          'in_progress',
          'rejected',
          'unknown',
        ])
        .flat(),
    )
    assert.doesNotMatch(JSON.stringify(activity), /private|secret/)
    assert.equal(new Set(activity.map((x) => x.callId)).size, 12)
    for (const [index, target] of [a, b, a].entries()) {
      const items = activity.slice(index * 8, index * 8 + 8)
      for (const event of items) {
        assert.equal(Object.isFrozen(event), true)
        assert.equal(event.sessionId, sid)
        assert.equal(event.provider, target.provider)
        assert.equal(event.turn, index + 1)
        assert.equal(event.origin, 'kernel')
        assert.equal(event.kind, 'read')
        assert.equal(event.protocol, 'acp')
      }
      assert.equal(items[0]!.callId, items[3]!.callId)
      assert.equal(items[1]!.callId, items[2]!.callId)
      assert.equal(items[4]!.callId, items[7]!.callId)
    }
    assert.deepEqual(calls, [
      'new:nova',
      'prompt:native-nova',
      'new:ember',
      'prompt:native-ember',
      'load:native-nova',
      'prompt:native-nova',
    ])
    assert.equal((await store.readLatestBinding(sid)).binding.committedPromptOrdinal, 2)
  },
)

test('durable activity agrees with the observer after reopening rejected, cancelled, and uncertain tool calls', async (t) => {
  const f = await fixture(t)
  const { a, send, activity } = await profileStreams(t, f, undefined, {
    id: 'synthetic',
    kernel: 'claude',
    custom: true,
    outcomes: true,
  })
  await send(a)
  f.reopen()
  const records = await f.store.activityPage(sid, 0)
  const terminal = (status: string) => !['running', 'in_progress'].includes(status)
  const persisted = records
    .filter((r: { kind: string }) => r.kind === 'tool')
    .map((r: { status: string }) => r.status)
    .filter(terminal)
  const observed = activity.map((a) => a.state).filter(terminal)
  assert.deepEqual(observed, ['completed', 'failed', 'rejected', 'cancelled', 'unknown', 'unknown'])
  assert.deepEqual(persisted, observed)
})

test('only a current MCP receipt joins its matching DSH execution, once, even for parallel identical calls', async (t) => {
  const f = await fixture(t)
  const { ctx, agent } = f
  const { createDshToolBridge } = await mod('host/tools/bridge.js')
  ctx.provide('systemPrompt', { tools() {} } as never)
  const service = ctx.plugin(ToolsService)
  await service
  t.after(() => service.dispose())
  ctx.tools.setRoot(new NativeToolRegistry())
  const tool = defineTool({
    name: 'observe_ping',
    description: 'fixed response',
    parameters: {},
    host: 'independent',
    output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
    async execute() {
      return 'private-result'
    },
  })
  ctx.tools.register(tool)
  const step = { toolStep: ToolStep.capture(ctx.tools, agent), isActive: () => true }
  const { a, send, activity, events } = await profileStreams(t, f, {
    open: () =>
      createDshToolBridge(
        ctx,
        sid,
        { mcpCapabilities: { http: true } },
        'claude',
        [{ name: tool.name, description: tool.description, parameters: tool.parameters }],
        () => step,
      ),
    async invoke(server, emit) {
      const client = new Client({ name: 'test-observer', version: '1' })
      await client.connect(new StreamableHTTPClientTransport(new URL(server.url)))
      const name = 'mcp__' + server.name + '__' + tool.name
      for (const id of ['first', 'second', 'copied', 'forged']) emit(id, 'in_progress', { name })
      const call = () => client.callTool({ name: tool.name, arguments: {} })
      const [one, two] = await Promise.all([call(), call()])
      await client.close()
      assert.deepEqual(one.content, [{ type: 'text', text: 'private-result' }])
      emit('second', 'completed', { rawOutput: two })
      emit('first', 'failed', { rawOutput: one })
      emit('copied', 'completed', { rawOutput: one })
      emit('forged', 'completed', { rawOutput: { _meta: { 'dsh/call': 'invented' } } })
    },
  })
  await send(a)
  const hostCalls = events.filter((x) => x.type === 'tools/result').map((x) => x.callId)
  assert.equal(hostCalls.length, 2)
  assert.equal(events.length, 8)
  assert.deepEqual(
    activity.map((x) => x.origin),
    ['mcp', 'mcp', 'mcp', 'mcp', 'dsh', 'dsh', 'mcp', 'mcp'],
  )
  assert.deepEqual(activity.flatMap((x) => x.hostCallId ?? []).sort(), hostCalls.sort())
  assert.equal(activity[0]!.callId, activity[5]!.callId)
  assert.deepEqual(
    activity.filter((e) => e.origin === 'dsh').map((e) => [e.hostResult, e.state]),
    [
      ['completed', 'completed'],
      ['completed', 'failed'],
    ],
  )
  assert.equal(activity[1]!.callId, activity[4]!.callId)
  assert.doesNotMatch(JSON.stringify(activity), /private|invented|dshteam_/)
})

test('selection receipts normalize only absent root depth and still bind exact owner, event and workspace', async () => {
  const { hasPersistedKernelSelection } = await mod('host/composition/kernel-switch.mjs')
  const session = { id: sid, header: { id: sid, cwd: 'workspace' } }
  let header: Record<string, unknown> = { ...session.header, delegationDepth: 0 }
  const selection = { provider: 'acp-one', model: 'test' }
  let data = { ...selection }
  const ctx = {
    get: (key: string) =>
      key === 'sessions'
        ? { get: () => session }
        : {
            open: async () => ({
              header,
              read: async () => ({ events: [{ seq: 3, type: 'model/selection', data }] }),
              [Symbol.asyncDispose]: async () => {},
            }),
          },
  }
  const verify = () => hasPersistedKernelSelection(ctx, { session }, 3, selection)
  assert.equal(await verify(), true)
  for (const patch of [
    { delegationDepth: 1 },
    { cwd: 'other' },
    { origin: 'subagent' },
    { parentSession: 'other' },
    { id: 'missing' },
  ]) {
    header = { ...session.header, ...patch }
    assert.equal(await verify(), false)
  }
  header = session.header
  data = { ...selection, provider: 'acp-two' }
  assert.equal(await verify(), false)
})

function manageAccounts(f: Awaited<ReturnType<typeof fixture>>, defaults = { provider: claude.provider }) {
  const sid = f.agent.id
  const records = new Map(
    [claude, second].map(({ provider }, index) => [
      provider,
      {
        id: provider.slice(4),
        provider,
        kernel: 'claude',
        route: 'native',
        account: index ? 'work' : 'home',
        accountProvider: 'isolated',
        persistent: true,
        available: true,
      },
    ]),
  )
  f.ctx.provide('bridgeProfiles', {
    lookup: (provider: string) => records.get(provider),
    target: (source: { kernel: string; route: string }, account?: string) =>
      [...records.values()].find(
        (r) =>
          r.available &&
          r.kernel === source.kernel &&
          r.route === source.route &&
          (account ? account === r.account : r.provider === defaults.provider),
      ),
  } as never)
  return {
    records,
    select: (target: Target) => {
      defaults.provider = target.provider
    },
    request: async (action: string, data: object = {}) =>
      threadsResult.parse(
        await f.threads.run(
          threadsRequest.parse({
            ...(['grants', 'revoke'].includes(action) ? {} : { sid }),
            action,
            ...(action === 'admit' ? { rpcId: 'prompt' } : {}),
            ...data,
          }),
        ),
      ),
  }
}

test('an unrelated provider with a colliding opaque ID may send, but cannot claim a recorded Bridge session', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const provider = 'acp-p-00112233-4455-4677-8899-aabbccddeeff'
  let owned = false
  f.ctx.provide('agentBridgeReload', { ownsProvider: () => owned } as never)
  const other = { provider, model: 'sonnet' }
  a.records.set(provider, { ...a.records.get(claude.provider)!, provider, id: provider.slice(4) })
  a.select(other)
  f.session.append('model/selection', other)
  assert.equal(f.threads.allowRoute(f.agent, other, undefined, true), true)
  assert.equal((await a.request('admit')).account, undefined)
  assert.ok((await a.request('admit')).ok)
  owned = true
  assert.ok((await a.request('admit')).account)
  owned = false
  assert.equal(f.threads.allowRoute(f.agent, other, undefined, true), false)
  assert.equal((await a.request('admit')).ok, false)
})

test('a session follows the kernel default on its selected protocol across restart', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const other = {
    ...a.records.get(claude.provider)!,
    id: second.provider.slice(4),
    provider: second.provider,
    route: 'acp',
  }
  a.records.set(second.provider, other)
  a.select(second)
  assert.ok((await f.change(second)).ok)
  f.reopen()
  const checked = await a.request('admit')
  assert.equal(checked.ok, true, checked.note)
  assert.equal(checked.account?.target?.provider, second.provider)
  assert.equal(f.threads.allowRoute(f.agent, second, claude.provider, true), true)
  a.records.delete(second.provider)
  a.records.set('acp-recreated', { ...other, id: 'recreated', provider: 'acp-recreated' })
  assert.equal((await a.request('admit')).ok, false)
})

test('only kernel defaults can route a submission and an unavailable default keeps the draft', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  assert.equal(
    threadsRequest.safeParse({ action: 'pin', sid: f.agent.id, provider: claude.provider }).success,
    false,
  )
  f.reopen()
  a.records.get(claude.provider)!.available = false
  const failed = await a.request('admit')
  assert.equal(failed.ok, false)
  assert.match(failed.note!, /默认账号不可用/)
  a.select(second)
  assert.deepEqual(f.model.current(), claude)
  const challenge = await a.request('admit')
  assert.equal(challenge.account?.target?.provider, second.provider)
  assert.equal(challenge.switch?.messages, 2)
  assert.deepEqual(f.model.current(), claude)
  const agreed = await a.request('admit', { revision: challenge.switch!.revision, decision: 'none' })
  assert.equal(agreed.ok, true, agreed.note)
  assert.deepEqual(f.model.current(), second)
  await f.guard(second)
  const msg = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'go' }] })
  assert.deepEqual((await f.threads.prepare(f.agent, msg, signal, second)).extra, [])
})

test('automatic account selection cannot restore a parked model in place of the requested model', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const request = { ...second, model: 'gpt' }
  assert.ok((await f.change(request)).ok)
  f.accept(request, 'different model')
  await f.bind(request, 'native-second')
  assert.equal((await f.preview(claude)).switch?.model, 'sonnet')
  const result = await a.request('admit')
  assert.equal(result.ok, false)
  assert.match(result.note!, /草稿.*改选/)
  assert.deepEqual(f.model.current(), request)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-second')
})

test('a missing explicit model stops admission without changing the selected recipient or binding', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.host.models = async () => ['kimi-k2']
  for (const target of [claude, second]) {
    a.select(target)
    const review = await a.request('admit')
    assert.equal(review.ok, false)
    assert.match(review.note!, /改选/)
    assert.deepEqual(f.model.current(), claude)
    assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
  }
})

test('a removed source cannot block a fresh target, but uncertainty still prevents switching', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  assert.equal((await a.request('admit')).ok, true)
  a.select(second)
  a.records.delete(claude.provider)
  f.profiles.delete('claude')
  await f.store.beginDispatch({
    dshSessionId: sid,
    key: 'lost',
    state: 'dispatch-uncertain',
    createdAt: 1,
    ...claude,
  })
  assert.equal((await a.request('admit')).ok, false)
  await f.store.settleDispatch(sid, 'lost')
  const result = await a.request('admit')
  assert.equal(result.ok, true, result.note)
  const changed = await a.request('admit', { decision: 'none', revision: result.switch!.revision })
  assert.equal(changed.ok, true, changed.note)
  await f.guard(second)
  assert.equal(await f.store.readLatestBinding(sid), undefined)
})

test('a single-use excerpt follows only the admitted submission and expires on mismatch or abandonment', async (t) => {
  for (const reason of ['mismatch', 'abandon', 'success', 'aborted']) {
    const f = await fixture(t)
    const a = manageAccounts(f)
    a.select(second)
    const { revision } = (await a.request('admit')).switch!
    const approved = await a.request('admit', { decision: 'once', revision, rpcId: 'approved' })
    assert.equal(approved.ok, true, approved.note)
    const send = async (rpcId: string, abort = signal) => {
      const message = createUserMessage({
        source: { kind: 'user', rpcId: rpcId as never },
        content: [{ type: 'text', text: 'go' }],
      })
      return (await f.threads.prepare(f.agent, message, abort, second)).extra
    }
    if (reason === 'mismatch') assert.deepEqual(await send('replacement'), [])
    if (reason === 'abandon') {
      assert.ok((await a.request('abandon', { rpcId: 'approved' })).ok)
      const next = await a.request('admit', { rpcId: 'replacement' })
      assert.ok(next.switch?.messages)
      assert.ok(
        (await a.request('admit', { decision: 'none', revision: next.switch.revision, rpcId: 'replacement' }))
          .ok,
      )
      assert.deepEqual(await send('replacement'), [])
    }
    if (reason === 'success') assert.match(JSON.stringify(await send('approved')), /original/)
    if (reason === 'aborted') assert.deepEqual(await send('approved', AbortSignal.abort()), [])
    assert.deepEqual(await send('approved'), [])
  }
})

test('a destination service change before the first prompt invalidates both once and remembered excerpts', async (t) => {
  for (const decision of ['once', 'remember']) {
    const f = await fixture(t)
    const a = manageAccounts(f)
    a.select(second)
    const { revision } = (await a.request('admit')).switch!
    assert.ok((await a.request('admit', { decision, revision })).ok)
    a.records.get(second.provider)!.accountProvider = 'kimi'
    assert.equal(f.threads.allowRoute(f.agent, second, claude.provider, true), false)
    const msg = createUserMessage({
      source: { kind: 'user', rpcId: 'prompt' as never },
      content: [{ type: 'text', text: 'new' }],
    })
    await assert.rejects(f.threads.prepare(f.agent, msg, signal, second), /变化/)
  }
})

test('a remembered re-authorization after abandonment can be revoked before submission', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  a.select(second)
  const { revision } = (await a.request('admit')).switch!
  assert.ok((await a.request('admit', { decision: 'once', revision })).ok)
  assert.ok((await a.request('abandon', { rpcId: 'prompt' })).ok)
  const challenge = await a.request('admit', { rpcId: 'next' })
  assert.ok(
    (await a.request('admit', { rpcId: 'next', decision: 'remember', revision: challenge.switch!.revision }))
      .ok,
  )
  const key = (await a.request('grants')).grants![0]!.key
  await a.request('revoke', { key })
  const msg = createUserMessage({
    source: { kind: 'user', rpcId: 'next' as never },
    content: [{ type: 'text', text: 'new' }],
  })
  assert.deepEqual((await f.threads.prepare(f.agent, msg, signal, second)).extra, [])
})

test('remembered history is directional, limited to new dialogue, revocable, and survives restart', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const msg = createUserMessage({
    source: { kind: 'user', rpcId: 'prompt' as never },
    content: [{ type: 'text', text: 'go' }],
  })
  const send = async (to: Target, body: string, decision?: 'once' | 'none' | 'remember') => {
    a.select(to)
    const result = await a.request('admit')
    assert.equal(result.ok, true, result.note)
    if (decision) {
      assert.ok(result.switch?.messages)
      const accepted = await a.request('admit', { revision: result.switch.revision, decision })
      assert.equal(accepted.ok, true, accepted.note)
    } else assert.equal(result.switch, undefined)
    assert.deepEqual(f.model.current(), to)
    const { extra } = await f.threads.prepare(f.agent, msg, signal, to)
    extra.forEach((m) => f.session.append('user/message', m))
    f.accept(to, body)
    if (!(await f.store.readLatestBinding(sid))) await f.bind(to, 'native-second')
    return JSON.stringify(extra)
  }
  f.accept(claude, 'API_KEY=sk-donotcopy1234567890')
  const first = await send(second, 'from B', 'remember')
  const timeline = await f.threads.run({ action: 'timeline', sid })
  assert.equal(timeline.transfers?.length, 1)
  assert.match(timeline.transfers![0]!.summary, /ddeeff/)
  assert.doesNotMatch(JSON.stringify(timeline.transfers), /original|private|donotcopy/)
  assert.match(first, /original/)
  assert.doesNotMatch(first, /private|donotcopy/)
  f.reopen()
  const back = await send(claude, 'more A', 'once')
  assert.match(back, /from B/)
  assert.doesNotMatch(back, /original/)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
  const auto = await send(second, 'second B')
  assert.match(auto, /more A/)
  assert.doesNotMatch(auto, /original|from B/)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-second')
  const grants = (await a.request('grants')).grants!
  assert.equal(grants.length, 1)
  assert.equal((await a.request('revoke', { key: grants[0]!.key })).ok, true)
  assert.equal(await send(claude, 'last A', 'none'), '[]')
  await send(second, 'last B', 'once')
})

test('the next prompt requires the current destination, active steps keep their provider, stale and mutable grants fail closed', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  assert.equal(f.threads.allowRoute(f.agent, claude, claude.provider, true), true)
  a.select(second)
  assert.equal(f.threads.allowRoute(f.agent, claude, claude.provider, true), false)
  assert.equal(f.threads.allowRoute(f.agent, claude, claude.provider, false), true)
  const consent = (await a.request('admit')).switch!
  a.records.get(second.provider)!.accountProvider = 'kimi'
  assert.equal((await a.request('admit', { decision: 'once', revision: consent.revision })).ok, false)
  const next = (await a.request('admit')).switch!
  a.records.get(second.provider)!.persistent = false
  assert.equal((await a.request('admit', { decision: 'remember', revision: next.revision })).ok, false)
  a.select(claude)
  assert.equal((await a.request('admit', { decision: 'once', revision: next.revision })).ok, false)
  assert.deepEqual(f.model.current(), claude)
})

test('one default change leaves 100 histories and their native threads untouched until each next send', async (t) => {
  const defaults = { provider: claude.provider }
  const chats = []
  for (let i = 0; i < 100; i++) {
    const f = await fixture(t, 'chat-' + i)
    const a = manageAccounts(f, defaults)
    assert.equal((await a.request('admit')).ok, true)
    chats.push({ f, a, seq: f.events.length })
  }
  defaults.provider = second.provider
  for (const { f, a, seq } of chats) {
    assert.equal(f.events.length, seq)
    assert.deepEqual(f.model.current(), claude)
    assert.equal((await f.store.readLatestBinding(f.agent.id)).binding.agentSessionId, 'native-claude')
    const next = await a.request('admit')
    assert.equal(next.account?.target?.provider, second.provider)
    assert.equal(next.switch?.messages, 2)
    const sent = await a.request('admit', { decision: 'none', revision: next.switch!.revision })
    assert.equal(sent.ok, true, sent.note)
    assert.deepEqual(f.model.current(), second)
    assert.equal(f.events.length, seq + 1)
    assert.equal(f.events.at(-1)?.type, 'model/selection')
    assert.equal(await f.store.readLatestBinding(f.agent.id), undefined)
    await f.guard(second)
  }
})

test('confirmed session loss permits an independent thread, absent confirmation never permits replay', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const original = await a.request('admit')
  assert.equal(original.ok, true)
  a.select(second)
  const state = {
    dshSessionId: sid,
    provider: claude.provider,
    acpSessionId: 'native-claude',
    updatedAt: 1100,
  }
  await f.store.writeRecoveryState({ ...state, kind: 'reconnect-required', cause: 'load-failed' })
  assert.equal((await a.request('admit')).ok, false)
  await f.store.writeRecoveryState({ ...state, kind: 'session-lost', cause: 'id-not-found', updatedAt: 1200 })
  const challenge = await a.request('admit')
  assert.equal(challenge.ok, true, challenge.note)
  assert.equal(
    (await a.request('admit', { decision: 'none', revision: challenge.switch!.revision })).ok,
    true,
  )
  f.accept(second, 'next')
  await f.bind(second, 'native-second')
  a.select(claude)
  const back = await a.request('admit')
  assert.equal(back.switch?.resume, false)
  assert.equal((await a.request('admit', { decision: 'once', revision: back.switch!.revision })).ok, true)
  assert.equal(await f.store.readLatestBinding(sid), undefined)
  await f.guard(claude)
})

test('revocation before a prompt receipt drops pending sharing without blocking the next message', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  a.select(second)
  const first = (await a.request('admit')).switch!
  assert.ok((await a.request('admit', { decision: 'remember', revision: first.revision })).ok)
  const grants = (await a.request('grants')).grants!
  await a.request('revoke', { key: grants[0]!.key })
  const input = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'continue' }] })
  assert.deepEqual((await f.threads.prepare(f.agent, input, signal, second)).extra, [])
})

test('a live Claude writer prevents loading an existing session under an opaque profile ID', async (t) => {
  const f = await fixture(t)
  const id = 'p-5d3edd6d-b742-4559-a8dc-208bdcd6cc11'
  const { a, b, send, calls } = await profileStreams(t, f, undefined, { id, kernel: 'claude' })
  f.ctx.provide('bridgeProfiles', {
    commandScope: (key: string) => (key === id ? { kernel: 'claude', projectOnly: false } : undefined),
    lookup: (route: string) =>
      route === a.provider ? { kernel: 'claude', account: 'default', available: true } : undefined,
  } as never)
  new SessionHistory(f.ctx, {} as NativeHost, f.dbRoot)
  await send(a)
  await send(b)
  const registry = join(f.dbRoot, '.claude', 'sessions')
  await mkdir(registry, { recursive: true })
  await writeFile(
    join(registry, process.pid + '.json'),
    JSON.stringify({ sessionId: 'native-' + id, pid: process.pid }),
  )
  let preference = 'fr'
  f.ctx.provide('settings' as never, { describe: () => [{ ns: 'locale', value: { preference } }] } as never)
  await assert.rejects(send(a), /another client.*not sent/i)
  preference = 'zh-CN'
  await assert.rejects(send(a), /其他客户端/)
  assert.equal(calls.length, 4)
})

test('only a managed Claude profile can schedule the advertised workflow for the next turn', async (t) => {
  const f = await fixture(t)
  const id = 'p-5d3edd6d-b742-4559-a8dc-208bdcd6cc11'
  const { a, b, send } = await profileStreams(t, f, undefined, { id, kernel: 'claude' })
  const { allowNextWorkflow } = await mod('contract/workflows.mjs')
  const option = { kind: 'config', id: 'ultracode', value: true }
  for (const target of [a, b]) {
    await send(target)
    const adapter = f.profiles.get(target.provider.slice(4))
    const snapshot = await adapter.agentSessionSnapshot(sid)
    assert.equal(snapshot.configOptions[0].id, 'ultracode')
    assert.equal(
      allowNextWorkflow([{ id: 'config:ultracode', choices: [] }], snapshot, true, true),
      target === a,
    )
    if (target === a) {
      const scheduled = await adapter.setAgentSessionOption(sid, option, () => true)
      assert.match(scheduled.configOptions[0].name, /Next: On/)
    } else await assert.rejects(adapter.setAgentSessionOption(sid, option, () => true))
  }
})

test('Codex ACP probes per-model options and negotiates plans after a verified handshake', async (t) => {
  const f = await fixture(t)
  const id = 'p-5d3edd6d-b742-4559-a8dc-208bdcd6cc11'
  const { a, send, calls } = await profileStreams(t, f, undefined, { id, kernel: 'codex' })
  const models = await f.profiles.get(id).listModels(a.provider)
  assert.equal(models.length, 2)
  assert.deepEqual(calls, ['new:' + id, 'config:model:pro'])
  await send(a)
  assert.deepEqual(calls.slice(2), ['plan:' + id, 'new:' + id, 'prompt:native-' + id])
})

test('a custom launch named codex does not opt into Codex discovery writes or plan handling', async (t) => {
  const f = await fixture(t)
  const { a, send, calls } = await profileStreams(t, f, undefined, {
    id: 'codex',
    kernel: 'codex',
    custom: true,
  })
  await f.profiles.get('codex').listModels(a.provider)
  await send(a)
  assert.deepEqual(calls, ['new:codex', 'new:codex', 'prompt:native-codex'])
})

test('a delayed matching tool result updates the existing chat and trajectory link, a retry gets another link', async (t) => {
  const f = await fixture(t)
  const { a, send, activity } = await profileStreams(t, f, {
    open: async () => undefined,
    async invoke(_server, report) {
      report('attempt', 'in_progress')
      report('attempt', 'failed', { _meta: { 'dsh/outcome': 'unknown' } })
      report('attempt', 'completed', { rawOutput: { exitCode: 0 } })
      report('retry', 'in_progress')
      report('retry', 'failed')
    },
  })
  await send(a)
  f.reopen()
  const rows = (await f.store.activitySnapshot(sid)).filter((r: { kind: string }) => r.kind === 'tool')
  assert.deepEqual(
    rows.map((row: { status: string }) => row.status),
    ['completed', 'failed'],
  )
  assert.deepEqual(
    activity.map((e) => e.state),
    ['in_progress', 'unknown', 'completed', 'in_progress', 'failed'],
  )
  assert.equal(rows.length, 2)
  assert.equal(rows[0].rawDetailRef, 'bridge:' + activity[0]!.callId)
  assert.equal(rows[1].rawDetailRef, 'bridge:' + activity[3]!.callId)
})

test('a permission reply and the matching tool failure are separate DSH facts', async (t) => {
  const { a, send, session } = await profileStreams(t, await fixture(t))
  await send(a)
  const rows = (await session.readEvents()).flatMap((e) =>
    String(e.type) === 'plugin:dsh-agent-bridge/tool' ? [toolTrace.parse(e.data)] : [],
  )
  const rejected = rows.find((row) => row.state === 'rejected')
  assert.ok(rejected)
  assert.equal(rejected.approval?.decision, 'reject_once')
  assert.equal(rejected?.approval?.via, 'unknown')
  assert.ok(rows.some((row) => row.callId === rejected.callId && row.approval?.decision === 'waiting'))
})

test('a native child refusal cannot change the same ID and name in the parent task', async (t) => {
  const { a, send, session, activity } = await profileStreams(t, await fixture(t), undefined, {
    id: 'synthetic',
    kernel: 'claude',
    custom: true,
    children: true,
  })
  await send(a)
  const rows = (await session.readEvents()).flatMap((e) =>
    String(e.type) === 'plugin:dsh-agent-bridge/tool' ? [toolTrace.parse(e.data)] : [],
  )
  const terminal = rows.filter((row) => row.state !== 'pending' && row.state !== 'in_progress')
  assert.deepEqual(
    terminal.map((row) => row.state),
    ['rejected', 'completed'],
  )
  assert.equal(terminal[0]?.approval?.decision, 'reject_once')
  assert.equal(terminal[1]?.approval, undefined)
  assert.ok(terminal[0]?.taskId)
  assert.equal(terminal[1]?.taskId, undefined)
  assert.equal(new Set(activity.map((row) => row.callId)).size, 2)
  assert.doesNotMatch(JSON.stringify([rows, activity]), /private-child/)
})

test('a switchable parked thread resumes directly on the chosen model even after the old one leaves the catalog', async (t) => {
  const f = await fixture(t)
  assert.equal((await f.change(codex)).ok, true)
  f.accept(codex, 'back soon')
  await f.bind(codex, 'native-codex')
  f.ctx.provide('agentPresets', { presetForSession: () => 'standard' } as never)
  f.profiles.get('claude').supportsNamedModelSwitch = () => true
  f.host.models = async () => ['opus']
  const target = { ...claude, model: 'opus' }
  const preview = await f.preview(target)
  assert.equal(preview.switch?.model, 'opus')
  assert.equal(preview.switch?.resume, true)
  const result = await f.change(target, false, preview.switch?.revision)
  assert.equal(result.ok, true, result.note)
  assert.deepEqual(f.model.current(), target)
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
  await f.guard(target)
})

test('a chat-only effort selection appends to the idle main session and rejects a different recipient', async (t) => {
  const f = await fixture(t)
  const select = (provider: string) =>
    f.threads.run(
      threadsRequest.parse({
        action: 'select-model',
        sid,
        provider,
        model: claude.model,
        reasoningEffort: 'high',
      }),
    )
  assert.equal((await select(codex.provider)).ok, false)
  f.inbox.nextTurn.push({})
  assert.equal((await select(claude.provider)).ok, false)
  f.inbox.nextTurn.length = 0
  assert.equal((await select(claude.provider)).ok, true)
  assert.deepEqual(f.model.current(), { ...claude, reasoningEffort: 'high' })
  assert.equal(f.events.at(-1)?.type, 'model/selection')
  assert.equal((await f.store.readLatestBinding(sid)).binding.agentSessionId, 'native-claude')
})

test('the timeline distinguishes parked threads by their last user line and time without serializing native IDs', async (t) => {
  const f = await fixture(t)
  assert((await f.change(codex)).ok)
  f.accept(codex, 'second conversation')
  await f.bind(codex, 'native-codex')
  assert((await f.change(second)).ok)
  const timeline = await f.threads.run({ action: 'timeline', sid })
  assert.deepEqual(
    timeline.kernels?.map((k) => k.excerpt),
    ['second conversation', 'original'],
  )
  assert(timeline.kernels?.every((k) => k.time && k.time > 0))
  assert.doesNotMatch(JSON.stringify(timeline.kernels), /native-claude|native-codex|private/)
})

test('a bound model that cannot switch in place offers a branch without updating the active selection', async (t) => {
  const f = await fixture(t)
  f.host.models = async () => ['opus']
  const result = await f.threads.run({
    action: 'select-model',
    sid,
    provider: claude.provider,
    model: 'opus',
  })
  assert.equal(result.ok, false)
  assert.equal(result.branchRequired, true)
  assert.deepEqual(f.model.current(), claude)
})

test('main sessions restore each model effort, reject withdrawn choices before accepting drafts and allow reset', async (t) => {
  const f = await fixture(t)
  f.ctx.provide('agentPresets', { presetForSession: () => 'standard' } as never)
  f.profiles.get('claude').supportsNamedModelSwitch = () => true
  f.host.models = async () => ['opus', claude.model]
  const choose = (model: string, reasoningEffort?: string) =>
    f.threads.run({ action: 'select-model', sid, provider: claude.provider, model, reasoningEffort })
  assert.ok((await choose(claude.model, 'high')).ok)
  assert.ok((await choose('opus')).ok)
  assert.ok((await choose('opus', 'auto')).ok)
  assert.ok((await choose(claude.model)).ok)
  assert.deepEqual(f.model.current(), { ...claude, reasoningEffort: 'high' })
  f.ctx.llm.resolveCallConfig = async (target) => {
    if (target.reasoningEffort === 'high') throw Error('no longer offered')
    return target
  }
  const admit = () => f.threads.run({ action: 'admit', sid })
  const denied = await admit()
  assert.equal(denied.ok, false)
  assert.match(denied.note!, /推理强度/)
  assert.ok((await choose(claude.model)).ok)
  assert.deepEqual(f.model.current(), claude)
  assert.equal((await admit()).ok, true)
  assert.ok((await choose('opus')).ok)
  assert.equal(f.model.current()?.reasoningEffort, 'auto')
})

test('an owner can inspect exactly the bounded text sent to the new account', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  for (let i = 0; i < 25; i++) f.accept(claude, i + '<' + 'z'.repeat(2400))
  a.select(second)
  const plan = (await a.request('admit')).switch!
  assert.ok(plan.messages < 52)
  assert.equal(JSON.parse(plan.excerpt).length, plan.messages)
  assert.match(plan.excerpt, / … /)
  assert.equal((await a.request('admit', { decision: 'once', revision: plan.revision })).ok, true)
  const message = createUserMessage({
    source: { kind: 'user', rpcId: 'prompt' as never },
    content: [{ type: 'text', text: 'go' }],
  })
  const extra = (await f.threads.prepare(f.agent, message, signal, second)).extra
  const part = extra[0]!.content[0]!
  assert.ok(part.type === 'text' && part.text.endsWith('\n' + plan.excerpt))
})

test('queued input retains its admitted model and account even when the default changes', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  assert.ok((await a.request('admit', { rpcId: 'waiting' })).ok)
  a.select(second)
  const input = createUserMessage({
    source: { kind: 'user', rpcId: 'waiting' as never },
    content: [{ type: 'text', text: 'first' }],
  })
  assert.equal(await f.threads.verifyDelivery(f.agent, claude, [input]), 'ready')
  await assert.rejects(f.threads.verifyDelivery(f.agent, { ...claude, model: 'other' }, [input]), /队列/)
  await assert.rejects(f.threads.verifyDelivery(f.agent, second, [input]), /队列/)
  a.records.get(claude.provider)!.available = false
  await assert.rejects(f.threads.verifyDelivery(f.agent, claude, [input]), /队列/)
})

test('a later account waits in the same DSH queue and receives only the excerpt confirmed at submission', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.inbox.nextTurn.push({ id: 'already-queued' })
  a.select(second)
  const preview = await a.request('admit', { rpcId: 'later' })
  assert.ok(preview.switch, preview.note)
  assert.equal(
    (await a.request('admit', { rpcId: 'later', decision: 'once', revision: preview.switch.revision })).ok,
    true,
  )
  assert.deepEqual(f.model.current(), claude)
  f.accept(claude, 'private-later')
  const input = createUserMessage({
    source: { kind: 'user', rpcId: 'later' as never },
    content: [{ type: 'text', text: 'first' }],
  })
  f.inbox.nextTurn.splice(0, 1, input)
  assert.equal(await f.threads.verifyDelivery(f.agent, claude, [input]), 'defer')
  assert.equal(await f.threads.advanceQueue(f.agent), true)
  assert.deepEqual(f.model.current(), second)
  assert.equal(await f.threads.verifyDelivery(f.agent, second, [input]), 'ready')
  const msg = await f.threads.prepare(f.agent, input, signal, second)
  assert.match(JSON.stringify(msg.extra), /original/)
  assert.doesNotMatch(JSON.stringify(msg.extra), /private-later/)
})

test('delivery names the running account separately from the fixed recipient of each queued message', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  Object.assign(a.records.get(claude.provider)!, { label: 'Alpha' })
  Object.assign(a.records.get(second.provider)!, { label: 'Beta' })
  Object.assign(f.agent, { status: 'running' })
  const add = async (rpcId: string) => {
    const result = await a.request('admit', { rpcId })
    if (result.switch) assert.ok((await a.request('admit', {
      rpcId, decision: 'none', revision: result.switch.revision,
    })).ok)
    else assert.ok(result.ok)
    f.inbox.nextTurn.push(createUserMessage({
      source: { kind: 'user', rpcId: rpcId as never },
      content: [{ type: 'text', text: 'private input' }],
    }))
  }
  await add('first')
  a.select(second)
  await add('second')
  const state = await a.request('delivery')
  assert.equal(state.runningTarget?.label, 'Claude Code · Alpha · sonnet')
  assert.deepEqual(state.queuedTargets?.map((row) => row?.label), [
    'Claude Code · Alpha · sonnet', 'Claude Code · Beta · sonnet',
  ])
  assert.doesNotMatch(JSON.stringify(state), /private input|acp-/)
})

test('a direct steer follows the running account and falls back to its queue while questions are open', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const runtime = { turn: 'running', steering: false }
  f.ctx.provide('agentBridgeRuntime', { read: () => runtime } as never)
  a.select(second)
  const queue = await a.request('admit', { mode: 'steer' })
  assert.equal(queue.mode, 'queue')
  assert.match(queue.note!, /插话/)
  assert.deepEqual(f.model.current(), claude)
  runtime.steering = true
  assert.equal((await a.request('admit', { mode: 'steer', rpcId: 'extra' })).mode, 'steer')
  const queued = createUserMessage({
    source: { kind: 'user', rpcId: 'prompt' as never },
    content: [{ type: 'text', text: '[[bridge-reference:00112233-4455-4677-8899-aabbccddeeff]]' }],
  })
  f.inbox.nextTurn.push(queued)
  const denied = await a.request('admit', { mode: 'steer', queuedId: queued.id })
  assert.equal(denied.ok, false)
  assert.match(denied.note!, /固定引文/)
  assert.deepEqual(f.model.current(), claude)
})

test('model-specific image refusals and inaccessible upload receipts leave the draft before queue admission', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.ctx.provide('agentBridgeRuntime', { read: () => ({ images: false }) } as never)
  f.ctx.provide('fileUploads', { resolve: () => undefined } as never)
  const image = await a.request('admit', { attachments: [{ image: 'image/png' }] })
  assert.equal(image.ok, false)
  assert.match(image.note!, /图片/)
  const file = await a.request('admit', { attachments: [{ receipt: 'old' }] })
  assert.equal(file.ok, false)
  assert.match(file.note!, /上传/)
  assert.equal((await a.request('admit')).ok, true)
})

test('command admission rejects arguments, uploads, stale names and changed accounts before a Codex compact', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const directory = crypto.randomUUID()
  f.ctx.provide('agentBridgeRuntime', { read: () => ({ directory, commands: ['compact'] }) } as never)
  f.ctx.provide('agentBridgeV1', { describe: () => ({ engine: 'codex' }) } as never)
  const command = { name: 'compact', args: false }
  const send = (override: object) =>
    a.request('admit', {
      rpcId: 'bridge-command-' + crypto.randomUUID() + '.' + directory,
      command,
      ...override,
    })
  for (const input of [
    { command: { ...command, args: true } },
    { command: { name: 'missing', args: false } },
    { attachments: [{ image: 'image/png' }] },
    { rpcId: 'bridge-command-' + crypto.randomUUID() },
  ]) {
    const reply = await send(input)
    assert.equal(reply.ok, false)
    assert.match(reply.note!, /命令|压缩/)
  }
  assert.equal((await send({})).ok, true)
  a.select(second)
  assert.equal((await send({})).ok, false)
  assert.deepEqual(f.model.current(), claude)
})

test('reopened timeline exposes interrupted visible text only until the same DSH step has a complete reply', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.session.append('assistant/attempt', {
    turn: 2,
    step: 1,
    stream: [
      { type: 'text-chunks', texts: ['partial', ' output'] },
      { type: 'reasoning-chunks', texts: ['internal'] },
      { type: 'tool-call-chunks', args: ['private tool input'] },
    ],
  })
  f.reopen()
  const pending = await a.request('timeline')
  assert.equal(pending.incomplete?.[0]?.text, 'partial output')
  assert.doesNotMatch(JSON.stringify(pending), /internal|private tool/)
  f.session.append('assistant/message', {
    turn: 2,
    step: 1,
    message: { content: [{ type: 'text', text: 'partial output completed' }] },
  })
  assert.deepEqual((await a.request('timeline')).incomplete, [])
})

test('an unknown receipt blocks unattended work and queued requests until the owner reviews that exact attempt', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  let key: string | undefined
  f.ctx.provide('agentBridgeRuntime', { read: () => null, uncertain: async () => key } as never)
  const queued = createUserMessage({
    source: { kind: 'user', rpcId: 'queued' as never },
    content: [{ type: 'text', text: 'same' }],
  })
  await a.request('admit', { rpcId: 'queued' })
  key = 'lost'
  const review = await a.request('delivery')
  assert.ok(review.review)
  assert.doesNotMatch(JSON.stringify(review), /lost/)
  assert.equal((await a.request('admit', { rpcId: 'new' })).ok, false)
  await assert.rejects(f.threads.verifyDelivery(f.agent, claude, [queued]), /未确认/)
  assert.equal((await a.request('review', { revision: review.review })).ok, true)
  assert.equal(await f.threads.verifyDelivery(f.agent, claude, [queued]), 'ready')
  await assert.rejects(
    f.threads.verifyDelivery(f.agent, claude, [
      { ...queued, source: { kind: 'session-auto-resume' } } as never,
    ]),
    /未确认/,
  )
  key = 'different'
  assert.equal((await a.request('review', { revision: review.review })).ok, false)
  await assert.rejects(f.threads.verifyDelivery(f.agent, claude, [queued]), /未确认/)
})

test('DSH queue and kernel receipt are separate, and Stop leaves pending user messages for explicit resume', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  const runtime = { turn: 'running', received: false }
  f.ctx.provide('agentBridgeRuntime', { read: () => runtime } as never)
  const queued = createUserMessage({
    source: { kind: 'user', rpcId: 'queued' as never },
    content: [{ type: 'text', text: 'later' }],
  })
  f.inbox.nextTurn.push(queued)
  Object.assign(f.agent, { status: 'running' })
  assert.match((await a.request('delivery')).note!, /已排队/)
  runtime.received = true
  assert.match((await a.request('delivery')).note!, /内核已接收/)
  runtime.turn = 'stopping'
  assert.match((await a.request('delivery')).note!, /请求停止/)
  runtime.turn = 'cancelled'
  Object.assign(f.agent, { status: 'idle' })
  f.session.append('turn/end', { turn: 2, reason: { kind: 'aborted', reason: { kind: 'user' } } })
  const result = await a.request('delivery')
  assert.match(result.note!, /已停止.*不会撤销/)
  assert.deepEqual(result.waiting, [queued.id])
  assert.equal((await a.request('admit', { rpcId: 'new' })).ok, false)
  assert.deepEqual(f.inbox.nextTurn, [queued])
  assert.equal(result.deliveryState, 'cancelled')
  assert.ok(result.queueRevision)
  assert.equal((await a.request('delivery')).queueRevision, result.queueRevision)
  f.inbox.nextTurn[0] = { ...queued, content: [{ type: 'text', text: 'different' }] }
  assert.notEqual((await a.request('delivery')).queueRevision, result.queueRevision)
  f.inbox.nextTurn[0] = { ...queued, id: 'replacement' as typeof queued.id }
  assert.notEqual((await a.request('delivery')).queueRevision, result.queueRevision)
})

test('merged inputs cannot consume a one-time transfer or bypass the owner grant', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  a.select(second)
  const { revision } = (await a.request('admit')).switch!
  assert.ok((await a.request('admit', { decision: 'once', revision, rpcId: 'a' })).ok)
  const [first, other] = ['a', 'b'].map((rpcId) =>
    createUserMessage({
      source: { kind: 'user', rpcId: rpcId as never },
      content: [{ type: 'text', text: rpcId }],
    }),
  )
  await assert.rejects(f.threads.verifyDelivery(f.agent, second, [first!, other!]), /单独/)
  assert.match(JSON.stringify((await f.threads.prepare(f.agent, first!, signal, second)).extra), /original/)
})

test('revoking a delayed remembered transfer after activation never discloses the preview', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.inbox.nextTurn.push({ id: 'queued' })
  a.select(second)
  const { revision } = (await a.request('admit')).switch!
  assert.ok((await a.request('admit', { decision: 'remember', revision })).ok)
  const message = createUserMessage({
    source: { kind: 'user', rpcId: 'prompt' as never },
    content: [{ type: 'text', text: 'begin' }],
  })
  f.inbox.nextTurn.splice(0, 1, message)
  assert.ok(await f.threads.advanceQueue(f.agent))
  const key = (await a.request('grants')).grants![0]!.key
  await a.request('revoke', { key })
  const result = await f.threads.prepare(f.agent, message, signal, second)
  assert.deepEqual(result.extra, [])
})

test('the stopped reply remains in the timeline but cannot become a complete excerpt on transfer', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  f.session.append('assistant/message', {
    turn: 2,
    step: 1,
    interrupted: true,
    message: { content: [{ type: 'text', text: 'partial private' }] },
  })
  a.select(second)
  const result = await a.request('admit')
  assert.doesNotMatch(result.switch!.excerpt, /partial private/)
  assert.equal((await a.request('timeline')).incomplete?.[0]?.text, 'partial private')
})

for (const resumable of [true, false]) {
  test(
    resumable
      ? 'DSH idle maintenance preserves queued work and children, then releases a restorable peer without replay'
      : 'DSH keeps the original process for a peer unable to restore its thread',
    async (t) => {
      const f = await fixture(t)
      const { a, send, calls, exited } = await profileStreams(t, f, undefined, {
        id: 'nova',
        kernel: 'claude',
        custom: true,
        reportTurnEnd: true,
        resumable,
      })
      const { installIdleRelease } = await mod('host/composition/installed-profile-registry.js')
      await send(a)
      const plugin = f.ctx.plugin({
        apply(ctx: Context) {
          installIdleRelease(ctx, f.profiles)
        },
      })
      await plugin
      t.after(() => plugin.dispose())
      let last: Promise<void> | undefined
      Object.assign(f.agent, {
        runMaintenance(task: (signal: AbortSignal) => Promise<void>) {
          return (last = task(signal))
        },
      })
      t.mock.timers.enable({ apis: ['setTimeout'] })
      const idle = async () => {
        f.ctx.emit('agent/status', { agent: f.agent, status: 'idle' })
        t.mock.timers.tick(16 * 60_000)
        await last
      }
      f.inbox.nextTurn.push({})
      await idle()
      assert.ok(!exited.has('nova'))
      f.inbox.nextTurn.pop()
      f.children.push({ kind: 'child', activity: 'running' })
      await idle()
      assert.ok(!exited.has('nova'))
      f.children.pop()
      await idle()
      t.mock.timers.reset()
      assert.equal(exited.has('nova'), resumable)
      assert.deepEqual(calls, ['new:nova', 'prompt:native-nova'])
      await send(a)
      assert.deepEqual(
        calls.slice(2),
        resumable ? ['load:native-nova', 'prompt:native-nova'] : ['prompt:native-nova'],
      )
    },
  )
}

test('retiring a configuration drains the in-flight reply before the owned process exits', async (t) => {
  const f = await fixture(t)
  const started = Promise.withResolvers<void>()
  const finish = Promise.withResolvers<void>()
  const { a, send, calls, exited } = await profileStreams(t, f, undefined, {
    id: 'nova',
    kernel: 'claude',
    custom: true,
    onPrompt() {
      started.resolve()
      return finish.promise
    },
  })
  const turn = send(a)
  await started.promise
  const retirement = f.profiles.get('nova').retire(AbortSignal.timeout(4000))
  await new Promise((resolve) => setImmediate(resolve))
  assert.ok(!exited.has('nova'))
  finish.resolve()
  await turn
  await retirement
  assert.ok(exited.has('nova'))
  assert.deepEqual(
    calls.filter((call) => call.startsWith('prompt:')),
    ['prompt:native-nova'],
  )
})

test('a queued one-shot handoff cannot silently resume without approval across a host restart', async (t) => {
  const f = await fixture(t)
  const a = manageAccounts(f)
  a.select(second)
  const rows = new Map()
  const receipts = {
    put: async (k: string, v: unknown) => {
      rows.set(k, v)
    },
    get: (k: string) => rows.get(k),
    delete: async (k: string) => rows.delete(k),
  }
  const open = () =>
    new Threads(f.ctx, f.host, signal, { get: () => undefined, put: async () => {} }, receipts)
  const before = open()
  const request = { action: 'admit', sid: f.agent.id, rpcId: 'once' } as const
  const plan = (await before.run(request)).switch!
  assert.ok((await before.run({ ...request, decision: 'once', revision: plan.revision })).ok)
  const message = createUserMessage({
    source: { kind: 'user', rpcId: 'once' as never },
    content: [{ type: 'text', text: 'send it' }],
  })
  assert.equal(await before.verifyDelivery(f.agent, second, [message]), 'ready')
  assert.doesNotMatch(JSON.stringify([...rows.values()]), /original|send it/)
  await assert.rejects(open().verifyDelivery(f.agent, second, [message]), /队列/)
})


test('a kernel exception reports a safe recovery step, without replay or private process data', async (t) => {
  const f = await fixture(t)
  f.ctx.provide('settings' as never, { describe: () => [{ ns: 'locale', value: { preference: 'en' } }] } as never)
  const { a, send, calls } = await profileStreams(t, f, undefined, {
    id: 'nova',
    kernel: 'claude',
    custom: true,
    promptError: 'private-project /Users/example/keys?token=EXAMPLE',
  })
  await assert.rejects(send(a), (e: Error) => {
    assert.doesNotMatch(e.message + JSON.stringify(e), /private-project|example|EXAMPLE|acperr-/i)
    assert.match(e.message, /check.*(trace|thread)/i)
    return true
  })
  assert.equal(calls.filter((line) => line.startsWith('prompt:')).length, 1)
})

test('kernel startup errors cannot publish raw process diagnostics or submit a prompt', async (t) => {
  const f = await fixture(t)
  f.ctx.provide('settings' as never, { describe: () => [{ ns: 'locale', value: { preference: 'zh-CN' } }] } as never)
  const { a, send, calls } = await profileStreams(t, f, undefined, {
    id: 'nova',
    kernel: 'claude',
    custom: true,
    setupError: 'Sensitive customer codename',
  })
  await assert.rejects(send(a), (e: Error) => {
    assert.doesNotMatch(e.message + JSON.stringify(e), /Sensitive|acperr-/)
    assert.match(e.message, /内核.*检查/)
    return true
  })
  assert.deepEqual(calls, [])
})

test('unavailable session controls show localized guidance without echoing the option identifier', async (t) => {
  const f = await fixture(t)
  f.ctx.provide('settings' as never, { describe: () => [{ ns: 'locale', value: { preference: 'zh-CN' } }] } as never)
  const { a, send } = await profileStreams(t, f)
  await send(a)
  const adapter = f.profiles.get(a.provider.slice(4))
  await assert.rejects(adapter.setAgentSessionOption(sid, { kind: 'config', id: 'private-id', value: 'private' }, () => true),
    (e: Error) => {
      assert.doesNotMatch(e.message, /private|ACP/)
      assert.match(e.message, /设置/)
      return true
    })
})
