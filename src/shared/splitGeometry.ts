/**
 * Geometry of split lines (pure, no DOM / GL). Unit-tested in splitGeometry.test.ts.
 *
 * A split line is a POLYLINE through 2+ points in normalized image coords (0..1, x right, y down). Its
 * first and last segments are extended as infinite rays, so a 2-point line is the old infinite line.
 *
 * Side test + signed distance (`splitSignedDistance`, mirrored exactly in GLSL by `SPLIT_DIST_GLSL`):
 *  - the distance is the distance to the NEAREST segment / ray;
 *  - the sign comes from that nearest feature: the segment's own side (cross product) when the nearest
 *    point is inside a segment or on an end ray, or the vertex PSEUDO-NORMAL (sum of the two adjacent
 *    segment normals) when the nearest point is an interior vertex. That makes concave and convex bends
 *    agree with the topological side of the curve, so regions never flip near vertices.
 *  - '+' side = distance >= 0 (for a 2-point line exactly the old `cross >= 0` test).
 * Distances are measured with y scaled by 1/aspect ("image widths", the feather unit).
 *
 * Region polygons (`regionPolygons`): straight lines cut convex pieces with half-planes (as before);
 * a bent line's '+' / '-' sides are closed into polygons around a box and ear-clipped into triangles,
 * so every region is a union of convex pieces.
 */
import type { SplitLine } from './project'

export interface Pt {
  x: number
  y: number
}

/** Max points per split line, and over all lines of one split (shader uniform budget). */
export const MAX_LINE_POINTS = 32
export const MAX_SPLIT_POINTS = 128

/** Points closer than this (normalized) are merged before evaluating a line. */
const DUP_EPS = 1e-6

type LineLike = { points?: readonly Pt[]; a?: Pt; b?: Pt }

/** Points of a split line; tolerates pre-polyline `{a, b}` lines (migrated on load, but be safe). */
export function linePoints(l: LineLike): Pt[] {
  if (Array.isArray(l.points) && l.points.length) return l.points as Pt[]
  if (l.a && l.b) return [l.a, l.b]
  return []
}

/** Upgrades a pre-polyline `{id, a, b, feather}` line to `{id, points, feather}` (others pass through). */
export function migrateSplitLine(l: SplitLine | (Omit<SplitLine, 'points'> & { a: Pt; b: Pt })): SplitLine {
  if ('points' in l && Array.isArray(l.points)) return l as SplitLine
  const old = l as { id: string; a: Pt; b: Pt; feather?: number }
  return { id: old.id, points: [{ ...old.a }, { ...old.b }], feather: old.feather ?? 0 }
}

/** Drops consecutive duplicate points (what the evaluators and shaders actually use). */
export function cleanPoints(points: readonly Pt[]): Pt[] {
  const out: Pt[] = []
  for (const p of points) {
    const q = out[out.length - 1]
    if (q && Math.abs(q.x - p.x) < DUP_EPS && Math.abs(q.y - p.y) < DUP_EPS) continue
    out.push({ x: p.x, y: p.y })
  }
  return out
}

/**
 * Signed distance (image widths) from `p` to a split polyline; >= 0 means the '+' side.
 * `points` should be `cleanPoints`-ed. Fewer than 2 points = degenerate: everything is '+' (0).
 * KEEP IN SYNC with SPLIT_DIST_GLSL below (same loop order, same tie rule: the first minimum wins).
 */
export function splitSignedDistance(points: readonly Pt[], p: Pt, aspect = 1): number {
  const n = points.length
  if (n < 2) return 0
  const px = p.x
  const py = p.y / aspect
  let bestAbs = Infinity
  let best = 0
  let pux = 0
  let puy = 0
  for (let k = 0; k < n - 1; k++) {
    const ax = points[k].x
    const ay = points[k].y / aspect
    const dx = points[k + 1].x - ax
    const dy = points[k + 1].y / aspect - ay
    const len = Math.max(Math.hypot(dx, dy), 1e-6)
    const ux = dx / len
    const uy = dy / len
    const wx = px - ax
    const wy = py - ay
    const t = (wx * dx + wy * dy) / (len * len)
    let sd: number
    let ad: number
    if (t < 0 && k > 0) {
      // Nearest point is the interior vertex k: sign from its pseudo-normal.
      ad = Math.hypot(wx, wy)
      const s = pux * wy - puy * wx + (ux * wy - uy * wx)
      sd = s >= 0 ? ad : -ad
    } else if (t > 1 && k < n - 2) {
      // Clamped to the end vertex: the next segment evaluates that vertex.
      pux = ux
      puy = uy
      continue
    } else {
      // Inside the segment, or on an end ray (first segment extends backwards, last one forwards).
      sd = (dx * wy - dy * wx) / len
      ad = Math.abs(sd)
    }
    if (ad < bestAbs) {
      bestAbs = ad
      best = sd
    }
    pux = ux
    puy = uy
  }
  return best
}

