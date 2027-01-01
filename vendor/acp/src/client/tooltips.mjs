import * as react from 'react'
import * as ui from '@deepseek-ai/dsh-client-ui-primitives/client'

// Only the local ACP renderer tags controls. Keep shared React untouched.
const controls = new Set([
  'button',
  'a',
  'summary',
  ui.Button,
  ui.Switch,
  ui.DisclosureRow,
  ui.JsonTree,
  ui.TerminalBlock,
  ui.DiffBlock,
  ui.Modal,
  ui.Pill,
  ui.MenuSurface,
  ui.Menu,
])

const scope = 'sab-acp-tip-scope'
const mark = (name) => (name ? name + ' ' : '') + scope

function create(type, props, ...children) {
  if (type === ui.Tooltip) {
    // Keep the richer account/approval descriptions and click behaviour.
    return react.createElement(type, {
      ...props,
      delayMs: 100,
      focusDelayMs: 0,
      children: react.cloneElement(props.children, {
        'data-sab-existing-tip': '',
      }),
    })
  }
  if (!controls.has(type)) return react.createElement(type, props, ...children)
  const next = { ...props, className: mark(props?.className) }
  if (type === ui.Menu) next.listClassName = mark(props.listClassName)
  if ((type === 'button' || type === ui.Button || type === 'a') && next.title) {
    next['data-sab-tip'] = next.title
    if (!next['aria-labelledby'] && !children.some((child) => typeof child === 'string' && child.trim())) {
      next['aria-label'] ||= next.title
    }
    delete next.title
  }
  return react.createElement(type, next, ...children)
}

function owns(node) {
  if (node.closest('.' + scope)) return true
  // JsonTree's copy menu and Menu's nested page portal separately. Match
  // their unique CSS anchor to the owning control, never a global menu.
  const panel = node.closest('[style*="--dsh-submenu-parent:"],[style*="position-anchor:"]')
  if (!panel) return false
  const anchor = panel.style.getPropertyValue('--dsh-submenu-parent') || panel.style.getPropertyValue('position-anchor')
  if (!/^--dsh-(menu-trigger|submenu-parent)-[\w-]+$/.test(anchor)) return false
  return Array.from(document.querySelectorAll('[style*="anchor-name:"]')).some(
    (el) => el.style.getPropertyValue('anchor-name') === anchor && el.closest('.' + scope),
  )
}

function label(node, locale) {
  const text = (node.dataset.sabTip || node.getAttribute('aria-label') || node.title || node.innerText || '')
    .trim()
    .replace(/\s+/g, ' ')
  const zh = /^zh(?:-|$)/i.test(locale.getLocale().active)
  const short = text.length > 150 ? text.slice(0, 149) + '…' : text
  if (node.matches('[role="switch"][aria-checked]')) {
    const checked = node.getAttribute('aria-checked') === 'true'
    const action = zh ? (checked ? '关闭' : '开启') : checked ? 'Turn off' : 'Turn on'
    return action + ' · ' + short
  }
  const expanded = node.matches('summary') ? node.parentElement.open : node.getAttribute('aria-expanded')
  if (expanded == null) return short
  const open = String(expanded) === 'true'
  const verb = zh ? (open ? '收起' : '展开') : open ? 'Collapse' : 'Expand'
  return short ? verb + ' · ' + short : verb
}

