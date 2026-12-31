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
      return ready ? undefined : '固定账号已失效'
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
