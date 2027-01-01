import { useText } from './i18n.tsx'
import { Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useState, type ButtonHTMLAttributes, type HTMLAttributes } from 'react'

// DSH handles Escape for pinned tips only. Temporarily suppress ordinary hints
// without moving focus, consuming Escape, or enabling click-to-pin on touch.
function useTip<T extends HTMLElement>(props: HTMLAttributes<T>) {
  const [active, track] = useState(false)
  const [dismissed, dismiss] = useState(false)
  useEffect(() => {
    if (!active) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing) dismiss(true)
    }
    document.addEventListener('keydown', escape, true)
    return () => document.removeEventListener('keydown', escape, true)
  }, [active])
  const leave = () => {
    track(false)
    dismiss(false)
  }
  const handlers: HTMLAttributes<T> = {
    onFocus: (event) => {
      props.onFocus?.(event)
      track(true)
    },
    onBlur: (event) => {
      props.onBlur?.(event)
      leave()
    },
    onPointerEnter: (event) => {
      props.onPointerEnter?.(event)
      if (event.pointerType !== 'touch') track(true)
    },
    onPointerLeave: (event) => {
      props.onPointerLeave?.(event)
      leave()
    },
  }
  return { dismissed, handlers }
}

// DSH portals the bubble above the zoom transform and scrolling flyouts.
export function Action({
  title,
  disabled,
  disabledReason,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { title: string; disabledReason?: string }) {
  const tr = useText()
  const reason = disabled ? disabledReason || tr('操作正在进行，请稍候') : undefined
  const hint = [title || props['aria-label'] || tr('查看详情'), reason].filter(Boolean).join(' · ')
  const { dismissed, handlers } = useTip<HTMLButtonElement>(props)
  return (
    <Tooltip
      portal
      disabled={dismissed}
      side="top"
      delayMs={100}
      focusDelayMs={0}
      label={hint}
      maxWidth={320}
    >
      <button
        {...props}
        {...handlers}
        type={props.type ?? 'button'}
        aria-disabled={disabled || props['aria-disabled']}
        aria-description={reason || props['aria-description']}
        onKeyDown={disabled ? undefined : props.onKeyDown}
        onClick={
          disabled
            ? (e) => {
                // Includes implicit Enter on a form's default submit button.
                e.preventDefault()
                e.stopPropagation()
              }
            : props.onClick
        }
      />
    </Tooltip>
  )
}

export function Disclosure({ children, title }: { children: React.ReactNode; title: string }) {
  const tr = useText()
  const { dismissed, handlers } = useTip<HTMLElement>({})
  return (
    <Tooltip
      label={tr('展开或收起 · {0}', title)}
      disabled={dismissed}
      portal
      side="top"
      delayMs={100}
      focusDelayMs={0}
    >
      <summary {...handlers}>{children}</summary>
    </Tooltip>
  )
}
