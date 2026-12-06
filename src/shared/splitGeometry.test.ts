import { describe, expect, it } from 'vitest'
import {
  cleanPoints,
  extendedPath,
  linePoints,
  migrateSplitLine,
  MAX_LINE_POINTS,
  MAX_SPLIT_POINTS,
  packSplitLines,
  polygonArea,
  polylineIsSimple,
  regionPolygons,
  sidePolygons,
  splitSignedDistance,
  triangulate,
  type Pt
} from './splitGeometry'
import { regionKey } from './project'

/** Deterministic PRNG so failures reproduce. */
function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** The pre-polyline formulas (shared/project.ts regionKey + gl/math signedDistanceWidths). */
const oldCross = (a: Pt, b: Pt, p: Pt): number => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
function oldDistanceWidths(a: Pt, b: Pt, p: Pt, aspect: number): number {
  const dx = b.x - a.x
  const dy = b.y / aspect - a.y / aspect
  const len = Math.hypot(dx, dy)
  return (dx * (p.y / aspect - a.y / aspect) - dy * (p.x - a.x)) / len
}

/** Brute-force unsigned distance (image widths) to the polyline with its end rays. */
function bruteDistance(pts: Pt[], p: Pt, aspect: number): number {
  let best = Infinity
  const n = pts.length
  for (let k = 0; k < n - 1; k++) {
    const a = { x: pts[k].x, y: pts[k].y / aspect }
    const b = { x: pts[k + 1].x, y: pts[k + 1].y / aspect }
    const q = { x: p.x, y: p.y / aspect }
    const dx = b.x - a.x
    const dy = b.y - a.y
    let t = ((q.x - a.x) * dx + (q.y - a.y) * dy) / (dx * dx + dy * dy)
    if (k > 0) t = Math.max(0, t)
    if (k < n - 2) t = Math.min(1, t)
    best = Math.min(best, Math.hypot(q.x - (a.x + t * dx), q.y - (a.y + t * dy)))
  }
  return best
}

function pointInPolygon(poly: Pt[], p: Pt): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}

function randomSimplePolyline(r: () => number, min = 3, max = 6): Pt[] {
  for (;;) {
    const n = min + Math.floor(r() * (max - min + 1))
    const pts = Array.from({ length: n }, () => ({ x: 0.05 + 0.9 * r(), y: 0.05 + 0.9 * r() }))
    if (polylineIsSimple(pts)) return pts
  }
}

const sideOf = (pts: Pt[], p: Pt, aspect = 1): '+' | '-' => (splitSignedDistance(pts, p, aspect) >= 0 ? '+' : '-')

describe('splitSignedDistance: 2-point lines equal the old infinite line', () => {
  it('same side and same distance as the old formulas', () => {
    const r = rng(1)
    for (let i = 0; i < 2000; i++) {
      const a = { x: r(), y: r() }
      const b = { x: r(), y: r() }
      if (Math.hypot(a.x - b.x, a.y - b.y) < 0.01) continue
      const p = { x: r() * 1.4 - 0.2, y: r() * 1.4 - 0.2 }
      const aspect = [1, 16 / 9, 1.5, 0.75][i % 4]
      const d = splitSignedDistance([a, b], p, aspect)
      expect(d >= 0).toBe(oldCross(a, b, p) >= 0)
      expect(d).toBeCloseTo(oldDistanceWidths(a, b, p, aspect), 12)
    }
  })

  it('points on the line are on the + side (old cross >= 0 rule)', () => {
    expect(sideOf([{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }], { x: 0.5, y: 0.3 })).toBe('+')
    expect(sideOf([{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }], { x: 0.5, y: 7 })).toBe('+')
  })

  it('a top->bottom line has + on the left (Track 1 left)', () => {
    const l = [{ x: 0.55, y: 0 }, { x: 0.45, y: 1 }]
    expect(sideOf(l, { x: 0.2, y: 0.5 })).toBe('+')
    expect(sideOf(l, { x: 0.8, y: 0.5 })).toBe('-')
  })

  it('a collinear extra point changes nothing (adding a point keeps region keys)', () => {
    const r = rng(2)
    for (let i = 0; i < 500; i++) {
      const a = { x: r(), y: r() }
      const b = { x: r(), y: r() }
      if (Math.hypot(a.x - b.x, a.y - b.y) < 0.05) continue
      const t = 0.1 + 0.8 * r()
      const m = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
      const p = { x: r(), y: r() }
      const d2 = splitSignedDistance([a, b], p, 1.5)
      const d3 = splitSignedDistance([a, m, b], p, 1.5)
      if (Math.abs(d2) > 1e-9) expect(d3 >= 0).toBe(d2 >= 0)
      expect(Math.abs(d3)).toBeCloseTo(Math.abs(d2), 9)
    }
  })
})

