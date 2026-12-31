import { createRequire } from 'node:module';
// Only an ACP transport or an ACP-specific provider decoder may load the SDK.
// Node 24 can require the SDK's synchronous ESM entry.
let sdk;
export function acpSdk() {
    return (sdk ??= createRequire(import.meta.url)('@agentclientprotocol/sdk/unstable'));
}
export function isRequestError(error) {
    return error instanceof Error && 'toErrorResponse' in error && error instanceof acpSdk().RequestError;
}
