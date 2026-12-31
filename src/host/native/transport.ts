import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import type { ChildProcessWithoutNullStreams, spawn as nodeSpawn } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { RequestError } from '@agentclientprotocol/sdk/unstable'

// The Windows resolver understands npm .cmd shims. No user text, credentials,
// workspace paths or MCP endpoints are interpolated into the command.
const spawn: typeof nodeSpawn = createRequire(import.meta.url)('cross-spawn')
export type Packet = Record<string, any>
export const isPacket = (input: unknown): input is Packet =>
  !!input && typeof input === 'object' && !Array.isArray(input)
export const items = (input: unknown): Packet[] => (Array.isArray(input) ? input.filter(isPacket) : [])
export const strings = (input: unknown): string[] =>
  Array.isArray(input) ? input.filter((s): s is string => typeof s === 'string') : []
export const identifier = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 512 && !/[\x00-\x1f\x7f]/.test(s)
export const uuid = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(s)
export const invalid = () =>
  new RequestError(-32602, 'Invalid or unavailable native session, option or input')
export const failed = () =>
  new RequestError(-32603, 'Native operation failed. Inspect the original session before retrying.')

// Never relay a vendor exception, provider payload or stderr across this boundary.
function rejection(error: unknown, restoring?: string) {
  if (!isPacket(error)) return failed()
  let reason = error.data?.reason
  if (restoring) {
    if (error.code === -32600 && error.message === 'thread ' + restoring + ' already has an active writer')
      reason = 'thread_active_writer'
    if (error.data?.type === 'modelProviderNotConfigured') reason = 'model_provider_not_configured'
    if (error.data?.type === 'modelProviderMismatch') reason = 'model_provider_mismatch'
    if (error.data?.type === 'modelProviderPolicyConflict') reason = 'model_provider_policy_conflict'
  }
  if (
    [
      'thread_active_writer',
      'model_provider_mismatch',
      'model_provider_not_configured',
      'model_provider_policy_conflict',
    ].includes(reason)
  )
    return new RequestError(-32600, 'Native thread unavailable', { reason })
  if (error.code === -32000) return new RequestError(-32000, 'Native authentication required')
  return failed()
}

type Pending = ReturnType<typeof Promise.withResolvers<Packet>> & {
  timer: NodeJS.Timeout
  restoring?: string
}
const maximum = 32 * 1024 * 1024

export class NativeProcess {
  private process: ChildProcessWithoutNullStreams
  private pending = new Map<string, Pending>()
  private stopped = false
  private exited: Promise<void>
  constructor(
    cli: string,
    args: string[],
    cwd: string,
    private event: (packet: Packet) => void,
    private onFailure: () => void,
  ) {
    if (!isAbsolute(cli) || !isAbsolute(cwd)) throw invalid()
    const child = (this.process = spawn(cli, args, { cwd, windowsHide: true, stdio: 'pipe' }))
    this.exited = new Promise((resolve) =>
      child.once('close', () => {
        this.close()
        resolve()
      }),
    )
    child.once('error', () => this.close())
    child.stdin.once('error', () => this.close())
    child.stderr.on('error', () => this.close()).resume()
    child.stdout.once('error', () => this.close())
    let buffer = ''
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (this.stopped) return
      buffer += data
      try {
        for (let end; (end = buffer.indexOf('\n')) >= 0;) {
          if (end > maximum) throw failed()
          const line = buffer.slice(0, end).trim()
          buffer = buffer.slice(end + 1)
          if (!line) continue
          const packet = JSON.parse(line)
          if (!isPacket(packet)) throw failed()
          this.receive(packet)
          if (this.stopped) return
        }
        if (buffer.length > maximum) throw failed()
      } catch {
        this.close()
      }
    })
  }
  send(packet: Packet) {
    if (this.stopped) throw failed()
    this.process.stdin.write(JSON.stringify(packet) + '\n')
  }
  rpc(method: string, params: Packet = {}) {
    const id = randomUUID()
    return this.request(id, { method, params, id })
  }
  control(subtype: string, params: Packet = {}) {
    const id = randomUUID()
    return this.request(id, { type: 'control_request', request_id: id, request: { subtype, ...params } })
  }
  private request(id: string, packet: Packet) {
    if (this.pending.size >= 128) throw failed()
    this.send(packet)
    const result = Promise.withResolvers<Packet>()
    const timer = setTimeout(() => {
      if (!packet.method?.endsWith('/list') && packet.method !== 'config/read') return void this.close()
      this.pending.delete(id)
      result.reject(failed())
    }, 24_000)
    this.pending.set(id, {
      ...result,
      timer,
      restoring: packet.method === 'thread/resume' ? packet.params.threadId : undefined,
    })
    return result.promise
  }
  private receive(packet: Packet) {
    const control = packet.type === 'control_response'
    if (!control && (packet.method || packet.id === undefined)) return this.event(packet)
    const id = control ? packet.response?.request_id : packet.id
    const pending = this.pending.get(id)
    if (!pending) return
    this.pending.delete(id)
    clearTimeout(pending.timer)
    if (control ? packet.response.subtype !== 'success' : !!packet.error)
      pending.reject(rejection(packet.error, pending.restoring))
    else pending.resolve((control ? packet.response.response : packet.result) ?? {})
  }
  close() {
    if (!this.stopped) {
      this.stopped = true
      this.onFailure()
      for (const request of this.pending.values()) {
        clearTimeout(request.timer)
        request.reject(failed())
      }
      this.pending.clear()
      this.process.stdin.end()
      const terminate = setTimeout(() => this.process.kill(), 500)
      const force = setTimeout(() => this.process.kill('SIGKILL'), 2500)
      this.exited.then(() => {
        clearTimeout(terminate)
        clearTimeout(force)
      })
    }
    return this.exited
  }
}
