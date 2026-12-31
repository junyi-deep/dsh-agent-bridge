// The development dependencies are immutable upstream TypeScript snapshots.
// pnpm applies our source patches before either entry point is bundled.
import { copyFile, mkdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const dest = 'lib/bridges'
await mkdir(dest, { recursive: true })
for (const name of ['codex-acp', 'claude-agent-acp']) {
  const manifest = require.resolve('@agentclientprotocol/' + name + '/package.json')
  const root = dirname(manifest)
  await copyFile(join(root, 'LICENSE'), join(dest, name + '.LICENSE'))
  if (name === 'claude-agent-acp') {
    const sdk = createRequire(manifest).resolve('@anthropic-ai/claude-agent-sdk')
    await copyFile(join(dirname(sdk), 'LICENSE.md'), join(dest, 'claude-agent-sdk.LICENSE.md'))
  }
  await build({
    entryPoints: [join(root, 'src/index.ts')],
    outfile: join(dest, name + '.js'),
    platform: 'node',
    target: 'node24',
    format: 'esm',
    bundle: true,
    legalComments: 'eof',
    alias: {
      'dsh-bridge/resources': resolve('scripts/acp-resources.mjs'),
      'dsh-bridge/claude-errors': resolve('scripts/claude-api-error.mjs'),
    },
    banner: {
      js: "import {createRequire as createBridgeRequire} from 'node:module'; const require = createBridgeRequire(import.meta.url);",
    },
  })
}
