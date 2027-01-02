import { useText } from './i18n.tsx'
import { groupedModels } from './kernels.ts'
import { Action } from './action.tsx'
import { AgentIcon } from './icons.tsx'
import { engine, profiles } from './profile-directory.ts'
import type { Engine } from '../shared/schema.ts'
import { createPortal } from 'react-dom'
import { Menu } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useState, useLayoutEffect, useEffect, useRef, useId } from 'react'
import { Glyph } from './glyph.tsx'

type Option = {
  id: string
  label: string
  disabled?: boolean
  provider?: string
  engine?: Engine
  caption?: string
  detail?: string
  group?: { id: string; label: string }
}
interface Props {
  grouped?: boolean
  icon?: '成员' | '任务'
  items: Option[]
  label: string
  value?: string
  defaultValue?: string
  name?: string
  disabled?: boolean
  disabledReason?: string
  required?: boolean
  title?: string
  placeholder?: string
  onChange?: (id: string) => void
}

// Keep the displayed choice and submitted value together. Never redirect work
// to the first remaining session when the selected participant disappears.
export function Choice({
  grouped,
  icon,
  items,
  label,
  value,
  defaultValue,
  name,
  disabled,
  disabledReason,
  required,
  title,
  placeholder,
  onChange,
}: Props) {
  const tr = useText()
  profiles.useValue()
  const menuId = 'sab-choice-' + useId().replace(/[^a-z0-9_-]/gi, '')
  const [local, setLocal] = useState(defaultValue ?? (placeholder ? undefined : items[0]?.id))
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [toggled, setToggled] = useState(new Set<string>())
  const search = (value: string) => {
    setQuery(value)
    setToggled(new Set())
  }
  const id = value ?? local ?? (placeholder ? '' : items[0]?.id)
  const selected = items.find((x) => x.id === id)
  const caption =
    selected?.label ?? (items.length ? (placeholder ?? tr('请重新选择')) : (placeholder ?? tr('暂无可选项')))
  const close = () => {
    setOpen(false)
    search('')
  }
  const term = query.trim().toLowerCase()
  const searchable = grouped || items.length >= 6
  const shown = searchable && term ? items.filter((x) => x.label.toLowerCase().includes(term)) : items
  const render = (x: Option) =>
    x.provider || x.engine ? (
      <>
        <AgentIcon agent={x.engine ?? engine(x.provider!)} />
        {(x.caption ?? x.label) && (
          <span>
            {grouped && x.group && x.group.id !== 'dsh' ? x.group.label + ' · ' : ''}
            {x.caption ?? x.label}
          </span>
        )}
      </>
    ) : (
      <span>{x.label}</span>
    )
  const option = (x: Option) => ({
    ...x,
    // Keep disabled rows in DSH's arrow-key walk. They are inert both here
    // and in onSelect, including Enter from a focused search field.
    disabled: false,
    label: (
      <MenuCaption label={x.label} hint={label + ' · ' + x.label} disabled={x.disabled}>
        {grouped ? <span className="sab-model-name">{x.caption ?? x.label}</span> : render(x)}
        {x.detail && <small>{x.detail}</small>}
      </MenuCaption>
    ),
  })
  const groups = grouped ? groupedModels(items, id, term, toggled) : []
  const menuItems = grouped
    ? groups.flatMap((group) => {
        const { id, provider, expanded, current, count } = group
        if (term) return [{ type: 'label' as const, id, text: group.label }, ...group.children.map(option)]
        const summary = [group.label, current, tr('{0} 个模型', count)].filter(Boolean).join(' · ')
        const hint = (expanded ? tr('收起') : tr('展开')) + ' · ' + summary
        return [
          {
            id,
            disabled: false,
            label: (
              <MenuCaption label={hint} hint={hint} expanded={expanded}>
                <AgentIcon agent={engine(provider)} />
                <span className="sab-group-name">{group.label}</span>
                <span className="sab-group-value">{current}</span>
                <span className="sab-group-count">{count}</span>
                <Glyph name="down" />
              </MenuCaption>
            ),
          },
          ...(expanded ? group.children.map(option) : []),
        ]
      })
    : shown.map(option)
  return (
    <>
      {name && <input type="hidden" name={name} disabled={disabled} value={selected?.id ?? ''} />}
      <Menu
        className="sab-choice"
        listClassName={menuId}
        open={open && !disabled && !!items.length}
        portal
        autoFocus
        minWidthFromAnchor
        maxVisibleRows={8}
        search={
          searchable
            ? {
                label: tr('搜索') + (tr.zh ? '' : ' ') + label.replace(/^(选择|Choose |Select )/, ''),
                value: query,
                onChange: search,
                clearLabel: tr('清除搜索'),
                emptyMessage: tr('没有匹配项'),
                skipAutoFocusOnTouch: true,
              }
            : undefined
        }
        items={menuItems}
        selectedId={selected?.id}
        onClose={close}
        onSelect={(next) => {
          if (items.some((x) => x.id === next && x.disabled)) return
          if (groups.some((g) => g.id === next)) {
            setToggled((prev) => {
              const updated = new Set(prev)
              if (updated.has(next)) updated.delete(next)
              else updated.add(next)
              return updated
            })
            return
          }
          close()
          if (next === selected?.id) return
          setLocal(next)
          onChange?.(next)
        }}
        anchor={
          <Action
            type="button"
            className="sab-trigger"
            aria-label={label + (tr.zh ? '，' : ', ') + caption}
            aria-haspopup="menu"
            aria-expanded={open && !disabled && !!items.length}
            title={title || label + ' · ' + caption}
            disabled={disabled || !items.length}
            disabledReason={disabledReason || (!items.length ? caption : undefined)}
            data-missing={required && !disabled && !selected ? '' : undefined}
            onClick={() => (open ? close() : setOpen(true))}
            onKeyDown={(e) => {
              if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                setOpen(true)
              }
            }}
          >
            {icon && <Glyph name={icon} />}
            {selected ? render(selected) : <span>{caption}</span>}
            <Glyph name="down" />
          </Action>
        }
      />
      {open && searchable && !disabled && !!items.length && (
        <MenuCaption label={tr('清除搜索')} hint={tr('清除搜索')} clear={menuId}>
          {null}
        </MenuCaption>
      )}
    </>
  )
}

