/** Frame ruler (scrub), marker flags and the playhead flag. */
import { memo, useRef, type ReactNode } from 'react'
import type { Id, Marker, Shot } from '@shared/project'
import { shotLength } from '@shared/project'
import { useProjectStore } from '@/state/projectStore'
import { rulerStep, shotIndexAt } from './timelineMath'

export interface MarkerDrag {
  id: Id
  time: number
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
  snap: boolean
  markerDrag: MarkerDrag | null
  onScrub(frame: number, first: boolean): void
  onMarkerDrag(d: MarkerDrag | null, commit: boolean): void
  onMarkerMenu(m: Marker, e: React.MouseEvent): void
}

export const Ruler = memo(function Ruler(p: Props): ReactNode {
  const { ppf } = p
  const body = useRef<HTMLDivElement>(null)
  const step = rulerStep(ppf)
  const total = p.starts.length ? p.starts[p.starts.length - 1] + shotLength(p.shots[p.shots.length - 1]) : 0

  const ticks: ReactNode[] = []
  p.shots.forEach((shot, si) => {
    const s0 = p.starts[si]
    const len = shotLength(shot)
    if (s0 + len < p.from || s0 > p.to) return
    const k0 = Math.max(0, p.from - s0)
    const k1 = Math.min(len - 1, p.to - s0)
    if (k0 === 0) ticks.push(<Tick key={`${si}-0`} x={s0 * ppf} label="1" major />)
    const first = Math.max(step - 1, Math.ceil((k0 + 1) / step) * step - 1)
    for (let k = first; k <= k1; k += step) {
      if (k === 0) continue
      ticks.push(<Tick key={`${si}-${k}`} x={(s0 + k) * ppf} label={String(k + 1)} />)
    }
  })

  const frameAt = (clientX: number): number => {
    const r = body.current!.getBoundingClientRect()
    return Math.max(0, Math.min(total, Math.floor((clientX - r.left) / ppf)))
  }
  const timeAt = (clientX: number): number => {
    const r = body.current!.getBoundingClientRect()
    const f = Math.max(0, (clientX - r.left) / ppf)
    return (p.snap ? Math.round(f) : f) / p.fps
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
    >
      {ticks}
      {p.markers.map((m) => {
        const t = p.markerDrag?.id === m.id ? p.markerDrag.time : m.time
        return (
          <div
            key={m.id}
            className="tl-mflag"
            style={{ left: t * p.fps * ppf, ['--mc' as string]: m.color }}
            title={`${m.label} — drag to move, right-click for options`}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.stopPropagation()
              e.currentTarget.setPointerCapture(e.pointerId)
              p.onMarkerDrag({ id: m.id, time: m.time }, false)
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) p.onMarkerDrag({ id: m.id, time: timeAt(e.clientX) }, false)
            }}
            onPointerUp={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
              p.onMarkerDrag(p.markerDrag ?? { id: m.id, time: m.time }, true)
            }}
            onContextMenu={(e) => {
              e.stopPropagation()
              p.onMarkerMenu(m, e)
            }}
          >
            {m.label}
          </div>
        )
      })}
      <PlayheadFlag shots={p.shots} starts={p.starts} ppf={ppf} />
    </div>
  )
})

function Tick(p: { x: number; label: string; major?: boolean }): ReactNode {
  return (
    <div className={p.major ? 'tl-tick major' : 'tl-tick'} style={{ left: p.x }}>
      <span>{p.label}</span>
    </div>
  )
}

function PlayheadFlag(p: { shots: Shot[]; starts: number[]; ppf: number }): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const si = shotIndexAt(p.starts, ph)
  return (
    <div className="tl-phflag" style={{ left: ph * p.ppf + p.ppf / 2 }}>
      {ph - (p.starts[si] ?? 0) + 1}
    </div>
  )
}
