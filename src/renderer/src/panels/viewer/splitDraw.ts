/** SVG helpers for drawing split polylines and regions in overlay pixel coords. */
import { cleanPoints, linePoints } from '@shared/splitGeometry'
import type { Pt } from '@/gl/math'

/**
 * A split line in pixels: [E0, P0 … Pn-1, En], where E0 / En are the end rays pushed far past the
 * overlay (the SVG clips them). Empty for degenerate lines.
 */
export function linePx(line: { points?: Pt[] }, toPx: (p: Pt) => Pt, W: number, H: number): Pt[] {
  const pts = cleanPoints(linePoints(line)).map(toPx)
  if (pts.length < 2) return []
  const far = 4 * (W + H) + 1000
  const ray = (from: Pt, toward: Pt): Pt => {
    const dx = from.x - toward.x
    const dy = from.y - toward.y
    const len = Math.hypot(dx, dy) || 1
    return { x: from.x + (dx / len) * far, y: from.y + (dy / len) * far }
  }
  const n = pts.length
  return [ray(pts[0], pts[1]), ...pts, ray(pts[n - 1], pts[n - 2])]
}

export function pathD(pts: readonly Pt[]): string {
  return pts.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join('')
}

/** One path for all convex pieces of a region (a single path fills seamlessly). */
export function regionD(polys: readonly Pt[][], toPx: (p: Pt) => Pt): string {
  return polys.map((poly) => pathD(poly.map(toPx)) + 'Z').join('')
}

/**
 * Offset copy of a pixel polyline by `off` px along its left normal (feather band guides). Vertices use
 * the averaged normal (miter, clamped), which is plenty for a dashed guide.
 */
export function offsetPx(pts: readonly Pt[], off: number): Pt[] {
  const n = pts.length
  const normal = (a: Pt, b: Pt): Pt => {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len = Math.hypot(dx, dy) || 1
    return { x: -dy / len, y: dx / len }
  }
  return pts.map((p, i) => {
    const n0 = i > 0 ? normal(pts[i - 1], p) : normal(p, pts[i + 1])
    const n1 = i < n - 1 ? normal(p, pts[i + 1]) : n0
    let mx = n0.x + n1.x
    let my = n0.y + n1.y
    const ml = Math.hypot(mx, my)
    if (ml < 1e-6) return { x: p.x + n0.x * off, y: p.y + n0.y * off }
    mx /= ml
    my /= ml
    const cos = Math.max(0.25, mx * n0.x + my * n0.y)
    return { x: p.x + (mx * off) / cos, y: p.y + (my * off) / cos }
  })
}
