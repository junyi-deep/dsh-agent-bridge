import { menuFailures } from './model-warnings.ts'
import { managedCaption } from './effort-labels.ts'
import { useText } from './i18n.tsx'
import { useCompositionGuard } from './composition.ts'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { useEffect, useLayoutEffect, useMemo } from 'react'
import type { MainModelMenuProps } from '../../vendor/acp/src/client/ui/main-model-menu.ts'
import { clientValue } from './client-state.ts'
import { menuGroups, menuTarget, missingKernel } from './kernels.ts'
import { profiles, isBridgeProvider } from './profile-directory.ts'
import { confirmsCurrent } from './session-submission.ts'

type Directory = ModelSelectInjected['directory']
type Select = ModelSelectInjected['select']
type Handler = (target: Parameters<Select>[0], next: Select) => ReturnType<Select>

// The slot with the native model picker and the one with the thread dialog
// can mount in either order. DSH supplies the same session directory to both.
function channel() {
  return {
    mounted: clientValue(0),
    established: clientValue(false),
    handler: undefined as Handler | undefined,
  }
}
const menus = new WeakMap<Directory, ReturnType<typeof channel>>()
function menuFor(directory: Directory) {
  let menu = menus.get(directory)
  if (!menu) menus.set(directory, (menu = channel()))
  return menu
}

export function useModelMenu(directory: Directory, established: boolean, handler: Handler) {
  const menu = menuFor(directory)
  useLayoutEffect(() => {
    menu.established.publish(established)
    menu.handler = handler
    return () => {
      if (menu.handler === handler) menu.handler = undefined
    }
  }, [menu, handler, established])
  return menu.mounted.useValue() > 0
}

export function MainModelMenu({
  picker,
  render,
  refresh,
}: MainModelMenuProps & {
  refresh(): Promise<void> | undefined
}) {
  const tr = useText()
  const composition = useCompositionGuard()
  const menu = menuFor(picker.directory)
  useLayoutEffect(() => {
    menu.mounted.publish(menu.mounted.read() + 1)
    return () => menu.mounted.publish(menu.mounted.read() - 1)
  }, [menu])

  // Parked accounts stay in DSH's directory for history and in-flight work.
  // Only the menu's list of new destinations excludes them.
  const known = profiles.useValue()
  const established = menu.established.useValue()
  useEffect(() => {
    if (!known?.size) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let attempts = 0
    const retry = () => {
      const state = picker.directory.getSnapshot()
      if (state.status !== 'ready' && state.status !== 'error') return
      const missing = missingKernel(state.groups, known) || state.status === 'error'
      if (!missing) {
        clearTimeout(timer)
        timer = undefined
        attempts = 0
      } else if (!timer && attempts < 2) {
        // Match the host's negative cache lifetime. Never re-run a prompt.
        timer = setTimeout(() => {
          timer = undefined
          attempts++
          void refresh()?.catch(() => {})
        }, 31_000)
      }
    }
    const stop = picker.directory.subscribe(retry)
    retry()
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [known, picker.directory])
  const directory = useMemo(() => {
    const source = picker.directory
    if (!known?.size) return source
    // One subscription to the real directory. Keep snapshot references
    // stable across reads, including when a menu is open during a refresh.
    type State = ReturnType<Directory['getSnapshot']>
    let previous: State | undefined
    let display: State
    return {
      subscribe: (listener: () => void) => source.subscribe(listener),
      getSnapshot() {
        const state = source.getSnapshot()
        if (state !== previous) {
          const groups = menuGroups(
            state.groups,
            known,
            state.current?.provider,
            established ? state.current?.model : undefined,
            tr,
          )
          const failures = menuFailures(state.failures, known, tr.locale)
          display =
            groups === state.groups && failures === state.failures ? state : { ...state, groups, failures }
          previous = state
        }
        return display
      },
      set: source.set.bind(source),
      update: source.update.bind(source),
    }
  }, [known, picker.directory, established, tr])
  const control = render(
    {
      ...picker,
      directory,
      load() {
        // DSH caches even partially successful catalogs. Retry an incomplete
        // result on opening the menu, without polling or launching a turn.
        const snapshot = picker.directory.getSnapshot()
        if (snapshot.status === 'ready' && missingKernel(snapshot.groups, profiles.read())) {
          const retry = refresh()
          if (retry) {
            void retry.catch(() => {})
            return
          }
        }
        picker.load()
      },
      select: (selection) => {
        const target = menuTarget(directory.getSnapshot().groups, selection)
        return menu.handler ? menu.handler(target, picker.select) : picker.select(target)
      },
    },
    (key) => {
      if (key !== 'effort.providerDefault' && key !== 'trigger.fallback' && key !== 'trigger.selectAria')
        return
      const state = directory.getSnapshot()
      if (!state.current || !known?.has(state.current.provider)) return
      if (key === 'effort.providerDefault' && tr.zh) return tr('默认')
      const label = managedCaption(state)
      if (!label) return
      const caption = tr.zh ? label : label === '跟随内核' ? 'Kernel default' : 'Kernel managed'
      if (key === 'trigger.fallback') return caption
      if (key === 'trigger.selectAria')
        return (tr.zh ? '选择模型，当前' : 'Choose model, current selection · ') + caption
    },
  )
  function pin(target: EventTarget, key?: string, shift?: boolean) {
    if (established || !menu.handler || !(target instanceof Element) || !confirmsCurrent(target, key, shift))
      return
    const current = picker.directory.getSnapshot().current
    if (current && isBridgeProvider(current.provider)) void menu.handler(current, picker.select)
  }
  return (
    <span
      style={{ display: 'contents' }}
      {...composition}
      onClickCapture={(e) => pin(e.target)}
      onKeyDownCapture={(e) => {
        composition.onKeyDownCapture?.(e)
        if (!e.isPropagationStopped()) pin(e.target, e.key, e.shiftKey)
      }}
    >
      {control}
    </span>
  )
}
