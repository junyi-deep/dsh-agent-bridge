// Exercise a prebuilt Bridge distribution in an isolated local Git repository. The
// public market is left at the currently published versions for local builds.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { marketInstallTarget, parseMarketIndex } from '@deepseek-ai/dsh-plugin-market-index'
import { gitMarketIndexSource } from '@deepseek-ai/dsh-plugin-market-index/source'
const cwd = mkdtempSync(join(tmpdir(), 'bridge-release-check-'))
const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
const scripts = (name) => resolve('scripts', name + '.mjs')
try {
  git('init', '-q')
  for (const name of ['index.json', 'plugins', 'package.json'])
    cpSync(name, join(cwd, name), { recursive: true })
  const pkg = read('plugins/agent-bridge/package.json')
  const out = join(cwd, 'runtime')
  execFileSync(process.execPath, [scripts('export-dist'), out])
  git('read-tree', '--empty')
  git('--work-tree=' + out, 'add', '--force', '--all', '--', '.')
  const tree = git('write-tree')
  assert.equal(git('ls-tree', '--name-only', tree), 'agent-bridge')
  const commit = (message) =>
    git('-c', 'user.name=CI', '-c', 'user.email=ci@example.invalid', 'commit-tree', tree, '-m', message)
  const sha = commit('local-only')
  assert.deepEqual(JSON.parse(git('show', sha + ':agent-bridge/package.json')), pkg)
  const url = pkg.repository.replace(/^github:/, 'https://github.com/')
  const original = read(join(cwd, 'index.json'))
  assert.deepEqual(original.plugins.map((p) => p.name), ['dsh-agent-bridge'])
  const previous = original.plugins[0].versions
  const publish = (ref) => execFileSync(process.execPath, [scripts('update-market'), ref], { cwd, stdio: 'pipe' })
  if (previous[0]?.version !== pkg.version) {
    publish(sha)
    const actual = read(join(cwd, 'index.json'))
    assert.deepEqual(actual.plugins[0].versions.slice(1), previous)
    const [entry] = parseMarketIndex(actual, gitMarketIndexSource(url)).plugins
    assert.equal(entry.versions[0].version, pkg.version)
    assert.equal(entry.versions[0].source.commit, sha)
    const expected = gitMarketIndexSource(url) + '#' + sha + '&path:/agent-bridge'
    assert.equal(marketInstallTarget(pkg.name, entry.versions[0]).spec, expected)
  }
  assert.throws(() => publish(commit('different')), /Already published/)
  console.log('Local Git distribution export and immutable market target checks passed.')
} finally {
  rmSync(cwd, { recursive: true, force: true })
}
