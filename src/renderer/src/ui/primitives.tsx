/**
 * Shared UI primitives for the Studio Classic look. Use these instead of ad-hoc styles so the UI
 * can be re-skinned later from theme.css + primitives.css alone.
 */
import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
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
