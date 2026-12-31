import { createRequire } from 'node:module'
import type { RequestError } from '@agentclientprotocol/sdk/unstable'

// Only an ACP transport or an ACP-specific provider decoder may load the SDK.
// Node 24 can require the SDK's synchronous ESM entry.
let sdk: typeof import('@agentclientprotocol/sdk/unstable') | undefined
export function acpSdk() {
  return (sdk ??= createRequire(import.meta.url)(
    '@agentclientprotocol/sdk/unstable',
  ) as typeof import('@agentclientprotocol/sdk/unstable'))
}

export function isRequestError(error: unknown): error is RequestError {
  return error instanceof Error && 'toErrorResponse' in error && error instanceof acpSdk().RequestError
}
