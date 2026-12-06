import { describe, expect, it } from 'vitest'
import {
  blockRatio,
  CHROMA_MAX,
  GAIN_MAX,
  LUMA_VERSION,
  measureLuma,
  sequenceGains,
  trackGains,
  UNITY,
  type FrameLuma,
  type Gain
} from './deflicker'

const BLOCKS = 16

/** A textured frame (every block different) at exposure `k` (per channel or uniform), optional block overrides. */
function frame(k: number | Gain, override: Record<number, number> = {}): FrameLuma {
  const g: Gain = typeof k === 'number' ? [k, k, k] : k
  const grid: number[] = []
  for (let b = 0; b < BLOCKS; b++) {
    const base = override[b] ?? 40 + b * 9
    grid.push(base * g[0], base * 0.9 * g[1], base * 0.8 * g[2])
  }
  return { v: LUMA_VERSION, grid }
}

const luma = (g: Gain): number => 0.2126 * g[0] + 0.7152 * g[1] + 0.0722 * g[2]
const std = (v: number[]): number => {
  const m = v.reduce((a, b) => a + b, 0) / v.length
  return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length)
}

describe('measureLuma', () => {
  it('averages each block of a 4x4 grid', () => {
    const w = 8
    const h = 8
    const px = new Uint8ClampedArray(w * h * 4)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        // Left half 100/50/0, right half 200/150/50.
        px.set(x < 4 ? [100, 50, 0, 255] : [200, 150, 50, 255], i)
      }
    const l = measureLuma(px, w, h)
    expect(l.v).toBe(LUMA_VERSION)
    expect(l.grid).toHaveLength(48)
    expect(l.grid.slice(0, 3)).toEqual([100, 50, 0])
    expect(l.grid.slice(9, 12)).toEqual([200, 150, 50])
  })
})

describe('blockRatio', () => {
  it('sees a uniform exposure change exactly', () => {
    const r = blockRatio(frame(1.1), frame(1))!
    r.forEach((x) => expect(x).toBeCloseTo(1.1, 6))
  })

  it('ignores a puppet covering a few blocks (median)', () => {
    const puppet = { 5: 230, 6: 10, 9: 200, 10: 15, 13: 250 }
    const r = blockRatio(frame(1, puppet), frame(1))!
    r.forEach((x) => expect(x).toBeCloseTo(1, 6))
    const r2 = blockRatio(frame(0.9, puppet), frame(1))!
    r2.forEach((x) => expect(x).toBeCloseTo(0.9, 6))
  })

  it('returns null for black frames', () => {
    const black: FrameLuma = { v: LUMA_VERSION, grid: new Array(48).fill(0) }
    expect(blockRatio(black, frame(1))).toBeNull()
  })
})

