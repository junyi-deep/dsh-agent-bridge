import { h } from '../tooltips.mjs'
import type { Context } from '@deepseek-ai/cordis'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { type ReactNode, useSyncExternalStore, type ComponentType } from 'react'
import type {} from '../../contract/external-subagent.ts'
import type { ManagedAcpRouteCatalog } from '../data/managed-routes.ts'
import { selectedAgentProvider, useComposerDefault } from './composer-provider.ts'
import type { ComposerDefaults } from '../coordinator/composer-catalog.ts'
import { composeStockSlot, type EntryProps } from './native-tool-renderer.ts'

type Props = {
  Native: ComponentType<EntryProps>
  nativeProps: EntryProps
  routes: ManagedAcpRouteCatalog
  defaults: ComposerDefaults
  Menu: ComponentType<{ sid: string; provider: string; running: boolean; host: ReactNode }>
}

function NativePermissionControl({ nativeProps, routes, defaults, Native, Menu }: Props) {
  const { sessionId, useProjection, useSession } =
    nativeProps as unknown as PropsRuntime<'conversation.input.permission'>
  const running = useSession((s) => s.running)
  const model = useProjection('modelSelection')
  const fallback = useComposerDefault(defaults)
  const catalog = useSyncExternalStore(routes.store.subscribe, routes.store.getSnapshot)
  const provider = selectedAgentProvider(model, fallback?.provider)
  const stock = h(Native, nativeProps)
  if (!provider || !catalog.providers.includes(provider)) return stock
  return h(Menu, { key: sessionId + provider, sid: sessionId, provider, running, host: stock })
}

// Leave command popups and other plugins' controls untouched. The host
// retains its own preset, confirmation and /permission command semantics.
export function installNativePermissionControl(
  ctx: Context,
  routes: ManagedAcpRouteCatalog,
  defaults: ComposerDefaults,
) {
  const Menu = ctx.get('agentBridgePermissionMenu', false)?.component
  if (!Menu) return
  composeStockSlot(
    ctx,
    'conversation.input.permission',
    '@deepseek-ai/dsh-client-ui-permission-presets',
    {},
    'acp-native-permission',
    (Native, nativeProps) => h(NativePermissionControl, { Native, nativeProps, routes, defaults, Menu }),
  )
}
