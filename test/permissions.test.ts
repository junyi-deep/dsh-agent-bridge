import { test } from 'node:test'
import assert from 'node:assert/strict'
import { auditTurn } from '../src/host/bridge-capabilities.ts'
import { checkedOutput, type Output } from '../src/host/runtime.ts'

async function verifyPermissions(
  journal: Parameters<typeof auditTurn>[0],
  sid: string,
  events: Parameters<typeof auditTurn>[2],
  messageId: string,
  output: Output,
) {
  return checkedOutput(output, await auditTurn(journal, sid, events, messageId))
}

const events = [
  { type: 'user/message', time: 20, data: { id: 'm' } },
  { type: 'turn/end', time: 40 },
  { type: 'turn/end', time: 70 },
] as unknown as Parameters<typeof verifyPermissions>[2]
const answer: Output = { status: 'completed', text: 'answer', proof: 'abc', tokens: 7 }
const permission = (status: string, time = 30) => ({
  kind: 'permission',
  summaryCode: 'permission.card-decided',
  status,
  time,
})
const page = {
  sessionId: 's',
  entries: [permission('allow_once')],
  snapshotHead: 10,
  nextCursor: null,
  unreadableRecords: 0,
  hasMore: false,
}
function check(auditTimeline: NonNullable<Parameters<typeof verifyPermissions>[0]>['auditTimeline']) {
  return verifyPermissions({ auditTimeline }, 's', events, 'm', answer)
}

test('native ACP permission cards override turn completion without forwarding partial output', async () => {
  for (const status of ['reject_once', 'reject_always', 'cancelled']) {
    const out = await check(async () => ({ ...page, entries: [permission(status)] }))
    assert.equal(out.status, status === 'cancelled' ? 'cancelled' : 'failed')
    assert.equal(out.tokens, 7)
    assert.equal(out.proof, '')
    assert.doesNotMatch(out.text, /answer/)
  }
})

test('permissions in older and later turns, permitted operations and ordinary tool failures are unrelated', async () => {
  const entries = [
    permission('reject_always', 41),
    permission('allow_once'),
    permission('allow_always'),
    { ...permission('failed'), kind: 'tool' },
    permission('reject_once', 19),
  ]
  assert.deepEqual(await check(async () => ({ ...page, entries })), answer)
})

test('audit pagination pins the snapshot and fails closed on gaps, mismatches or a stalled cursor', async () => {
  const out = await check(async (id, q) => {
    assert.equal(id, 's')
    assert.equal(q.view, 'operations')
    assert.equal(q.newestFirst, true)
    if (!q.beforeSeq) return { ...page, hasMore: true, nextCursor: 5 }
    assert.equal(q.snapshotHead, 10)
    assert.equal(q.beforeSeq, 5)
    return { ...page, entries: [permission('reject_once')] }
  })
  assert.equal(out.status, 'failed')
  for (const overrides of [
    { unreadableRecords: 1 },
    { sessionId: 'other' },
    { hasMore: true, nextCursor: 4 },
  ]) {
    assert.equal((await check(async () => ({ ...page, ...overrides }))).status, 'unknown')
  }
  assert.equal(
    (
      await check(async () => {
        throw Error('offline')
      })
    ).status,
    'unknown',
  )
})

test('a native error after rejection keeps the permission explanation', async () => {
  const failed = { ...answer, status: 'failed' as const }
  const denied = await verifyPermissions(
    { auditTimeline: async () => ({ ...page, entries: [permission('reject_once')] }) },
    's',
    events,
    'm',
    failed,
  )
  assert.equal(denied.status, 'failed')
  assert.match(denied.text, /未获批准/)
  assert.doesNotMatch(denied.text, /answer/)
  assert.equal(denied.proof, '')
})

test('host binds kernel permission choices to a session, workspace, account and actual verified identity', async () => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const rows = new Map()
  const permissions = new KernelPermissions({
    get: (key) => rows.get(key),
    put: async (key, value) => {
      rows.set(key, value)
    },
  })
  const scope = {
    sid: 's',
    provider: 'acp-code',
    kernel: 'codex',
    account: 'a',
    workspace: 'work',
    environment: 'local',
    cwd: '/work',
  } as const
  const high = { approval: 'never', sandbox: 'dangerFullAccess' } as const
  const get = () => permissions.read(scope)
  assert.deepEqual(get().requested, {})
  const revision = get().revision
  await assert.rejects(permissions.set(scope, { scope: 'workspace', choice: high, revision }))
  await permissions.set(scope, { scope: 'workspace', choice: high, revision, confirm: true })
  assert.deepEqual(permissions.read({ ...scope, sid: 'branch' }).requested, high)
  assert.deepEqual(permissions.read({ ...scope, workspace: 'another' }).requested, {})
  assert.deepEqual(permissions.read({ ...scope, account: 'another' }).requested, {})
  await permissions.set(scope, {
    scope: 'session',
    choice: { sandbox: 'readOnly' },
    revision: get().revision,
  })
  assert.deepEqual(get().requested, { sandbox: 'readOnly' })
  assert.deepEqual(permissions.read({ ...scope, sid: 'branch' }).requested, high)
  await permissions.set(scope, { scope: 'session', choice: {}, revision: get().revision })
  assert.deepEqual(get().requested, high)
})

