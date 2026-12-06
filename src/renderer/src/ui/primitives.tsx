/**
 * Shared UI primitives for the Studio Classic look. Use these instead of ad-hoc styles so the UI
 * can be re-skinned later from theme.css + primitives.css alone.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import './primitives.css'

export function cx(...c: (string | false | null | undefined)[]): string {
  return c.filter(Boolean).join(' ')
}

export function Panel(props: {
  title: ReactNode
  right?: ReactNode
  children: ReactNode
  collapsible?: boolean
  defaultOpen?: boolean
  className?: string
}): ReactNode {
  const [open, setOpen] = useState(props.defaultOpen ?? true)
  return (
    <section className={cx('ui-panel', props.className)}>
      <header
        className={cx('ui-panel-head', props.collapsible && 'clickable')}
        onClick={props.collapsible ? () => setOpen(!open) : undefined}
      >
        {props.collapsible && <span className={cx('ui-caret', open && 'open')}>▸</span>}
        <span className="ui-panel-title">{props.title}</span>
        <span className="ui-panel-right" onClick={(e) => e.stopPropagation()}>
          {props.right}
        </span>
      </header>
      {open && <div className="ui-panel-body">{props.children}</div>}
    </section>
  )
}

type BtnProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger'
  size?: 'sm' | 'md' | 'lg'
  active?: boolean
}

export function Button({ variant = 'default', size = 'md', active, className, ...rest }: BtnProps): ReactNode {
  return <button className={cx('ui-btn', `v-${variant}`, `s-${size}`, active && 'active', className)} {...rest} />
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; title?: string; disabled?: boolean }): ReactNode {
  return (
    <button
      role="switch"
      aria-checked={props.checked}
      title={props.title}
      disabled={props.disabled}
      className={cx('ui-toggle', props.checked && 'on')}
      onClick={() => props.onChange(!props.checked)}
    >
      <span />
    </button>
  )
}

export function Segmented<T extends string | number>(props: {
  value: T
  options: { value: T; label: ReactNode; title?: string }[]
  onChange: (v: T) => void
  size?: 'sm' | 'md'
  disabled?: boolean
}): ReactNode {
  return (
    <div className={cx('ui-seg', props.size === 'sm' && 's-sm')}>
      {props.options.map((o) => (
        <button
          key={String(o.value)}
          title={o.title}
          disabled={props.disabled}
          className={cx(o.value === props.value && 'active')}
          onClick={() => props.onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

export function Slider(props: {
  value: number
  min: number
  max: number
  step?: number
  onChange: (v: number) => void
  format?: (v: number) => string
}): ReactNode {
  const pct = ((props.value - props.min) / (props.max - props.min)) * 100
  return (
    <div className="ui-slider">
      <input
        type="range"
        min={props.min}
        max={props.max}
        step={props.step ?? 0.01}
        value={props.value}
        style={{ ['--pct' as string]: `${pct}%` }}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      {props.format && <span className="ui-slider-val mono">{props.format(props.value)}</span>}
    </div>
  )
}

export function Select<T extends string>(props: {
  value: T
  options: { value: T; label: string }[]
  onChange: (v: T) => void
  disabled?: boolean
  className?: string
}): ReactNode {
  return (
    <select
      className={cx('ui-select', props.className)}
      value={props.value}
      disabled={props.disabled}
      onChange={(e) => props.onChange(e.target.value as T)}
    >
      {props.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}

/**
 * Numeric text box with up/down buttons. Type a value (applied on Enter / blur), use the arrows, the
 * ArrowUp/ArrowDown keys or the mouse wheel. Values are clamped to [min, max] and rounded to `step`.
 */
export function NumberStepper(props: {
  value: number
  onChange: (v: number) => void
  min?: number
  max?: number
  step?: number
  /** Text after the number, e.g. "frames". */
  suffix?: ReactNode
  title?: string
  disabled?: boolean
  className?: string
}): ReactNode {
  const { value, min = -Infinity, max = Infinity, step = 1 } = props
  const [draft, setDraft] = useState<string | null>(null)
  const clamp = (n: number): number => Math.min(max, Math.max(min, Math.round(n / step) * step))
  const set = (n: number): void => {
    const v = clamp(n)
    if (v !== value) props.onChange(v)
  }
  const commit = (): void => {
    if (draft === null) return
    const n = Number(draft.trim())
    if (draft.trim() !== '' && Number.isFinite(n)) set(n)
    setDraft(null)
  }
  return (
    <div className={cx('ui-stepper', props.disabled && 'disabled', props.className)} title={props.title}>
      <input
        className="ui-stepper-input mono"
        type="text"
        inputMode="numeric"
        disabled={props.disabled}
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit()
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            setDraft(null)
            e.currentTarget.blur()
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            setDraft(null)
            set(value + (e.key === 'ArrowUp' ? step : -step))
          }
        }}
        onWheel={(e) => {
          if (document.activeElement !== e.currentTarget) return
          setDraft(null)
          set(value + (e.deltaY < 0 ? step : -step))
        }}
      />
      {props.suffix != null && <span className="ui-stepper-suffix">{props.suffix}</span>}
      <div className="ui-stepper-btns">
        <button type="button" tabIndex={-1} disabled={props.disabled || value >= max} onClick={() => set(value + step)} aria-label="Increase">
          <svg viewBox="0 0 10 6" width="9" height="6"><path d="M1 5 5 1 9 5" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
        <button type="button" tabIndex={-1} disabled={props.disabled || value <= min} onClick={() => set(value - step)} aria-label="Decrease">
          <svg viewBox="0 0 10 6" width="9" height="6"><path d="M1 1 5 5 9 1" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
      </div>
    </div>
  )
}

