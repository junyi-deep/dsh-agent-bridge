import test from 'node:test'
import assert from 'node:assert/strict'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { guardSubmissions } from '../src/client/session-submission.ts'

test('DSH composer retains its draft when admission fails and never retries a lost prompt receipt', async () => {
  let abandoned = 0
  let sent = 0
  let ready = false
  const session = {
    sessionId: 'chat',
    beginSubmission: () => ({
      requestId: 'one',
      abandon() {
        abandoned++
      },
    }),
    async prompt() {
      sent++
      throw Error('receipt lost')
    },
  }
  const invalidated: string[] = []
  const remove = guardSubmissions(
    session as unknown as ISession,
    async (_signal, rpcId) => {
      assert.equal(rpcId, 'one')
      return ready ? undefined : '默认账号不可用'
    },
    (id) => invalidated.push(id),
  )
  const handle = session.beginSubmission()
  const submit = () =>
    (session as unknown as ISession).prompt(
      [{ type: 'text', text: 'draft' }],
      'queue',
      undefined,
      handle.requestId as never,
    )
  assert.equal((await submit()).ok, false)
  assert.equal(abandoned, 1)
  assert.equal(sent, 0)
  ready = true
  await assert.rejects(submit(), /receipt lost/)
  assert.equal(sent, 1)
  assert.deepEqual(invalidated, ['one', 'one'])
  remove()
  ready = false
  await assert.rejects(submit(), /receipt lost/)
  assert.equal(sent, 2)
})

test('first text or attachment keeps the initial session model despite later default changes and remounts', async () => {
  const { followBlankModel } = await import('../src/client/session-submission.ts')
  for (const first of [
    { draft: 'a', attachmentIds: [] },
    { draft: '', attachmentIds: ['image'] },
  ]) {
    let draft: { draft: string; attachmentIds: string[] } = { draft: '', attachmentIds: [] }
    let changed = () => {}
    const input = {
      getSnapshot: () => draft,
      subscribe: (fn: () => void) => {
        changed = fn
        return () => {
          changed = () => {}
        }
      },
    }
    let choice = 'one'
    const seen: string[] = []
    const stop = followBlankModel(input, () => seen.push(choice))
    changed()
    assert.deepEqual(seen, [])
    draft = first
    changed()
    choice = 'two'
    changed()
    stop()
    changed()
    assert.deepEqual(seen, ['one'])
  }
})

test('explicitly choosing the checked radio by pointer, Enter or Tab also pins a blank default', async () => {
  const { confirmsCurrent } = await import('../src/client/session-submission.ts')
  const row = { matches: (selector: string) => selector.includes('[aria-checked="true"]') }
  const input = {
    getAttribute: () => 'row',
    ownerDocument: { getElementById: () => row },
  } as unknown as Element
  const button = { closest: () => row } as unknown as Element
  assert.equal(confirmsCurrent(button), true)
  assert.equal(confirmsCurrent(input, 'Enter'), true)
  assert.equal(confirmsCurrent(input, 'Tab'), true)
  assert.equal(confirmsCurrent(input, 'ArrowDown'), false)
  assert.equal(confirmsCurrent(input, 'Tab', true), false)
  row.matches = () => false
  assert.equal(confirmsCurrent(button), false)
  assert.equal(confirmsCurrent(input, 'Enter'), false)
})