test('a superseded request alone cannot cancel delivery, an expired or withdrawn request still blocks it', async () => {
  assert.deepEqual(
    await check(async () => ({ ...page, entries: [permission('allow_once'), permission('replaced')] })),
    answer,
  )
  for (const status of ['expired', 'withdrawn']) {
    assert.equal((await check(async () => ({ ...page, entries: [permission(status)] }))).status, 'cancelled')
  }
})

test('a narrower workspace default expires pending requests without changing the running kernel', async () => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const rows = new Map()
  const service = new KernelPermissions({
    get: (key) => rows.get(key),
    put: async (key, value) => {
      rows.set(key, value)
    },
  })
  const scope = {
    sid: 's',
    provider: 'acp-codex',
    kernel: 'codex',
    account: 'a',
    workspace: 'w',
    environment: 'local',
    cwd: '/w',
  } as const
  const approvals = new AbortController()
  let calls = 0
  const current = { actual: { sandbox: 'workspaceWrite' }, identity: 'id' }
  await service.prepare(scope, {
    read: () => current,
    apply: async () => {
      calls++
      return current
    },
    approvals,
  })
  const branch = { ...scope, sid: 'another' }
  await service.set(branch, {
    scope: 'session',
    choice: { sandbox: 'readOnly' },
    revision: service.read(branch).revision,
  })
  assert.ok(!approvals.signal.aborted)
  await service.set(branch, {
    scope: 'workspace',
    choice: { sandbox: 'readOnly' },
    revision: service.read(branch).revision,
  })
  assert.equal(approvals.signal.reason, 'expired')
  assert.equal(service.read(scope).state, 'pending')
  assert.equal(service.read(scope).actual?.sandbox, 'workspaceWrite')
  assert.equal(calls, 1)
})

const policy = async (file: string) =>
  import(new URL('../lib/acp/lib/domain/policy/' + file + '.js', import.meta.url).href)
test('the host answers only routine in-scope requests once and records bounded review usage in the audit', async () => {
  const { createAcpNativePermissionHandler } = await policy('permissions')
  const { redactLegacyPermissionInput } = await policy('events')
  const agent = {}
  const entries: Record<string, unknown>[] = []
  const params = {
    sessionId: 'actor',
    toolCall: { toolCallId: 'read', kind: 'read', name: 'read', rawInput: { path: '/work/readme' } },
    options: [
      { kind: 'allow_once', optionId: 'yes', name: 'Allow once' },
      { kind: 'reject_once', optionId: 'no', name: 'Deny' },
    ],
  }
  const review = async (effect?: string, risk = 'not_high', highRiskAction = 'ask') => {
    const handler = createAcpNativePermissionHandler({
      getAgent: () => agent,
      audit: {
        append: async ({ data }: { data: Record<string, unknown> }) => {
          entries.push(redactLegacyPermissionInput(data))
        },
      },
      riskReviewer: {
        actor: 'opencode',
        actorProfileId: 'work',
        agent: 'dsh',
        reviewProfileId: 'review',
        policyVersion: '1',
        model: 'local',
        highRiskAction,
        usage: { requestAttempts: 1, inputTokens: 15, outputTokens: 2, totalTokens: 17 },
        review: async () => ({
          risk,
          effect,
          authorization: 'within_scope',
          reason: 'Reading the specified project file.',
        }),
      },
    })
    return (await handler(params)).outcome
  }
  assert.deepEqual(await review('routine'), { outcome: 'selected', optionId: 'yes' })
  const audit = entries.find((row) => row.phase === 'ai-review-result')
  assert.equal(audit?.totalTokens, 17)
  assert.equal(audit?.requestAttempts, 1)
  assert.equal((await review()).outcome, 'cancelled')
  assert.equal((await review('other_high', 'high')).outcome, 'cancelled')
  assert.deepEqual(await review('other_high', 'high', 'deny'), { outcome: 'selected', optionId: 'no' })
  assert.equal((await review('unknown', 'unknown', 'deny')).outcome, 'cancelled')
})

