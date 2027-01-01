import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import type { BridgeRemote, DefaultModel, Manage } from '../shared/bridge-remote.ts'

type Read = () => Promise<RemoteResult<ModelCatalog>>

export async function readModelCatalog(read: Read) {
  for (let i = 0; i < 2; i++) {
    const result = await read().catch(() => undefined)
    if (result?.ok) return result.value
  }
}

// A failed transport, including one reported by the host while saving,
// says nothing about the effective default. Never replay the write.
export async function saveDefaultModel(
  { provider, model }: DefaultModel,
  remote: Pick<BridgeRemote, 'setDefault'>,
  read: Read,
): Promise<{ status: 'saved' | 'different' | 'unknown'; catalog?: ModelCatalog }> {
  const result = await remote.setDefault({ provider, model }).catch(() => undefined)
  if (result?.ok && result.value.ok) return { status: 'saved' }
  const catalog = await readModelCatalog(read)
  if (!catalog) return { status: 'unknown' }
  const saved = catalog.default.provider === provider && catalog.default.model === model
  return { status: saved ? 'saved' : 'different', catalog }
}

// Login, installation, account changes and even cancellation are writes.
// When a receipt is missing, returning a snapshot is safe but treating it
// as a confirmation would dismiss editors and hide partially applied changes.
export async function manageKernel(request: Manage, remote: Pick<BridgeRemote, 'manage'>) {
  if (request.action !== 'list') {
    const receipt = await remote.manage(request).catch(() => undefined)
    if (receipt?.ok) return { view: receipt.value, unconfirmed: false }
  }
  const unconfirmed = request.action !== 'list'
  const read = request.action === 'list' ? request : { action: 'list' as const }
  for (let i = 0; i < 2; i++) {
    const reply = await remote.manage(read).catch(() => undefined)
    if (reply?.ok) return { view: reply.value, unconfirmed }
  }
  return { view: undefined, unconfirmed }
}
