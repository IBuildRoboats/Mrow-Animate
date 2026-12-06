/** Highlights the split region under the cursor while a track is dragged from the timeline. */
import type { ReactNode } from 'react'
import type { SplitLine } from '@shared/project'
import { regionKey } from '@shared/project'
import { regionPolygons } from '@shared/splitGeometry'
import { UNIT_RECT, type Pt, type Rect } from '@/gl/math'
import { linePx, pathD, regionD } from './splitDraw'

export function TrackDropOverlay(props: {
  W: number
  H: number
  /** Camera zoom rect when live view is zoomed (overlay coords are mapped through it). */
  zr: Rect | null
  lines: Pick<SplitLine, 'points'>[]
  /** True when `lines` is the default line that the drop would create. */
  preview: boolean
  /** Cursor, normalized full-frame coords. */
  point: Pt
  label: string
  color: string
}): ReactNode {
  const { W, H, lines, point } = props
  const z = props.zr ?? UNIT_RECT
  const toPx = (p: Pt): Pt => ({ x: ((p.x - z.x) / z.w) * W, y: ((p.y - z.y) / z.h) * H })
  const key = regionKey(lines, point)
  const region = regionPolygons(lines).find((r) => r.key === key)
  if (!region) return null
  const c = toPx(region.anchor)

  return (
    <div className="lv-trackdrop">
      <svg width={W} height={H}>
        <path
          d={regionD(region.polys, toPx)}
          fill={props.color}
          fillOpacity={0.28}
          // A bent-line region is several convex pieces: only outline single-piece regions (no inner seams).
          stroke={region.polys.length === 1 ? props.color : 'none'}
          strokeWidth={3}
          strokeDasharray="10 6"
          strokeLinejoin="round"
        />
        {props.preview &&
          lines.map((l, i) => (
            <path key={i} d={pathD(linePx(l, toPx, W, H))} fill="none" stroke="#fff" strokeWidth={2} strokeDasharray="8 6" />
          ))}
      </svg>
      <div className="lv-trackdrop-label" style={{ left: c.x, top: c.y, borderColor: props.color }}>
        <div>
          Drop <b>{props.label}</b> here
        </div>
        {props.preview && <span>adds a split line</span>}
      </div>
    </div>
  )
}
