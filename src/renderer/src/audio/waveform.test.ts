import { describe, expect, it } from 'vitest'
import { computePeaks } from './peaks'

describe('computePeaks', () => {
  it('min/max per bucket across channels, plus the overall peak', () => {
    const sr = 800 // 2 samples per bucket at 400 buckets/s
    const l = new Float32Array([0.1, -0.2, 0.5, 0, 0, 0])
    const r = new Float32Array([0, 0, -0.6, 0.3, 0, 0.05])
    const pk = computePeaks([l, r], sr)
    expect(pk.min.length).toBe(3)
    expect(Array.from(pk.min).map((v) => +v.toFixed(2))).toEqual([-0.2, -0.6, 0])
    expect(Array.from(pk.max).map((v) => +v.toFixed(2))).toEqual([0.1, 0.5, 0.05])
    expect(+pk.peak.toFixed(2)).toBe(0.6)
  })
})
