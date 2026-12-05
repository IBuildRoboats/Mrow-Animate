import { describe, expect, it } from 'vitest'
import { regionKey } from '../../../../shared/project'
import {
  aspectMaskBars,
  clipInfiniteLine,
  fitLongEdge,
  letterbox,
  lineAngleDeg,
  pointInPolygon,
  regionPolygons,
  regionsAfterAddLine,
  regionsAfterRemoveLine,
  signedDistanceWidths,
  snapAngleDeg,
  snapEndpoint,
  zoomRectFor
} from '../math'

const close = (a: number, b: number, eps = 1e-6): void => expect(Math.abs(a - b)).toBeLessThan(eps)

describe('letterbox', () => {
  it('fits a wide image into a tall container', () => {
    const r = letterbox(1000, 1000, 2)
    expect(r).toEqual({ x: 0, y: 250, w: 1000, h: 500 })
  })
  it('fits a tall image into a wide container', () => {
    const r = letterbox(1600, 900, 1)
    expect(r).toEqual({ x: 350, y: 0, w: 900, h: 900 })
  })
  it('handles empty containers', () => {
    expect(letterbox(0, 100, 1.5).w).toBe(0)
  })
})

describe('clipInfiniteLine', () => {
  it('extends a short segment across the whole square', () => {
    const seg = clipInfiniteLine({ x: 0.5, y: 0.4 }, { x: 0.5, y: 0.6 })!
    close(seg[0].x, 0.5)
    close(Math.min(seg[0].y, seg[1].y), 0)
    close(Math.max(seg[0].y, seg[1].y), 1)
  })
  it('clips a diagonal', () => {
    const seg = clipInfiniteLine({ x: 0.2, y: 0.2 }, { x: 0.3, y: 0.3 })!
    const xs = [seg[0].x, seg[1].x].sort()
    close(xs[0], 0)
    close(xs[1], 1)
  })
  it('returns null for lines outside or degenerate', () => {
    expect(clipInfiniteLine({ x: 2, y: 0 }, { x: 2, y: 1 })).toBeNull()
    expect(clipInfiniteLine({ x: 0.5, y: 0.5 }, { x: 0.5, y: 0.5 })).toBeNull()
  })
})

describe('regionPolygons', () => {
  const lines = [
    { a: { x: 0.55, y: 0 }, b: { x: 0.45, y: 1 } },
    { a: { x: 0, y: 0.3 }, b: { x: 1, y: 0.7 } }
  ]
  it('produces keys consistent with regionKey', () => {
    const regions = regionPolygons(lines)
    expect(regions.length).toBe(4)
    for (const r of regions) {
      expect(regionKey(lines as never, r.centroid)).toBe(r.key)
      expect(pointInPolygon(r.poly, r.centroid)).toBe(true)
    }
    const total = regions.reduce((s, r) => s + r.area, 0)
    close(total, 1)
  })
  it('no lines = one region with empty key', () => {
    const r = regionPolygons([])
    expect(r.length).toBe(1)
    expect(r[0].key).toBe('')
  })
  it('left of a top→bottom line is "+"', () => {
    const r = regionPolygons([lines[0]])
    const left = r.find((x) => x.centroid.x < 0.5)!
    expect(left.key).toBe('+')
    expect(left.mask).toBe(1)
  })
})

describe('angles', () => {
  it('measures in pixel space', () => {
    close(lineAngleDeg({ x: 0, y: 1 }, { x: 1, y: 0 }, 1), 45)
    close(lineAngleDeg({ x: 0.5, y: 0 }, { x: 0.5, y: 1 }, 1.5), 90)
    close(lineAngleDeg({ x: 0, y: 0.5 }, { x: 1, y: 0.5 }, 1.5), 0)
  })
  it('snaps to 15°', () => {
    expect(snapAngleDeg(52)).toBe(45)
    expect(snapAngleDeg(68)).toBe(75)
  })
  it('snapEndpoint keeps length and stays inside', () => {
    const p = snapEndpoint({ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.9 }, 1.5)
    // nearly vertical -> snaps to exactly vertical
    close(p.x, 0.5)
    expect(p.y).toBeGreaterThan(0.85)
    const q = snapEndpoint({ x: 0.9, y: 0.5 }, { x: 1.4, y: 0.5 }, 1)
    expect(q.x).toBeLessThanOrEqual(1)
  })
})

describe('signedDistanceWidths', () => {
  it('sign matches regionKey side and scales by width', () => {
    const a = { x: 0.5, y: 0 }
    const b = { x: 0.5, y: 1 }
    const d = signedDistanceWidths(a, b, { x: 0.4, y: 0.5 }, 1.5)
    expect(d).toBeGreaterThan(0)
    close(d, 0.1)
    expect(regionKey([{ id: '', a, b, feather: 0 }], { x: 0.4, y: 0.5 })).toBe('+')
  })
})

describe('misc', () => {
  it('zoomRectFor clamps inside', () => {
    expect(zoomRectFor({ x: 0.99, y: 0.01 }, 5)).toEqual({ x: 0.8, y: 0, w: 0.2, h: 0.2 })
  })
  it('aspectMaskBars', () => {
    const bars = aspectMaskBars(16 / 9, 2.39)
    expect(bars.length).toBe(2)
    close(bars[0].h, (1 - 16 / 9 / 2.39) / 2)
    expect(aspectMaskBars(1.5, 1.5)).toEqual([])
  })
  it('region remap on add/remove', () => {
    const added = regionsAfterAddLine({ '+': 't1', '-': 't2' })
    expect(added).toEqual({ '++': 't1', '+-': 't1', '-+': 't2', '--': 't2' })
    expect(regionsAfterRemoveLine(added, 1)).toEqual({ '+': 't1', '-': 't2' })
  })
  it('fitLongEdge', () => {
    expect(fitLongEdge(1.5, 1280)).toEqual({ w: 1280, h: 853 })
    expect(fitLongEdge(0.5, 1000)).toEqual({ w: 500, h: 1000 })
  })
})