describe('sequenceGains', () => {
  it('flattens alternating exposure flicker', () => {
    const k = [1, 0.9, 1.05, 0.92, 1.02, 0.88, 1, 0.95, 1.04, 0.9, 1, 0.93]
    const gains = sequenceGains(k.map((x) => frame(x)), 4)
    const corrected = k.map((x, i) => x * luma(gains[i]))
    const diffs = (v: number[]): number[] => v.slice(1).map((x, i) => x - v[i])
    expect(std(diffs(corrected))).toBeLessThan(std(diffs(k)) / 4)
  })

  it('leaves steady exposure and a smooth (exponential) fade alone', () => {
    sequenceGains([1, 1, 1, 1, 1].map((x) => frame(x)), 3).forEach((g) => g.forEach((c) => expect(c).toBeCloseTo(1, 6)))
    const fade = Array.from({ length: 12 }, (_, i) => frame(0.97 ** i))
    const g = sequenceGains(fade, 3)
    // Centred window over a geometric ramp: target = the frame itself (away from the ends).
    for (let i = 3; i < 9; i++) g[i].forEach((c) => expect(c).toBeCloseTo(1, 6))
  })

  it('does not "correct" a puppet entering the frame', () => {
    const puppet = { 4: 220, 5: 230, 8: 210, 9: 240, 12: 235 }
    const seq = [frame(1), frame(1), frame(1, puppet), frame(1, puppet), frame(1, puppet)]
    sequenceGains(seq, 3).forEach((g) => g.forEach((c) => expect(c).toBeCloseTo(1, 6)))
  })

  it('keeps a deliberate lighting change (big step) instead of smearing it', () => {
    const seq = [1, 1, 1, 0.5, 0.5, 0.5].map((x) => frame(x))
    sequenceGains(seq, 3).forEach((g) => g.forEach((c) => expect(c).toBeCloseTo(1, 6)))
  })

  it('clamps the gain', () => {
    // Neighbours all 1.29x brighter (just under the scene-change step): raw gain ~1.254 -> GAIN_MAX.
    const seq = Array.from({ length: 17 }, (_, i) => frame(i === 8 ? 1 : 1.29))
    const g = sequenceGains(seq, 8)[8]
    expect(luma(g)).toBeCloseTo(GAIN_MAX, 3)
    // Colour: neighbours redder only -> red limited to +CHROMA_MAX around the luma gain.
    const red = Array.from({ length: 9 }, (_, i) => frame(i === 4 ? 1 : [1.2, 1, 1]))
    const gr = sequenceGains(red, 4)[4]
    expect(gr[0]).toBeGreaterThan(gr[1])
    expect(gr[0] / gr[1]).toBeLessThanOrEqual((1 + CHROMA_MAX) / (1 - CHROMA_MAX) + 1e-9)
    // The luma part is unaffected by the colour limit.
    expect(luma(gr)).toBeGreaterThan(1)
    expect(luma(gr)).toBeLessThan(1.05)
  })

  it('falls back to 1 for missing or outdated stats, and skips them as neighbours', () => {
    const old = { v: LUMA_VERSION + 99, grid: frame(0.5).grid }
    const g = sequenceGains([frame(1), undefined, old, frame(1), null], 2)
    expect(g[1]).toEqual(UNITY)
    expect(g[2]).toEqual(UNITY)
    expect(g[4]).toEqual(UNITY)
    g[0].forEach((c) => expect(c).toBeCloseTo(1, 6))
    sequenceGains([frame(0.9)], 4)[0].forEach((c) => expect(c).toBeCloseTo(1, 9))
    expect(sequenceGains([frame(1), frame(0.9)], 0)).toEqual([UNITY, UNITY])
  })
})

describe('trackGains', () => {
  const stats: Record<string, FrameLuma> = { A: frame(1), B: frame(0.9), C: frame(1.05), D: frame(0.95) }
  const look = (id: string): FrameLuma | undefined => stats[id]

  it('counts a hold once', () => {
    const ones = trackGains({ frames: ['A', 'B', 'C', 'D'].map((assetId, i) => ({ id: `f${i}`, assetId, hold: 1 })) }, look, 2)
    const held = trackGains(
      { frames: ['A', 'B', 'C', 'D'].map((assetId, i) => ({ id: `f${i}`, assetId, hold: i === 1 ? 6 : 1 })) },
      look,
      2
    )
    expect(held).toEqual(ones)
  })

  it('treats consecutive placements of one image as one sample', () => {
    const dup = trackGains(
      { frames: ['A', 'B', 'B', 'C', 'D'].map((assetId, i) => ({ id: `f${i}`, assetId, hold: 1 })) },
      look,
      2
    )
    const once = trackGains({ frames: ['A', 'B', 'C', 'D'].map((assetId, i) => ({ id: `f${i}`, assetId, hold: 1 })) }, look, 2)
    expect(dup).toHaveLength(5)
    expect(dup[1]).toEqual(dup[2])
    expect([dup[0], dup[1], dup[3], dup[4]]).toEqual(once)
  })

  it('gives 1 to frames without stats', () => {
    const g = trackGains({ frames: [{ id: 'x', assetId: 'missing', hold: 2 }, { id: 'y', assetId: 'A', hold: 1 }] }, look, 3)
    expect(g[0]).toEqual(UNITY)
    g[1].forEach((c) => expect(c).toBeCloseTo(1, 6))
  })
})
