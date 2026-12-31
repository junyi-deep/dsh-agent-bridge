import { randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { account, type KernelId } from '../shared/manager.ts'

// Only show errors we wrote ourselves. CLI output, paths, HTTP errors and
// validation failures can all include credentials or other private data.
export class ManagerError extends Error {}
export const message = (e: unknown) =>
  e instanceof ManagerError ? e.message : '操作失败，请检查目录权限和本机环境后重试。'
const invalid = '管理目录或安装凭据异常，已停止操作并保留原文件。'

export function managerRoot() {
  const local = process.platform === 'win32' && process.env.LOCALAPPDATA
  return join(local && isAbsolute(local) ? local : join(homedir(), '.local', 'share'), 'dsh-agent-bridge')
}

const stateSchema = z.strictObject({
  revision: z.uuid().optional(),
  installed: z
    .strictObject({ id: z.uuid(), version: z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,10}$/) })
    .optional(),
  route: z.enum(['acp', 'native']),
  active: z.union([z.literal('default'), z.uuid()]),
  accounts: z.array(account).min(1).max(32),
})
export type State = z.infer<typeof stateSchema>

export function directory(path: string, create = false) {
  if (!isAbsolute(path)) throw new ManagerError(invalid)
  if (create) mkdirSync(path, { recursive: true, mode: 0o700 })
  const entry = lstatSync(path, { throwIfNoEntry: false })
  if (!entry) return false
  if (!entry.isDirectory() || (process.getuid && (entry.uid !== process.getuid() || entry.mode & 0o022)))
    throw new ManagerError(invalid)
  return true
}

export function ownedFile(file: string, limit: number, privateOnly = false) {
  const entry = lstatSync(file, { throwIfNoEntry: false })
  if (!entry) return
  if (
    !entry.isFile() ||
    entry.size > limit ||
    entry.nlink !== 1 ||
    (process.getuid && (entry.uid !== process.getuid() || entry.mode & (privateOnly ? 0o077 : 0o022)))
  )
    throw new ManagerError(invalid)
  return readFileSync(file, 'utf8')
}

export function stateFor(root: string, kernel: KernelId): State {
  const raw = directory(root) && ownedFile(join(root, kernel + '.json'), 64 * 1024)
  if (raw === false || raw === undefined)
    return {
      accounts: [{ id: 'default', label: '本机默认', provider: 'default' }],
      active: 'default',
      route: kernel === 'agy' ? 'native' : 'acp',
    }
  const state = stateSchema.parse(JSON.parse(raw))
  const ids = new Set(state.accounts.map((a) => a.id))
  if (
    ids.size !== state.accounts.length ||
    !ids.has(state.active) ||
    !ids.has('default') ||
    state.accounts.some(
      (a) =>
        (a.id === 'default') !== (a.provider === 'default') ||
        (a.provider === 'kimi' || a.provider === 'kimi-global'
          ? !a.model || !a.keyEnv
          : !!a.model || !!a.keyEnv),
    )
  )
    throw new ManagerError(invalid)
  return state
}

// Build a new CLI outside the lock, then compare the state revision before
// publishing. A second DSH profile must not lose a concurrent edit or uninstall
// the other profile's replacement. Never follow a client-provided path.
export function save(root: string, kernel: KernelId, state: State) {
  directory(root, true)
  const lock = join(root, kernel + '.lock')
  const dest = join(root, kernel + '.json')
  const revision = randomUUID()
  const temp = dest + '.' + revision
  const next = stateSchema.parse({ ...state, revision })
  const conflict = '另一处正在管理该内核，请刷新后重试。'
  try {
    writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 })
  } catch {
    throw new ManagerError(conflict)
  }
  try {
    if (stateFor(root, kernel).revision !== state.revision) throw new ManagerError(conflict)
    writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
    renameSync(temp, dest)
  } finally {
    unlinkSync(lock)
  }
}
