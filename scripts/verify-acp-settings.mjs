import assert from 'node:assert/strict'

// Exercise the packaged RPC methods. The old adapter may still have an entry
// and even the same revision in a migrated profile. Its settings are separate.
export async function verifyAcpSettings(fromAdapter) {
  const { AcpRemoteService } = await fromAdapter('remote/service')
  const bridge = { options: { id: 'sat-acp', name: 'dsh-agent-bridge/acp' } }
  const old = { options: { id: 'dsh-acp-adapter', name: '@zaimokuza/dsh-acp-adapter' } }
  let selected = bridge
  const settings = {
    writable: true,
    describe(options) {
      assert.deepEqual(options, { redactSecrets: true })
      return [
        { ns: old.options.id, revision: 2 },
        { ns: bridge.options.id, revision: 3 },
      ]
    },
  }
  const saved = { KEEP: 'fixture', REMOVE: 'discard' }
  let current = { agents: { foo: { env: saved } } }
  let edits = 0
  const configEditor = {
    entries: () => [old, selected],
    async edit(entry, change) {
      assert.equal(entry, bridge)
      current = change(current, {})
      edits++
    },
  }
  let reads = 0
  let allowed = true
  const remote = {
    accountUsage: AcpRemoteService.prototype.accountUsage,
    renameAgent: AcpRemoteService.prototype.renameAgent,
    ctx: { get: (name) => ({ configEditor, settings })[name] },
    access: { canManageSettings: () => allowed },
    resolved: { registry: { agents: () => new Map() } },
    accounts: {
      read(id, refresh) {
        assert.equal(id, 'foo')
        assert.equal(refresh, true)
        reads++
        return 'ok'
      },
    },
  }
  const usage = (revision) => remote.accountUsage('foo', true, false, false, revision)
  const rename = (revision) => remote.renameAgent('foo', 'bar', revision, { env: {} }, ['REMOVE'])
  assert.equal(await usage(3), 'ok')
  await assert.rejects(usage(2), /Account configuration changed/)
  await assert.rejects(rename(2), /could not be saved/)
  allowed = false
  await assert.rejects(usage(3), /settings access is required/)
  await assert.rejects(rename(3), /settings access is required/)
  allowed = true
  assert.equal(reads, 1)
  // Neither an unrelated entry with the expected ID nor another profile's
  // entry for this module may receive the opaque environment values.
  selected = { options: { ...bridge.options, name: old.options.name } }
  await assert.rejects(rename(3), /settings are unavailable/)
  selected = { options: { ...bridge.options, id: 'other' } }
  await assert.rejects(rename(3), /settings are unavailable/)
  selected = bridge
  assert.equal(edits, 0)
  assert.equal(await rename(3), undefined)
  assert.equal(edits, 1)
  assert.deepEqual(current, { agents: { bar: { env: { KEEP: 'fixture' } } } })
  assert.equal(saved.REMOVE, 'discard')
}
