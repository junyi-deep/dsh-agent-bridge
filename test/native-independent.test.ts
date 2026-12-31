import { test } from 'node:test'
import { registerHooks } from 'node:module'
import assert from 'node:assert/strict'

test('a native-only host starts without loading any ACP SDK or agent executable', async () => {
  const attempts: string[] = []
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name.startsWith('@agentclientprotocol/')) {
        attempts.push(name)
        throw new Error('ACP is unavailable')
      }
      return next(name, context)
    },
  })
  try {
    await import('../src/host/bridge.ts')
    assert.deepEqual(attempts, [])
  } finally {
    hooks.deregister()
  }
})
