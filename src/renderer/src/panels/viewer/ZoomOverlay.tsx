/**
 * Camera-side focus zoom helpers:
 *  - ZoomPick: after 5x/10x is chosen at fit, hover shows the area that will be zoomed, click applies it.
 *  - ZoomMiniMap: while zoomed, a corner map of the full frame with the visible rect; click to move,
 *    "Fit" to zoom out.
 */
import { useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { cameraActions } from '@/camera/manager'
import { useHotkey } from '@/app/hotkeys'
import { Button } from '@/ui/primitives'
import { zoomRectFor, type Rect } from '@/gl/math'
import { useViewerStore } from './viewerStore'

export function ZoomPick(props: { zoom: number; W: number; H: number }): ReactNode {
  const { zoom, W, H } = props
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null)
  const setViewer = useViewerStore((s) => s.set)
  useHotkey('Escape', 'Cancel zoom pick', () => setViewer({ zoomPick: null }))
  const r = hover ? zoomRectFor(hover, zoom) : null
  const at = (e: ReactMouseEvent<HTMLDivElement>): { x: number; y: number } => {
    const b = e.currentTarget.getBoundingClientRect()
    return { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height }
  }
  return (
    <div
      className="lv-zoompick"
      title={`Click where to zoom ${zoom}× (Esc to cancel)`}
      onMouseMove={(e) => setHover(at(e))}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => {
        const p = at(e)
        setViewer({ zoomPick: null })
        void cameraActions.setZoom(zoom, p)
      }}
    >
      {r && (
        <div className="lv-zoomrect" style={{ left: r.x * W, top: r.y * H, width: r.w * W, height: r.h * H }}>
          <span>{zoom}×</span>
        </div>
      )}
    </div>
  )
}

export function ZoomMiniMap(props: { zoom: number; rect: Rect; fullAspect: number }): ReactNode {
  const { zoom, rect, fullAspect } = props
  const w = 132
  const h = Math.round(w / Math.max(0.2, fullAspect))
  return (
    <div className="lv-minimap">
      <div
        className="lv-minimap-box"
        style={{ height: h }}
        title="Click to move the zoomed area"
        onClick={(e) => {
          const b = e.currentTarget.getBoundingClientRect()
          void cameraActions.setZoom(zoom, { x: (e.clientX - b.left) / b.width, y: (e.clientY - b.top) / b.height })
        }}
      >
        <div style={{ left: rect.x * w, top: rect.y * h, width: Math.max(3, rect.w * w), height: Math.max(3, rect.h * h) }} />
      </div>
      <Button size="sm" onClick={() => void cameraActions.setZoom(1)} title="Back to full frame">
        Fit · {zoom}×
      </Button>
    </div>
  )
}
