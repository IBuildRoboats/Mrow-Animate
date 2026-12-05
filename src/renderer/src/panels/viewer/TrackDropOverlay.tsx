/** Highlights the split region under the cursor while a track is dragged from the timeline. */
import type { ReactNode } from 'react'
import type { SplitLine } from '@shared/project'
import { regionKey } from '@shared/project'
import { UNIT_RECT, clipInfiniteLine, regionPolygons, type Pt, type Rect } from '@/gl/math'

export function TrackDropOverlay(props: {
  W: number
  H: number
  /** Camera zoom rect when live view is zoomed (overlay coords are mapped through it). */
  zr: Rect | null
  lines: Pick<SplitLine, 'a' | 'b'>[]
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
  const key = regionKey(lines as SplitLine[], point)
  const region = regionPolygons(lines).find((r) => r.key === key)
  if (!region) return null
  const pts = region.poly.map(toPx)
  const c = toPx(region.centroid)

  return (
    <div className="lv-trackdrop">
      <svg width={W} height={H}>
        <polygon
          points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
          fill={props.color}
          fillOpacity={0.28}
          stroke={props.color}
          strokeWidth={3}
          strokeDasharray="10 6"
        />
        {props.preview &&
          lines.map((l, i) => {
            const seg = clipInfiniteLine(toPx(l.a), toPx(l.b), { x: 0, y: 0, w: W, h: H })
            return seg ? (
              <line key={i} x1={seg[0].x} y1={seg[0].y} x2={seg[1].x} y2={seg[1].y} stroke="#fff" strokeWidth={2} strokeDasharray="8 6" />
            ) : null
          })}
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
