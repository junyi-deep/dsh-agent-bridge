export { apply, Config, inject } from './host/composition/index.ts'
export { openKernelConnection } from './protocol/v1/connection.ts'
export type { AcpSessionNotification } from './protocol/v1/types.ts'
export { NativeRequestError, type NativeAccess, type NativeEvidence, type NativePipe, type NativeLaunch, type NativeDriverFactory } from './runtime/session/native-driver.ts'
export { AcpClientConnection } from './protocol/v1/connection.ts'
export { resolveSubprocessSeam } from './host/composition/subprocess.ts'

export { rememberedEffort } from './contract/model-effort.ts'
export { hostLocale } from './host/composition/host-locale.ts'
