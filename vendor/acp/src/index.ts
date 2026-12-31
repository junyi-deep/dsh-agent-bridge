export { apply, Config, inject } from './host/composition/index.ts'
export { openKernelConnection } from './protocol/v1/connection.ts'
export type { AcpSessionNotification } from './protocol/v1/types.ts'
export { NativeRequestError, type NativePipe, type NativeLaunch, type NativeDriverFactory } from './runtime/session/native-driver.ts'
