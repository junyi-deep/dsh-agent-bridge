import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const { buildProfileIdentity } = await import(
  new URL('../scripts/build-profile-identity.mjs', import.meta.url).href
)
const reference = import.meta.resolve('@zaimokuza/dsh-acp-adapter/package.json')
const root = await realpath(await mkdtemp(join(tmpdir(), 'bridge-profile-')))
const moduleURL = pathToFileURL(join(root, 'lib/persistence/sidecar.js')).href

before(async () => {
  await writeFile(join(root, 'package.json'), '{"type":"module"}')
  await cp(join(dirname(fileURLToPath(reference)), 'lib'), join(root, 'lib'), {
    recursive: true,
    filter: (file) => !file.endsWith('.map') && !file.endsWith('.d.ts'),
  })
  await buildProfileIdentity(root)
  const registry = await readFile(join(root, 'lib/host/composition/installed-profile-registry.js'), 'utf8')
  assert.match(registry, /const syncBridgeProfiles = bridgeProfileSync\(sidecar\);/)
  assert.match(registry, /profileInstances = syncBridgeProfiles\(ids\);/)
  const base = pathToFileURL(root).href + '/'
  const hooks = registerHooks({
    resolve(name, meta, next) {
      if (
        meta.parentURL?.startsWith(base) &&
        !name.startsWith('.') &&
        !name.startsWith('node:') &&
        !name.startsWith('file:')
      )
        return next(name, { ...meta, parentURL: reference })
      return next(name, meta)
    },
  })
  try {
    await import(moduleURL)
  } finally {
    hooks.deregister()
  }
})
after(() => rm(root, { recursive: true, force: true }))

const defaults = ['claude', 'codex', 'opencode', 'pi']
const managed = [
  'agy',
  'claude-native',
  'codex-native',
  'claude-account-' + randomUUID(),
  'codex-account-' + randomUUID(),
  'claude-native-account-' + randomUUID(),
  'codex-native-account-' + randomUUID(),
]
const custom = ['claude-native-extra', 'codex-account-local', 'agy-custom', 'custom']

test('A → B → A preserves managed profile identities in the same sidecar, including after an explicit rotation', async () => {
  const { createAcpSidecar, bridgeProfileSync } = await import(moduleURL)
  const directory = await mkdtemp(join(root, 'shared-'))
  const registry = () => {
    const store = createAcpSidecar({ root: directory })
    return { sync: bridgeProfileSync(store), close: () => store.dispose() }
  }
  const rows = () => {
    const db = new DatabaseSync(join(directory, 'sidecar.sqlite'), { readOnly: true })
    try {
      return new Map(
        db
          .prepare('SELECT profile_id, present, incarnation FROM profile_instances')
          .all()
          .map((row) => [row.profile_id, row]),
      )
    } finally {
      db.close()
    }
  }
  const a = registry()
  try {
    a.sync(defaults)
    a.sync([...defaults, ...managed, ...custom])
  } finally {
    a.close()
  }
  const initial = rows()
  const b = registry()
  try {
    b.sync(defaults)
    b.sync([...defaults, 'unrelated'])
    b.sync(defaults)
  } finally {
    b.close()
  }
  const afterB = rows()
  for (const id of managed) {
    assert.equal(initial.get(id)?.present, 1)
    assert.deepEqual(afterB.get(id), initial.get(id), id)
  }
  for (const id of custom) assert.equal(afterB.get(id)?.present, 0)
  const reopened = registry()
  try {
    const original = reopened.sync([...defaults, ...managed])
    for (const id of managed) assert.equal(original.has(id), false)
    // Only a successful same-registry transition can retire a managed ID.
    reopened.sync(defaults)
    for (const id of managed) assert.equal(rows().get(id)?.present, 0)
    const rotated = reopened.sync([...defaults, ...managed])
    for (const id of managed) assert.ok(rotated.get(id))
    const concurrent = registry()
    try {
      concurrent.sync(defaults)
      concurrent.sync([...defaults, 'other'])
    } finally {
      concurrent.close()
    }
    for (const id of managed) {
      assert.equal(rows().get(id)?.present, 1)
      assert.equal(rows().get(id)?.incarnation, rotated.get(id))
    }
  } finally {
    reopened.close()
  }
})

test('a failed sidecar commit does not replace the last known profile list', async () => {
  const { bridgeProfileSync } = await import(moduleURL)
  const prior: string[][] = []
  const sync = bridgeProfileSync({
    syncProfileInstances(_ids: string[], previous: Set<string>) {
      prior.push([...previous])
      if (prior.length === 2) throw Error('simulated rollback')
      return new Map()
    },
  })
  sync(['claude-native'])
  assert.throws(() => sync([]), /rollback/)
  sync([])
  assert.deepEqual(prior, [[], ['claude-native'], ['claude-native']])
})
