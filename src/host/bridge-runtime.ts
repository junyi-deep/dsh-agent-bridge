import type {} from '@deepseek-ai/cordis'

export type BridgeRuntimeView = {
  turn: 'idle' | 'running' | 'stopping' | 'cancelled' | 'finished' | 'unknown'
  followup: 'none' | 'injecting' | 'injected' | 'promptRequired' | 'unknown'
  received?: boolean
  images?: boolean
  imageModel?: string
  steering: boolean
  compact: boolean
  commands?: string[]
  directory?: string
  sample?: { turn: number; model: string; source: 'reported' | 'estimate' }
  usage?: { used: number; size: number }
  compaction?: 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown'
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeRuntime: {
      uncertain?(sid: string, provider: string): Promise<string | undefined>
      savedUsage(sid: string, provider: string): Promise<BridgeRuntimeView['usage']>
      read(sid: string, provider: string): BridgeRuntimeView | null
    }
  }
}
