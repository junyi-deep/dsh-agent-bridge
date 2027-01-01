import { useRef, type HTMLAttributes } from 'react'

// Limit the guard to the Bridge surface (including React portals). The
// committing Enter can arrive after compositionend and before keyup on WebKit.
export function useCompositionGuard(): HTMLAttributes<HTMLElement> {
  const composing = useRef(false)
  const ended = useRef(false)
  return {
    onCompositionStartCapture: () => {
      composing.current = true
    },
    onCompositionEndCapture: () => {
      composing.current = false
      ended.current = true
    },
    onBlurCapture: () => {
      composing.current = ended.current = false
    },
    onKeyUpCapture: () => {
      ended.current = false
    },
    onKeyDownCapture: (e) => {
      const ime = composing.current || e.nativeEvent.isComposing || e.keyCode === 229
      const late = ended.current
      ended.current = false
      if (!ime && !late) return
      // Leave native candidate selection intact, but never interpret the key
      // as menu navigation, an implicit form submit or panel dismissal.
      e.stopPropagation()
      if (!ime && e.key === 'Enter') e.preventDefault()
    },
  }
}