// DSH owns the actual menuitem button. Anchor its hint to the full row,
// not to the small logo nested inside the item label.
let dismissMenuHint: (() => void) | undefined
export function MenuCaption({
  hint,
  label,
  children,
  expanded,
  disabled,
  clear,
}: {
  hint: string
  label: string
  children: React.ReactNode
  expanded?: boolean
  disabled?: boolean
  clear?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [anchor, set] = useState<HTMLButtonElement>()
  const bubble = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (!disabled) return
    const row = ref.current?.closest('button')
    row?.setAttribute('aria-disabled', 'true')
    return () => row?.removeAttribute('aria-disabled')
  }, [disabled])
  useLayoutEffect(() => {
    if (expanded === undefined) return
    const row = ref.current?.closest('button')
    row?.setAttribute('aria-expanded', String(expanded))
    return () => row?.removeAttribute('aria-expanded')
  }, [expanded])
  useEffect(() => {
    // The menu surface is portaled and may remount after a search.
    let row = ref.current?.closest('button')
    let timer: ReturnType<typeof setTimeout> | undefined
    const hide = () => {
      if (dismissMenuHint === hide) dismissMenuHint = undefined
      clearTimeout(timer)
      set(undefined)
    }
    const show = () => {
      dismissMenuHint?.()
      dismissMenuHint = hide
      clearTimeout(timer)
      if (row?.isConnected) set(row)
    }
    const focus = () => {
      if (row?.matches(':focus-visible')) show()
    }
    const enter = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') {
        dismissMenuHint?.()
        dismissMenuHint = hide
        timer = setTimeout(show, 100)
      }
    }
    if (clear) {
      const listener = (event: Event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        const button = target.closest<HTMLButtonElement>('.' + clear + ' [data-search-field] button')
        if (!button) return
        row = button
        if (event.type === 'focusin') focus()
        else if (event instanceof PointerEvent && event.type === 'pointerover') enter(event)
        else hide()
      }
      const controller = new AbortController()
      for (const type of ['focusin', 'focusout', 'pointerover', 'pointerout', 'pointerdown'])
        document.addEventListener(type, listener, { capture: true, signal: controller.signal })
      return () => {
        controller.abort()
        if (dismissMenuHint === hide) dismissMenuHint = undefined
        clearTimeout(timer)
      }
    }
    if (!row) return
    const target = row
    // DSH's composer keeps focus while arrow keys move the active option.
    // Observe only this contributed option and leave selection to DSH.
    const selected = () => (target.getAttribute('aria-selected') === 'true' ? show() : hide())
    const highlight = target.matches('[role=option]') ? new MutationObserver(selected) : undefined
    highlight?.observe(target, { attributes: true, attributeFilter: ['aria-selected'] })
    if (highlight && target.getAttribute('aria-selected') === 'true') show()
    target.addEventListener('pointerenter', enter)
    const leave = () => {
      if (!target.matches(':focus-visible, [aria-selected=true]')) hide()
    }
    row.addEventListener('pointerleave', leave)
    row.addEventListener('focus', focus)
    row.addEventListener('blur', hide)
    row.addEventListener('pointerdown', hide)
    focus()
    return () => {
      if (dismissMenuHint === hide) dismissMenuHint = undefined
      clearTimeout(timer)
      highlight?.disconnect()
      target.removeEventListener('pointerenter', enter)
      target.removeEventListener('pointerleave', leave)
      target.removeEventListener('focus', focus)
      target.removeEventListener('blur', hide)
      target.removeEventListener('pointerdown', hide)
    }
  }, [clear])
  useLayoutEffect(() => {
    const tip = bubble.current
    if (!anchor || !tip) return
    const position = () => {
      const row = anchor.getBoundingClientRect()
      const box = tip.getBoundingClientRect()
      const width = document.documentElement.clientWidth
      const height = document.documentElement.clientHeight
      // Keep the next approval choice visible while navigating the list.
      const list = anchor.closest('.sab-access-list')?.getBoundingClientRect()
      if (list) {
        const right = list.right + 6
        const left = list.left - box.width - 6
        if (right + box.width <= width - 8 || left >= 8) {
          tip.style.left = (right + box.width <= width - 8 ? right : left) + 'px'
          tip.style.top = Math.max(8, Math.min(row.top, height - box.height - 8)) + 'px'
          return
        }
        if (list.top >= box.height + 14) {
          tip.style.left = Math.max(8, Math.min(list.left, width - box.width - 8)) + 'px'
          tip.style.top = list.top - box.height - 6 + 'px'
          return
        }
      }
      const above = row.top - box.height - 4
      const below = row.bottom + 4
      const top = above >= 8 && (below + box.height > height - 8 || row.top > height / 2)
        ? above : below
      tip.style.left = Math.max(8, Math.min(row.left, width - box.width - 8)) + 'px'
      tip.style.top = Math.max(8, Math.min(top, height - box.height - 8)) + 'px'
    }
    const transfer = (event: FocusEvent) => {
      if (!clear && event.target !== anchor) set(undefined)
    }
    position()
    const resize = new ResizeObserver(position)
    resize.observe(tip)
    document.addEventListener('focusin', transfer)
    window.addEventListener('resize', position)
    document.addEventListener('scroll', position, true)
    return () => {
      resize.disconnect()
      document.removeEventListener('focusin', transfer)
      window.removeEventListener('resize', position)
      document.removeEventListener('scroll', position, true)
    }
  }, [anchor, clear, hint])
  return (
    <span
      hidden={!!clear}
      ref={ref}
      className={clear ? undefined : 'sab-agent-choice'}
      data-expanded={expanded}
      aria-label={label}
    >
      {children}
      {anchor &&
        createPortal(
          <span
            role="tooltip"
            className="sab-choice-hint"
            ref={bubble}
          >
            {hint}
          </span>,
          document.body,
        )}
    </span>
  )
}
