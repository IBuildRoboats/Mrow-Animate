import { describe, expect, it } from 'vitest'
import { applySplit, NO_SPLIT, scaleSplits, splitAt, type SplitKey, type SplitState } from './splits'

const line = (x: number, id = 'L'): SplitState['lines'][number] => ({ id, a: { x, y: 0 }, b: { x, y: 1 }, feather: 0 })
const split = (x: number): SplitState => ({ lines: [line(x)], regions: { '+': 't1', '-': 't2' } })
const xAt = (keys: SplitKey[], f: number): number | null => splitAt(keys, f).lines[0]?.a.x ?? null

describe('per-frame splits', () => {
  it('frames not shot yet inherit the previous key', () => {
    const keys = applySplit([], [0], split(0.5), 1)
    expect(xAt(keys, 0)).toBe(0.5)
    expect(xAt(keys, 7)).toBe(0.5)
  })

  it('editing one frame leaves earlier and later frames alone', () => {
    let keys = applySplit([], [0], split(0.5), 1)
    keys = applySplit(keys, [2], split(0.3), 10)
    expect(xAt(keys, 0)).toBe(0.5)
    expect(xAt(keys, 1)).toBe(0.5)
    expect(xAt(keys, 2)).toBe(0.3)
    expect(xAt(keys, 3)).toBe(0.5)
    expect(xAt(keys, 9)).toBe(0.5)
  })

  it('existing frames keep their own split when an earlier frame is edited', () => {
    const keys = applySplit([], [0], split(0.5), 10)
    expect(xAt(keys, 0)).toBe(0.5)
    expect(xAt(keys, 1)).toBe(null)
  })

  it('multi-frame edit snaps every target to the same split', () => {
    let keys = applySplit([], [0], split(0.5), 1)
    keys = applySplit(keys, [1], split(0.2), 10)
    keys = applySplit(keys, [3], split(0.8), 10)
    keys = applySplit(keys, [1, 2, 3, 6], split(0.4), 10)
    expect([0, 1, 2, 3, 4, 5, 6, 7].map((f) => xAt(keys, f))).toEqual([0.5, 0.4, 0.4, 0.4, 0.5, 0.5, 0.4, 0.5])
  })

  it('drops redundant keys and handles the empty split', () => {
    let keys = applySplit([], [3], split(0.5), 10)
    expect(splitAt(keys, 2)).toEqual(NO_SPLIT)
    keys = applySplit(keys, [3], NO_SPLIT, 10)
    expect(keys).toEqual([])
  })

  it('does not pin past the limit', () => {
    const keys = applySplit([], [4], split(0.5), 5)
    expect(keys.map((k) => k.frame)).toEqual([4])
  })

  it('scales with fps changes', () => {
    let keys = applySplit([], [0], split(0.5), 1)
    keys = applySplit(keys, [4], split(0.2), 20)
    keys = scaleSplits(keys, 0.5)
    expect(xAt(keys, 2)).toBe(0.2)
    expect(xAt(keys, 3)).toBe(0.5)
  })
})
