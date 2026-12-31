import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'

// Exercise the functions that actually ship, including any upstream literals
// missed by the transform. No server or real environment values are needed.
export function verifyAcpClient(client, namespace, plugin) {
  const declaration = client.match(/const ACP_SETTINGS_NS = "([^"]+)";/)
  assert.equal(declaration?.[1], namespace)
  assert.match(client, /configForms\.get\(ACP_SETTINGS_NS\)/)
  assert.match(client, /namespaces\.find\(\(\{ ns \}\) => ns === ACP_SETTINGS_NS\)/)
  const start = client.indexOf('function withSavedEnvironment(')
  const end = client.indexOf('function decodeHostVersionMismatch(', start)
  assert(start >= 0 && end > start)
  const project = runInNewContext(
    declaration[0] +
      client.slice(start, end) +
      '\n(snapshot, view) => panelSettingsOf(withSavedEnvironment(snapshot, view))',
  )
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
  for (const other of [undefined, view, { ...keys, ns: 'dsh-acp-adapter' }, { ...keys, revision: 6 }]) {
    const refused = project(saved, other)
    assert.equal(refused.status, 'invalid')
    assert.equal(refused.writable, false)
    assert.equal(Object.keys(refused.agents).length, 0)
  }
  assert.equal(project(snapshot, keys).status, 'invalid')
  assert(client.includes('[data-plugin=\\"' + plugin + '\\"][data-slot=\\"conversation.chat.node\\"]:empty'))
  assert(!client.includes('[data-plugin=\\"@zaimokuza/dsh-acp-adapter\\"]'))
  assert(client.includes('plugin:dsh-acp-adapter/tool-files'))
}
