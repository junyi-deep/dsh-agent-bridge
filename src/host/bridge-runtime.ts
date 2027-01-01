import type {} from '@deepseek-ai/cordis'

export type BridgeRuntimeView = {
  turn: 'idle' | 'running' | 'stopping' | 'cancelled' | 'finished' | 'unknown'
  followup: 'none' | 'injecting' | 'injected' | 'promptRequired' | 'unknown'
  steering: boolean
  compact: boolean
  directory?: string
  sample?: { turn: number; model: string; source: 'reported' | 'estimate' }
  usage?: { used: number; size: number }
  compaction?: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeRuntime: {
      savedUsage(sid: string, provider: string): Promise<BridgeRuntimeView['usage']>
      read(sid: string, provider: string): BridgeRuntimeView | null
    }
  }
}
