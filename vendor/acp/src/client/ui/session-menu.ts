import { useLayoutEffect, useState, useSyncExternalStore } from 'react'

// The composer mounts session controls and the stock permission slot independently.
// Only fold read-only session details into a mounted menu for this exact target.
export type SessionDetails = { notes: string[]; commands?: () => void }
type Receiver = (details: SessionDetails | undefined) => void
const receivers = new Map<string, Receiver>()
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
const notify = () => listeners.forEach((listener) => listener())

export function useSessionDetails(sid: string, provider: string, active: boolean) {
  const [details, set] = useState<SessionDetails>()
  useLayoutEffect(() => {
    if (!active) return
    const key = JSON.stringify([sid, provider])
    receivers.set(key, set)
    notify()
    return () => {
      if (receivers.get(key) === set) receivers.delete(key)
      notify()
    }
  }, [sid, provider, active])
  return active ? details : undefined
}

export function useSessionReceiver(sid: string, provider: string) {
  const key = JSON.stringify([sid, provider])
  return useSyncExternalStore(subscribe, () => receivers.get(key))
}
