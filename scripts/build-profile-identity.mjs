import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Only Bridge's additional provider IDs get local retirement semantics.
// The factory profiles and ordinary custom ACP IDs keep upstream behavior.
function bridgeProfileId(id) {
  if (id === 'agy' || id === 'claude-native' || id === 'codex-native') return true
  return /^(?:claude|codex)(?:-native)?-account-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
}

// A registry owns its own config snapshot, even when the SQLite store is
// shared. Advance the snapshot only after the sidecar transaction commits.
function bridgeProfileSync(sidecar) {
  let previous = new Set()
  return (ids) => {
    const current = sidecar?.syncProfileInstances(ids, previous) ?? new Map()
    previous = new Set(ids)
    return current
  }
}

function patch(text, marker, replacement) {
  assert.equal(text.split(marker).length, 2, 'Unexpected ACP profile identity hook: ' + marker)
  return text.replace(marker, replacement)
}

export async function buildProfileIdentity(dest) {
  const registry = join(dest, 'lib/host/composition/installed-profile-registry.js')
  const persistence = join(dest, 'lib/persistence/sidecar.js')
  let host = await readFile(registry, 'utf8')
  let source = await readFile(persistence, 'utf8')
  host = patch(
    host,
    'let registeredProfileIds;',
    '$&\n    const syncBridgeProfiles = bridgeProfileSync(sidecar);',
  )
  host = patch(host, 'sidecar?.syncProfileInstances(ids) ?? new Map()', 'syncBridgeProfiles(ids)')
  source = patch(
    source,
    'syncProfileInstances(profileIds) {',
    'syncProfileInstances(profileIds, previous = new Set()) {',
  )
  source = patch(
    source,
    'else if (row.present) {',
    'else if (row.present && (!bridgeProfileId(row.profile_id) || previous.has(row.profile_id))) {',
  )
  await writeFile(
    persistence,
    bridgeProfileId.toString() + '\nexport ' + bridgeProfileSync.toString() + '\n' + source,
  )
  await writeFile(registry, "import { bridgeProfileSync } from '../../persistence/sidecar.js';\n" + host)
}
