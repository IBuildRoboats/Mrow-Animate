/** Small floating UI helpers for the camera panels: anchored popover, option list, inline name input. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '@/ui/primitives'

/**
 * Floating box anchored under `anchor` (portal, position: fixed — not clipped by scrolling panels).
 * Closes on outside mousedown and Escape.
 */
export function Popover(props: {
  anchor: RefObject<HTMLElement | null>
  onClose: () => void
  align?: 'left' | 'right'
  minWidth?: number
  className?: string
  children: ReactNode
}): ReactNode {
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ top: number; left: number; minWidth: number; maxHeight: number } | null>(null)
  const { onClose, anchor } = props
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useLayoutEffect(() => {
    const a = anchor.current
    if (!a) return
    const r = a.getBoundingClientRect()
    const minWidth = Math.max(props.minWidth ?? 0, r.width)
    const w = box.current?.offsetWidth ?? minWidth
    let left = props.align === 'right' ? r.right - w : r.left
    left = Math.max(6, Math.min(window.innerWidth - w - 6, left))
    let top = r.bottom + 4
    const h = box.current?.offsetHeight ?? 0
    let maxHeight = window.innerHeight - top - 8
    if (h > maxHeight && r.top > maxHeight) {
      // Not enough room below: open upwards.
      maxHeight = r.top - 12
      top = Math.max(6, r.top - 4 - Math.min(h, maxHeight))
    }
    setPos({ top, left, minWidth, maxHeight })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchor, props.align, props.minWidth, pos === null])

  useEffect(() => {
    const down = (e: MouseEvent): void => {
      const t = e.target as Node
      if (box.current?.contains(t) || anchor.current?.contains(t)) return
      closeRef.current()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        closeRef.current()
      }
    }
    const blur = (): void => closeRef.current()
    window.addEventListener('mousedown', down, true)
    window.addEventListener('keydown', key, true)
    window.addEventListener('blur', blur)
    window.addEventListener('resize', blur)
    return () => {
      window.removeEventListener('mousedown', down, true)
      window.removeEventListener('keydown', key, true)
      window.removeEventListener('blur', blur)
      window.removeEventListener('resize', blur)
    }
  }, [anchor])

  return createPortal(
    <div
      ref={box}
      className={cx('cam-pop', props.className)}
      style={
        pos
          ? { top: pos.top, left: pos.left, minWidth: pos.minWidth, maxHeight: pos.maxHeight }
          : { top: -9999, left: -9999, minWidth: props.minWidth }
      }
    >
      {props.children}
    </div>,
    document.body
  )
}

/** Scrollable list of options (used for property values and preset choice). */
export function OptionList<T extends string>(props: {
  value: T | null
  options: { value: T; label: ReactNode }[]
  onPick: (v: T) => void
}): ReactNode {
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center' })
  }, [])
  return (
    <div className="cam-optlist">
      {props.options.map((o) => (
        <button
          key={o.value}
          ref={o.value === props.value ? activeRef : undefined}
          className={cx('cam-opt', o.value === props.value && 'active')}
          onClick={() => props.onPick(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** One-line text input: Enter submits, Escape / blur cancels. */
export function InlineName(props: {
  initial?: string
  placeholder?: string
  submitLabel?: string
  onSubmit: (name: string) => void
  onCancel: () => void
}): ReactNode {
  const [v, setV] = useState(props.initial ?? '')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => {
    ref.current?.focus()
    ref.current?.select()
  }, [])
  const submit = (): void => {
    if (v.trim()) props.onSubmit(v.trim())
    else props.onCancel()
  }
  return (
    <div className="cam-inline">
      <input
        ref={ref}
        className="cam-input"
        value={v}
        placeholder={props.placeholder}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            submit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            props.onCancel()
          }
          e.stopPropagation()
        }}
        onBlur={(e) => {
          // Clicking the submit button counts as submit, anywhere else cancels.
          if ((e.relatedTarget as HTMLElement | null)?.dataset?.inlineSubmit) return
          props.onCancel()
        }}
      />
      <button className="ui-btn v-primary s-sm" data-inline-submit="1" onMouseDown={(e) => e.preventDefault()} onClick={submit}>
        {props.submitLabel ?? 'Save'}
      </button>
    </div>
  )
}
