import { describe, expect, it } from 'vitest'
import type { AudioClip, AudioLane } from '@shared/project'
import { sanitizePrefs } from '@/state/prefsStore'
import { scrubLength, scrubSlices } from './scrubSlices'

const lane = (id: string, over: Partial<AudioLane> = {}): AudioLane => ({ id, name: id, gain: 1, muted: false, ...over })
const clip = (laneId: string, start: number, duration: number, offset = 0): AudioClip => ({
  id: `${laneId}@${start}`,
  laneId,
  file: `Audio/${laneId}.wav`,
  start,
  offset,
  duration
})
const round = (v: number): number => +v.toFixed(6)

describe('scrubLength', () => {
  it('is one frame, at least 60 ms and at most 150 ms', () => {
    expect(scrubLength(24)).toBe(0.06)
    expect(scrubLength(12)).toBeCloseTo(1 / 12)
    expect(scrubLength(5)).toBe(0.15)
    expect(scrubLength(0)).toBe(0.15)
  })
})

describe('scrubSlices', () => {
  it('plays the part of the clip under the frame, with the clip offset', () => {
    const s = scrubSlices([clip('a', 1, 4, 0.5)], [lane('a')], 48, 24, 0.06)
    expect(s.map((x) => ({ ...x, offset: round(x.offset), duration: round(x.duration) }))).toEqual([
      { laneId: 'a', file: 'Audio/a.wav', delay: 0, offset: 1.5, duration: 0.06 }
    ])
  })

  it('delays a clip that starts inside the window and cuts one that ends inside it', () => {
    const [starts] = scrubSlices([clip('a', 1.03, 2)], [lane('a')], 24, 24, 0.06)
    expect(round(starts.delay)).toBe(0.03)
    expect(starts.offset).toBe(0)
    expect(round(starts.duration)).toBe(0.03)
    const [ends] = scrubSlices([clip('a', 0, 1.02)], [lane('a')], 24, 24, 0.06)
    expect(ends.delay).toBe(0)
    expect(round(ends.offset)).toBe(1)
    expect(round(ends.duration)).toBe(0.02)
  })

  it('is empty where there is no clip, and skips muted / 0% lanes', () => {
    const lanes = [lane('a'), lane('m', { muted: true }), lane('z', { gain: 0 })]
    const clips = [clip('a', 0, 1), clip('m', 0, 10), clip('z', 0, 10)]
    expect(scrubSlices(clips, lanes, 48, 24, 0.06)).toEqual([])
    expect(scrubSlices(clips, lanes, 0, 24, 0.06).map((s) => s.laneId)).toEqual(['a'])
    // A clip that ends exactly where the frame starts is not heard.
    expect(scrubSlices([clip('a', 0, 1)], [lane('a')], 24, 24, 0.06)).toEqual([])
  })

  it('mixes every audible lane under the frame', () => {
    const s = scrubSlices([clip('a', 0, 5), clip('b', 0.5, 5)], [lane('a'), lane('b', { gain: 0.5 })], 24, 24, 0.06)
    expect(s.map((x) => x.laneId)).toEqual(['a', 'b'])
  })
})

describe('audioScrub pref', () => {
  it('defaults to on and keeps a saved boolean', () => {
    expect(sanitizePrefs(null).audioScrub).toBe(true)
    expect(sanitizePrefs({ audioScrub: 'no' }).audioScrub).toBe(true)
    expect(sanitizePrefs({ audioScrub: false }).audioScrub).toBe(false)
  })
})
