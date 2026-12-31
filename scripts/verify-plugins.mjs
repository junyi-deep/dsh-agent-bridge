import { verifyBridge } from './verify-bridges.mjs'
import { parse } from 'yaml'
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { verifyLifecycle } from './verify-lifecycle.mjs'
import { verifyAcpSettings } from './verify-acp-settings.mjs'
import { verifyAcpClient } from './verify-acp-client.mjs'
const read = (p) => readFileSync(p, 'utf8')
const id = 'agent-bridge'
const root = resolve('dist', id),
  pkg = JSON.parse(read(root + '/package.json'))
const req = createRequire(root + '/package.json')
// The test observer must never become a second shipped plugin, even in a bundle.
for (const path of readdirSync(root, { recursive: true })) {
  assert.doesNotMatch(path, /(^|[/\\])(?:test|fixtures)(?:[/\\]|$)|(?:event|web)-observer/)
  const file = resolve(root, path)
  if (statSync(file).isFile() && /\.(?:[cm]?js|json|ya?ml)$/.test(path))
    assert.doesNotMatch(read(file), /bridge-(?:test-event|web)-observer/, path)
}
// A fresh install must include the same getting-started guide as the project.
const guide = read(root + '/README.md')
assert.equal(guide.trim(), read('README.md').split('## 版本和开发')[0].trim())
for (const link of guide.matchAll(/\]\((docs\/[^)#]+)\)/g))
  assert(read(root + '/' + link[1]).length, link[1])
for (const file of ['LICENSE', 'NOTICE']) assert.equal(read(root + '/' + file), read(file))
assert(guide.includes('默认账号') && guide.includes('高级设置'), 'Account and protocol choices are missing')
const self = await import(pathToFileURL(req.resolve(pkg.name)))
assert.equal(typeof self.apply, 'function')
assert(!self.inject.includes('dshAcp'))
const patch = read(root + '/cordis.patch.yml')
const client = read(root + '/lib/client.js')
assert(!pkg.scripts && !pkg.devDependencies)
for (const entry of Object.keys(pkg.exports))
  assert(existsSync(req.resolve(pkg.name + (entry === '.' ? '' : entry.slice(1)))))
assert(client.includes('__ModuleLoader__'))
assert.equal(self.name, 'dsh-agent-bridge')
assert.deepEqual(parse(patch), [{ insert: [{ id: self.name, name: self.name, config: {} }] }])
assert.deepEqual(Object.keys(pkg.exports).sort(), ['.', './client', './icon', './package.json'])
assert.deepEqual(self.Config({}).agents.get(), {})
const input = {
  agents: {
    broken: { command: 1, env: { TOKEN: 'invalid-entry' } },
    work: { name: 'Work', command: 'codex-acp', runtime: 'codex' },
    home: { name: 'Home', command: 'codex-acp', runtime: 'codex' },
  },
  kernels: { codex: { active: 'default' } },
}
const settings = self.Config(input)
assert.deepEqual(Object.keys(settings.agents.get()), ['work', 'home'])
assert.deepEqual(settings.kernels.get(), input.kernels)
assert.equal(input.agents.broken.env.TOKEN, 'invalid-entry')
assert.deepEqual(Object.keys(self.Config['~standard'].validate(input).value.agents.get()), ['work', 'home'])
assert(read(root + '/lib/host/acp-run.js').length)
const notice = read(root + '/NOTICE')
for (const [name, version] of [['codex-acp', '2.14.1'], ['claude-agent-acp', '0.117.1']]) {
  const path = root + '/lib/bridges/' + name
  assert(read(path + '.js').length)
  assert.match(read(path + '.LICENSE'), /Apache License/)
  assert(notice.includes('@agentclientprotocol/' + name + ' ' + version))
  assert.match(notice, new RegExp('github.com/agentclientprotocol/' + name + '/tree/[0-9a-f]{40}'))
  await verifyBridge(root, name, version)
}
assert(read(root + '/lib/bridges/claude-agent-sdk.LICENSE.md').length)
const fromAdapter = (path) => import(pathToFileURL(root + '/lib/acp/lib/' + path + '.js'))
await verifyAcpSettings(fromAdapter)
const { ACP_SETTINGS_NS } = await fromAdapter('contract/agent-config')
assert.equal(ACP_SETTINGS_NS, self.name)
verifyAcpClient(client, ACP_SETTINGS_NS, pkg.name)
const { RequestError } = await import('@agentclientprotocol/sdk')
const { AcpClientError } = await fromAdapter('protocol/v1/errors')
const { retryableRestoreMessage, retryableRestoreReason } = await fromAdapter(
  'host/composition/profile-recovery',
)
const reason = 'thread_active_writer'
const failure = (code, data) =>
  new AcpClientError('protocol-error', 'setup', {
    cause: new RequestError(code, 'private', data),
  })
const lock = failure(-32600, { reason })
assert.equal(retryableRestoreReason(lock), 'locked')
assert.match(retryableRestoreMessage(lock, 'zh-CN', true), /Codex.*未发送/)
assert.doesNotMatch(retryableRestoreMessage(lock, 'zh-CN', false), /未发送|private/)
assert.equal(retryableRestoreMessage(failure(-32600, {}), 'zh', true), undefined)
assert.equal(
  retryableRestoreReason(
    failure(-32015, { 'cognition.ai/errorKind': 'session_locked', 'cognition.ai/retryable': true }),
  ),
  'locked',
)
assert.match(
  retryableRestoreMessage(failure(-32600, { reason: 'model_provider_mismatch' }), 'zh', true),
  /服务商/,
)
await verifyLifecycle(self)
console.log('Agent Bridge manifest, host configuration, provider isolation and lifecycle verified.')
