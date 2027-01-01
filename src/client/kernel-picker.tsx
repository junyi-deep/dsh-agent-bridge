import { useText } from './i18n.tsx'
import { copySessionPrefix } from '../shared/history.ts'
import { followBlankModel } from './session-submission.ts'
import { pressureOf } from './context-meter.ts'
import { isBridgeProvider, profiles, selectable } from './profile-directory.ts'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import { PermissionMenu } from './kernel-permissions.tsx'
import { TransferApproval } from './transfer-approval.tsx'
import { NativeSession } from './native-session.tsx'
import { ThreadPicker, type Route, type ThreadActions } from './threads.tsx'
import { useModelMenu } from './model-menu.tsx'
import { Action } from './action.tsx'
import { Choice } from './choice.tsx'
import { IconAction } from './glyph.tsx'
import { useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { ModelDirectory, ModelDirectoryState } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { ThreadsResult } from '../shared/threads.ts'
import type { Adapter } from './kernels.ts'
import {
  agentModelLabel,
  kernelChoices,
  kernelName,
  needsHandoff,
  resumeChoices,
  routeFor,
} from './kernels.ts'

type Props = {
  hasModelEntry: boolean
  fallbackPermissions: boolean
  input?: Parameters<typeof followBlankModel>[0]
  session?: ISession
  settings: () => void
  actions: ThreadActions
  directory: ModelDirectory
  adapter: () => Adapter | undefined
  sid: string
  blank: boolean
  locked: boolean
}

export function KernelPicker({
  hasModelEntry,
  fallbackPermissions,
  input,
  session,
  directory,
  sid,
  blank,
  locked,
  adapter,
  actions,
  settings,
}: Props) {
  const tr = useText()
  const state = useSyncExternalStore<ModelDirectoryState>(
    (fn) => directory.store.subscribe(fn),
    () => directory.store.getSnapshot(),
  )
  const [destination, setDestination] = useState<Route>()
  const [alternatives, setAlternatives] = useState<ThreadsResult['kernels']>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const current = state.current?.provider ?? ''
  const known = profiles.useValue()
  useLayoutEffect(() => {
    if (!blank || !session || !input || !isBridgeProvider(current) || state.status !== 'ready') return
    return followBlankModel(input, () => {
      const choice = session.projections.faceOf('modelSelection').getSnapshot() as
        { next?: unknown } | undefined
      const target = directory.store.getSnapshot().current
      if (choice && !choice.next && target && !locked && !pending) void changeRoute(target)
    })
  }, [input, session, blank, current, state.status])
  async function requestRoute(target: Route) {
    const profile = known?.get(target.provider)
    const candidates = profile?.account
      ? state.groups.filter((group) => {
          const other = known?.get(group.id)
          return other?.account === profile.account && other?.engine === profile.engine && !other?.inactive
        })
      : []
    if (candidates.length > 1) {
      setPending(true)
      try {
        const result = await actions.remote.threads({ action: 'timeline', sid })
        if (!result.ok || !result.value.ok || directory.store.getSnapshot().current?.provider !== current)
          throw Error()
        const matches = resumeChoices(candidates, target, result.value.kernels ?? [])
        if (matches.length > 1) setAlternatives(matches)
        if (matches.length === 1) target = { ...target, provider: matches[0]!.provider }
      } catch {
        setError('无法核对已有线程，请重试。')
        return
      } finally {
        setPending(false)
      }
    }
    setDestination(target)
  }
  const native = useModelMenu(directory.store, !blank, async (target, select) => {
    if (pending || locked) return
    if (!selectable(target.provider)) {
      setError('默认账号已更改，请重新选择模型。')
      return
    }
    setError('')
    if (
      (blank && needsHandoff(current, target.provider)) ||
      (isBridgeProvider(target.provider) && (blank || current === target.provider))
    ) {
      if (!(await changeRoute(target))) return
    } else if (!blank && needsHandoff(current, target.provider)) {
      // Delay the write until the existing handoff flow confirms the switch.
      await requestRoute({ provider: target.provider, model: target.model })
    } else return select(target)
    return { ok: true, value: undefined }
  })
  const choices = useMemo(
    () => (native ? [] : kernelChoices(state.groups, state.failures, tr)),
    [native, state.groups, state.failures, known, tr],
  )
  const currentKey = JSON.stringify([current, state.current?.model])
  const selected = choices.find((x) => x.id === currentKey)
  const delegated = agentModelLabel(current, state.current?.model ?? '', tr)
  const online = state.groups.some((g) => g.id === current && g.models.length)
  const scanning = state.status === 'loading' || state.status === 'idle'
  const offline =
    !scanning &&
    ((isBridgeProvider(current) && !online) || !state.groups.some((g) => g.models.length && selectable(g.id)))
  const effort = state.current?.reasoningEffort
  const currentModel = state.groups
    .find((g) => g.id === current)
    ?.models.find((m) => m.id === state.current?.model)
  const staleEffort =
    effort &&
    isBridgeProvider(current) &&
    state.status === 'ready' &&
    !currentModel?.reasoning?.efforts.some((e) => e.id === effort)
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
      await requestRoute({ provider: choice.provider, model: choice.model })
      return
    }
    await changeRoute(target)
  }
  async function changeRoute(target: NonNullable<typeof state.current>) {
    setPending(true)
    setError('')
    try {
      if (!blank && isBridgeProvider(target.provider)) {
        const result = await actions.remote.threads({ action: 'select-model', sid, ...target })
        if (result.ok && result.value.branchRequired) {
          setDestination({ provider: target.provider, model: target.model })
          return true
        }
        if (!result.ok || !result.value.ok) {
          setError((result.ok && result.value.note) || '请检查当前会话和内核连接。')
          return false
        }
        return true
      }
      const acp = adapter()
      const managed = isBridgeProvider(target.provider) || isBridgeProvider(current)
      if (managed && !acp) throw Error()
      const reply = managed ? await acp!.selectBlankSessionModel(sid, target) : await directory.select(target)
      if (!reply.ok) setError('未能确认切换结果，请核对当前模型及内核连接。')
      return reply.ok
    } catch {
      setError('切换失败，请检查内核连接')
    } finally {
      setPending(false)
    }
  }
  const selector = !native && (
    <Choice
      grouped
      label={tr('选择内核')}
      title={
        scanning
          ? tr('正在读取本机内核与模型')
          : switching
            ? tr('正在切换模型')
            : state.error
              ? tr('无法读取模型目录，请检查连接并重新扫描。')
              : tr('选择内核与模型 · {0}', selected?.label ?? kernelName(current, undefined, tr))
      }
      value={currentKey}
      disabled={locked || switching || scanning || !choices.length}
      disabledReason={locked ? tr('请等待当前轮结束') : undefined}
      placeholder={
        scanning
          ? tr('读取内核中…')
          : switching
            ? tr('正在切换…')
            : offline && !current
              ? tr('暂无可用模型')
              : !current || (blank && !isBridgeProvider(current) && !online && !offline)
                ? tr('选择内核')
                : !selectable(current)
                  ? tr('{0} · 下次跟随默认账号', kernelName(current, undefined, tr))
                  : kernelName(current, undefined, tr) +
                    (delegated && online ? ' · ' + delegated : tr('（不可用）'))
      }
      onChange={(id) => void change(id)}
      items={choices}
    />
  )
  return (
    <div className="sab-kernel" aria-busy={scanning || switching}>
      {!hasModelEntry && selector}
      {staleEffort && state.current && (
        <Action
          type="button"
          title={tr('推理强度待确认，恢复当前模型默认档位并保留草稿')}
          disabled={switching || locked}
          onClick={() => void changeRoute({ provider: current, model: state.current!.model })}
        >
          {tr('推理强度待确认 · 恢复默认')}
        </Action>
      )}
      {error && blank && sid.startsWith(copySessionPrefix) && (
        <Action
          type="button"
          title={tr('保留草稿，不再给本会话的模型附加导入摘录')}
          disabled={switching || locked}
          onClick={async () => {
            const response = await actions.remote.history({ action: 'skip', sid }).catch(() => undefined)
            setError(
              response?.ok && response.value.kind === 'opened' ? '' : '无法确认摘录状态，请重新打开会话。',
            )
          }}
        >
          {tr('不再附加摘录')}
        </Action>
      )}
      {(offline || error) && !switching && (
        <IconAction name="设置" label={tr('检查内核连接或重新扫描')} onClick={settings} />
      )}
      {session &&
        (sid.startsWith(copySessionPrefix) ||
          sid.startsWith('session-bridge-native-') ||
          known?.has(current)) && (
          <TransferApproval
            locked={locked}
            zh={actions.zh}
            session={session}
            remote={actions.remote}
            onError={setError}
          />
        )}
      <ThreadPicker
        controls={
          <>
            {hasModelEntry && selector}
            {fallbackPermissions && isBridgeProvider(current) && (
              <PermissionMenu
                remote={actions.remote}
                sid={sid}
                provider={current}
                running={locked}
                zh={actions.zh}
              />
            )}
          </>
        }
        sid={sid}
        blank={blank}
        locked={locked}
        actions={actions}
        providerName={(id) => kernelName(id, state.groups.find((g) => g.id === id)?.name, tr)}
        current={{ provider: current, model: state.current?.model ?? '' }}
        destination={destination}
        alternatives={alternatives}
        requestSwitch={(target) => {
          setAlternatives(undefined)
          setDestination(target)
        }}
        reset={() => {
          setAlternatives(undefined)
          setDestination(undefined)
        }}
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
      {error && <span role="alert">{tr.message(error)}</span>}
    </div>
  )
}