/** '+' / '-' side of one line for a point (normalized coords). */
export function splitSide(line: LineLike, p: Pt, aspect = 1): '+' | '-' {
  return splitSignedDistance(cleanPoints(linePoints(line)), p, aspect) >= 0 ? '+' : '-'
}

/**
 * GLSL mirror of `splitSignedDistance`. Needs, declared before it:
 *   vec2 splitPt(int i)   — point i of the packed point array, y already divided by the aspect;
 *   uniform int u_lineStart[MAX_LINES], u_lineLen[MAX_LINES].
 * `p` is (uv.x, uv.y / aspect).
 */
export const SPLIT_DIST_GLSL = /* glsl */ `
float splitDist(int l, vec2 p) {
  int s0 = u_lineStart[l];
  int n = u_lineLen[l];
  if (n < 2) return 0.0;
  float bestAbs = 1e30;
  float best = 0.0;
  vec2 pu = vec2(0.0);
  for (int k = 0; k < ${MAX_LINE_POINTS - 1}; k++) {
    if (k >= n - 1) break;
    vec2 a = splitPt(s0 + k);
    vec2 d = splitPt(s0 + k + 1) - a;
    float len = max(length(d), 1e-6);
    vec2 u = d / len;
    vec2 w = p - a;
    float t = dot(w, d) / (len * len);
    float sd;
    float ad;
    if (t < 0.0 && k > 0) {
      ad = length(w);
      float s = (pu.x * w.y - pu.y * w.x) + (u.x * w.y - u.y * w.x);
      sd = s >= 0.0 ? ad : -ad;
    } else if (t > 1.0 && k < n - 2) {
      pu = u;
      continue;
    } else {
      sd = (d.x * w.y - d.y * w.x) / len;
      ad = abs(sd);
    }
    if (ad < bestAbs) {
      bestAbs = ad;
      best = sd;
    }
    pu = u;
  }
  return best;
}
`

/**
 * Packs lines for the shaders: points (cleaned, capped at MAX_LINE_POINTS per line and MAX_SPLIT_POINTS
 * in total) as vec4 pairs, plus each line's start index and point count.
 */
export function packSplitLines(lines: readonly LineLike[]): { pts: Float32Array; start: Int32Array; len: Int32Array } {
  const pts = new Float32Array(MAX_SPLIT_POINTS * 2)
  const start = new Int32Array(lines.length)
  const len = new Int32Array(lines.length)
  let used = 0
  lines.forEach((l, i) => {
    const p = cleanPoints(linePoints(l)).slice(0, MAX_LINE_POINTS)
    const take = p.length <= MAX_SPLIT_POINTS - used ? p.length : 0
    start[i] = used
    len[i] = take
    for (let k = 0; k < take; k++) {
      pts[(used + k) * 2] = p[k].x
      pts[(used + k) * 2 + 1] = p[k].y
    }
    used += take
  })
  return { pts, start, len }
}

// ------------------------------------------------------------------ polygons

export function polygonArea(poly: readonly Pt[]): number {
  let s = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    s += p.x * q.y - q.x * p.y
  }
  return s / 2
}

export function polygonCentroid(poly: readonly Pt[]): Pt {
  const A = polygonArea(poly)
  if (Math.abs(A) < 1e-12) {
    const s = poly.reduce((acc, p) => ({ x: acc.x + p.x, y: acc.y + p.y }), { x: 0, y: 0 })
    return { x: s.x / Math.max(1, poly.length), y: s.y / Math.max(1, poly.length) }
  }
  let cx = 0
  let cy = 0
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    const f = p.x * q.y - q.x * p.y
    cx += (p.x + q.x) * f
    cy += (p.y + q.y) * f
  }
  return { x: cx / (6 * A), y: cy / (6 * A) }
}

