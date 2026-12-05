/** Composition guides over the image: thirds, grid, center cross, safe areas, aspect mask. */
import type { ReactNode } from 'react'
import type { GuideSettings } from '@shared/project'
import { aspectMaskBars } from '@/gl/math'

const GRID_X = 8
const GRID_Y = 6
/** Action / title safe as a fraction of the frame (classic 90% / 80%). */
const ACTION_SAFE = 0.9
const TITLE_SAFE = 0.8

export function GuidesOverlay(props: { W: number; H: number; guides: GuideSettings }): ReactNode {
  const { W, H, guides: g } = props
  if (W < 2 || H < 2) return null
  const lines: ReactNode[] = []
  const line = (key: string, x1: number, y1: number, x2: number, y2: number, op = 0.55, dash?: string): void => {
    lines.push(
      <g key={key}>
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="rgba(0,0,0,0.45)" strokeWidth={2} />
        <line x1={x1} y1={y1} x2={x2} y2={y2} stroke={`rgba(255,255,255,${op})`} strokeWidth={1} strokeDasharray={dash} />
      </g>
    )
  }
  if (g.grid) {
    for (let i = 1; i < GRID_X; i++) line(`gx${i}`, (W * i) / GRID_X, 0, (W * i) / GRID_X, H, 0.22)
    for (let i = 1; i < GRID_Y; i++) line(`gy${i}`, 0, (H * i) / GRID_Y, W, (H * i) / GRID_Y, 0.22)
  }
  if (g.thirds) {
    for (let i = 1; i < 3; i++) {
      line(`tx${i}`, (W * i) / 3, 0, (W * i) / 3, H, 0.45)
      line(`ty${i}`, 0, (H * i) / 3, W, (H * i) / 3, 0.45)
    }
  }
  if (g.center) {
    const s = Math.min(W, H) * 0.035
    line('cx', W / 2 - s, H / 2, W / 2 + s, H / 2, 0.8)
    line('cy', W / 2, H / 2 - s, W / 2, H / 2 + s, 0.8)
  }
  const safeRect = (key: string, f: number, dash: string): ReactNode => {
    const x = (W * (1 - f)) / 2
    const y = (H * (1 - f)) / 2
    return (
      <g key={key}>
        <rect x={x} y={y} width={W * f} height={H * f} fill="none" stroke="rgba(0,0,0,0.45)" strokeWidth={2} />
        <rect x={x} y={y} width={W * f} height={H * f} fill="none" stroke="rgba(255,255,255,0.5)" strokeDasharray={dash} />
      </g>
    )
  }
  const bars = g.aspectMask ? aspectMaskBars(W / H, g.aspectMask) : []
  return (
    <svg className="lv-svg" viewBox={`0 0 ${W} ${H}`} width={W} height={H}>
      {bars.map((b, i) => (
        <rect key={`m${i}`} x={b.x * W} y={b.y * H} width={b.w * W} height={b.h * H} fill="rgba(0,0,0,0.62)" />
      ))}
      {bars.length > 0 && (
        <text
          x={bars[0].w < 1 ? bars[0].w * W + 6 : 8}
          y={bars[0].h < 1 ? bars[0].h * H - 6 : 16}
          fill="rgba(255,255,255,0.55)"
          fontSize={10}
          fontFamily="var(--mono)"
        >
          {g.aspectMask?.toFixed(2)}:1
        </text>
      )}
      {lines}
      {g.safe && [safeRect('as', ACTION_SAFE, '6 4'), safeRect('ts', TITLE_SAFE, '2 3')]}
    </svg>
  )
}
