/**
 * Pure geometry helpers for the viewer (no DOM / GL). Unit-tested in gl/__tests__/math.test.ts.
 *
 * Coordinate conventions: "normalized" = 0..1 across the image, x right, y DOWN (same as SplitLine and
 * `regionKey`). "Pixel space" = normalized scaled by (aspect, 1), i.e. y in image heights and x in
 * image heights too, so angles and lengths are undistorted.
 */
export {
  clipPolygonHalfPlane,
  keyToMask,
  polygonArea,
  polygonCentroid,
  regionPolygons,
  sideOf,
  type RegionPoly
} from '../../../shared/splitGeometry'

export interface Pt {
  x: number
  y: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const UNIT_RECT: Rect = { x: 0, y: 0, w: 1, h: 1 }

/** Largest rect of the given aspect (w/h) centered inside a container. */
export function letterbox(containerW: number, containerH: number, aspect: number): Rect {
  if (containerW <= 0 || containerH <= 0 || !(aspect > 0)) return { x: 0, y: 0, w: 0, h: 0 }
  let w = containerW
  let h = w / aspect
  if (h > containerH) {
    h = containerH
    w = h * aspect
  }
  return { x: (containerW - w) / 2, y: (containerH - h) / 2, w, h }
}

/**
 * Clips the INFINITE line through a and b to a rect (Liang–Barsky with unbounded t).
 * Returns the visible segment, or null if the line misses the rect or a == b.
 */
export function clipInfiniteLine(a: Pt, b: Pt, r: Rect = UNIT_RECT): [Pt, Pt] | null {
  const dx = b.x - a.x
  const dy = b.y - a.y
  if (Math.abs(dx) < 1e-12 && Math.abs(dy) < 1e-12) return null
  let t0 = -Infinity
  let t1 = Infinity
  const p = [-dx, dx, -dy, dy]
  const q = [a.x - r.x, r.x + r.w - a.x, a.y - r.y, r.y + r.h - a.y]
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-12) {
      if (q[i] < 0) return null // parallel and outside
      continue
    }
    const t = q[i] / p[i]
    if (p[i] < 0) t0 = Math.max(t0, t)
    else t1 = Math.min(t1, t)
  }
  if (t0 > t1) return null
  return [
    { x: a.x + t0 * dx, y: a.y + t0 * dy },
    { x: a.x + t1 * dx, y: a.y + t1 * dy }
  ]
}

export function pointInPolygon(poly: Pt[], p: Pt): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

/** Line direction angle in degrees, 0..180 (0 = horizontal, 90 = vertical), measured in pixel space. */
export function lineAngleDeg(a: Pt, b: Pt, aspect: number): number {
  const deg = (Math.atan2(-(b.y - a.y), (b.x - a.x) * aspect) * 180) / Math.PI
  return ((deg % 180) + 180) % 180
}

export function snapAngleDeg(deg: number, step = 15): number {
  return Math.round(deg / step) * step
}

/** Clamps a point into the unit square. */
export function clampUnit(p: Pt): Pt {
  return { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) }
}

/**
 * New position for a dragged endpoint `moving` rotating around `fixed`, with the angle snapped to
 * `step` degrees (pixel space). Keeps the pixel length, shortened if needed to stay inside the unit square.
 */
export function snapEndpoint(fixed: Pt, moving: Pt, aspect: number, step = 15): Pt {
  const vx = (moving.x - fixed.x) * aspect
  const vy = moving.y - fixed.y
  const len = Math.hypot(vx, vy)
  if (len < 1e-9) return moving
  const ang = (snapAngleDeg((Math.atan2(vy, vx) * 180) / Math.PI, step) * Math.PI) / 180
  const dx = Math.cos(ang) / aspect
  const dy = Math.sin(ang)
  // Largest t in [0, len] so fixed + t*(dx,dy) stays inside [0,1]^2.
  let t = len
  if (dx > 1e-12) t = Math.min(t, (1 - fixed.x) / dx)
  if (dx < -1e-12) t = Math.min(t, -fixed.x / dx)
  if (dy > 1e-12) t = Math.min(t, (1 - fixed.y) / dy)
  if (dy < -1e-12) t = Math.min(t, -fixed.y / dy)
  t = Math.max(0, t)
  return clampUnit({ x: fixed.x + dx * t, y: fixed.y + dy * t })
}

