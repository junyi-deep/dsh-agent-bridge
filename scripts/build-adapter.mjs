// The runtime uses import.meta.url to find its registry and workers. Preserve
// their paths. Bundle only the schema and redaction dependencies, which a
// headless DSH host may not supply. DSH must supply the Session constructor.
import { build } from 'esbuild'
import { cp, readFile, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const schema = require.resolve('@deepseek-ai/schemastery/package.json')
const cosmokit = createRequire(schema).resolve('@deepseek-ai/cosmokit/package.json')
const scanner = require.resolve('@deepseek-ai/dsh-util-text-secrets/package.json')
for (const [name, deps] of [
  ['contract/redaction', [scanner]],
  ['host/composition/config-schema', [schema, cosmokit]],
]) {
  const notices = await Promise.all(deps.map((file) => readFile(join(dirname(file), 'LICENSE'), 'utf8')))
  await build({
    entryPoints: ['vendor/acp/src/' + name + '.ts'],
    outfile: 'lib/acp/lib/' + name + '.js',
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    banner: { js: notices.map((license) => '/*! ' + license + '*/').join('\n') },
  })
}
for (const item of ['assets', 'LICENSE']) await cp('vendor/acp/' + item, 'lib/acp/' + item, { recursive: true })
await rm('lib/acp/lib/client', { recursive: true, force: true })