describe('splitSignedDistance: bent lines', () => {
  // Down from the top to the centre, then right to the edge: '+' everywhere except the top-right quadrant.
  const L = [
    { x: 0.5, y: 0 },
    { x: 0.5, y: 0.5 },
    { x: 1, y: 0.5 }
  ]

  it('L-shape: sides per quadrant', () => {
    expect(sideOf(L, { x: 0.75, y: 0.25 })).toBe('-')
    expect(sideOf(L, { x: 0.25, y: 0.25 })).toBe('+')
    expect(sideOf(L, { x: 0.25, y: 0.75 })).toBe('+')
    expect(sideOf(L, { x: 0.75, y: 0.75 })).toBe('+')
  })

  it('L-shape: points near the vertex, on both sides of the bend', () => {
    expect(sideOf(L, { x: 0.51, y: 0.49 })).toBe('-')
    expect(sideOf(L, { x: 0.49, y: 0.51 })).toBe('+')
    expect(sideOf(L, { x: 0.3, y: 0.7 })).toBe('+') // vertex is the nearest feature
    expect(sideOf(L, { x: 0.49, y: 0.49 })).toBe('+')
    expect(sideOf(L, { x: 0.51, y: 0.51 })).toBe('+')
    expect(splitSignedDistance(L, { x: 0.3, y: 0.7 })).toBeCloseTo(Math.hypot(0.2, 0.2), 12)
  })

  it('end segments extend as rays', () => {
    // Beyond the last point, the horizontal part continues to the right.
    expect(sideOf(L, { x: 3, y: 0.4 })).toBe('-')
    expect(sideOf(L, { x: 3, y: 0.6 })).toBe('+')
    expect(splitSignedDistance(L, { x: 3, y: 0.4 })).toBeCloseTo(-0.1, 12)
    // Above the first point, the vertical part continues upward.
    expect(sideOf(L, { x: 0.6, y: -2 })).toBe('-')
    expect(sideOf(L, { x: 0.4, y: -2 })).toBe('+')
  })

  it('sharp V: points just outside the tip stay on the outside (naive nearest-segment sign flips here)', () => {
    const V = [
      { x: 0.3, y: 0 },
      { x: 0.5, y: 0.8 },
      { x: 0.7, y: 0 }
    ]
    expect(sideOf(V, { x: 0.5, y: 0.3 })).toBe('-') // inside the V
    for (const x of [0.4, 0.45, 0.5, 0.55, 0.6]) expect(sideOf(V, { x, y: 0.95 })).toBe('+')
    expect(sideOf(V, { x: 0.5, y: 0.79 })).toBe('-')
    expect(sideOf(V, { x: 0.5, y: 0.81 })).toBe('+')
  })

  it('zig-zag: alternating teeth', () => {
    const Z = [
      { x: 0, y: 0.5 },
      { x: 0.25, y: 0.2 },
      { x: 0.5, y: 0.8 },
      { x: 0.75, y: 0.2 },
      { x: 1, y: 0.5 }
    ]
    // Direction is left -> right, so '+' (cross >= 0 in y-down coords) is below.
    expect(sideOf(Z, { x: 0.5, y: 0.9 })).toBe('+')
    expect(sideOf(Z, { x: 0.5, y: 0.7 })).toBe('-')
    expect(sideOf(Z, { x: 0.25, y: 0.1 })).toBe('-')
    expect(sideOf(Z, { x: 0.25, y: 0.3 })).toBe('+')
    expect(sideOf(Z, { x: 0.75, y: 0.3 })).toBe('+')
    expect(sideOf(Z, { x: 0.02, y: 0.6 })).toBe('+')
    expect(sideOf(Z, { x: 0.98, y: 0.4 })).toBe('-')
  })

  it('random simple polylines: side = topological side, distance = nearest segment/ray, any aspect', () => {
    const r = rng(3)
    for (let i = 0; i < 150; i++) {
      const pts = randomSimplePolyline(r)
      const { plus } = sidePolygons(pts)
      for (let j = 0; j < 60; j++) {
        const p = { x: r(), y: r() }
        const aspect = [1, 16 / 9, 0.6][j % 3]
        const d = splitSignedDistance(pts, p, aspect)
        expect(Math.abs(d)).toBeCloseTo(bruteDistance(pts, p, aspect), 9)
        if (Math.abs(d) < 1e-6) continue
        expect(d >= 0).toBe(pointInPolygon(plus, p))
      }
    }
  })

  it('duplicate points are ignored', () => {
    const pts = cleanPoints([L[0], L[1], { ...L[1] }, L[2]])
    expect(pts).toHaveLength(3)
    expect(splitSignedDistance(pts, { x: 0.3, y: 0.7 })).toBeCloseTo(Math.hypot(0.2, 0.2), 12)
  })

  it('fewer than 2 points: everything on +', () => {
    expect(splitSignedDistance([{ x: 0.5, y: 0.5 }], { x: 0.1, y: 0.2 })).toBe(0)
    expect(regionKey([{ points: [{ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 }] }], { x: 0.9, y: 0.9 })).toBe('+')
  })
})

