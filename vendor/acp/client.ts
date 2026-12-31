// Browser-only composition. The DSH loader supplies the shared React services.
import * as acp from './src/client/index.ts'

export function bundledAcp() {
  return acp
}
