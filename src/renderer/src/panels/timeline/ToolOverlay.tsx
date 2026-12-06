/**
 * Pointer layer over the video lanes for the Razor and Slip tools (Select works on the lanes themselves).
 * - Razor: a cut line follows the pointer on the nearest frame boundary; a click cuts the shot there, all tracks.
 * - Slip: drag a track left / right inside its shot. The lane previews the offset while dragging; releasing
 *   applies it as one undo step.
 */
import { useRef, useState, type ReactNode } from 'react'
import type { Id, Shot } from '@shared/project'
import { slipMin } from '@shared/trackGaps'
import { getProject } from '@/state/projectStore'
import { cutTarget, slipTrack, splitShotAt } from '@/state/editOps'
import { toast } from '@/state/uiStore'
import { HEADER_W, boundaryAtX, frameAtX, frameReadout, shotIndexAt } from './timelineMath'
import type { TimelineTool } from './tools'

/** A slip being dragged: lane `lane` of shot `shotIndex` drawn `offset` frames off. */
export interface SlipPreview {
  lane: number
  shotIndex: number
  offset: number
}

interface Props {
  tool: Exclude<TimelineTool, 'select'>
  shots: Shot[]
  starts: number[]
  ppf: number
  width: number
  laneCount: number
  laneH: number
  onSlip(preview: SlipPreview | null): void
  /** Right-click: project frame boundary nearest the pointer and the lane under it. */
  onMenu(boundary: number, lane: number, e: React.MouseEvent): void
}

/** Pointer travel (px) before a slip starts moving (a click doesn't slip). */
const MOVE_PX = 3

interface SlipDrag {
  x0: number
  lane: number
  shotIndex: number
  trackId: Id
  name: string
  min: number
  offset: number
}

export function ToolOverlay(p: Props): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const [cut, setCut] = useState<{ frame: number; ok: boolean } | null>(null)
  const slip = useRef<SlipDrag | null>(null)
  const [tag, setTag] = useState<{ x: number; lane: number; text: string } | null>(null)

  const local = (e: React.PointerEvent | React.MouseEvent): { x: number; y: number } => {
    const r = ref.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }
  const laneAt = (y: number): number => Math.max(0, Math.min(p.laneCount - 1, Math.floor(y / p.laneH)))

  const endSlip = (apply: boolean): void => {
    const s = slip.current
    slip.current = null
    setTag(null)
    p.onSlip(null)
    if (apply && s && s.offset) slipTrack(s.trackId, s.offset)
  }

  const slipText = (s: SlipDrag): string =>
    `${s.name}  ${s.offset > 0 ? '+' : s.offset < 0 ? '−' : '±'}${Math.abs(s.offset)} ${Math.abs(s.offset) === 1 ? 'frame' : 'frames'}${
      s.offset === s.min && s.min <= 0 && s.offset !== 0 ? ' · shot start' : ''
    }`

  return (
    <div
      ref={ref}
      className={`tl-tool ${p.tool}`}
      style={{ left: HEADER_W, width: p.width, height: p.laneCount * p.laneH }}
      onPointerMove={(e) => {
        const { x } = local(e)
        if (p.tool === 'razor') {
          const frame = boundaryAtX(x, p.ppf)
          if (cut?.frame !== frame) setCut({ frame, ok: !!cutTarget(getProject(), frame) })
          return
        }
        const s = slip.current
        if (!s || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        const dx = x - s.x0
        const offset = Math.abs(dx) < MOVE_PX ? 0 : Math.max(s.min, Math.round(dx / p.ppf))
        if (offset === s.offset) return
        s.offset = offset
        p.onSlip({ lane: s.lane, shotIndex: s.shotIndex, offset })
        setTag({ x, lane: s.lane, text: slipText(s) })
      }}
      onPointerLeave={() => p.tool === 'razor' && setCut(null)}
      onPointerDown={(e) => {
        if (e.button !== 0 || p.tool !== 'slip') return
        const { x, y } = local(e)
        const lane = laneAt(y)
        const shotIndex = shotIndexAt(p.starts, frameAtX(x, p.ppf))
        const track = p.shots[shotIndex]?.tracks[lane]
        if (!track?.frames.length) {
          toast('No frames to slip on this track in this shot')
          return
        }
        if (track.locked) {
          toast('Track is locked')
          return
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        slip.current = { x0: x, lane, shotIndex, trackId: track.id, name: track.name, min: slipMin(track.frames), offset: 0 }
        p.onSlip({ lane, shotIndex, offset: 0 })
        setTag({ x, lane, text: slipText(slip.current) })
      }}
      onPointerUp={(e) => {
        if (slip.current && e.currentTarget.hasPointerCapture(e.pointerId)) endSlip(true)
      }}
      onPointerCancel={() => slip.current && endSlip(false)}
      onLostPointerCapture={() => slip.current && endSlip(false)}
      onClick={(e) => {
        if (p.tool !== 'razor') return
        const frame = boundaryAtX(local(e).x, p.ppf)
        if (splitShotAt(frame)) setCut({ frame, ok: false })
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        const { x, y } = local(e)
        p.onMenu(boundaryAtX(x, p.ppf), laneAt(y), e)
      }}
    >
      {p.tool === 'razor' && cut && (
        <div className={cut.ok ? 'tl-cutline' : 'tl-cutline bad'} style={{ left: cut.frame * p.ppf }}>
          <span>{cut.ok ? `cut · ${frameReadout(p.starts, cut.frame)}` : 'no cut here'}</span>
        </div>
      )}
      {tag && (
        <div className="tl-sliptag" style={{ left: tag.x + 14, top: tag.lane * p.laneH + 2 }}>
          {tag.text}
        </div>
      )}
    </div>
  )
}