test('manual delegations keep the draft for attachments, slash commands, references and live steering', async () => {
  let sent = 0
  let abandoned = 0
  const session = {
    beginSubmission: () => ({ requestId: 'one', abandon: () => abandoned++ }),
    prompt: async () => {
      sent++
      return { ok: true }
    },
  } as unknown as ISession
  const warnings: string[] = []
  const release = guardSubmissions(
    session,
    async () => undefined,
    undefined,
    (warning) => warnings.push(warning),
  )
  const chip = '[[bridge-delegate:' + crypto.randomUUID() + ']]'
  const submit = (text: string, attachment = false, mode = 'queue') =>
    session.prompt(
      [{ type: 'text', text: chip + text }, ...(attachment ? [{ type: 'image' }] : [])] as never,
      mode as never,
      undefined,
      session.beginSubmission({} as never).requestId,
    )
  for (const response of [
    await submit(''),
    await submit(' /reset'),
    await submit(' @[session](dsh-session:x)'),
    await submit(' [[bridge-reference:' + crypto.randomUUID() + ']]'),
    await submit(' do', true),
    await submit(' do', false, 'steer'),
  ])
    assert.equal(response.ok, false)
  assert.equal(warnings.length, 6)
  assert.match(warnings[0]!, /纯文本/)
  assert.equal(abandoned, 6)
  assert.equal(sent, 0)
  assert.equal((await submit(' review')).ok, true)
  assert.equal(sent, 1)
  release()
})
test('steering while awaiting approval queues the same prompt and leaves an existing queue row untouched', async () => {
  const calls: string[] = []
  const session = {
    sessionId: 'chat',
    async prompt(_content: unknown, mode: string) {
      calls.push(mode)
      return { ok: true }
    },
    async updateQueue() {
      calls.push('moved')
      return { ok: true }
    },
  } as unknown as ISession
  const notes: string[] = []
  const remove = guardSubmissions(
    session,
    async (_signal, _id, _tokens, draft) => {
      assert.equal(draft?.mode, 'steer')
      return { mode: 'queue', note: '正在审批，已排队' }
    },
    undefined,
    undefined,
    (note) => notes.push(note),
  )
  const reference = '[[bridge-reference:00112233-4455-4677-8899-aabbccddeeff]]'
  assert.equal((await session.prompt([{ type: 'text', text: reference }], 'steer')).ok, false)
  assert.deepEqual(calls, [])
  assert.ok((await session.prompt([{ type: 'text', text: '补充' }], 'steer')).ok)
  await session.updateQueue('item' as never, { kind: 'steer' })
  assert.deepEqual(calls, ['queue'])
  assert.deepEqual(notes, ['正在审批，已排队', '正在审批，已排队'])
  remove()
  await session.updateQueue('item' as never, { kind: 'steer' })
  assert.deepEqual(calls, ['queue', 'moved'])
})

test('a composer wrapped by another plugin keeps one current admission across crossed unloads', async () => {
  const seen: string[] = []
  const input = [
    { type: 'text', text: 'draft' },
    { type: 'image', mimeType: 'image/png', data: 'AA==' },
  ]
  const session = {
    beginSubmission: () => ({ requestId: 'one', abandon: () => seen.push('abandon') }),
    prompt: async (content: unknown) => {
      assert.deepEqual(content, input)
      seen.push('host')
      return { ok: true }
    },
  } as unknown as ISession
  const original = session.prompt
  const submit = () =>
    session.prompt(input as never, 'queue', undefined, session.beginSubmission({} as never).requestId)
  const remove = guardSubmissions(session, async () => 'old')
  const saved = session.prompt
  session.prompt = (...args) => {
    seen.push('other')
    return saved(...args)
  }
  remove()
  assert.ok((await submit()).ok)
  assert.deepEqual(seen.splice(0), ['other', 'host'])
  let ready = true
  const stop = guardSubmissions(session, async () => {
    seen.push('new')
    return ready ? undefined : 'blocked'
  })
  assert.ok((await submit()).ok)
  assert.deepEqual(seen.splice(0), ['other', 'new', 'host'])
  ready = false
  assert.equal((await submit()).ok, false)
  assert.deepEqual(seen.splice(0).sort(), ['abandon', 'new', 'other'])
  session.prompt = saved
  assert.equal((await submit()).ok, false)
  assert.deepEqual(seen.splice(0), ['new', 'abandon'])
  stop()
  assert.equal(session.prompt, original)
})

test('a stale cleanup cannot detach a new registration of the same admission handler', async () => {
  let sent = 0
  const session = {
    beginSubmission: () => ({ requestId: 'same', abandon() {} }),
    prompt: async () => {
      sent++
      return { ok: true }
    },
  } as unknown as ISession
  const check = async () => 'blocked'
  const old = guardSubmissions(session, check)
  const fresh = guardSubmissions(session, check)
  old()
  const result = await session.prompt([{ type: 'text', text: 'draft' }], 'queue')
  assert.equal(result.ok, false)
  assert.equal(sent, 0)
  fresh()
})

test('a pending draft reports admission failure in the current DSH language without another submission', async () => {
  let language = 'en'
  let requests = 0
  const session = {
    prompt: async () => {
      throw Error('must not send')
    },
  } as unknown as ISession
  const release = guardSubmissions(
    session,
    async () => {
      requests++
      return '已取消发送。'
    },
    undefined,
    undefined,
    undefined,
    (reason: string) => (language === 'zh' ? reason : 'Send cancelled.'),
  )
  const first = session.prompt([{ type: 'text', text: '保留' }], 'queue')
  language = 'zh'
  const result = await first
  assert.equal(!result.ok && result.error.message, '已取消发送。')
  language = 'en'
  const second = await session.prompt([{ type: 'text', text: '保留' }], 'queue')
  assert.equal(!second.ok && second.error.message, 'Send cancelled.')
  assert.equal(requests, 2)
  release()
})
