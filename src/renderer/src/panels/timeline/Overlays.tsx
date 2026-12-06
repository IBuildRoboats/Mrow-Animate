/** Absolutely-positioned layers over the lanes: playhead (+ current-frame outlines), marker lines, drop marker. */
import { memo, useRef, type ReactNode } from 'react'
import type { Marker, Shot } from '@shared/project'
import { frameIndexAt, frameStarts } from '@shared/project'
import { useProjectStore } from '@/state/projectStore'
import { HEADER_W, shotIndexAt } from './timelineMath'
import type { MarkerDrag } from './Ruler'
import { usePlaying, useSmoothLeft } from './smoothPlayhead'
import { cleanRange } from '@/state/playback'

/** Subscribes to the playhead on its own so lanes never re-render while playing/scrubbing. */
export function PlayheadLayer(p: { shots: Shot[]; starts: number[]; ppf: number; laneTops: number[]; laneH: number }): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const lineRef = useRef<HTMLDivElement>(null)
  const playing = usePlaying()
  // Playing: the line glides with the clock (left set every animation frame), see smoothPlayhead.ts.
  useSmoothLeft(lineRef, playing, (f) => HEADER_W + f * p.ppf)
  const si = shotIndexAt(p.starts, ph)
  const shot = p.shots[si]
  const inShot = ph - (p.starts[si] ?? 0)
  // Same box as the frame cell (.tl-cell: top 14, bottom 2, width hold*ppf - 1), ring drawn inside it.
  const outlines: ReactNode[] = []
  if (shot) {
    p.laneTops.forEach((top, li) => {
      const t = shot.tracks[li]
      if (!t) return
      // Nothing to outline in a gap / past the end.
      const i = frameIndexAt(t, inShot)
      if (i < 0) return
      const f = t.frames[i]
      const start = frameStarts(t)[i]
      outlines.push(
        <div
          key={li}
          className="tl-current"
          style={{ left: HEADER_W + (p.starts[si] + start) * p.ppf, width: Math.max(2, f.hold * p.ppf - 1), top: top + 14, height: p.laneH - 16 }}
        />
      )
    })
  }
  return (
    <>
      {outlines}
      <div ref={lineRef} className="tl-playhead" style={playing ? undefined : { left: HEADER_W + ph * p.ppf + p.ppf / 2 }} />
    </>
  )
}

export const MarkerLines = memo(function MarkerLines(p: {
  markers: Marker[]
  fps: number
  ppf: number
  drag: MarkerDrag | null
  /** Text for the frame readout shown on the line of the marker being dragged. */
  readout?: (frame: number) => string
}): ReactNode {
  return (
    <>
      {p.markers.map((m) => {
        const dragging = p.drag?.id === m.id && p.drag.moved
        const x = dragging ? p.drag!.frame * p.ppf : m.time * p.fps * p.ppf
        return (
          <div key={m.id} className={dragging ? 'tl-mline dragging' : 'tl-mline'} style={{ left: HEADER_W + x, background: m.color }}>
            {dragging && p.readout && (
              <span className="tl-mline-tag" style={{ ['--mc' as string]: m.color }}>
                {p.readout(p.drag!.frame)}
              </span>
            )}
          </div>
        )
      })}
    </>
  )
})

export function DropMarker(p: { x: number; top: number; height: number; copy: boolean }): ReactNode {
  return (
    <div className={p.copy ? 'tl-dropmark copy' : 'tl-dropmark'} style={{ left: HEADER_W + p.x - 1, top: p.top, height: p.height }}>
      {p.copy && <span>+</span>}
    </div>
  )
}

/** In / Out play range edges as thin lines down the lanes (the ruler shows the range itself). */
export function PlayRangeLines(p: { ppf: number }): ReactNode {
  const range = cleanRange(useProjectStore((s) => s.project?.session.playRange ?? null))
  if (!range) return null
  return (
    <>
      <div className="tl-rangeline" style={{ left: HEADER_W + range.start * p.ppf }} />
      <div className="tl-rangeline" style={{ left: HEADER_W + range.end * p.ppf }} />
    </>
  )
}
