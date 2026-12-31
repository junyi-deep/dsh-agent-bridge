import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, relative, sep } from 'node:path'
import { build } from 'esbuild'
import { transform } from 'lightningcss'

const require = createRequire(import.meta.url)
const scanner = require.resolve('@deepseek-ai/dsh-util-text-secrets/package.json')
const license = await readFile(dirname(scanner) + '/LICENSE', 'utf8')
const modules = new Map()
await mkdir('lib', { recursive: true })
const id = 'agent-bridge'
const pkg = require('../plugins/' + id + '/package.json')

const result = await build({
  entryPoints: ['src/client/bridge.tsx'],
  bundle: true,
  inject: ['vendor/acp/client.ts'],
  plugins: [
    {
      name: 'dsh-stylesheets',
      setup(builder) {
        builder.onLoad({ filter: /\.module\.css$/ }, async ({ path }) => {
          const filename = relative(process.cwd(), path).split(sep).join('/')
          const { code, exports } = transform({
            filename,
            code: await readFile(path),
            cssModules: { pattern: '[hash]_[local]' },
            minify: true,
          })
          modules.set(filename, code.toString())
          const classes = Object.fromEntries(Object.entries(exports ?? {}).map(([local, item]) => [local, item.name]))
          return { contents: JSON.stringify(classes), loader: 'json' }
        })
      },
    },
  ],
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  minify: true,
  define: {
    'process.env.NODE_ENV': '"production"',
    __DSH_ACP_ADAPTER_VERSION__: JSON.stringify(pkg.version),
    __BRIDGE_UI__: 'true',
  },
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    'zod',
    '@deepseek-ai/cordis',
    '@deepseek-ai/dsh-client-store',
    '@deepseek-ai/dsh-client-ui-slots',
    '@deepseek-ai/dsh-client-ui-primitives',
    ...pkg.dsh.client.external,
  ],
})
const [script] = result.outputFiles
const stylesheets = ['bridge', 'history', 'threads', 'native-session', 'management']
const styles = (
  await Promise.all(['controls', ...stylesheets].map((name) => readFile('src/client/' + name + '.css', 'utf8')))
).join('\n')
// Both clients may be loaded in either order, even at different versions.
// Give their shared control roots, portal nodes and animations distinct names.
const css = styles
  .replace(
    /\.sat(?:-(?:home-head|home-search|home-actions|home|frame|agent-choice|choice-hint|sidebar-tip))?(?![\w-])/g,
    (selector) => selector.replace('.sat', '.sab'),
  )
  .replace(/\bsat-(show|spin|tip-in)\b/g, 'sab-$1')
modules.set('src/client/' + id + '.css', css)
const resources = [...modules]
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  .map(([path, text]) => JSON.stringify(path) + ': { text: () => ' + JSON.stringify(text) + ' }')
await writeFile(
  'lib/bridge-client.js',
  `(() => {
/*! @deepseek-ai/dsh-util-text-secrets
${license}*/
window.__ModuleLoader__.load({
  id: ${JSON.stringify(pkg.name)},
  factory(require) {
    const module = { exports: {} };
${script.text}
    return module.exports;
  },
  meta: () => ({ stylesheets: { ${resources.join(',')} } }),
});
})();\n`,
)
console.log('Built client', pkg.name, pkg.version)