/**
 * Number text box with a dropdown of presets: type any value (applied on Enter / blur, ArrowUp/Down step
 * by 1) or open the list and pick one. Values are rounded and clamped to [min, max].
 */
export function NumberCombo(props: {
  value: number
  options: number[]
  onChange: (v: number) => void
  min?: number
  max?: number
  suffix?: string
  title?: string
  className?: string
}): ReactNode {
  const { value, min = 1, max = Infinity } = props
  const [draft, setDraft] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 0, top: 0, width: 0 })

  const set = (n: number): void => {
    const v = Math.min(max, Math.max(min, Math.round(n)))
    if (Number.isFinite(v) && v !== value) props.onChange(v)
  }
  const commit = (): void => {
    if (draft === null) return
    const n = parseFloat(draft)
    if (Number.isFinite(n)) set(n)
    setDraft(null)
  }

  useLayoutEffect(() => {
    if (!open) return
    const r = boxRef.current?.getBoundingClientRect()
    const w = listRef.current?.offsetWidth ?? 0
    if (r) setPos({ left: Math.max(4, Math.min(r.left, window.innerWidth - Math.max(w, r.width) - 4)), top: r.bottom + 4, width: r.width })
  }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node
      if (!listRef.current?.contains(t) && !boxRef.current?.contains(t)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    const close = (): void => setOpen(false)
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [open])

  return (
    <div ref={boxRef} className={cx('ui-combo', open && 'open', props.className)} title={props.title}>
      <input
        className="ui-combo-input mono"
        type="text"
        inputMode="numeric"
        value={draft ?? String(value)}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit()
            setOpen(false)
            e.currentTarget.blur()
          } else if (e.key === 'Escape') {
            setDraft(null)
            e.currentTarget.blur()
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault()
            setDraft(null)
            set(value + (e.key === 'ArrowUp' ? 1 : -1))
          }
        }}
      />
      {props.suffix && <span className="ui-combo-suffix">{props.suffix}</span>}
      <button type="button" className="ui-combo-btn" tabIndex={-1} onClick={() => setOpen((o) => !o)} aria-label="Show options">
        <svg viewBox="0 0 10 6" width="9" height="6"><path d="M1 1 5 5 9 1" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>
      {open &&
        createPortal(
          <div ref={listRef} className="ui-combo-list" style={{ left: pos.left, top: pos.top, minWidth: pos.width }}>
            {props.options.map((o) => (
              <button
                key={o}
                type="button"
                className={cx('ui-combo-opt', o === value && 'active')}
                onClick={() => {
                  setDraft(null)
                  set(o)
                  setOpen(false)
                }}
              >
                <span className="mono">{o}</span>
                {props.suffix && <span className="ui-combo-suffix">{props.suffix}</span>}
              </button>
            ))}
          </div>,
          document.body
        )}
    </div>
  )
}

export function Row(props: { label: ReactNode; children: ReactNode; className?: string }): ReactNode {
  return (
    <div className={cx('ui-row', props.className)}>
      <span className="ui-row-label">{props.label}</span>
      <div className="ui-row-ctl">{props.children}</div>
    </div>
  )
}

export function Tabs<T extends string>(props: {
  value: T
  tabs: { value: T; label: ReactNode }[]
  onChange: (v: T) => void
}): ReactNode {
  return (
    <div className="ui-tabs">
      {props.tabs.map((t) => (
        <button key={t.value} className={cx(t.value === props.value && 'active')} onClick={() => props.onChange(t.value)}>
          {t.label}
        </button>
      ))}
    </div>
  )
}

export function Pill(props: { children: ReactNode; tone?: 'ok' | 'warn' | 'danger' | 'muted'; title?: string }): ReactNode {
  return (
    <span className={cx('ui-pill', props.tone && `t-${props.tone}`)} title={props.title}>
      {props.children}
    </span>
  )
}