/** Cross product sign test of the straight line a→b: >= 0 means the '+' side. */
export function sideOf(a: Pt, b: Pt, p: Pt): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
}

/** Sutherland–Hodgman clip of a convex polygon to one side of the line a→b (sign +1 keeps cross >= 0). */
export function clipPolygonHalfPlane(poly: readonly Pt[], a: Pt, b: Pt, sign: 1 | -1): Pt[] {
  const out: Pt[] = []
  const n = poly.length
  for (let i = 0; i < n; i++) {
    const cur = poly[i]
    const prev = poly[(i + n - 1) % n]
    const dc = sign * sideOf(a, b, cur)
    const dp = sign * sideOf(a, b, prev)
    const curIn = dc >= 0
    const prevIn = dp >= 0
    if (curIn !== prevIn) {
      const t = dp / (dp - dc)
      out.push({ x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t })
    }
    if (curIn) out.push(cur)
  }
  return out
}

function cross3(a: Pt, b: Pt, c: Pt): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

/** Removes duplicate and collinear vertices of a closed polygon. */
function simplifyRing(poly: readonly Pt[]): Pt[] {
  let pts = poly.filter((p, i) => {
    const q = poly[(i + poly.length - 1) % poly.length]
    return Math.abs(p.x - q.x) > 1e-12 || Math.abs(p.y - q.y) > 1e-12
  })
  let changed = true
  while (changed && pts.length > 3) {
    changed = false
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]
      const b = pts[i]
      const c = pts[(i + 1) % pts.length]
      if (Math.abs(cross3(a, b, c)) < 1e-12) {
        pts = pts.filter((_, j) => j !== i)
        changed = true
        break
      }
    }
  }
  return pts
}

/** Ear-clipping triangulation of a simple polygon with POSITIVE orientation (polygonArea > 0). */
export function triangulate(poly: readonly Pt[]): Pt[][] {
  const pts = simplifyRing(poly)
  const out: Pt[][] = []
  const idx = pts.map((_, i) => i)
  let guard = 0
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false
    for (let i = 0; i < idx.length; i++) {
      const a = pts[idx[(i + idx.length - 1) % idx.length]]
      const b = pts[idx[i]]
      const c = pts[idx[(i + 1) % idx.length]]
      if (cross3(a, b, c) <= 1e-14) continue // reflex or flat
      let inside = false
      for (const j of idx) {
        const q = pts[j]
        if (q === a || q === b || q === c) continue
        if (cross3(a, b, q) >= 0 && cross3(b, c, q) >= 0 && cross3(c, a, q) >= 0) {
          inside = true
          break
        }
      }
      if (inside) continue
      out.push([a, b, c])
      idx.splice(i, 1)
      clipped = true
      break
    }
    if (!clipped) {
      // Not simple / numerically stuck: fan the rest (best effort, never loops forever).
      for (let i = 1; i + 1 < idx.length; i++) out.push([pts[idx[0]], pts[idx[i]], pts[idx[i + 1]]])
      return out
    }
  }
  if (idx.length === 3) out.push(idx.map((i) => pts[i]))
  return out
}

/** Box the bent-line side polygons are closed around (contains the unit square and every point). */
function closingBox(points: readonly Pt[]): { x0: number; y0: number; x1: number; y1: number } {
  const M = 0.05
  let x0 = 0
  let y0 = 0
  let x1 = 1
  let y1 = 1
  for (const p of points) {
    x0 = Math.min(x0, p.x)
    y0 = Math.min(y0, p.y)
    x1 = Math.max(x1, p.x)
    y1 = Math.max(y1, p.y)
  }
  return { x0: x0 - M, y0: y0 - M, x1: x1 + M, y1: y1 + M }
}

/** Where the ray o + t·v (t > 0) leaves the box. */
function rayExit(o: Pt, v: Pt, b: { x0: number; y0: number; x1: number; y1: number }): Pt {
  let t = Infinity
  if (v.x > 1e-12) t = Math.min(t, (b.x1 - o.x) / v.x)
  if (v.x < -1e-12) t = Math.min(t, (b.x0 - o.x) / v.x)
  if (v.y > 1e-12) t = Math.min(t, (b.y1 - o.y) / v.y)
  if (v.y < -1e-12) t = Math.min(t, (b.y0 - o.y) / v.y)
  if (!Number.isFinite(t)) t = 0
  return { x: o.x + v.x * t, y: o.y + v.y * t }
}

