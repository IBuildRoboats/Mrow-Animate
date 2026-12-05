/** "Guides" dropdown in the viewer toolbar: check each overlay on/off, pick an aspect mask. Stays open while you toggle. */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { GuideSettings } from '@shared/project'
import { updateGuides } from '@/state/actions'
import { Button, cx } from '@/ui/primitives'
import { IconGrid } from './icons'
import '@/panels/timeline/menu.css'

const TOGGLES: { key: 'thirds' | 'grid' | 'safe' | 'center'; label: string; hint?: string }[] = [
  { key: 'thirds', label: 'Rule of thirds', hint: 'G' },
  { key: 'grid', label: 'Grid' },
  { key: 'safe', label: 'Action / title safe' },
  { key: 'center', label: 'Center cross' }
]

const ASPECTS: { value: number | null; label: string }[] = [
  { value: null, label: 'None' },
  { value: 4 / 3, label: '4:3' },
  { value: 16 / 9, label: '16:9' },
  { value: 1.85, label: '1.85:1' },
  { value: 2, label: '2:1' },
  { value: 2.39, label: '2.39:1 (scope)' }
]

const sameAspect = (a: number | null, b: number | null): boolean => (a === null || b === null ? a === b : Math.abs(a - b) < 0.01)

export function GuidesMenu(props: { guides: GuideSettings }): ReactNode {
  const g = props.guides
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLSpanElement>(null)
  const closeMenu = useCallback(() => setOpen(false), [])
  const on = TOGGLES.filter((t) => g[t.key]).length + (g.aspectMask ? 1 : 0)

  return (
    <>
      <span ref={btnRef}>
        <Button size="sm" active={open || on > 0} onClick={() => setOpen((o) => !o)} title="Guides: thirds, grid, safe areas, center, aspect mask">
          <IconGrid /> Guides{on > 0 && <span className="mono vt-badge">{on}</span>}
          <svg viewBox="0 0 10 6" width="8" height="5" className="vt-caret">
            <path d="M1 1 5 5 9 1" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </Button>
      </span>
      {open && <GuidesPopover anchor={btnRef} guides={g} close={closeMenu} />}
    </>
  )
}

function GuidesPopover(props: { anchor: React.RefObject<HTMLSpanElement | null>; guides: GuideSettings; close: () => void }): ReactNode {
  const g = props.guides
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState({ left: 0, top: 0 })
  useLayoutEffect(() => {
    const a = props.anchor.current?.getBoundingClientRect()
    const el = ref.current
    if (!a || !el) return
    setPos({ left: Math.max(4, Math.min(a.left, window.innerWidth - el.offsetWidth - 4)), top: a.bottom + 4 })
  }, [props.anchor])
  // Close on a click outside (the toolbar button toggles by itself) or Escape.
  const { anchor, close } = props
  useEffect(() => {
    const onDown = (e: PointerEvent): void => {
      const t = e.target as Node
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      close()
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  }, [anchor, close])

  return createPortal(
    <div ref={ref} className="cm" style={pos}>
      {TOGGLES.map((t) => (
        <button key={t.key} className={cx('cm-item', g[t.key] && 'checked')} onClick={() => updateGuides({ [t.key]: !g[t.key] })}>
          <span className={cx('cm-box', g[t.key] && 'on')}>{g[t.key] ? '✓' : ''}</span>
          <span className="cm-label">{t.label}</span>
          {t.hint && <span className="cm-hint">{t.hint}</span>}
        </button>
      ))}
      <div className="cm-sep" />
      <div className="cm-heading">Aspect mask</div>
      {ASPECTS.map((a) => {
        const sel = sameAspect(g.aspectMask, a.value)
        return (
          <button key={a.label} className={cx('cm-item', sel && 'checked')} onClick={() => updateGuides({ aspectMask: a.value })}>
            <span className="cm-check">{sel ? '●' : ''}</span>
            <span className="cm-label">{a.label}</span>
          </button>
        )
      })}
    </div>,
    document.body
  )
}
