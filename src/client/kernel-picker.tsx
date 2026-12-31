import { pressureOf } from './context-meter.ts'
import { acpAgentIdFromRoute } from '../../vendor/acp/src/contract/agent-config.ts'
import { profileID } from '../shared/manager.ts'
import { isBridgeProvider, profiles, selectable } from './profile-directory.ts'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { TransferApproval } from './transfer-approval.tsx'
import { NativeSession } from './native-session.tsx'
import { ThreadPicker, type Route, type ThreadActions } from './threads.tsx'
import { useModelMenu } from './model-menu.tsx'
import { Choice } from './choice.tsx'
import { IconAction } from './glyph.tsx'
import { useMemo, useState, useSyncExternalStore } from 'react'
import type { ModelDirectory, ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { Adapter } from './kernels.ts'
import { agentModelLabel, kernelChoices, kernelName, needsHandoff, routeFor } from './kernels.ts'

type Props = {
  session?: ISession
  settings: () => void
  actions: ThreadActions
  directory: ModelDirectory
  adapter: () => Adapter | undefined
  sid: string
  blank: boolean
  locked: boolean
}

export function KernelPicker({ session, directory, sid, blank, locked, adapter, actions, settings }: Props) {
  const state = useSyncExternalStore<ModelDirectoryState>(
    (fn) => directory.store.subscribe(fn),
    () => directory.store.getSnapshot(),
  )
  const [destination, setDestination] = useState<Route>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = state.current?.provider ?? ''
  const known = profiles.useValue()
  const native = useModelMenu(directory.store, async (target, select) => {
    if (pending || locked) return
    if (!selectable(target.provider)) {
      setError('默认账号已更改，请重新选择模型。')
      return
    }
    setError('')
    if (blank && (isBridgeProvider(target.provider) || needsHandoff(current, target.provider))) {
      if (!(await changeRoute(target))) return
    } else if (!blank && needsHandoff(current, target.provider)) {
      // Delay the write until the existing handoff flow confirms the switch.
      setDestination({ provider: target.provider, model: target.model })
    } else return select(target)
    return { ok: true, value: undefined }
  })
  const choices = useMemo(
    () => (native ? [] : kernelChoices(state.groups, state.failures)),
    [native, state.groups, state.failures, known],
  )
  const currentKey = JSON.stringify([current, state.current?.model])
  const selected = choices.find((x) => x.id === currentKey)
  const delegated = agentModelLabel(current, state.current?.model ?? '')
  const online = state.groups.some((g) => g.id === current && g.models.length)
  const scanning = state.status === 'loading' || state.status === 'idle'
  const offline =
    !scanning &&
    ((isBridgeProvider(current) && !online) || !state.groups.some((g) => g.models.length && selectable(g.id)))
  const switching = pending || state.status === 'selecting'
  async function change(id: string) {
    const choice = choices.find((x) => x.id === id)
    if (!choice || !('model' in choice)) return
    const model = state.groups
      .find((g) => g.id === choice.provider)
      ?.models.find((m) => m.id === choice.model)
    const target = routeFor(state.groups, choice.provider, {
      provider: choice.provider,
      model: choice.model,
      reasoningEffort: model?.reasoning?.defaultEffort,
    })
    if (!target || pending || locked) return
    if (!blank && needsHandoff(current, choice.provider)) {
      setDestination({ provider: choice.provider, model: choice.model })
      return
    }
    await changeRoute(target)
  }
  async function changeRoute(target: NonNullable<typeof state.current>) {
    setPending(true)
    setError('')
    try {
      const acp = adapter()
      // The adapter can change a blank session without rewriting the profile.
      // Cross-provider changes above use owner-confirmed, session-only writes.
      const reply =
        blank && acp ? await acp.selectBlankSessionModel(sid, target) : await directory.select(target)
      if (!reply.ok) setError(reply.error?.message || '切换失败，请检查内核连接')
      return reply.ok
    } catch {
      setError('切换失败，请检查内核连接')
    } finally {
      setPending(false)
    }
  }
  return (
    <div className="sab-kernel" aria-busy={scanning || switching}>
      {!native && (
        <Choice
          grouped
          label="选择内核"
          title={
            scanning
              ? '正在读取本机内核与模型'
              : switching
                ? '正在切换模型'
                : state.error || '选择内核与模型 · ' + (selected?.label ?? kernelName(current))
          }
          value={currentKey}
          disabled={locked || switching || scanning || !choices.length}
          placeholder={
            scanning
              ? '读取内核中…'
              : switching
                ? '正在切换…'
                : offline && !current
                  ? '暂无可用模型'
                  : !current || (blank && !isBridgeProvider(current) && !online && !offline)
                    ? '选择内核'
                    : !selectable(current)
                      ? kernelName(current) + ' · 下次跟随默认账号'
                      : kernelName(current) + (delegated && online ? ' · ' + delegated : '（不可用）')
          }
          onChange={(id) => void change(id)}
          items={choices}
        />
      )}
      {(offline || error) && !switching && (
        <IconAction name="设置" label="检查内核连接或重新扫描" onClick={settings} />
      )}
      {session && known?.has(current) && profileID.safeParse(acpAgentIdFromRoute(current)).success && (
        <TransferApproval session={session} remote={actions.remote} />
      )}
      <ThreadPicker
        sid={sid}
        blank={blank}
        locked={locked}
        actions={actions}
        providerName={(id) => kernelName(id, state.groups.find((g) => g.id === id)?.name)}
        current={{ provider: current, model: state.current?.model ?? '' }}
        destination={destination}
        requestSwitch={setDestination}
        reset={() => setDestination(undefined)}
      />
      {!blank && isBridgeProvider(current) && (
        <NativeSession
          pressure={pressureOf(session)}
          key={sid + ':' + current}
          sid={sid}
          provider={current}
          locked={locked}
          actions={actions}
        />
      )}
      {error && (
        <span role="alert" title={error}>
          {error}
        </span>
      )}
    </div>
  )
}
