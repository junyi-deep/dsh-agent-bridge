import type * as Protocol from '@agentclientprotocol/sdk/unstable'
import type { AcpAgentProcess } from '../process/agent-process.ts'

// Host callbacks, not a message dispatcher. The session runtime already
// understands these value shapes, including MCP leases and tool updates.
export type NativeKernel = 'claude' | 'codex'
export type NativePipe = Pick<AcpAgentProcess, 'stdin' | 'stdout' | 'exitPromise' | 'close'>
export interface NativeLaunch {
  allowBypass?: boolean
  zh?: boolean | (() => boolean)
  cwd: string
  servers: readonly Protocol.McpServer[]
  source: string | undefined
  cursor: string | undefined
  fork: boolean
  replay: boolean
  cursors: boolean
  children: boolean
  spawn(args: string[], env?: NodeJS.ProcessEnv): NativePipe
  update(notification: Protocol.SessionNotification): void
  captureReceipt?(sessionId: string): ((notification: Protocol.SessionNotification) => void) | undefined
  permission(
    request: Protocol.RequestPermissionRequest,
    signal: AbortSignal,
  ): Promise<Protocol.RequestPermissionResponse>
  ask(request: Protocol.CreateElicitationRequest, signal: AbortSignal): Promise<Protocol.CreateElicitationResponse>
  disconnect(): void
}
export interface NativeAccess {
  mode?: string
  approval?: string
  sandbox?: string
}
export interface NativeEvidence {
  actual: NativeAccess
  identity?: string
  quota?: { at:number; windows:Array<{remaining:number;minutes:number;reset?:number}> }
  bypassAvailable?: boolean
}
export interface NativeDriver {
  nativePermissions(): NativeEvidence
  applyNativePermissions(choice: NativeAccess): Promise<NativeEvidence>
  readonly id: string
  readonly configOptions: Protocol.SessionConfigOption[]
  ready(): Promise<void>
  configure(id: string, value: unknown): Promise<Protocol.SetSessionConfigOptionResponse>
  prompt(input: Protocol.ContentBlock[]): Promise<Protocol.PromptResponse>
  steer?(input: Protocol.ContentBlock[], dispatch: () => void | false): Promise<'injected' | 'promptRequired'>
  owns(id: string): boolean
  cancel(id: string): Promise<void>
  close(): Promise<void> | undefined
}
export type NativeDriverFactory = (
  kernel: NativeKernel,
  launch: NativeLaunch,
  env: Record<string, string>,
) => NativeDriver

export class NativeRequestError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
  }
}
