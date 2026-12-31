import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionView } from '../shared/bridge-session.ts'

export type Pressure = { getSnapshot(): unknown; subscribe(listener: () => void): () => void }
const empty: Pressure = { subscribe: () => () => {}, getSnapshot: () => undefined }

// A host without token-meter may not expose the projection at all.
export function pressureOf(session?: Pick<ISession, 'projections'>): Pressure {
  try {
    const face = session?.projections.faceOf('contextPressure')
    if (face && typeof face.subscribe === 'function' && typeof face.getSnapshot === 'function') return face
  } catch {
    // Some older projection registries reject unregistered keys.
  }
  return empty
}

// Display only. Neither a projected value nor the last saved reading is a
// model request, a billing sample or an instruction to compact a session.
export function fallbackUsage(pressure: unknown, data?: Pick<SessionView, 'runtime' | 'savedUsage'>) {
  if (pressure && typeof pressure === 'object') {
    const { projectedTokens, pressureTokens, contextWindow } = pressure as Record<string, unknown>
    const used = projectedTokens ?? pressureTokens
    if (
      typeof contextWindow === 'number' &&
      Number.isFinite(contextWindow) &&
      contextWindow > 0 &&
      typeof used === 'number' &&
      Number.isFinite(used) &&
      used >= 0
    )
      return
  }
  if (data?.runtime?.usage) return data.runtime.usage
  if (!data?.runtime || data.runtime.turn === 'idle') return data?.savedUsage
}
