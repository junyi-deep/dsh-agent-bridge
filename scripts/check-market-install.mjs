// Exercise the same immutable Git packages as Discover, outside the source
// workspace and without a build or credentials from an existing DSH profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { marketInstallTarget } from '@deepseek-ai/dsh-plugin-market-index'

const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const { plugins } = read('index.json')
assert.deepEqual(plugins.map((p) => p.name), ['dsh-agent-bridge'])
const [bridge] = plugins
assert.ok(bridge?.versions[0], 'Expected Agent Bridge market pins')

// A .cmd shim would parse &path: again. Use the CLI installed by npm -g in
// the Windows workflow and pass the complete Git spec as one argv element.
function windowsPnpm() {
  const active = process.env.npm_execpath
  if (active && /[\\/]pnpm\.[cm]?js$/i.test(active)) return [process.execPath, active]
  const root = execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd', 'root', '-g'], {
    encoding: 'utf8',
  }).trim()
  const dir = join(root, 'pnpm')
  const bin = resolve(dir, read(join(dir, 'package.json')).bin.pnpm)
  if (/\.[cm]?js$/i.test(bin)) return [process.execPath, bin]
  if (existsSync(bin + '.exe')) return [bin + '.exe']
  if (/\.exe$/i.test(bin)) return [bin]
  throw Error('Expected an npm-installed pnpm JavaScript entry or Windows executable')
}
const [command, ...prefix] = process.platform === 'win32' ? windowsPnpm() : ['pnpm']
const cwd = mkdtempSync(join(tmpdir(), 'bridge-market-'))
const profile = join(cwd, 'package.json')
const installed = join(cwd, 'node_modules', bridge.name)
const run = (file, args) => execFileSync(file, args, { cwd, stdio: 'inherit' })
const [latest] = bridge.versions
const { commit, url } = latest.source
const repo = url.slice('https://github.com/'.length)
assert.match(commit, /^[a-f0-9]{40}$/)
const fragment = commit + '&path:/agent-bridge'
const { spec } = marketInstallTarget(bridge.name, latest)
assert.equal(spec, 'git+https://github.com/' + repo + '.git#' + fragment)

function install() {
  console.log('Installing', bridge.name, latest.version, spec)
  run(command, [...prefix, 'add', spec, '--save-exact', '--ignore-scripts'])
  const manifest = read(join(installed, 'package.json'))
  assert.equal(manifest.name, bridge.name)
  assert.equal(manifest.version, latest.version)
  assert.equal(manifest.engines.dsh, latest.engines.dsh)
  assert.equal(manifest.scripts, undefined)
  assert.equal(manifest.devDependencies, undefined)
  const saved = read(profile).dependencies[bridge.name]
  // pnpm may normalize the transport, but the repository and pin must survive.
  const [origin, ...parts] = saved.split('#')
  assert.equal(
    origin
      .replace(/^(?:github:|(?:git\+)?(?:https|ssh):\/\/(?:git@)?github\.com\/|git@github\.com:)/, '')
      .replace(/\.git$/, ''),
    repo,
  )
  assert.deepEqual(parts, [fragment])
  for (const file of [
    manifest.dsh.bundle.patch,
    ...Object.values(manifest.exports),
    ...Object.values(manifest.imports ?? {}),
  ])
    assert.ok(readFileSync(join(installed, file)).length, file)
  return saved
}

function remove() {
  run(command, [...prefix, 'remove', bridge.name])
  assert.equal(read(profile).dependencies?.[bridge.name], undefined)
  assert(!existsSync(installed))
}

try {
  writeFileSync(profile, JSON.stringify({ name: 'bridge-install-test', private: true }))
  writeFileSync(
    join(cwd, 'pnpm-workspace.yaml'),
    'packages:\n  - .\nnodeLinker: hoisted\nautoInstallPeers: false\nignoreScripts: true\n',
  )
  const source = install()
  run(process.execPath, [resolve('scripts/check-claude-handback.mjs'), join(installed, 'lib/acp')])
  remove()
  assert.equal(install(), source)
  remove()
  console.log('Verified fresh install, removal and reinstall of the Bridge market package')
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 4 })
}
