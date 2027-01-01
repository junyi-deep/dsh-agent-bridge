import assert from 'node:assert/strict'
import { test } from 'node:test'
import { saveDefaultModel, manageKernel } from '../src/client/settings-actions.ts'

test('a lost save reply verifies both parts of the DSH default, retries reads only and omits transport errors', async () => {
  const target = { provider: 'a', model: 'one' }
  for (const observed of [target, { provider: 'b', model: 'one' }, undefined]) {
    const writes: unknown[] = []
    let reads = 0
    const result = await saveDefaultModel(
      target,
      {
        async setDefault(choice) {
          writes.push(choice)
          throw Error('private: unconfirmed')
        },
      },
      async () => {
        if (++reads === 1 || !observed) throw Error('private: disconnected')
        return { ok: true, value: { default: observed, groups: [], routableProviders: [], failures: [] } }
      },
    )
    assert.deepEqual(writes, [target])
    assert.equal(reads, 2)
    assert.equal(result.status, observed === target ? 'saved' : observed ? 'different' : 'unknown')
    assert.equal(result.catalog?.default, observed)
    assert.doesNotMatch(JSON.stringify(result), /private/)
  }
})

test('a missing installation receipt re-reads the manager without rerunning the installer', async () => {
  const received: unknown[] = []
  const response = await manageKernel(
    { action: 'install', kernel: 'codex' },
    {
      async manage(request) {
        received.push(request)
        if (received.length < 3) throw Error('private')
        return { ok: true, value: { rows: [], discovering: true } }
      },
    },
  )
  assert.equal(response.unconfirmed, true)
  assert.equal(response.view?.discovering, true)
  assert.deepEqual(received, [{ action: 'install', kernel: 'codex' }, { action: 'list' }, { action: 'list' }])
})
