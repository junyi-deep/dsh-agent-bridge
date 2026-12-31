import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import { useLayoutEffect, useMemo } from 'react'
import type { MainModelMenuProps } from '../../vendor/acp/src/client/ui/main-model-menu.ts'
import { clientValue } from './client-state.ts'
import { menuGroups, missingKernel } from './kernels.ts'
import { profiles } from './profile-directory.ts'

type Directory = ModelSelectInjected['directory']
type Select = ModelSelectInjected['select']
type Handler = (target: Parameters<Select>[0], next: Select) => ReturnType<Select>

// The slot with the native model picker and the one with the thread dialog
// can mount in either order. DSH supplies the same session directory to both.
function channel() {
  return {
    mounted: clientValue(0),
    handler: undefined as Handler | undefined,
  }
}
const menus = new WeakMap<Directory, ReturnType<typeof channel>>()
function menuFor(directory: Directory) {
  let menu = menus.get(directory)
  if (!menu) menus.set(directory, (menu = channel()))
  return menu
}

export function useModelMenu(directory: Directory, handler: Handler) {
  const menu = menuFor(directory)
  useLayoutEffect(() => {
    menu.handler = handler
    return () => {
      if (menu.handler === handler) menu.handler = undefined
    }
  }, [menu, handler])
  return menu.mounted.useValue() > 0
}

export function MainModelMenu({
  picker,
  render,
  refresh,
}: MainModelMenuProps & {
  refresh(): Promise<void> | undefined
}) {
  const menu = menuFor(picker.directory)
  useLayoutEffect(() => {
    menu.mounted.publish(menu.mounted.read() + 1)
    return () => menu.mounted.publish(menu.mounted.read() - 1)
  }, [menu])

  // Parked accounts stay in DSH's directory for history and in-flight work.
  // Only the menu's list of new destinations excludes them.
  const known = profiles.useValue()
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
          const groups = menuGroups(state.groups, known)
          display = groups === state.groups ? state : { ...state, groups }
          previous = state
        }
        return display
      },
      set: source.set.bind(source),
      update: source.update.bind(source),
    }
  }, [known, picker.directory])
  return render({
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
    select: (target) => (menu.handler ? menu.handler(target, picker.select) : picker.select(target)),
  })
}
