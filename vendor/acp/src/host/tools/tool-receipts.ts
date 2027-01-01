import { randomUUID } from 'node:crypto'
import { plainToolRecord } from '../../agents/mcp-tool.ts'

// Only local presentation code can attach this property. Never trust a host
// ID or origin supplied by a peer. Receipts confer no authority to execute.
export const observedMcp = Symbol('observedMcp')
export type McpObservation = { hostCallId?: string; hostResult?: 'completed' | 'failed' }

/** One receipt per completed host dispatch, scoped to one live MCP prompt. */
export class ToolReceipts {
  private issued = new Map<string, { name: string; hostCallId: string; hostResult: 'completed' | 'failed' }>()
  private calls = new Map<string, ({ name: string } & McpObservation) | null>()

  clear() {
    this.issued.clear()
    this.calls.clear()
  }

  issue(name: string, hostCallId: string, failed: boolean) {
    const nonce = randomUUID()
    this.issued.set(nonce, { name, hostCallId, hostResult: failed ? 'failed' : 'completed' })
    return { 'dsh/call': nonce }
  }

  observe(id: string, name: string | null | undefined, raw: unknown): McpObservation | undefined {
    const prior = this.calls.get(id)
    if (!id || prior === null) return
    if (name === null || (prior && name !== undefined && name !== prior.name)) {
      this.calls.set(id, null)
      return
    }
    if (!prior && !name) return
    const call = prior ?? { name: name! }
    this.calls.set(id, call)
    const payload = plainToolRecord(raw)
    const result = payload?.error === null ? plainToolRecord(payload.result) : payload
    const nonce = plainToolRecord(result?._meta)?.['dsh/call']
    if (!call.hostCallId && typeof nonce === 'string') {
      const issued = this.issued.get(nonce)
      if (issued?.name === call.name) {
        this.issued.delete(nonce)
        call.hostCallId = issued.hostCallId
        call.hostResult = issued.hostResult
      }
    }
    return call.hostCallId && call.hostResult ? { hostCallId: call.hostCallId, hostResult: call.hostResult } : {}
  }
}