describe('polylineIsSimple', () => {
  it('accepts straight lines, L and V shapes', () => {
    expect(polylineIsSimple([{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }])).toBe(true)
    expect(polylineIsSimple([{ x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }])).toBe(true)
    expect(polylineIsSimple([{ x: 0.3, y: 0 }, { x: 0.5, y: 0.8 }, { x: 0.7, y: 0 }])).toBe(true)
  })

  it('rejects self-crossings, fold-backs, and end rays crossing the line', () => {
    expect(polylineIsSimple([{ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }, { x: 0.8, y: 0.2 }, { x: 0.2, y: 0.8 }])).toBe(false)
    expect(polylineIsSimple([{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, { x: 0.4, y: 0.5 }])).toBe(false)
    // The last segment's ray (pointing left) runs through the first segment.
    expect(polylineIsSimple([{ x: 0.3, y: 0.1 }, { x: 0.3, y: 0.9 }, { x: 0.6, y: 0.5 }, { x: 0.5, y: 0.5 }])).toBe(false)
  })
})

describe('regionPolygons', () => {
  const area = (r: { polys: Pt[][] }): number => r.polys.reduce((a, p) => a + Math.abs(polygonArea(p)), 0)

  it('straight lines: convex regions, same keys as regionKey', () => {
    const lines = [
      { points: [{ x: 0.55, y: 0 }, { x: 0.45, y: 1 }] },
      { points: [{ x: 0, y: 0.3 }, { x: 1, y: 0.7 }] }
    ]
    const regions = regionPolygons(lines)
    expect(regions).toHaveLength(4)
    for (const r of regions) {
      expect(r.polys).toHaveLength(1)
      expect(regionKey(lines, r.centroid)).toBe(r.key)
    }
    expect(regions.reduce((a, r) => a + r.area, 0)).toBeCloseTo(1, 9)
  })

  it('bent line: two regions, areas add up, pieces carry the right key', () => {
    const lines = [{ points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }] }]
    const regions = regionPolygons(lines)
    expect(regions.map((r) => r.key).sort()).toEqual(['+', '-'])
    const minus = regions.find((r) => r.key === '-')!
    const plus = regions.find((r) => r.key === '+')!
    expect(minus.area).toBeCloseTo(0.25, 9)
    expect(plus.area).toBeCloseTo(0.75, 9)
    expect(area(plus)).toBeCloseTo(0.75, 9)
    // The L-shaped '+' region's label anchor is inside it.
    expect(regionKey(lines, plus.anchor)).toBe('+')
  })

  it('random mixes of straight and bent lines: every piece agrees with regionKey', () => {
    const r = rng(4)
    for (let i = 0; i < 40; i++) {
      const lines = Array.from({ length: 1 + Math.floor(r() * 3) }, () =>
        r() < 0.3 ? { points: [{ x: r(), y: 0 }, { x: r(), y: 1 }] } : { points: randomSimplePolyline(r, 3, 5) }
      )
      const regions = regionPolygons(lines)
      expect(regions.reduce((a, x) => a + x.area, 0)).toBeCloseTo(1, 6)
      for (const reg of regions) {
        expect(regionKey(lines, reg.anchor)).toBe(reg.key)
        for (const poly of reg.polys) {
          if (Math.abs(polygonArea(poly)) < 1e-4) continue
          const c = poly.reduce((a, p) => ({ x: a.x + p.x / poly.length, y: a.y + p.y / poly.length }), { x: 0, y: 0 })
          expect(regionKey(lines, c)).toBe(reg.key)
        }
      }
    }
  })

  it('adding a point to a line keeps region keys; bending it moves area between them', () => {
    const straight = [{ points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }] }]
    const withPoint = [{ points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 0.5 }, { x: 0.5, y: 1 }] }]
    const bent = [{ points: [{ x: 0.5, y: 0 }, { x: 0.8, y: 0.5 }, { x: 0.5, y: 1 }] }]
    const keys = (ls: typeof straight): string[] => regionPolygons(ls).map((r) => r.key).sort()
    expect(keys(withPoint)).toEqual(keys(straight))
    expect(keys(bent)).toEqual(keys(straight))
    expect(regionPolygons(bent).find((r) => r.key === '+')!.area).toBeCloseTo(0.5 + 0.15, 9)
  })
})

