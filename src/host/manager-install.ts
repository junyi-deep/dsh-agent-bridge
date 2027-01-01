import { createHash, randomUUID } from 'node:crypto'
import {
  accessSync,
  constants,
  createWriteStream,
  lstatSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { chmod, rename, rm, unlink } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { KernelId } from '../shared/manager.ts'
import { findCli } from './local-agents.ts'
import { childEnvironment, cliVersion, external, run } from './manager-process.ts'
import { directory, ManagerError, ownedFile, save, stateFor, type State } from './manager-store.ts'

const windows = process.platform === 'win32'
let linuxMusl: boolean | undefined
function muslLinux() {
  if (process.platform !== 'linux') return false
  return (linuxMusl ??= !(process.report.getReport() as { header: { glibcVersionRuntime?: string } }).header
    .glibcVersionRuntime)
}
const unsupported = '此内核暂不支持当前系统或 CPU 架构。'
const invalid = '无法验证托管安装目录，已保留原文件。'
const marker = '.dsh-agent-bridge'
const binary = (name: string) => (windows ? name + '.exe' : name)

function platformPackage(kernel: KernelId) {
  const os = process.platform
  const arch = process.arch
  if (!['linux', 'darwin', 'win32'].includes(os) || !['arm64', 'x64'].includes(arch))
    throw new ManagerError(unsupported)
  if (kernel === 'agy') {
    if (muslLinux()) throw new ManagerError('Antigravity CLI 需要 glibc 版本的 Linux。')
    return { entry: binary('agy') }
  }
  const musl = muslLinux() ? '-musl' : ''
  if (kernel === 'claude') {
    const pkg = '@anthropic-ai/claude-code-' + os + '-' + arch + musl
    return { pkg, entry: join('node_modules', pkg, binary('claude')) }
  }
  if (kernel === 'opencode') {
    // The baseline build also runs on pre-AVX2 x86_64 hosts.
    const pkg =
      'opencode-' + (windows ? 'windows' : os) + '-' + arch + (arch === 'x64' ? '-baseline' : '') + musl
    return { pkg, entry: join('node_modules', pkg, 'bin', binary('opencode')) }
  }
  if (kernel === 'pi')
    return {
      pkg: '@earendil-works/pi-coding-agent',
      entry: join('node_modules', '.bin', windows ? 'pi.cmd' : 'pi'),
    }
  const target =
    (arch === 'arm64' ? 'aarch64' : 'x86_64') +
    '-' +
    (windows ? 'pc-windows-msvc' : os === 'darwin' ? 'apple-darwin' : 'unknown-linux-musl')
  return {
    pkg: '@openai/codex',
    entry: join(
      'node_modules',
      '@openai',
      'codex-' + os + '-' + arch,
      'vendor',
      target,
      'bin',
      binary('codex'),
    ),
  }
}

function versionDir(root: string, kernel: KernelId, id: string, create = false) {
  const dir = join(root, 'cli', kernel)
  for (const path of [root, join(root, 'cli'), dir])
    if (!directory(path, create)) throw new ManagerError(invalid)
  const version = join(dir, id)
  if (create) mkdirSync(version, { mode: 0o700 })
  if (!directory(version)) throw new ManagerError(invalid)
  return version
}
function verifyEntry(kernel: KernelId, path: string) {
  const file = join(path, platformPackage(kernel).entry)
  const rel = relative(realpathSync(path), realpathSync(file))
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !lstatSync(realpathSync(file)).isFile())
    throw new ManagerError(invalid)
  accessSync(file, constants.X_OK)
  return file
}
function ownedDir(root: string, kernel: KernelId, id: string) {
  const dir = versionDir(root, kernel, id)
  if (ownedFile(join(dir, marker), 128) !== kernel + '/' + id) throw new ManagerError(invalid)
  return dir
}
// A missing entry in a verified generation can be repaired via Update.
// A missing or invalid receipt never confers ownership or deletion rights.
export function inspectInstallation(root: string, kernel: KernelId, state: State) {
  if (!state.installed) return
  const dir = ownedDir(root, kernel, state.installed.id)
  try {
    verifyEntry(kernel, dir)
    return 'ready'
  } catch (e) {
    if (['ENOENT', 'EACCES', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return 'repair'
    throw e
  }
}
export function managedCli(root: string, kernel: KernelId, state: State) {
  return state.installed && verifyEntry(kernel, ownedDir(root, kernel, state.installed.id))
}

// Follow the official installer manifest without executing a downloaded
// shell script, invoking "agy install", or writing global PATH and dotfiles.
export async function installAgy(dir: string, env: NodeJS.ProcessEnv, stop: AbortSignal) {
  const platform =
    (windows ? 'windows' : process.platform) + '_' + (process.arch === 'x64' ? 'amd64' : 'arm64')
  const base = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/'
  const signal = AbortSignal.any([stop, AbortSignal.timeout(300000)])
  const options = { redirect: 'error', signal } as const
  const response = await fetch(base + platform + '.json', options)
  if (!response.ok) throw new ManagerError('无法获取 Google 发布清单，请检查网络后重试。')
  const { url, sha512 } = (await response.json()) as { url: unknown; sha512: unknown }
  if (
    typeof url !== 'string' ||
    !/^https:\/\/storage\.googleapis\.com\/antigravity-public\/antigravity-cli\/[a-z0-9._/-]+$/i.test(url) ||
    url.includes('..') ||
    typeof sha512 !== 'string' ||
    !/^[0-9a-f]{128}$/i.test(sha512)
  )
    throw new ManagerError('Google 发布清单校验失败。')
  const payload = await fetch(url, options)
  if (!payload.ok || !payload.body) throw new ManagerError('下载 Google 发布包失败。')
  const file = join(dir, 'download')
  const hash = createHash('sha512')
  let size = 0
  async function* chunks() {
    for await (const chunk of payload.body!) {
      size += chunk.byteLength
      if (size > 1024 * 1024 * 1024) throw new ManagerError('安装包体积超出限制。')
      hash.update(chunk)
      yield chunk
    }
  }
  await pipeline(chunks(), createWriteStream(file, { flags: 'wx', mode: 0o600 }), { signal })
  if (hash.digest('hex') !== sha512.toLowerCase())
    throw new ManagerError('安装包 SHA-512 与官方清单不符，已停止安装。')
  const target = join(dir, binary('agy'))
  if (url.endsWith('.tar.gz') && !windows) {
    const result = await run('/usr/bin/tar', ['-xzf', 'download', 'antigravity'], dir, env, signal, 60000)
    if (result.code !== 0 || !lstatSync(join(dir, 'antigravity')).isFile())
      throw new ManagerError('无法解压 Google 发布包。')
    await rename(join(dir, 'antigravity'), target)
    await unlink(file)
  } else await rename(file, target)
  if (!windows) await chmod(target, 0o700)
}

async function installPackage(pkg: string, dir: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const npm = await findCli({ cli: 'npm' }, {}, env)
  const tool = npm ?? (await findCli({ cli: 'pnpm' }, {}, env))
  if (!tool) throw new ManagerError('未找到 npm 或 pnpm。请安装 Node.js 并重启 DSH 后重试。')
  writeFileSync(join(dir, 'package.json'), '{"private":true}', { flag: 'wx' })
  const args = npm
    ? [
        'install',
        '--prefix=.',
        '--no-global',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--include=optional',
        '--no-progress',
      ]
    : ['add', '--ignore-workspace', '--ignore-scripts', '--config.node-linker=hoisted']
  const { code, text } = await run(tool, [...args, pkg + '@latest'], dir, env, signal, 300000)
  if (code !== 0) {
    if (/ENOSPC/.test(text)) throw new ManagerError('磁盘空间不足，请清理后重试。')
    if (/EACCES|EPERM/.test(text)) throw new ManagerError('缺少安装目录或缓存目录权限。')
    if (/ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ECONN/.test(text))
      throw new ManagerError('连接软件源失败，请检查网络或代理设置。')
    throw new ManagerError('软件包安装失败，请检查 npm 软件源、系统兼容性和磁盘空间。')
  }
}

export async function changeInstallation(
  root: string,
  kernel: KernelId,
  action: 'install' | 'update' | 'rollback' | 'uninstall',
  host: NodeJS.ProcessEnv,
  signal: AbortSignal,
  beforePublish?: (kernel: KernelId) => void,
  state = stateFor(root, kernel),
  verify?: (bin: string) => Promise<void>,
) {
  const prior = state.installed
  const previous = prior && ownedDir(root, kernel, prior.id)
  if (action === 'install' ? previous || (await external(kernel, host)) : !previous)
    throw new ManagerError('仅能安装缺失的 CLI，更新与卸载仅限 Bridge 托管安装。')
  signal.throwIfAborted()
  function publish() {
    signal.throwIfAborted()
    if (prior) {
      try {
        beforePublish?.(kernel)
      } catch {
        throw new ManagerError('请等待正在运行的会话和审批结束后再操作。')
      }
      ownedDir(root, kernel, prior.id)
    }
    save(root, kernel, state)
  }
  const old = state.rollback
  const recoverable = prior && inspectInstallation(root, kernel, state) === 'ready'
  if (action === 'rollback') {
    if (!old || old.id === prior?.id) throw new ManagerError('没有可用的回退版本。')
    const bin = verifyEntry(kernel, ownedDir(root, kernel, old.id))
    await verify?.(bin)
    state.installed = old
    state.rollback = recoverable ? prior : undefined
    publish()
    return
  }
  if (action === 'uninstall') {
    delete state.installed
    delete state.rollback
    state.externalPending = true
    publish()
  } else {
    const plan = platformPackage(kernel)
    const id = randomUUID()
    const dir = versionDir(root, kernel, id, true)
    try {
      const env = childEnvironment(host)
      for (const name of Object.keys(env))
        if (
          /^(ANTHROPIC_|OPENAI_|KIMI_|CLAUDE_CODE_OAUTH|CODEX_(API_KEY|AUTH|ACCESS_TOKEN)|GEMINI_API_KEY)/i.test(
            name,
          )
        )
          delete env[name]
      if (!windows && host === process.env)
        env.PATH = [env.PATH, '/opt/homebrew/bin', '/usr/local/bin', join(env.HOME || '/', '.local', 'bin')]
          .filter(Boolean)
          .join(':')
      if (plan.pkg) await installPackage(plan.pkg, dir, env, signal)
      else await installAgy(dir, env, signal)
      const bin = verifyEntry(kernel, dir)
      const version = await cliVersion(bin, dir, env, signal)
      signal.throwIfAborted()
      if (action === 'install' && (await external(kernel, host)))
        throw new ManagerError('已发现外部安装，取消托管。')
      signal.throwIfAborted()
      writeFileSync(join(dir, marker), kernel + '/' + id, { mode: 0o600, flag: 'wx' })
      if (action === 'update') await verify?.(bin)
      if (recoverable) state.rollback = prior
      delete state.externalPending
      state.installed = { id, version }
      publish()
    } catch (e) {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
      if (!(e instanceof ManagerError) && kernel === 'agy')
        throw new ManagerError('无法下载或验证 Google 发布包，请检查网络连接。')
      throw e
    }
  }
  for (const retired of [prior, old]) {
    if (!retired || retired.id === state.rollback?.id || retired.id === state.installed?.id) continue
    // Keep user accounts outside of cli/. Recheck ownership just before
    // removal; if Windows has a live handle, leave the retired files alone.
    try {
      await rm(ownedDir(root, kernel, retired.id), { recursive: true, maxRetries: 2 })
    } catch {
      return '内核已切换。旧版本目录被占用或归属已变化，保留原文件。'
    }
  }
}
