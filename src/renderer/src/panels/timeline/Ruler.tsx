/** Frame ruler (scrub), In / Out play range, marker flags and the playhead flag. */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Id, Marker, Shot } from '@shared/project'
import { shotLength } from '@shared/project'
import { useProjectStore } from '@/state/projectStore'
import { cleanRange, setPlayRange } from '@/state/playback'
import { usePlaying, useSmoothLeft } from './smoothPlayhead'
import { boundaryAtX, frameAtX, frameReadout, rulerStep, rulerTicks, shotIndexAt, timeToFrame } from './timelineMath'

/** A marker being dragged along the ruler (always on a frame boundary). */
export interface MarkerDrag {
  id: Id
  /** Project frame (0-based) the marker would land on. */
  frame: number
  /** False until the pointer has moved a few px (a plain click doesn't move the marker). */
  moved: boolean
}

interface Props {
  shots: Shot[]
  starts: number[]
  ppf: number
  from: number
  to: number
  width: number
  markers: Marker[]
  fps: number
  markerDrag: MarkerDrag | null
  onScrub(frame: number, first: boolean): void
  /** Drag progress (commit = pointer released; a commit with `moved: false` is a click). */
  onMarkerDrag(d: MarkerDrag | null, commit: boolean): void
  onMarkerMenu(m: Marker, e: React.MouseEvent): void
  onMarkerEdit(m: Marker, e: React.MouseEvent): void
  /** Right-click on the ruler (frame under the pointer): In / Out menu. */
  onMenu(frame: number, e: React.MouseEvent): void
}

const EDGE_PX = 40
const MOVE_PX = 3

export const Ruler = memo(function Ruler(p: Props): ReactNode {
  const { ppf } = p
  const body = useRef<HTMLDivElement>(null)
  const step = rulerStep(ppf)
  const lens = p.shots.map(shotLength)
  const total = p.starts.length ? p.starts[p.starts.length - 1] + lens[lens.length - 1] : 0
  const ticks = rulerTicks(p.starts, lens, p.from, p.to, step)

  const bodyX = (clientX: number): number => clientX - body.current!.getBoundingClientRect().left
  const frameAt = (clientX: number): number => frameAtX(bodyX(clientX), ppf)

  // ---- marker drag (kept in a ref so pointerup sees the latest position even before React re-renders)
  const drag = useRef<{ id: Id; x0: number; f0: number; grab: number; clientX: number; cur: MarkerDrag } | null>(null)
  const onMarkerDrag = useRef(p.onMarkerDrag)
  onMarkerDrag.current = p.onMarkerDrag
  const ppfRef = useRef(ppf)
  ppfRef.current = ppf

  const updateDrag = (clientX: number): void => {
    const d = drag.current
    if (!d) return
    d.clientX = clientX
    const moved = d.cur.moved || Math.abs(clientX - d.x0) >= MOVE_PX
    if (!moved) return
    const frame = boundaryAtX(bodyX(clientX) - d.grab, ppfRef.current)
    if (frame === d.cur.frame && d.cur.moved) return
    d.cur = { id: d.id, frame, moved: true }
    onMarkerDrag.current(d.cur, false)
  }

  // Auto-scroll while a marker is held near the left/right edge of the timeline.
  const raf = useRef(0)
  const autoScroll = (): void => {
    const d = drag.current
    const scroller = body.current?.closest<HTMLElement>('.tl-scroll')
    if (!d || !scroller) return
    const r = scroller.getBoundingClientRect()
    const headerRight = body.current!.parentElement!.firstElementChild!.getBoundingClientRect().right
    let dx = 0
    if (d.clientX > r.right - EDGE_PX) dx = Math.min(EDGE_PX, d.clientX - (r.right - EDGE_PX))
    else if (d.clientX < headerRight + EDGE_PX) dx = -Math.min(EDGE_PX, headerRight + EDGE_PX - d.clientX)
    if (dx && d.cur.moved) {
      const before = scroller.scrollLeft
      scroller.scrollLeft += dx * 0.6
      if (scroller.scrollLeft !== before) updateDrag(d.clientX)
    }
    raf.current = requestAnimationFrame(autoScroll)
  }
  useEffect(() => () => cancelAnimationFrame(raf.current), [])

  const endDrag = (commit: boolean): void => {
    const d = drag.current
    drag.current = null
    cancelAnimationFrame(raf.current)
    if (!d) return
    onMarkerDrag.current(commit ? d.cur : null, commit)
  }

  return (
    <div
      ref={body}
      className="tl-rowbody tl-ruler"
      style={{ width: p.width, ['--ppf' as string]: `${ppf}px` }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.currentTarget.setPointerCapture(e.pointerId)
        p.onScrub(frameAt(e.clientX), true)
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) p.onScrub(frameAt(e.clientX), false)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        p.onMenu(frameAt(e.clientX), e)
      }}
    >
      {total > 0 && <div className="tl-ruler-past" style={{ left: total * ppf }} title="Past the last frame" />}
      {ticks.map((t) => (
        <div key={t.frame} className={t.major ? 'tl-tick major' : 'tl-tick'} style={{ left: t.frame * ppf }}>
          <span>{t.label}</span>
        </div>
      ))}
      <PlayRangeBar starts={p.starts} ppf={ppf} width={p.width} bodyX={bodyX} />
      {p.markers.map((m) => {
        const dragging = p.markerDrag?.id === m.id && p.markerDrag.moved
        const frame = dragging ? p.markerDrag!.frame : timeToFrame(m.time, p.fps)
        const x = dragging ? frame * ppf : m.time * p.fps * ppf
        const readout = frameReadout(p.starts, frame)
        return (
          <div
            key={m.id}
            className={dragging ? 'tl-mflag dragging' : 'tl-mflag'}
            data-marker={m.id}
            style={{ left: x, ['--mc' as string]: m.color }}
            title={`${m.label} · frame ${readout} — drag to move, double-click to edit, right-click for options`}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              const f0 = timeToFrame(m.time, p.fps)
              drag.current = { id: m.id, x0: e.clientX, f0, grab: bodyX(e.clientX) - f0 * ppf, clientX: e.clientX, cur: { id: m.id, frame: f0, moved: false } }
              p.onMarkerDrag(drag.current.cur, false)
              cancelAnimationFrame(raf.current)
              raf.current = requestAnimationFrame(autoScroll)
            }}
            onPointerMove={(e) => {
              if (drag.current?.id === m.id && e.currentTarget.hasPointerCapture(e.pointerId)) updateDrag(e.clientX)
            }}
            onPointerUp={(e) => {
              if (drag.current?.id === m.id && e.currentTarget.hasPointerCapture(e.pointerId)) endDrag(true)
            }}
            onPointerCancel={() => endDrag(false)}
            onLostPointerCapture={() => drag.current?.id === m.id && endDrag(false)}
            onDoubleClick={(e) => {
              e.stopPropagation()
              p.onMarkerEdit(m, e)
            }}
            onContextMenu={(e) => {
              e.stopPropagation()
              p.onMarkerMenu(m, e)
            }}
          >
            {m.label}
            {dragging && <b className="tl-mflag-frame">{readout}</b>}
          </div>
        )
      })}
      <PlayheadFlag starts={p.starts} ppf={ppf} />
    </div>
  )
})