/** Signed distance from p to the infinite line a→b in "image widths" (feather units). */
export function signedDistanceWidths(a: Pt, b: Pt, p: Pt, aspect: number): number {
  // Scale so the image is 1 wide: y in widths = y / aspect.
  const ax = a.x
  const ay = a.y / aspect
  const bx = b.x
  const by = b.y / aspect
  const px = p.x
  const py = p.y / aspect
  const dx = bx - ax
  const dy = by - ay
  const len = Math.hypot(dx, dy)
  if (len < 1e-12) return 0
  return (dx * (py - ay) - dy * (px - ax)) / len
}

/** Visible area of the full frame for a camera-side zoom around a normalized center (clamped inside). */
export function zoomRectFor(center: Pt, zoom: number): Rect {
  const z = Math.max(1, zoom)
  const w = 1 / z
  const h = 1 / z
  const x = Math.min(1 - w, Math.max(0, center.x - w / 2))
  const y = Math.min(1 - h, Math.max(0, center.y - h / 2))
  return { x, y, w, h }
}

/**
 * Shaded bars (normalized rects) masking an image of `imageAspect` down to `maskAspect`.
 * Wider mask -> letterbox bars top/bottom; narrower -> pillar bars left/right.
 */
export function aspectMaskBars(imageAspect: number, maskAspect: number): Rect[] {
  if (!(imageAspect > 0) || !(maskAspect > 0) || Math.abs(imageAspect - maskAspect) < 1e-3) return []
  if (maskAspect > imageAspect) {
    const visH = imageAspect / maskAspect
    const bar = (1 - visH) / 2
    return [
      { x: 0, y: 0, w: 1, h: bar },
      { x: 0, y: 1 - bar, w: 1, h: bar }
    ]
  }
  const visW = maskAspect / imageAspect
  const bar = (1 - visW) / 2
  return [
    { x: 0, y: 0, w: bar, h: 1 },
    { x: 1 - bar, y: 0, w: bar, h: 1 }
  ]
}

/** Region assignments after appending a new line: each old region's track carries over to both halves. */
export function regionsAfterAddLine(regions: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(regions)) {
    out[k + '+'] = v
    out[k + '-'] = v
  }
  return out
}

/** Region assignments after removing line `index` (merged regions keep the first assignment found). */
export function regionsAfterRemoveLine(regions: Record<string, string>, index: number): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(regions)) {
    if (k.length <= index) continue
    const nk = k.slice(0, index) + k.slice(index + 1)
    if (!(nk in out)) out[nk] = v
  }
  return out
}

/** Maps a full-frame normalized point into the visible (zoomed) image, and back. */
export function toZoomed(p: Pt, zr: Rect): Pt {
  return { x: (p.x - zr.x) / zr.w, y: (p.y - zr.y) / zr.h }
}

export function fromZoomed(p: Pt, zr: Rect): Pt {
  return { x: zr.x + p.x * zr.w, y: zr.y + p.y * zr.h }
}

/** Fits a size into a long-edge bound (never upscales beyond `maxEdge`, keeps aspect). */
export function fitLongEdge(aspect: number, maxEdge: number): { w: number; h: number } {
  if (!(aspect > 0)) aspect = 16 / 9
  if (aspect >= 1) return { w: Math.round(maxEdge), h: Math.max(1, Math.round(maxEdge / aspect)) }
  return { w: Math.max(1, Math.round(maxEdge * aspect)), h: Math.round(maxEdge) }
}
