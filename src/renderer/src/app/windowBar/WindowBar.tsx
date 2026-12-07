/**
 * The window's top bar (replaces the Windows title bar): logo, app name and the menus (File, Edit, …: see
 * appMenus.ts). Windows draws its own minimize / maximize / close buttons over the right end (main: titleBarOverlay),
 * so they behave exactly like everywhere else (Snap layouts on hover, double-click the bar to maximize).
 *
 * Menus: click a name to open, hover across to switch, click an item or use the arrow keys + Enter. While a menu is
 * open, keys go to the menu only (no capture / playback shortcuts).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { WindowState } from '@shared/ipc'
import { cx } from '@/ui/primitives'
import { comboLabel, listHotkeys, registerHotkey } from '../hotkeys'
import { buildMenus, MENU_HOTKEYS, type AppMenuItem } from './appMenus'
import logo from '@/assets/logo.png'
import '@/panels/timeline/menu.css'
import './windowBar.css'

type Dialog = 'shortcuts' | 'about'

const isTextField = (el: Element | null): boolean =>
  !!el &&
  ((el instanceof HTMLInputElement && !el.readOnly && !['checkbox', 'radio', 'range', 'button', 'color', 'file'].includes(el.type)) ||
    (el instanceof HTMLTextAreaElement && !el.readOnly) ||
    (el as HTMLElement).isContentEditable)

const selectable = (it: AppMenuItem | undefined): boolean => !!it && !('separator' in it) && !it.disabled

/** Next selectable index from `from` in direction `dir` (wraps); -1 if none. */
function step(items: AppMenuItem[], from: number, dir: 1 | -1): number {
  const n = items.length
  // Nothing highlighted yet: Down starts at the top, Up at the bottom.
  if (from < 0 && dir < 0) from = n
  for (let k = 1; k <= n; k++) {
    const i = (((from + dir * k) % n) + n) % n
    if (selectable(items[i])) return i
  }
  return -1
}

export function WindowBar(): ReactNode {
  const barRef = useRef<HTMLDivElement>(null)
  const [openIdx, setOpenIdx] = useState<number | null>(null)
  const [active, setActive] = useState(-1)
  /** Open submenu (index of its item in the open menu) and the highlighted row in it. */
  const [sub, setSub] = useState<{ at: number; active: number } | null>(null)
  const [recent, setRecent] = useState<string[]>([])
  const [winState, setWinState] = useState<WindowState | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const textFocused = useRef(false)

  useEffect(() => {
    void window.mrow.window.state().then(setWinState)
    return window.mrow.window.onState(setWinState)
  }, [])

  // Shortcuts the menus show that nothing else handles (Ctrl+O, app zoom, F11).
  useEffect(() => {
    const offs = MENU_HOTKEYS.map((h) => registerHotkey({ combo: h.combo, description: h.description, handler: () => h.run() }))
    return () => offs.forEach((off) => off())
  }, [])

  const menus = buildMenus({ recent, window: winState, textFocused: textFocused.current, showDialog: setDialog })

  const close = useCallback(() => {
    setOpenIdx(null)
    setSub(null)
    setActive(-1)
  }, [])

  const openMenu = (i: number): void => {
    if (openIdx === null) {
      // Remember the focused text field: Cut / Copy / Paste act on it (the menu never takes the focus).
      textFocused.current = isTextField(document.activeElement)
      void window.mrow.project.recent().then(setRecent)
      void window.mrow.window.state().then(setWinState)
    }
    setOpenIdx(i)
    setSub(null)
    setActive(-1)
  }

  const runItem = (it: AppMenuItem): void => {
    if (!selectable(it) || 'separator' in it || 'submenu' in it) return
    close()
    it.run()
  }

  // While open: outside clicks and losing focus close it; keys drive the menu and nothing else (layout effect:
  // in place before the next key press, so an Enter meant for the menu can never reach Capture).
  useLayoutEffect(() => {
    if (openIdx === null) return
    const items = menus[openIdx].items
    const onDown = (e: PointerEvent): void => {
      if (!barRef.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopImmediatePropagation()
      const subItems = sub ? (items[sub.at] as { submenu: AppMenuItem[] }).submenu : null
      const cur = subItems ? sub!.active : active
      const list = subItems ?? items
      const move = (dir: 1 | -1): void => {
        const i = step(list, cur, dir)
        if (subItems) setSub({ at: sub!.at, active: i })
        else setActive(i)
      }
      const switchMenu = (dir: 1 | -1): void => {
        setOpenIdx((openIdx + dir + menus.length) % menus.length)
        setSub(null)
        setActive(-1)
      }
      if (e.key === 'Escape') {
        if (sub) setSub(null)
        else close()
      } else if (e.key === 'ArrowDown') move(1)
      else if (e.key === 'ArrowUp') move(-1)
      else if (e.key === 'ArrowRight') {
        const it = list[cur]
        if (!subItems && it && 'submenu' in it && !it.disabled) setSub({ at: cur, active: step(it.submenu, -1, 1) })
        else switchMenu(1)
      } else if (e.key === 'ArrowLeft') {
        if (sub) setSub(null)
        else switchMenu(-1)
      } else if (e.key === 'Enter' || e.key === ' ') {
        const it = list[cur]
        if (it && 'submenu' in it && !it.disabled) setSub({ at: cur, active: step(it.submenu, -1, 1) })
        else if (it) runItem(it)
      }
    }
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', close)
    }
  })

  return (
    <>
      <div
        ref={barRef}
        className={cx('wb', openIdx !== null && 'open')}
        // Keep the keyboard focus where it was (a text field for Cut / Copy / Paste, the timeline for its keys).
        onMouseDown={(e) => e.preventDefault()}
      >
        <img className="wb-logo" src={logo} alt="" draggable={false} />
        <span className="wb-name">Mrow Animate</span>
        <nav className="wb-menus">
          {menus.map((m, i) => (
            <div key={m.label} className="wb-menu">
              <button
                className={cx('wb-title', openIdx === i && 'on')}
                onClick={() => (openIdx === i ? close() : openMenu(i))}
                onMouseEnter={() => openIdx !== null && openIdx !== i && openMenu(i)}
              >
                {m.label}
              </button>
              {openIdx === i && (
                <MenuList
                  className="wb-drop"
                  items={m.items}
                  active={active}
                  setActive={setActive}
                  sub={sub}
                  setSub={setSub}
                  run={runItem}
                />
              )}
            </div>
          ))}
        </nav>
        <div className="wb-fill" />
      </div>
      {dialog === 'shortcuts' && <ShortcutsDialog close={() => setDialog(null)} />}
      {dialog === 'about' && <AboutDialog version={winState?.version ?? ''} close={() => setDialog(null)} />}
    </>
  )
}