describe('triangulate / sidePolygons', () => {
  it('triangles cover the polygon', () => {
    const poly = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0.5, y: 0.4 },
      { x: 0, y: 1 }
    ]
    const tris = triangulate(poly)
    expect(tris.reduce((a, t) => a + polygonArea(t), 0)).toBeCloseTo(polygonArea(poly), 12)
    for (const t of tris) expect(polygonArea(t)).toBeGreaterThan(0)
  })

  it('side polygons split the closing box', () => {
    const pts = [
      { x: 0.2, y: 0.1 },
      { x: 0.6, y: 0.6 },
      { x: 0.3, y: 0.9 }
    ]
    const { plus, minus } = sidePolygons(pts)
    expect(polygonArea(plus)).toBeGreaterThan(0)
    expect(polygonArea(minus)).toBeGreaterThan(0)
    expect(polygonArea(plus) + polygonArea(minus)).toBeCloseTo(1.1 * 1.1, 9)
    expect(extendedPath(pts)).toHaveLength(5)
  })
})

describe('data', () => {
  it('migrates a / b lines to points', () => {
    const l = migrateSplitLine({ id: 'x', a: { x: 0.1, y: 0 }, b: { x: 0.2, y: 1 }, feather: 0.02 } as never)
    expect(l).toEqual({ id: 'x', points: [{ x: 0.1, y: 0 }, { x: 0.2, y: 1 }], feather: 0.02 })
    const same = { id: 'y', points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], feather: 0 }
    expect(migrateSplitLine(same)).toBe(same)
    expect(linePoints({ a: { x: 1, y: 2 }, b: { x: 3, y: 4 } })).toEqual([{ x: 1, y: 2 }, { x: 3, y: 4 }])
  })

  it('packs lines for the shaders within the uniform budget', () => {
    const line = (n: number): { points: Pt[] } => ({ points: Array.from({ length: n }, (_, i) => ({ x: i / n, y: (i % 2) * 0.5 })) })
    const packed = packSplitLines([line(2), line(40), line(3)])
    expect([...packed.len]).toEqual([2, MAX_LINE_POINTS, 3])
    expect([...packed.start]).toEqual([0, 2, 2 + MAX_LINE_POINTS])
    expect(packed.pts.length).toBe(MAX_SPLIT_POINTS * 2)
    expect(packed.pts[2 * 2 + 2]).toBeCloseTo(1 / 40, 6)
  })
})
