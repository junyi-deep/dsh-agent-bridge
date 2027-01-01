import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from 'react'

export function useDialog(open: boolean, close: () => void) {
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useRef(close)
  useLayoutEffect(() => {
    dismiss.current = close
  })
  useEffect(() => {
    if (!open) return
    const previous = document.activeElement
    panel.current?.querySelector('button')?.focus()
    const away = (e: PointerEvent) => {
      if (e.target instanceof Node && !panel.current?.contains(e.target)) dismiss.current()
    }
    document.addEventListener('pointerdown', away, true)
    return () => {
      document.removeEventListener('pointerdown', away, true)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [open])
  return {
    ref: panel,
    onKeyDown(e: KeyboardEvent) {
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return
      e.stopPropagation()
      close()
    },
  }
}