test('global elevation reuses a verified identity only in the same execution environment', async () => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const rows = new Map()
  const permissions = new KernelPermissions({
    get: (key) => rows.get(key),
    put: async (key, value) => {
      await Promise.resolve()
      rows.set(key, value)
    },
  })
  const scope = {
    sid: 's',
    provider: 'acp-codex',
    kernel: 'codex',
    account: 'a',
    workspace: 'w',
    environment: 'local',
    cwd: '/w',
  } as const
  const choice = { sandbox: 'dangerFullAccess' } as const
  const save = { scope: 'all', choice, revision: permissions.read(scope).revision, confirm: true } as const
  const result = await Promise.allSettled([permissions.set(scope, save), permissions.set(scope, save)])
  assert.deepEqual(
    result.map((r) => r.status),
    ['fulfilled', 'rejected'],
  )
  let identity = 'first'
  const snapshot = () => ({ actual: { approval: 'on-request', ...choice }, identity })
  const boundary = { read: snapshot, apply: async () => snapshot() }
  await permissions.prepare(scope, boundary)
  const another = { ...scope, sid: 'other', workspace: 'w2', cwd: '/w2' }
  const reopened = new KernelPermissions({
    get: (key) => rows.get(key),
    put: async (key, value) => {
      await Promise.resolve()
      rows.set(key, value)
    },
  })
  assert.equal((await reopened.prepare(another, boundary))(), true)
  await assert.rejects(reopened.prepare({ ...another, environment: 'other' }, boundary))
  identity = 'different'
  await assert.rejects(reopened.prepare(scope, boundary))
})

test('permission display rechecks changes reported by the live kernel and stops claiming verified access on disconnect', async () => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const service = new KernelPermissions({ get: () => undefined, put: async () => {} })
  const scope = {
    sid: 's',
    provider: 'acp-claude',
    kernel: 'claude',
    account: 'a',
    workspace: 'w',
    environment: 'local',
    cwd: '/w',
  } as const
  let mode = 'plan'
  const read = () => {
    if (!mode) throw Error('closed')
    return { actual: { mode } }
  }
  const approvals = new AbortController()
  await service.prepare(scope, { read, approvals, apply: async () => read() })
  assert.equal(service.read(scope).actual?.mode, 'plan')
  mode = 'default'
  assert.equal(service.read(scope).actual?.mode, 'default')
  mode = ''
  assert.equal(service.read(scope).state, 'unverified')
})

test('first elevation after reconnect cannot follow a different or lost login', async () => {
  const { KernelPermissions } = await import('../src/host/kernel-permissions.ts')
  const scope = {
    sid: 's',
    provider: 'acp-codex',
    kernel: 'codex',
    account: 'a',
    workspace: 'w',
    environment: 'local',
    cwd: '/w',
  } as const
  const choice = { sandbox: 'dangerFullAccess' } as const
  for (const identity of ['another', undefined]) {
    const rows = new Map()
    const service = new KernelPermissions({
      get: (key) => rows.get(key),
      put: async (key, value) => {
        rows.set(key, value)
      },
    })
    const before = () => ({ identity: 'original', actual: { sandbox: 'readOnly' } })
    await service.prepare(scope, { read: before, apply: async () => before() })
    await service.set(scope, {
      scope: 'session',
      choice,
      revision: service.read(scope).revision,
      confirm: true,
    })
    const read = () => ({ identity, actual: { approval: 'on-request', ...choice } })
    const applied: unknown[] = []
    const boundary = {
      read,
      apply: async (request: unknown) => {
        applied.push(request)
        return read()
      },
    }
    await assert.rejects(service.prepare(scope, boundary), /Reconfirm/)
    assert.deepEqual(applied, [])
    assert.equal(service.read(scope).state, 'confirm')
    await service.set(scope, {
      scope: 'session',
      choice,
      revision: service.read(scope).revision,
      confirm: true,
    })
    await service.prepare(scope, boundary)
    assert.deepEqual(applied, [choice])
  }
})

test('permission reads wait for a restoring agent, writes and subagents never retry', async () => {
  const { permissionService } = await import('../src/host/kernel-permissions.ts')
  let reads = 0
  let child = false
  const ctx = {
    bridgeProfiles: {
      lookup: () => ({
        available: true,
        route: 'native',
        kernel: 'claude',
        account: 'local',
      }),
      manager: { executable: () => 'claude' },
    },
    workspaceRegistry: {
      list: () => [{ id: 'workspace', sessionIds: ['session'] }],
      archivedSessionIds: [],
    },
    agents: {
      get: () => {
        if (++reads < 3) return
        return {
          status: 'idle',
          session: {
            header: { cwd: process.cwd(), origin: child ? 'subagent' : 'user' },
          },
        }
      },
    },
    get: () => undefined,
  } as unknown as Parameters<typeof permissionService>[0]
  const service = permissionService(ctx, {
    get: () => undefined,
    put: async () => assert.fail(),
  })
  const request = { sid: 'session', provider: 'acp-claude' }
  const change = { scope: 'workspace' as const, choice: {}, revision: 'stale' }
  assert.equal(await service.request({ ...request, change }), null)
  assert.equal(reads, 1)
  assert.equal((await service.request(request))?.kernel, 'claude')
  assert.equal(reads, 3)
  child = true
  assert.equal(await service.request(request), null)
  assert.equal(reads, 4)
})