/**
 * In / Out play range: shaded outside, an accent bar between, and bracket handles at In (left edge of the first
 * frame played) and Out (right edge of the last one). Dragging a handle snaps to frame boundaries.
 */
function PlayRangeBar(p: { starts: number[]; ppf: number; width: number; bodyX: (clientX: number) => number }): ReactNode {
  const raw = useProjectStore((s) => s.project?.session.playRange ?? null)
  const range = cleanRange(raw)
  const [drag, setDrag] = useState<'in' | 'out' | null>(null)
  if (!range) return null
  const { ppf } = p
  const handle = (edge: 'in' | 'out'): ReactNode => (
    <div
      className={`tl-range-h ${edge}${drag === edge ? ' dragging' : ''}`}
      style={{ left: (edge === 'in' ? range.start : range.end) * ppf }}
      title={`${edge === 'in' ? 'In' : 'Out'}: frame ${frameReadout(p.starts, edge === 'in' ? range.start : range.end - 1)} — drag to move (Alt+${
        edge === 'in' ? 'I' : 'O'
      } sets it at the playhead, Alt+X clears)`}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag(edge)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        e.stopPropagation()
        const cur = cleanRange(useProjectStore.getState().project?.session.playRange)
        if (!cur) return
        const b = boundaryAtX(p.bodyX(e.clientX), ppf)
        setPlayRange(edge === 'in' ? { start: Math.min(b, cur.end - 1), end: cur.end } : { start: cur.start, end: Math.max(b, cur.start + 1) })
      }}
      onPointerUp={() => setDrag(null)}
      onLostPointerCapture={() => setDrag(null)}
    />
  )
  return (
    <>
      <div className="tl-range-shade" style={{ left: 0, width: range.start * ppf }} />
      <div className="tl-range-shade" style={{ left: range.end * ppf, width: Math.max(0, p.width - range.end * ppf) }} />
      <div className="tl-range-bar" style={{ left: range.start * ppf, width: (range.end - range.start) * ppf }} />
      {handle('in')}
      {handle('out')}
      {drag && (
        <b className={`tl-range-tag ${drag}`} style={{ left: (drag === 'in' ? range.start : range.end) * ppf }}>
          {drag === 'in' ? 'In' : 'Out'} {frameReadout(p.starts, drag === 'in' ? range.start : range.end - 1)}
        </b>
      )}
    </>
  )
}

function PlayheadFlag(p: { starts: number[]; ppf: number }): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const ref = useRef<HTMLDivElement>(null)
  const playing = usePlaying()
  useSmoothLeft(ref, playing, (f) => f * p.ppf)
  const si = shotIndexAt(p.starts, ph)
  return (
    <div ref={ref} className="tl-phflag" style={playing ? undefined : { left: ph * p.ppf + p.ppf / 2 }}>
      {ph - (p.starts[si] ?? 0) + 1}
    </div>
  )
}
