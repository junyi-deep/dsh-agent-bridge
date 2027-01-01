import { useLanguage } from './i18n.tsx'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { useComposerEntry } from './client-state.ts'
import { acpWarningRows } from './model-warnings.ts'

// Shadowing conversation.input.model would unregister the ACP member picker
// guard. Its label slot only receives model names. Stay in the current picker's
// own anchor and the exact menu it owns, without touching the shared directory.
function observePicker(
  slot: Element,
  directory: ModelSelectInjected['directory'],
  locale: Context['locale'],
  tips: (buttons: HTMLElement[]) => void,
) {
  const restore: (() => void)[] = []
  const observer = new MutationObserver(sync)
  const options = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['aria-controls', 'aria-label', 'title', 'role', 'data-provider-id', 'data-model-id'],
  }
  function reset() {
    observer.disconnect()
    for (const undo of restore.splice(0)) undo()
  }
  function show(node: Node | null | undefined, before: string, after: string) {
    if (!node || before === after || node.nodeValue !== before) return
    node.nodeValue = after
    restore.push(() => {
      if (node.nodeValue === after) node.nodeValue = before
    })
  }
  function sync() {
    reset()
    const trigger = slot.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
    const route = trigger?.querySelector<HTMLElement>('[data-provider-id][data-model-id]')
    const state = directory.getSnapshot()
    const id = trigger?.getAttribute('aria-controls')
    const panel = id && slot.ownerDocument.getElementById(id)
    const menu = panel && panel.matches('[data-model-menu]') ? panel : null
    // The model list can open without a current selection, in any locale.
    if (menu) {
      for (const row of acpWarningRows(menu, state.failures, locale.bind('model'))) {
        if (!(row instanceof HTMLElement)) continue
        const display = row.style.display
        row.style.display = 'none'
        restore.push(() => {
          if (row.style.display === 'none') row.style.display = display
        })
      }
    }
    const buttons: HTMLElement[] = []
    // DSH renders the translated model directory. Only attach hints to its
    // verified effort controls, without editing any visible text or label.
    if (
      trigger &&
      route &&
      state.current &&
      route.dataset.providerId === state.current.provider &&
      route.dataset.modelId === state.current.model &&
      menu?.getAttribute('role') === 'menu'
    ) {
      const root = menu.querySelectorAll<HTMLButtonElement>(':scope > button[role=menuitem]')
      if (root[1]?.firstElementChild?.textContent === locale.bind('model')('menu.effort'))
        buttons.push(root[0]!, root[1])
      buttons.push(...menu.querySelectorAll<HTMLButtonElement>(':scope > div > button[role=menuitemradio]'))
    }
    if (trigger && !id && !buttons.includes(trigger)) buttons.push(trigger)
    if (menu) {
      for (const row of menu.querySelectorAll<HTMLButtonElement>(
        '[data-menu-group] button[role=menuitemradio]',
      )) {
        if (row.querySelector('[data-provider-id][data-model-id]')) buttons.push(row)
      }
      const model = menu.querySelector<HTMLButtonElement>(':scope > button[role=menuitem]')
      if (model?.querySelector('[data-provider-id][data-model-id]') && !buttons.includes(model))
        buttons.push(model)
    }
    for (const button of buttons) show(button.getAttributeNode('title'), button.title, '')
    tips(buttons)
    if (menu) observer.observe(menu, options)
    observer.observe(slot, options)
  }
  const unwatch = locale.subscribe(sync)
  const unsubscribe = directory.subscribe(sync)
  sync()
  return () => {
    unwatch()
    unsubscribe()
    reset()
  }
}

// Forward DSH's own Tooltip anchor bindings to an already mounted control.
// The picker retains its refs, keyboard navigation, focus and event handlers.
const NativeAnchor = forwardRef<HTMLElement, { target: HTMLElement }>(function NativeAnchor(
  { target, ...events },
  ref,
) {
  useImperativeHandle(ref, () => target, [target])
  useLayoutEffect(() => {
    const abort = new AbortController()
    for (const [key, handler] of Object.entries(events)) {
      if (key.startsWith('on') && typeof handler === 'function') {
        target.addEventListener(key.slice(2).toLowerCase(), handler as EventListener, {
          signal: abort.signal,
        })
      }
    }
    return () => abort.abort()
  })
  return null
})

const slot = 'conversation.input.right'

function tip(target: HTMLElement, zh: boolean) {
  if (target.getAttribute('role') === 'menuitemradio') {
    const group = target.closest('[data-menu-group]')?.querySelector('[data-menu-group-heading]')
    if (group)
      return (zh ? '选择模型 · ' : 'Choose model · ') + group.textContent + ' · ' + target.textContent
    return (zh ? '选择推理等级 · ' : 'Choose reasoning effort · ') + target.textContent
  }
  if (target.getAttribute('role') === 'menuitem') {
    return (
      (zh ? '选择' : 'Choose ') +
      target.firstElementChild?.textContent +
      ' · ' +
      target.children[1]?.textContent
    )
  }
  return (
    target.getAttribute('aria-label') || (zh ? '选择模型和推理等级' : 'Choose model and reasoning effort')
  )
}

export function installEffortLocale(ctx: Context) {
  ctx.inject(['locale', 'modelDirectories'], (scope) =>
    scope.slots.inject(slot, () =>
      scope.slots.register(
        { name: slot, id: 'bridge-effort-labels' },
        function EffortLocale({ sessionId }: PropsRuntime<typeof slot>) {
          const { zh } = useLanguage(scope)
          const entry = useComposerEntry(scope, 'conversation.input.model')
          const marker = useRef<HTMLSpanElement>(null)
          const [{ buttons, revision }, setButtons] = useState({ buttons: [] as HTMLElement[], revision: 0 })
          useLayoutEffect(() => {
            if (
              entry?.registrant !== 'acp-member-model-picker' &&
              entry?.module !== '@deepseek-ai/dsh-client-ui-model-selection'
            ) {
              setButtons((old) => (old.buttons.length ? { buttons: [], revision: old.revision + 1 } : old))
              return
            }
            const picker = marker.current
              ?.closest('[data-composer-card]')
              ?.querySelector('[data-slot="conversation.input.model"]')
            if (!picker) return
            const { store } = scope.modelDirectories.directoryFor(sessionId)
            return observePicker(picker, store, scope.locale, (next) =>
              setButtons((old) =>
                next.length === old.buttons.length && next.every((button, i) => button === old.buttons[i])
                  ? old
                  : { buttons: next, revision: old.revision + 1 },
              ),
            )
          }, [sessionId, entry])
          return (
            <>
              <span hidden ref={marker} />
              {buttons.map((target, i) => (
                <Tooltip
                  key={revision + '-' + i}
                  portal
                  side="top"
                  delayMs={100}
                  focusDelayMs={0}
                  label={() => tip(target, zh)}
                >
                  <NativeAnchor target={target} />
                </Tooltip>
              ))}
            </>
          )
        },
      ),
    ),
  )
}