/** The polyline with its end rays cut where they leave the closing box: [E0, P0 … Pn-1, En]. */
export function extendedPath(points: readonly Pt[]): Pt[] {
  const n = points.length
  if (n < 2) return [...points]
  const box = closingBox(points)
  const e0 = rayExit(points[0], { x: points[0].x - points[1].x, y: points[0].y - points[1].y }, box)
  const en = rayExit(points[n - 1], { x: points[n - 1].x - points[n - 2].x, y: points[n - 1].y - points[n - 2].y }, box)
  return [e0, ...points, en]
}

/**
 * The '+' and '-' sides of a bent line inside its closing box, as simple polygons with positive
 * orientation (exact when the extended polyline doesn't cross itself — see `polylineIsSimple`).
 */
export function sidePolygons(points: readonly Pt[]): { plus: Pt[]; minus: Pt[] } {
  const q = extendedPath(points)
  const box = closingBox(points)
  // Perimeter parameter (0..4) of a point on the box boundary, walking corners c0..c3 in positive order.
  const corners: Pt[] = [
    { x: box.x0, y: box.y0 },
    { x: box.x1, y: box.y0 },
    { x: box.x1, y: box.y1 },
    { x: box.x0, y: box.y1 }
  ]
  const param = (p: Pt): number => {
    const e = 1e-9
    if (Math.abs(p.y - box.y0) < e) return (p.x - box.x0) / (box.x1 - box.x0)
    if (Math.abs(p.x - box.x1) < e) return 1 + (p.y - box.y0) / (box.y1 - box.y0)
    if (Math.abs(p.y - box.y1) < e) return 2 + (box.x1 - p.x) / (box.x1 - box.x0)
    return 3 + (box.y1 - p.y) / (box.y1 - box.y0)
  }
  const e0 = q[0]
  const en = q[q.length - 1]
  const s = param(en)
  const t = param(e0)
  // Corners met walking around the box from En to E0, forward (increasing parameter) or backward.
  const mod4 = (v: number): number => ((v % 4) + 4) % 4
  const walk = (dir: 1 | -1): Pt[] => {
    const span = mod4(dir * (t - s))
    const hits: { d: number; p: Pt }[] = []
    corners.forEach((c, i) => {
      const d = mod4(dir * (i - s))
      if (d > 1e-12 && d < span - 1e-12) hits.push({ d, p: c })
    })
    return hits.sort((a, b) => a.d - b.d).map((h) => h.p)
  }
  const A = [...q, ...walk(1)]
  const B = [...q, ...walk(-1)]
  if (polygonArea(A) >= polygonArea(B)) return { plus: A, minus: [...B].reverse() }
  return { plus: B, minus: [...A].reverse() }
}

function segmentsIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d1 = cross3(p3, p4, p1)
  const d2 = cross3(p3, p4, p2)
  const d3 = cross3(p1, p2, p3)
  const d4 = cross3(p1, p2, p4)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
  const on = (a: Pt, b: Pt, c: Pt, d: number): boolean =>
    Math.abs(d) < 1e-12 &&
    Math.min(a.x, b.x) - 1e-12 <= c.x &&
    c.x <= Math.max(a.x, b.x) + 1e-12 &&
    Math.min(a.y, b.y) - 1e-12 <= c.y &&
    c.y <= Math.max(a.y, b.y) + 1e-12
  return on(p3, p4, p1, d1) || on(p3, p4, p2, d2) || on(p1, p2, p3, d3) || on(p1, p2, p4, d4)
}

/**
 * True when the polyline (with its end rays, up to where they leave the image area) doesn't cross or
 * touch itself and never doubles back. The editor only allows simple lines: their sides are well defined.
 */
export function polylineIsSimple(points: readonly Pt[]): boolean {
  const pts = cleanPoints(points)
  if (pts.length < 2) return false
  if (pts.length === 2) return true
  const q = extendedPath(pts)
  const m = q.length - 1
  for (let i = 0; i < m; i++) {
    // Adjacent segments must not fold back onto each other.
    if (i + 1 < m) {
      const a = q[i]
      const b = q[i + 1]
      const c = q[i + 2]
      const cr = cross3(a, b, c)
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)
      const l = Math.hypot(b.x - a.x, b.y - a.y) * Math.hypot(c.x - b.x, c.y - b.y)
      if (Math.abs(cr) <= 1e-9 * l && dot < 0) return false
    }
    for (let j = i + 2; j < m; j++) if (segmentsIntersect(q[i], q[i + 1], q[j], q[j + 1])) return false
  }
  return true
}

