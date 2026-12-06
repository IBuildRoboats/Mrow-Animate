import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { TitleBar } from './TitleBar'
import { LibraryPanel } from '@/panels/library/LibraryPanel'
import { ViewerToolbar } from '@/panels/viewer/ViewerToolbar'
import { LiveView } from '@/panels/viewer/LiveView'
import { TransportBar } from '@/panels/viewer/TransportBar'
import { CameraPanel } from '@/panels/camera/CameraPanel'
import { FocusPanel } from '@/panels/camera/FocusPanel'
import { OnionPanel } from '@/panels/onion/OnionPanel'
import { Timeline } from '@/panels/timeline/Timeline'
import { useUiStore } from '@/state/uiStore'
import { DEFAULT_PREFS, usePrefsStore, type Prefs } from '@/state/prefsStore'
import { useHotkey } from './hotkeys'
import { ExportDialog } from '@/export/ExportDialog'
import { undo, redo, saveNow } from '@/state/projectStore'
import '@/audio/audioPlayback'
import '@/audio/audioScrub'
import './app.css'

/** Studio Classic layout: library | viewer | inspector, timeline across the bottom. */
export function Editor(): ReactNode {
  const toast = useUiStore((s) => s.toast)
  useHotkey('Ctrl+Z', 'Undo', () => undo(), true)
  useHotkey('Ctrl+Shift+Z', 'Redo', () => redo(), true)
  useHotkey('Ctrl+Y', 'Redo', () => redo(), true)
  useHotkey('Ctrl+S', 'Save', () => void saveNow())
  useHotkey('Ctrl+E', 'Export', () => useUiStore.getState().set({ exportOpen: true }))

  const editorRef = useRef<HTMLDivElement>(null)
  const size = useEditorSize(editorRef)
  const prefs = usePrefsStore()
  const layout = fitLayout(prefs, size)
  const style = {
    gridTemplateColumns: `${layout.left}px minmax(0, 1fr) ${layout.right}px`,
    gridTemplateRows: `${TITLE_H}px minmax(0, 1fr) ${layout.bottom}px`
  } as CSSProperties

  return (
    <div className="editor" ref={editorRef} style={style}>
      <TitleBar />
      <aside className="editor-left">
        <LibraryPanel />
      </aside>
      <main className="editor-center">
        <ViewerToolbar />
        <div className="editor-viewer">
          <LiveView />
        </div>
        <TransportBar />
      </main>
      <aside className="editor-right">
        <CameraPanel />
        <FocusPanel />
        <OnionPanel />
      </aside>
      <section className="editor-bottom">
        <Timeline />
      </section>
      <PanelHandle editorRef={editorRef} pref="panelLeft" layout={layout} size={size} />
      <PanelHandle editorRef={editorRef} pref="panelRight" layout={layout} size={size} />
      <PanelHandle editorRef={editorRef} pref="panelBottom" layout={layout} size={size} />
      <ExportDialog />
      {toast && <div className={`toast t-${toast.tone}`}>{toast.text}</div>}
    </div>
  )
}

// ---------------------------------------------------------------- resizable panels

const TITLE_H = 36
/** The viewer column / row never gets smaller than this (px), whatever the panel prefs say. */
const MIN_CENTER_W = 420
const MIN_CENTER_H = 220

type Size = { w: number; h: number }
type Layout = { left: number; right: number; bottom: number }

function useEditorSize(ref: React.RefObject<HTMLDivElement | null>): Size {
  const [size, setSize] = useState<Size>({ w: window.innerWidth, h: window.innerHeight })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return size
}

/** Panel sizes from the prefs, shrunk (side panels evenly) so the viewer keeps its minimum size. */
function fitLayout(p: Prefs, s: Size): Layout {
  let { panelLeft: left, panelRight: right } = p
  const over = left + right + MIN_CENTER_W - s.w
  if (over > 0) {
    const l = Math.max(150, left - over * (left / (left + right)))
    right = Math.max(200, right - (over - (left - l)))
    left = l
  }
  const bottom = Math.max(100, Math.min(p.panelBottom, s.h - TITLE_H - MIN_CENTER_H))
  return { left: Math.round(left), right: Math.round(right), bottom: Math.round(bottom) }
}

/**
 * Drag handle on a panel edge: library | viewer, viewer | camera column, and the timeline's top edge.
 * Drag to resize (saved in the prefs), double-click to reset to the default size.
 */
function PanelHandle(p: {
  editorRef: React.RefObject<HTMLDivElement | null>
  pref: 'panelLeft' | 'panelRight' | 'panelBottom'
  layout: Layout
  size: Size
}): ReactNode {
  const [dragging, setDragging] = useState(false)
  const vertical = p.pref !== 'panelBottom'
  const pos: CSSProperties =
    p.pref === 'panelLeft'
      ? { left: p.layout.left, top: TITLE_H, bottom: p.layout.bottom }
      : p.pref === 'panelRight'
        ? { left: p.size.w - p.layout.right, top: TITLE_H, bottom: p.layout.bottom }
        : { top: p.size.h - p.layout.bottom, left: 0, right: 0 }
  const label = p.pref === 'panelLeft' ? 'library' : p.pref === 'panelRight' ? 'camera panel' : 'timeline'

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    setDragging(true)
    document.body.classList.add(vertical ? 'resizing-x' : 'resizing-y')
    const move = (ev: PointerEvent): void => {
      const r = p.editorRef.current?.getBoundingClientRect()
      if (!r) return
      const v =
        p.pref === 'panelLeft' ? ev.clientX - r.left : p.pref === 'panelRight' ? r.right - ev.clientX : r.bottom - ev.clientY
      usePrefsStore.getState().set({ [p.pref]: v })
    }
    const up = (): void => {
      setDragging(false)
      document.body.classList.remove('resizing-x', 'resizing-y')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
    }
    // On the window (not pointer capture): the drag keeps going wherever the pointer goes.
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }

  return (
    <div
      className={`panel-handle ${vertical ? 'ph-x' : 'ph-y'}${dragging ? ' dragging' : ''}`}
      style={pos}
      onPointerDown={onPointerDown}
      onDoubleClick={() => usePrefsStore.getState().set({ [p.pref]: DEFAULT_PREFS[p.pref] })}
      title={`Drag to resize the ${label} · double-click to reset`}
    />
  )
}
