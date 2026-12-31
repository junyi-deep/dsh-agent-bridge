import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const adapter = import.meta.resolve('@zaimokuza/dsh-acp-adapter/package.json')
const load = (path: string) => import(new URL('lib/' + path + '.js', adapter).href)
const { journalOwner } = await import(new URL('../scripts/kernel-activity.mjs', import.meta.url).href)

test('activity window between parking a text-only turn and the next session/new retains verified read access only', async (t) => {
  const { createAcpSidecar } = await load('persistence/sidecar')
  const { RemoteAccess } = await load('remote/access')
  const { SessionJournal } = await load('remote/journal')
  const root = await mkdtemp(join(tmpdir(), 'switch-activity-'))
  const store = createAcpSidecar({ root })
  t.after(async () => {
    store.dispose()
    await rm(root, { recursive: true, force: true })
  })
  const sid = 'text-only'
  const provider = 'acp-one'
  const profileId = 'one'
  await store.append(sid, {
    kind: 'binding',
    data: {
      provider,
      profileId,
      agentSessionId: 'native-one',
      workspaceId: 'ws',
      executionHost: 'local',
      canonicalCwd: root,
      launchFingerprint: { profileId, command: 'bridge', args: [profileId], envKeys: [] },
      agent: { name: profileId },
      protocolVersion: 1,
      capabilityHash: 'hash',
      configHash: 'config',
      generation: 1,
      bindingEpoch: 1,
      committedPromptOrdinal: 1,
      historyBaseSeq: 0,
      establishedAt: 1000,
      dshCommittedSeq: 4,
    },
  })
  let readable = true
  const ctx = { invocation: {}, get: () => ({ allows: ({ id }: { id: string }) => readable && id === sid }) }
  const gate = (id: string) => journalOwner(store, id)
  const timeline = {
    currentPage: store.activityCurrentPage.bind(store),
    head: store.activityHead.bind(store),
  }
  const page = (owner: string, verify = gate) =>
    new SessionJournal({ activityTimeline: timeline }, new RemoteAccess(ctx, verify)).activityCurrentPage(
      sid,
      {
        ownerDshSessionId: owner,
        promptAnchorMessageId: 'second-input',
      },
    )
  assert.deepEqual((await page(sid)).activities, [])
  const db = store.ensureDb()
  const binding = db.prepare('SELECT * FROM bindings WHERE dsh_session_id=?').get(sid)
  // Exactly the unbound interval: no rows for the first turn, one dormant
  // binding and one newly selected profile without its first remote thread.
  db.exec(`CREATE TABLE bridge_kernel_slots (sid,workspace,provider,route,native_id,left_at,payload);
    INSERT INTO bridge_kernel_slots VALUES ('text-only','ws','acp-two','acp-two',NULL,NULL,NULL);
    DELETE FROM bindings;`)
  const insert = db.prepare(
    "INSERT INTO bridge_kernel_slots VALUES (?,'ws','acp-one','acp-one','native-one',4,?)",
  )
  assert.equal(await gate(sid), false)
  insert.run(sid, JSON.stringify({ bindings: binding }))
  await assert.rejects(page(sid, store.hasDurableActivityOwner.bind(store)), /not authorized/)
  assert.deepEqual((await page(sid)).activities, [])
  assert.equal(await store.readLatestBinding(sid), undefined)
  assert.equal(await gate('unrelated'), false)
  await assert.rejects(page('unrelated'), /not authorized/)
  readable = false
  await assert.rejects(page(sid), /not authorized/)
  readable = true
  db.exec("UPDATE bridge_kernel_slots SET workspace='foreign' WHERE left_at IS NULL")
  assert.equal(await gate(sid), false)
  db.exec("UPDATE bridge_kernel_slots SET workspace='ws'; DELETE FROM audit")
  assert.equal(await gate(sid), false)
  await assert.rejects(page(sid), /not authorized/)
})
