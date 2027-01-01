import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { useComposerEntry } from './client-state.ts'
import { effortLabels, managedCaption } from './effort-labels.ts'
import { acpWarningRows } from './model-warnings.ts'

// Shadowing conversation.input.model would unregister the ACP member picker
// guard. Its label slot only receives model names. Stay in the current picker's
// own anchor and the exact menu it owns, without touching the shared directory.
function observePicker(
  slot: Element,
  directory: ModelSelectInjected['directory'],
  locale: Context['locale'],
  tips: (buttons: HTMLElement[]) => void,
  activate: (row?: HTMLElement) => void,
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
    const buttons: HTMLElement[] = []
    // Leave the original retry button in place. Only the matched Bridge
    // warning's text is replaced and restored when ownership changes.
    if (menu) {
      const zh = locale.getLocale().active.startsWith('zh')
      for (const { caption, name, retry } of acpWarningRows(menu, state.failures, locale.bind('model'))) {
        const message = zh
          ? '无法读取模型，请重试或在内核设置中检查登录状态。'
          : 'Could not load models. Retry or check sign-in in kernel settings.'
        show(caption.firstChild, caption.textContent ?? '', name + ' · ' + message)
        if (retry instanceof HTMLElement) buttons.push(retry)
      }
    }
    const managed = managedCaption(state)
    if (managed && trigger && !route && /^zh(?:-|$)/i.test(locale.getLocale().active)) {
      const t = locale.bind('model')
      const label = Array.from(trigger.children).find(
        (el) =>
          el.tagName === 'SPAN' &&
          el.childNodes.length === 1 &&
          el.firstChild?.nodeValue === t('trigger.fallback'),
      )
      const aria = trigger.getAttributeNode('aria-label')
      if (label && aria?.value === t('trigger.selectAria')) {
        show(label.firstChild, t('trigger.fallback'), managed)
        show(aria, aria.value, '选择模型，当前' + managed)
        show(trigger.getAttributeNode('title'), trigger.title, '')
        if (!id) buttons.push(trigger)
      }
    }
    if (
      /^zh(?:-|$)/i.test(locale.getLocale().active) &&
      trigger &&
      route &&
      state.current &&
      route.dataset.providerId === state.current.provider &&
      route.dataset.modelId === state.current.model
    ) {
      if (!id) buttons.push(trigger)
      show(trigger.getAttributeNode('title'), trigger.title, '')
      const labels = effortLabels(state)
      if (labels) {
        const caption = route.parentElement?.nextElementSibling?.firstChild
        if (caption?.nodeValue === labels.name) {
          show(caption, labels.name, labels.zh)
          const aria = trigger.getAttributeNode('aria-label')
          if (aria?.value.endsWith(' ' + labels.name)) {
            show(aria, aria.value, aria.value.slice(0, -labels.name.length) + labels.zh)
          }
        }
        if (menu?.getAttribute('role') === 'menu') {
          const root = menu.querySelectorAll<HTMLButtonElement>(':scope > button[role=menuitem]')
          const row = root[1]
          if (row?.firstElementChild?.textContent === locale.bind('model')('menu.effort')) {
            show(row.children[1]?.firstChild, labels.name, labels.zh)
            buttons.push(root[0]!, row)
          }
          // Exclude the model list and plugin detail panes (role=group).
          // Reject stale or unrecognized lists before updating any caption.
          const rows = [
            ...menu.querySelectorAll<HTMLButtonElement>(':scope > div > button[role=menuitemradio]'),
          ]
          const text = rows.map((button) => button.firstElementChild?.firstElementChild?.firstChild)
          if (
            rows.length === labels.choices.length &&
            text.every((node, i) => node?.nodeValue === labels.choices[i]?.name)
          ) {
            text.forEach((node, i) => show(node, labels.choices[i]!.name, labels.choices[i]!.zh))
            buttons.push(...rows)
          }
        }
      }
    }
    if (trigger && !id && !buttons.includes(trigger)) buttons.push(trigger)
    if (menu) {
      const t = locale.bind('model')
      const search = menu.querySelector<HTMLElement>(':scope > div > span > input[role=searchbox]')
      const list = search && document.getElementById(search.getAttribute('aria-controls') ?? '')
      if (search && list && menu.contains(list) && list.matches('[role=menu]')) {
        const clear = search.parentElement?.nextElementSibling
        if (clear instanceof HTMLButtonElement && clear.getAttribute('aria-label') === t('search.clear'))
          buttons.push(clear)
        // DSH keeps focus on search while arrows move the highlighted row.
        // Read after React commits and scrolls. Never emit focus, click or input.
        let frame: number | undefined
        const cancel = () => {
          if (frame !== undefined) cancelAnimationFrame(frame)
          activate()
        }
        const follow = (e: KeyboardEvent) => {
          if (e.isComposing || e.keyCode === 229) return
          cancel()
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          frame = requestAnimationFrame(() => {
            const row = document.getElementById(search.getAttribute('aria-activedescendant') ?? '')
            if (search === document.activeElement && row && list.contains(row) && buttons.includes(row))
              activate(row)
          })
        }
        const controller = new AbortController()
        const opts = { signal: controller.signal }
        menu.addEventListener('keydown', follow, opts)
        menu.addEventListener('pointermove', cancel, opts)
        menu.addEventListener('pointerdown', cancel, opts)
        search.addEventListener('blur', cancel, opts)
        restore.push(() => {
          controller.abort()
          cancel()
        })
      }
      // Only the native model and reasoning panes. A contributed detail pane
      // is role=group and has neither our search list nor these top-level rows.
      for (const row of menu.querySelectorAll<HTMLButtonElement>(
        ':scope > div[role=menu] [data-menu-group] button[role=menuitemradio]',
      ))
        buttons.push(row)
      if (menu.getAttribute('role') === 'menu') {
        for (const row of menu.querySelectorAll<HTMLButtonElement>(':scope > button[role=menuitem]')) {
          const name = row.firstElementChild?.textContent
          if ((name === t('menu.model') || name === t('menu.effort')) && !buttons.includes(row))
            buttons.push(row)
        }
        for (const row of menu.querySelectorAll<HTMLButtonElement>(
          ':scope > div > button[role=menuitemradio]',
        ))
          if (!buttons.includes(row)) buttons.push(row)
      }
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
const NativeAnchor = forwardRef<
  HTMLElement,
  { target: HTMLElement; active?: HTMLElement; onFocus?: () => void; onPointerLeave?: () => void }
>(function NativeAnchor({ target, active, ...events }, ref) {
  useImperativeHandle(ref, () => target, [target])
  useLayoutEffect(() => {
    if (active && active !== target) events.onPointerLeave?.()
    else if (active === target || target.matches(':focus-visible')) events.onFocus?.()
  }, [active, target])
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

function tip(target: HTMLElement) {
  if (target.getAttribute('role') === 'menuitemradio') {
    const group = target.closest('[data-menu-group]')?.querySelector('[data-menu-group-heading]')
    if (group) return '选择模型 · ' + group.textContent + ' · ' + target.textContent
    return '选择推理等级 · ' + target.textContent
  }
  if (target.getAttribute('role') === 'menuitem') {
    return '选择' + target.firstElementChild?.textContent + ' · ' + target.children[1]?.textContent
  }
  return target.getAttribute('aria-label') || target.textContent || '选择模型和推理等级'
}

export function installEffortLocale(ctx: Context) {
  ctx.inject(['locale', 'modelDirectories'], (scope) =>
    scope.slots.inject(slot, () =>
      scope.slots.register(
        { name: slot, id: 'bridge-effort-labels' },
        function EffortLocale({ sessionId }: PropsRuntime<typeof slot>) {
          const entry = useComposerEntry(scope, 'conversation.input.model')
          const marker = useRef<HTMLSpanElement>(null)
          const [active, activate] = useState<HTMLElement>()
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
            return observePicker(
              picker,
              store,
              scope.locale,
              (next) =>
                setButtons((old) =>
                  next.length === old.buttons.length && next.every((button, i) => button === old.buttons[i])
                    ? old
                    : { buttons: next, revision: old.revision + 1 },
                ),
              activate,
            )
          }, [sessionId, entry])
          return (
            <>
              <span hidden ref={marker} />
              {buttons.map((target, i) => (
                <Tooltip
                  key={revision + '-' + i + (active === target ? '-active' : '')}
                  portal
                  side="top"
                  delayMs={100}
                  focusDelayMs={0}
                  label={() => tip(target)}
                >
                  <NativeAnchor target={target} active={active} />
                </Tooltip>
              ))}
            </>
          )
        },
      ),
    ),
  )
}
