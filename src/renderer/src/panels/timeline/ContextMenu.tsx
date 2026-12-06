/**
 * Lightweight context menu + inline prompt (Electron has no window.prompt).
 * Each panel owns one via `useContextMenu()` / `usePrompt()` and renders the returned element.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { NumberStepper, cx } from '@/ui/primitives'
import './menu.css'

export type MenuItem =
  | {
      label: string
      onSelect: () => void
      disabled?: boolean
      danger?: boolean
      hint?: string
      checked?: boolean
      /** Color swatch shown before the label. */
      color?: string
    }
  | { separator: true }
  | { heading: string }

interface MenuState {
  x: number
  y: number
  items: MenuItem[]
}

/** Keeps a fixed-position box inside the window. */
function useClampToViewport(ref: React.RefObject<HTMLDivElement | null>, x: number, y: number): { left: number; top: number } {
  const [pos, setPos] = useState({ left: x, top: y })
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const r = el.getBoundingClientRect()
    setPos({
      left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)),
      top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4))
    })
  }, [ref, x, y])
  return pos
}

/** Closes on outside pointer-down and on Escape (swallowed so global hotkeys don't also fire). */
function useDismiss(ref: React.RefObject<HTMLDivElement | null>, close: () => void): void {
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        e.preventDefault()
        close()
      }
    }
    const onBlur = (): void => close()
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [ref, close])
}

function Menu(props: MenuState & { close: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const pos = useClampToViewport(ref, props.x, props.y)
  useDismiss(ref, props.close)
  return createPortal(
    <div ref={ref} className="cm" style={pos} onContextMenu={(e) => e.preventDefault()}>
      {props.items.map((it, i) => {
        if ('separator' in it) return <div key={i} className="cm-sep" />
        if ('heading' in it) return <div key={i} className="cm-heading">{it.heading}</div>
        return (
          <button
            key={i}
            className={cx('cm-item', it.danger && 'danger', it.checked && 'checked')}
            disabled={it.disabled}
            onClick={() => {
              props.close()
              it.onSelect()
            }}
          >
            <span className="cm-check">{it.checked ? '✓' : it.color ? <i style={{ background: it.color }} /> : null}</span>
            <span className="cm-label">{it.label}</span>
            {it.hint && <span className="cm-hint">{it.hint}</span>}
          </button>
        )
      })}
    </div>,
    document.body
  )
}

export function useContextMenu(): {
  element: ReactNode
  open: (e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => void
  close: () => void
} {
  const [state, setState] = useState<MenuState | null>(null)
  const close = useCallback(() => setState(null), [])
  const open = useCallback((e: { clientX: number; clientY: number; preventDefault?: () => void }, items: MenuItem[]) => {
    e.preventDefault?.()
    setState({ x: e.clientX, y: e.clientY, items })
  }, [])
  return { element: state ? <Menu {...state} close={close} /> : null, open, close }
}

// ---------------------------------------------------------------- inline prompt

export interface PromptRequest {
  x: number
  y: number
  label: string
  value: string
  type?: 'text' | 'number'
  min?: number
  max?: number
  /** Color choices shown under the input (e.g. marker colors). */
  colors?: string[]
  color?: string
  /** Extra integer field (e.g. a marker's frame), shown above the main input. */
  number?: {
    label: string
    value: number
    min?: number
    max?: number
    /** Live description of the current value, e.g. "Shot 2 · frame 5 · 00:00:03:12". */
    describe?: (n: number) => string
    /** Focus this field instead of the main input when the prompt opens. */
    focus?: boolean
  }
  onSubmit: (value: string, color?: string, number?: number) => void
}

function Prompt(props: PromptRequest & { close: () => void }): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(props.value)
  const [color, setColor] = useState(props.color)
  const [num, setNum] = useState(props.number?.value ?? 0)
  // The stepper commits on Enter / blur just before submit runs (same event), so read the latest value from a ref.
  const numRef = useRef(num)
  const setNumber = (n: number): void => {
    numRef.current = n
    setNum(n)
  }
  const pos = useClampToViewport(ref, props.x, props.y)
  useDismiss(ref, props.close)
  const focusNumber = !!props.number?.focus
  useEffect(() => {
    const el = focusNumber ? ref.current?.querySelector<HTMLInputElement>('.cm-prompt-number input') : input.current
    el?.focus()
    el?.select()
  }, [focusNumber])
  const submit = (): void => {
    props.close()
    props.onSubmit(value, color, props.number ? numRef.current : undefined)
  }
  return createPortal(
    <div ref={ref} className="cm cm-prompt" style={pos}>
      {props.number && (
        <div
          className="cm-prompt-number"
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        >
          <label className="cm-prompt-label">{props.number.label}</label>
          <NumberStepper value={num} min={props.number.min} max={props.number.max} onChange={setNumber} />
          {props.number.describe && <span className="cm-prompt-hint">{props.number.describe(num)}</span>}
        </div>
      )}
      <label className="cm-prompt-label">{props.label}</label>
      <div className="cm-prompt-row">
        <input
          ref={input}
          type={props.type ?? 'text'}
          min={props.min}
          max={props.max}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') submit()
          }}
        />
        <button className="cm-ok" onClick={submit}>
          OK
        </button>
      </div>
      {props.colors && (
        <div className="cm-swatches">
          {props.colors.map((c) => (
            <button key={c} className={cx(c === color && 'on')} style={{ background: c }} onClick={() => setColor(c)} />
          ))}
        </div>
      )}
    </div>,
    document.body
  )
}

export function usePrompt(): { element: ReactNode; ask: (r: PromptRequest) => void } {
  const [req, setReq] = useState<PromptRequest | null>(null)
  const close = useCallback(() => setReq(null), [])
  const ask = useCallback((r: PromptRequest) => setReq(r), [])
  return { element: req ? <Prompt {...req} close={close} /> : null, ask }
}
