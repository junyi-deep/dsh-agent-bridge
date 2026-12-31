import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { panelSettingsOf, withSavedEnvironment, ACP_SETTINGS_NS } from '../vendor/acp/src/client/data/logic.ts'

// Load the published module exactly as DSH does and check style ownership.
// Validate the browser's read projection against matching and stale secrets.
export function verifyAcpClient(client, namespace, plugin) {
  const loaded = []
  runInNewContext(client, { window: { __ModuleLoader__: { load: (entry) => loaded.push(entry) } } })
  assert.deepEqual(
    loaded.map((entry) => entry.id),
    [plugin],
  )
  const styles = Object.values(loaded[0].meta().stylesheets)
    .map((sheet) => sheet.text())
    .join('\n')
  assert(styles.replaceAll('"', '').includes('[data-plugin=' + plugin + '][data-slot=conversation.chat.node]:empty'))
  assert.equal(ACP_SETTINGS_NS, namespace)
  const project = (snapshot, view) => panelSettingsOf(withSavedEnvironment(snapshot, view))
  const snapshot = {
    status: 'ready',
    writable: true,
    revision: 7,
    value: {
      agents: { lab: { name: 'Example', command: 'example', env: {} } },
    },
  }
  const view = { ns: namespace, revision: 7, secrets: [] }
  const valid = project(snapshot, view)
  assert.equal(valid.status, 'ready')
  assert.equal(valid.writable, true)
  assert.equal(valid.agents.lab.name, 'Example')

  const keys = {
    ...view,
    secrets: [{ path: ['agents', 'lab', 'env', 'LAB_KEY'], set: true }],
  }
  const saved = {
    ...snapshot,
    value: {
      ...snapshot.value,
      accountPolicies: { lab: { envRevision: 'rev', query: true } },
    },
  }
  const joined = project(saved, keys)
  assert.equal(joined.status, 'ready')
  assert.equal(joined.agents.lab.savedEnv.keys.join(','), 'LAB_KEY')
  assert.equal(joined.agents.lab.savedEnv.revision, 'rev')
  assert.equal(joined.agents.lab.accountPolicy.query, true)
  assert.equal(Object.keys(joined.agents.lab.env).length, 0)
  for (const other of [undefined, view, { ...keys, ns: 'another-plugin' }, { ...keys, revision: 6 }]) {
    const refused = project(saved, other)
    assert.equal(refused.status, 'invalid')
    assert.equal(refused.writable, false)
    assert.equal(Object.keys(refused.agents).length, 0)
  }
  assert.equal(project(snapshot, keys).status, 'invalid')
}