function MenuList(p: {
  className: string
  items: AppMenuItem[]
  active: number
  setActive: (i: number) => void
  sub?: { at: number; active: number } | null
  setSub?: (s: { at: number; active: number } | null) => void
  run: (it: AppMenuItem) => void
}): ReactNode {
  return (
    <div className={cx('cm', p.className)} role="menu">
      {p.items.map((it, i) => {
        if ('separator' in it) return <div key={i} className="cm-sep" />
        const hasSub = 'submenu' in it
        const subOpen = hasSub && p.sub?.at === i
        return (
          <div key={i} className="wb-row">
            <button
              role="menuitem"
              className={cx('cm-item', 'wb-item', (p.active === i || subOpen) && 'hot')}
              disabled={it.disabled}
              onMouseEnter={() => {
                p.setActive(i)
                if (p.setSub) p.setSub(hasSub && !it.disabled ? { at: i, active: -1 } : null)
              }}
              onClick={() => (hasSub ? p.setSub?.({ at: i, active: -1 }) : p.run(it))}
            >
              <span className="cm-check">{!hasSub && it.checked ? '✓' : null}</span>
              <span className="cm-label">{it.label}</span>
              {!hasSub && it.shortcut && <span className="cm-hint">{it.shortcut}</span>}
              {hasSub && <span className="wb-arrow">›</span>}
            </button>
            {subOpen && p.setSub && (
              <MenuList
                className="wb-sub"
                items={it.submenu}
                active={p.sub!.active}
                setActive={(a) => p.setSub!({ at: i, active: a })}
                run={p.run}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

// ---------------------------------------------------------------- Help dialogs

function useEscape(close: () => void): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape' && e.key !== 'Enter') return
      e.preventDefault()
      e.stopImmediatePropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close])
}

function DialogFrame(p: { title: string; close: () => void; children: ReactNode; className?: string }): ReactNode {
  useEscape(p.close)
  return (
    <div className="wb-backdrop" onPointerDown={(e) => e.target === e.currentTarget && p.close()}>
      <div className={cx('wb-dialog', p.className)} role="dialog" aria-label={p.title}>
        <div className="wb-dialog-head">
          <b>{p.title}</b>
          <button className="wb-dialog-x" onClick={p.close} title="Close (Esc)">
            ✕
          </button>
        </div>
        {p.children}
      </div>
    </div>
  )
}

/** Every shortcut that works right now (they depend on what's on screen), same action's keys merged. */
function ShortcutsDialog(p: { close: () => void }): ReactNode {
  const rows = new Map<string, string[]>()
  for (const h of listHotkeys()) {
    const keys = rows.get(h.description) ?? []
    const label = comboLabel(h.combo)
    if (!keys.includes(label)) keys.push(label)
    rows.set(h.description, keys)
  }
  // Right Shift isn't a registered combo (it's told apart from Left Shift separately): list it with O.
  rows.get('Toggle onion skin')?.push('Right Shift')
  return (
    <DialogFrame title="Keyboard shortcuts" close={p.close} className="wb-shortcuts">
      <div className="dim wb-note">Shortcuts that work on the current screen (open a project to see the editor's).</div>
      <div className="wb-keys">
        {[...rows].map(([desc, keys]) => (
          <div key={desc} className="wb-key-row">
            <span>{desc}</span>
            <span className="wb-kbds">
              {keys.map((k) => (
                <kbd key={k}>{k}</kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </DialogFrame>
  )
}

function AboutDialog(p: { version: string; close: () => void }): ReactNode {
  return (
    <DialogFrame title="About" close={p.close} className="wb-about">
      <div className="wb-about-body">
        <img src={logo} alt="" draggable={false} />
        <div>
          <div className="wb-about-name">Mrow Animate</div>
          <div className="dim">Stop-motion capture studio</div>
          {p.version && <div className="dim">Version {p.version}</div>}
        </div>
      </div>
    </DialogFrame>
  )
}
