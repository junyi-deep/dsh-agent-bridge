import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = await realpath(await mkdtemp(join(tmpdir(), 'bridge-profile-')))
const moduleURL = new URL('../lib/acp/lib/persistence/sidecar.js', import.meta.url).href
after(() => rm(root, { recursive: true, force: true }))

test('custom ACP names never retain a deleted identity when another registry opens', async () => {
  const { createAcpSidecar } = await import(moduleURL)
  const directory = await mkdtemp(join(root, 'shared-'))
  const custom = ['agy', 'claude-native', 'codex-account-' + randomUUID(), 'custom']
  const original = createAcpSidecar({ root: directory })
  try {
    original.syncProfileInstances(custom)
  } finally {
    original.dispose()
  }
  const reopened = createAcpSidecar({ root: directory })
  try {
    reopened.syncProfileInstances([])
    const next = reopened.syncProfileInstances(custom)
    for (const id of custom) assert.ok(next.get(id), id)
    assert.deepEqual(reopened.syncProfileInstances(custom), next)
  } finally {
    reopened.dispose()
  }
})

test('an unavailable managed CLI keeps the same profile identity when it returns', async () => {
  const { createAcpSidecar } = await import(moduleURL)
  const store = createAcpSidecar({ root: await mkdtemp(join(root, 'offline-')) })
  try {
    const id = 'p-' + randomUUID()
    const original = store.syncProfileInstances([id]).get(id)
    store.syncProfileInstances([])
    assert.equal(store.syncProfileInstances([id]).get(id), original)
  } finally {
    store.dispose()
  }
})