export function mountTooltips(locale) {
  const abort = new AbortController()
  const bubble = document.createElement('div')
  bubble.id = 'sab-acp-tip-' + Math.random().toString(36).slice(2)
  bubble.setAttribute('role', 'tooltip')
  bubble.style.cssText =
    'position:fixed;z-index:2147483647;pointer-events:none;box-sizing:border-box;max-width:min(320px,calc(100vw - 16px));padding:5px 9px;border-radius:7px;background:var(--dsw-alias-label-primary,CanvasText);color:var(--dsw-alias-bg-base,Canvas);box-shadow:0 2px 9px #0003;font:500 12px/1.45 system-ui,sans-serif;white-space:normal;overflow-wrap:anywhere'
  let current, timer, originalTitle
  function refresh() {
    if (!current?.isConnected) hide()
    else if (bubble.isConnected && bubble.textContent !== label(current, locale)) show()
  }
  // A translated name can change after the locale notification, when React
  // commits. Never infer the interface language from account or model names.
  const observer = new MutationObserver((updates) => {
    if (!current?.isConnected || updates.some(({ target }) => current.contains(target))) refresh()
  })
  const unwatch = locale.subscribe(refresh)
  function hide() {
    clearTimeout(timer)
    observer.disconnect()
    bubble.remove()
    if (!current) return
    if (originalTitle && !current.hasAttribute('title')) current.title = originalTitle
    originalTitle = undefined
    const ids = current.getAttribute('aria-describedby')?.split(/\s+/) ?? []
    if (ids.includes(bubble.id)) {
      const rest = ids.filter((id) => id !== bubble.id).join(' ')
      if (rest) current.setAttribute('aria-describedby', rest)
      else current.removeAttribute('aria-describedby')
    }
    current = undefined
  }
  function show() {
    if (!current?.isConnected) return hide()
    const hint = label(current, locale)
    if (!hint) return hide()
    // Some DSH controls (e.g. JsonTree copy) supply both a name and a
    // title. Suppress the delayed native duplicate only while ours is open.
    if (current.title && current.hasAttribute('aria-label')) {
      originalTitle = current.title
      current.removeAttribute('title')
    }
    bubble.textContent = hint
    bubble.style.left = bubble.style.top = '0px'
    document.body.append(bubble)
    const rect = current.getBoundingClientRect()
    const { width, height } = bubble.getBoundingClientRect()
    const left = rect.left + (rect.width - width) / 2
    const top = rect.top >= height + 16 ? rect.top - height - 8 : rect.bottom + 8
    bubble.style.left = Math.max(8, Math.min(left, document.documentElement.clientWidth - width - 8)) + 'px'
    bubble.style.top = Math.max(8, Math.min(top, document.documentElement.clientHeight - height - 8)) + 'px'
    const ids = current.getAttribute('aria-describedby')
    if (!ids?.split(/\s+/).includes(bubble.id))
      current.setAttribute('aria-describedby', ids ? ids + ' ' + bubble.id : bubble.id)
    observer.observe(current, {
      attributes: true,
      attributeFilter: ['aria-label', 'data-sab-tip', 'aria-checked', 'aria-expanded'],
      childList: true,
      characterData: true,
      subtree: true,
    })
    observer.observe(document.body, { childList: true, subtree: true })
  }
  function enter(event) {
    if (event.pointerType === 'touch') return
    const node = event.target.closest?.('button,summary,a[href],[role="button"],[role="menuitem"],[role="switch"]')
    if (!node || node.hasAttribute('data-sab-existing-tip') || !owns(node)) return
    if (node === current && (bubble.isConnected || event.type === 'pointerover')) return
    hide()
    current = node
    if (event.type === 'focusin') show()
    else timer = setTimeout(show, 100)
  }
  function leave(event) {
    if (!current?.contains(event.target)) return
    // A language or zoom change can move a focused button away from a
    // stationary pointer. Keyboard users keep the hint until focus leaves.
    if (event.type === 'pointerout' && document.activeElement === current) return
    if (!(event.relatedTarget instanceof Node && current.contains(event.relatedTarget))) hide()
  }
  for (const [event, fn] of Object.entries({
    pointerover: enter,
    focusin: enter,
    pointerout: leave,
    focusout: leave,
    pointerdown: hide,
    click: hide,
    scroll: hide,
    keydown: (event) => {
      if (event.key === 'Escape' && !event.isComposing) hide()
    },
  }))
    document.addEventListener(event, fn, {
      capture: true,
      signal: abort.signal,
    })
  for (const event of ['blur', 'resize']) window.addEventListener(event, hide, { signal: abort.signal })
  return () => {
    abort.abort()
    unwatch()
    hide()
  }
}

/** @type {typeof react.createElement} */
export const h = create
