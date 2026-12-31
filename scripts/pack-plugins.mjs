import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

if (process.argv[2] && process.argv[2] !== 'agent-bridge') throw Error('Expected agent-bridge')
const cwd = resolve('dist/agent-bridge')
const args = ['pack', '--ignore-scripts', '--json', '--pack-destination', '..']
const output =
  process.platform === 'win32'
    ? execFileSync('cmd.exe', ['/d', '/c', 'npm.cmd', ...args], { cwd })
    : execFileSync('npm', args, { cwd })
const [archive] = Object.values(JSON.parse(output))
assert.equal(archive.name, 'dsh-agent-bridge')
const files = new Set(archive.files.map(({ path }) => path.replaceAll('\\', '/')))
const pkg = JSON.parse(readFileSync(resolve(cwd, 'package.json'), 'utf8'))
for (const file of [
  'LICENSE',
  'NOTICE',
  'lib/acp/LICENSE',
  'lib/bridges/claude-agent-acp.LICENSE',
  'lib/bridges/claude-agent-sdk.LICENSE.md',
  'lib/bridges/codex-acp.LICENSE',
  'lib/bridges/claude-agent-acp.js',
  'lib/bridges/codex-acp.js',
  'README.md',
  pkg.dsh.bundle.patch,
  ...Object.values(pkg.exports),
  ...Object.values(pkg.imports),
])
  assert(files.has(file.replace(/^\.\//, '')), 'Missing from archive: ' + file)
for (const path of files) {
  assert.doesNotMatch(path, /(^|\/)(?:node_modules|test|fixtures|scripts)(?:\/|$)|(?:event|web)-observer/)
  assert(pkg.files.includes(path.split('/')[0]) || path === 'package.json', path)
}
const file = resolve('dist', archive.filename)
console.log(createHash('sha256').update(readFileSync(file)).digest('hex'), file)
