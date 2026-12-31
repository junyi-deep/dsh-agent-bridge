import type { ComponentType, ReactElement } from 'react'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'

export interface MainModelMenuProps {
  picker: ModelSelectInjected
  render(picker: ModelSelectInjected): ReactElement
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    agentBridgeModelMenu: { component: ComponentType<MainModelMenuProps> }
  }
}
