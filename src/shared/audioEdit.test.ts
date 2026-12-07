import { describe, expect, it } from 'vitest'
import type { AudioClip } from './project'
import { laneFree, neighbourLimits, slipClip, splitClip, trimClip } from './audioEdit'

const clip = (id: string, start: number, duration: number, laneId = 'L1', offset = 0): AudioClip => ({ id, laneId, file: 'a.wav', start, offset, duration })
const lim = { minStart: 0, maxEnd: Infinity, sourceDuration: 10, minDuration: 1 / 24 }

describe('audio clip editing', () => {
  it('laneFree ignores the moving clip and other lanes', () => {
    const clips = [clip('a', 0, 2), clip('b', 3, 2), clip('c', 0, 5, 'L2')]
    expect(laneFree(clips, 'L1', 2, 1)).toBe(true) // butts against both
    expect(laneFree(clips, 'L1', 1.5, 1)).toBe(false)
    expect(laneFree(clips, 'L1', 0.5, 1, 'a')).toBe(true)
    expect(laneFree(clips, 'L2', 4, 1)).toBe(false)
  })

  it('neighbourLimits finds the gap around a clip', () => {
    const clips = [clip('a', 0, 2), clip('b', 3, 1), clip('c', 6, 1), clip('x', 4.5, 1, 'L2')]
    expect(neighbourLimits(clips, clips[1])).toEqual({ minStart: 2, maxEnd: 6 })
    expect(neighbourLimits(clips, clips[0])).toEqual({ minStart: 0, maxEnd: 3 })
    expect(neighbourLimits(clips, clips[2])).toEqual({ minStart: 4, maxEnd: Infinity })
  })

  it('trims the start edge, keeping the audio under the end in place', () => {
    const c = clip('a', 2, 6, 'L1', 1) // file second 1 plays at timeline 2
    expect(trimClip(c, 'start', 3, lim)).toEqual({ start: 3, offset: 2, duration: 5 })
    // Can't start before the file does (timeline 1) or before 0.
    expect(trimClip(c, 'start', 0, lim)).toEqual({ start: 1, offset: 0, duration: 7 })
    // Can't run into the previous clip.
    expect(trimClip(c, 'start', 0, { ...lim, minStart: 1.5 })).toEqual({ start: 1.5, offset: 0.5, duration: 6.5 })
    // Keeps at least one frame.
    expect(trimClip(c, 'start', 9, lim).duration).toBeCloseTo(1 / 24)
  })

  it('trims the end edge inside the source and before the next clip', () => {
    const c = clip('a', 2, 4, 'L1', 1) // file runs timeline 1..11
    expect(trimClip(c, 'end', 5, lim)).toEqual({ start: 2, offset: 1, duration: 3 })
    expect(trimClip(c, 'end', 20, lim)).toEqual({ start: 2, offset: 1, duration: 9 })
    expect(trimClip(c, 'end', 20, { ...lim, maxEnd: 8 })).toEqual({ start: 2, offset: 1, duration: 6 })
    // Unknown source length: can shorten, not extend.
    expect(trimClip(c, 'end', 20, { ...lim, sourceDuration: null }).duration).toBe(4)
    expect(trimClip(c, 'end', 2, lim).duration).toBeCloseTo(1 / 24)
  })

  it('slips the audio inside the clip within the source', () => {
    const c = clip('a', 2, 4, 'L1', 3)
    expect(slipClip(c, 1, 10)).toBe(2) // audio moves later -> earlier part of the file
    expect(slipClip(c, -2, 10)).toBe(5)
    expect(slipClip(c, 9, 10)).toBe(0)
    expect(slipClip(c, -9, 10)).toBe(6)
  })

  it('splits a clip into two that play the same audio', () => {
    const c = clip('a', 2, 4, 'L1', 1)
    const parts = splitClip(c, 3.5, 'b')!
    expect(parts[0]).toMatchObject({ id: 'a', start: 2, offset: 1, duration: 1.5 })
    expect(parts[1]).toMatchObject({ id: 'b', start: 3.5, offset: 2.5, duration: 2.5, laneId: 'L1', file: 'a.wav' })
    expect(splitClip(c, 2, 'b')).toBeNull()
    expect(splitClip(c, 6, 'b')).toBeNull()
    expect(splitClip(c, 7, 'b')).toBeNull()
  })
})
