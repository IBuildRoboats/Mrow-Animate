import { describe, expect, it } from 'vitest'
import { allLanePairs, alternatePair, alternateStep, sanitizeAlternateLanes } from './captureStyle'

describe('alternate capture lanes', () => {
  it('needs two tracks', () => {
    expect(alternatePair(0, [0, 1])).toBeNull()
    expect(alternatePair(1, [0, 1])).toBeNull()
    expect(alternatePair(2, [0, 1])).toEqual([0, 1])
  })

  it('keeps a valid pair as chosen', () => {
    expect(alternatePair(3, [1, 2])).toEqual([1, 2])
    expect(alternatePair(4, [0, 3])).toEqual([0, 3])
  })

  it('replaces a lane whose track was deleted with the lowest other lane', () => {
    expect(alternatePair(2, [1, 2])).toEqual([1, 0])
    expect(alternatePair(2, [0, 2])).toEqual([0, 1])
    expect(alternatePair(3, [5, 7])).toEqual([0, 1])
    expect(alternatePair(3, [2, 2])).toEqual([2, 0])
  })

  it('steps from the working lane, or from the first of the pair when working elsewhere', () => {
    expect(alternateStep([1, 2], 1)).toEqual({ from: 1, to: 2 })
    expect(alternateStep([1, 2], 2)).toEqual({ from: 2, to: 1 })
    expect(alternateStep([1, 2], 0)).toEqual({ from: 1, to: 2 })
    expect(alternateStep([1, 2], -1)).toEqual({ from: 1, to: 2 })
  })

  it('lists every pair for the drop-down', () => {
    expect(allLanePairs(2)).toEqual([[0, 1]])
    expect(allLanePairs(3)).toEqual([
      [0, 1],
      [0, 2],
      [1, 2]
    ])
    expect(allLanePairs(6)).toHaveLength(15)
  })

  it('sanitizes stored lanes', () => {
    expect(sanitizeAlternateLanes([1, 2])).toEqual([1, 2])
    expect(sanitizeAlternateLanes(undefined)).toEqual([0, 1])
    expect(sanitizeAlternateLanes([1, 1])).toEqual([0, 1])
    expect(sanitizeAlternateLanes([1, -1])).toEqual([0, 1])
    expect(sanitizeAlternateLanes([0.5, 2])).toEqual([0, 1])
    expect(sanitizeAlternateLanes([1, 2, 3])).toEqual([0, 1])
  })
})
