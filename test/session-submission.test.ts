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