// ------------------------------------------------------------------ regions

export interface RegionPoly {
  /** Same signature as `regionKey(lines, p)` for any point inside. */
  key: string
  /** Bitmask: bit i set = '+' side of line i. */
  mask: number
  /** Convex pieces whose union is the region (inside the unit square). */
  polys: Pt[][]
  centroid: Pt
  /** A point inside the region for labels (the centroid when it is inside, else the largest piece's). */
  anchor: Pt
  area: number
}

export function keyToMask(key: string): number {
  let m = 0
  for (let i = 0; i < key.length; i++) if (key[i] === '+') m |= 1 << i
  return m
}

function insideConvex(poly: readonly Pt[], p: Pt): boolean {
  let pos = false
  let neg = false
  for (let i = 0; i < poly.length; i++) {
    const c = cross3(poly[i], poly[(i + 1) % poly.length], p)
    if (c > 1e-12) pos = true
    if (c < -1e-12) neg = true
  }
  return !(pos && neg)
}

/**
 * The regions that split lines cut the unit square into. Straight lines clip with half-planes (convex
 * pieces, same as before polylines); bent lines clip against the triangles of their side polygons.
 * Only regions with non-negligible area inside the image are returned.
 */
export function regionPolygons(lines: readonly LineLike[], minArea = 1e-6): RegionPoly[] {
  let pieces: { key: string; poly: Pt[] }[] = [
    {
      key: '',
      poly: [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 }
      ]
    }
  ]
  for (const l of lines) {
    const pts = cleanPoints(linePoints(l))
    if (pts.length < 2) {
      // Degenerate line: regionKey puts everything on '+'.
      pieces = pieces.map((r) => ({ key: r.key + '+', poly: r.poly }))
      continue
    }
    const next: { key: string; poly: Pt[] }[] = []
    if (pts.length === 2) {
      const [a, b] = pts
      for (const r of pieces) {
        const plus = clipPolygonHalfPlane(r.poly, a, b, 1)
        const minus = clipPolygonHalfPlane(r.poly, a, b, -1)
        if (plus.length >= 3 && Math.abs(polygonArea(plus)) > minArea) next.push({ key: r.key + '+', poly: plus })
        if (minus.length >= 3 && Math.abs(polygonArea(minus)) > minArea) next.push({ key: r.key + '-', poly: minus })
      }
    } else {
      const sides = sidePolygons(pts)
      const tris: [string, Pt[][]][] = [
        ['+', triangulate(sides.plus)],
        ['-', triangulate(sides.minus)]
      ]
      for (const r of pieces) {
        for (const [sign, list] of tris) {
          for (const t of list) {
            let poly: Pt[] = r.poly
            for (let i = 0; i < 3 && poly.length >= 3; i++) poly = clipPolygonHalfPlane(poly, t[i], t[(i + 1) % 3], 1)
            if (poly.length >= 3 && Math.abs(polygonArea(poly)) > 1e-10) next.push({ key: r.key + sign, poly })
          }
        }
      }
    }
    pieces = next
  }
  const byKey = new Map<string, Pt[][]>()
  for (const p of pieces) {
    const list = byKey.get(p.key)
    if (list) list.push(p.poly)
    else byKey.set(p.key, [p.poly])
  }
  const out: RegionPoly[] = []
  for (const [key, polys] of byKey) {
    let area = 0
    let cx = 0
    let cy = 0
    let largest = polys[0]
    let largestA = -1
    for (const poly of polys) {
      const a = Math.abs(polygonArea(poly))
      const c = polygonCentroid(poly)
      area += a
      cx += c.x * a
      cy += c.y * a
      if (a > largestA) {
        largestA = a
        largest = poly
      }
    }
    if (area <= minArea) continue
    const centroid = { x: cx / area, y: cy / area }
    const anchor = polys.some((poly) => insideConvex(poly, centroid)) ? centroid : polygonCentroid(largest)
    out.push({ key, mask: keyToMask(key), polys, centroid, anchor, area })
  }
  return out
}
