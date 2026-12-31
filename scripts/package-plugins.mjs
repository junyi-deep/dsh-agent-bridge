// Emit independent, script-free DSH packages. A distribution is always created
// from a fresh, explicit file list, never by copying the development tree.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isBuiltin } from 'node:module'

const root = fileURLToPath(new URL('..', import.meta.url))
const id = 'agent-bridge'
const dir = join(root, 'plugins', id)
const out = join(root, 'dist', id)
const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
const entries = ['host/bridge', 'host/acp-run', 'host/native/index']
await rm(out, { recursive: true, force: true })
await mkdir(join(out, 'lib'), { recursive: true })
for (const file of ['README.md', 'icon.svg', 'cordis.patch.yml']) await cp(join(dir, file), join(out, file))
for (const file of [
  'LICENSE',
  'NOTICE',
  'docs/manager.md',
  'docs/native-protocols.md',
  'docs/threads.md',
  'docs/session-import.md',
  'docs/live-sessions.md',
  'docs/market-integration.md',
])
  await cp(join(root, file), join(out, file))
await writeFile(join(out, 'package.json'), JSON.stringify(pkg, null, 2) + '\n')
await cp(join(root, 'lib', 'bridge-client.js'), join(out, 'lib/client.js'))
for (const dir of ['acp', 'bridges'])
  await cp(join(root, 'lib', dir), join(out, 'lib', dir), {
    recursive: true,
    filter: (path) => !path.endsWith('.d.ts') && !path.endsWith('.map') && !path.endsWith('typert.remote-client.js'),
  })
// Bundle only relative modules. DSH owns the Cordis, Session and schema
// identities. Keep the adapter's package imports and worker URLs intact.
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: entries.map((f) => 'src/' + f + '.ts'),
  outbase: 'src',
  outdir: join(out, 'lib'),
  platform: 'node',
  target: 'node24',
  format: 'esm',
  bundle: true,
  packages: 'external',
  external: ['#bridge-acp*', '#bridge-native'],
  metafile: true,
  legalComments: 'eof',
})
for (const entry of Object.values(metafile.outputs))
  for (const { path, external } of entry.imports) {
    if (!external || isBuiltin(path) || path.startsWith('@deepseek-ai/')) continue
    assert(
      pkg.imports?.[path] || Object.keys(pkg.dependencies).some((d) => path === d || path.startsWith(d + '/')),
      'Unresolved runtime dependency ' + path + ' in ' + pkg.name,
    )
  }
for (const file of [pkg.dsh.bundle.patch, ...Object.values(pkg.exports), ...Object.values(pkg.imports ?? {})])
  assert((await readFile(join(out, file))).length, file)
console.log(pkg.name, pkg.version, '→ dist/' + id)
