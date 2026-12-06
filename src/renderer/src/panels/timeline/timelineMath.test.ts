import { describe, expect, it } from 'vitest'
import { newProject, newShot, newTrack } from '@shared/factory'
import { shotStarts, type FrameAsset } from '@shared/project'
import { dropStart } from '@shared/trackGaps'
import {
  SCROLL_PAD,
  TAIL_PX,
  boundaryAtX,
  buildLanes,
  frameAtX,
  frameInShot,
  frameToTime,
  laneCountOf,
  presetShort,
  reachAfter,
  rulerStep,
  rulerTicks,
  scrollExtent,
  shotIndexAt,
  sliceVisible,
  timeToFrame,
  visibleWindow
} from './timelineMath'

const asset = (id: string, preset: string | null): FrameAsset => ({
  id,
  file: `${id}.jpg`,
  preview: '',
  thumb: '',
  width: 1,
  height: 1,
  capturedAt: '',
  originShotId: null,
  originTrackIndex: 0,
  preset: preset ? { id: preset, name: preset, color: '#fff' } : null,
  settings: {},
  kind: 'capture'
})

function project() {
  const p = newProject('t')
  p.shots[0].tracks.push(newTrack(1))
  p.shots.push(newShot(1))
  const [s1, s2] = p.shots
  const add = (t: (typeof s1.tracks)[0], id: string, hold: number, preset: string | null): void => {
    p.assets[id] = asset(id, preset)
    t.frames.push({ id: `f${id}`, assetId: id, hold })
  }
  add(s1.tracks[0], 'a', 1, 'KLW')
  add(s1.tracks[0], 'b', 2, 'KLW')
  add(s1.tracks[0], 'c', 1, 'Night')
  add(s1.tracks[1], 'd', 1, null)
  add(s2.tracks[0], 'e', 3, 'Night')
  return p
}

describe('timelineMath', () => {
  it('builds lanes with absolute starts, preset runs and per-shot segments', () => {
    const p = project()
    const starts = shotStarts(p)
    expect(starts).toEqual([0, 4])
    expect(laneCountOf(p.shots)).toBe(2)
    const lanes = buildLanes(p.shots, p.assets, starts)
    expect(lanes[0].cells.map((c) => [c.id, c.start])).toEqual([
      ['fa', 0],
      ['fb', 1],
      ['fc', 3],
      ['fe', 4]
    ])
    // Same preset across a shot boundary is still two runs.
    expect(lanes[0].runs.map((r) => [r.name, r.start, r.end])).toEqual([
      ['KLW', 0, 3],
      ['Night', 3, 4],
      ['Night', 4, 7]
    ])
    expect(lanes[1].cells.map((c) => c.id)).toEqual(['fd'])
    expect(lanes[1].runs).toEqual([])
    expect(lanes[1].segments.map((s) => s.trackId === null)).toEqual([false, true])
  })

  it('slices visible items by frame range', () => {
    const p = project()
    const lane = buildLanes(p.shots, p.assets, shotStarts(p))[0]
    const end = (c: { start: number; hold: number }): number => c.start + c.hold
    expect(sliceVisible(lane.cells, end, 2, 4).map((c) => c.id)).toEqual(['fb', 'fc'])
    expect(sliceVisible(lane.cells, end, 0, 1).map((c) => c.id)).toEqual(['fa'])
    expect(sliceVisible(lane.cells, end, 7, 100)).toEqual([])
  })

  it('drops next to frames (by midpoint) and exactly at the pointer in empty space', () => {
    const t = project().shots[0].tracks[0] // holds 1,2,1
    expect(dropStart(t.frames, 0.2)).toBe(0)
    expect(dropStart(t.frames, 0.6)).toBe(1)
    expect(dropStart(t.frames, 1.9)).toBe(1)
    expect(dropStart(t.frames, 2.1)).toBe(3)
    expect(dropStart(t.frames, 50.7)).toBe(50) // past the end: the frame under the pointer
    // Frames being moved count as empty space.
    expect(dropStart(t.frames, 2.1, (f) => f.id === 'fb')).toBe(2)
  })

  it('lays out gaps as empty lane', () => {
    const p = project()
    p.shots[0].tracks[0].frames[1].gapBefore = 3 // fa@0, gap 3, fb@4 (x2), fc@6
    const lanes = buildLanes(p.shots, p.assets, shotStarts(p))
    expect(shotStarts(p)).toEqual([0, 7])
    expect(lanes[0].cells.map((c) => [c.id, c.start])).toEqual([
      ['fa', 0],
      ['fb', 4],
      ['fc', 6],
      ['fe', 7]
    ])
  })

  it('misc helpers', () => {
    expect(shotIndexAt([0, 4, 9], 4)).toBe(1)
    expect(shotIndexAt([0, 4, 9], 100)).toBe(2)
    expect(rulerStep(38)).toBe(4)
    expect(rulerStep(6)).toBe(20)
    expect(presetShort('Key Light Warm')).toBe('KLW')
    expect(presetShort('Night Blue')).toBe('Night')
  })

  it('scroll extent covers the content, then keeps growing with how far the view has reached', () => {
    // Nearly empty project: 5 frames at 38 px/frame.
    expect(scrollExtent(5, 0, 38)).toBe(5 * 38 + TAIL_PX + SCROLL_PAD)
    // Scrolled out to frame 500: there is always SCROLL_PAD more past it.
    expect(scrollExtent(5, 500, 38)).toBe(500 * 38 + SCROLL_PAD)
    // Long content wins over a small reach.
    expect(scrollExtent(1000, 64, 10)).toBe(1000 * 10 + TAIL_PX + SCROLL_PAD)
    // Reach is monotonic and quantized.
    expect(reachAfter(0, 10)).toBe(64)
    expect(reachAfter(128, 70)).toBe(128)
    expect(reachAfter(128, 130)).toBe(192)
  })

  it('scrolling toward the right edge always leaves more timeline (feels endless)', () => {
    const ppf = 38
    const viewW = 1200
    let reach = 0
    let width = 0
    for (let i = 0; i < 50; i++) {
      width = scrollExtent(5, reach, ppf)
      const maxScroll = width - viewW
      // Scroll all the way right, then let the window update the reach.
      reach = reachAfter(reach, visibleWindow(maxScroll, viewW, ppf).to)
      expect(scrollExtent(5, reach, ppf)).toBeGreaterThan(width)
    }
    expect(width / ppf).toBeGreaterThan(1000)
  })

  it('converts x <-> frames without clamping to the content', () => {
    expect(frameAtX(-5, 10)).toBe(0)
    expect(frameAtX(9.9, 10)).toBe(0)
    expect(frameAtX(5000, 10)).toBe(500)
    expect(boundaryAtX(14, 10)).toBe(1)
    expect(boundaryAtX(16, 10)).toBe(2)
    expect(boundaryAtX(-3, 10)).toBe(0)
    expect(timeToFrame(89 / 24, 24)).toBe(89)
    expect(frameToTime(89, 24)).toBeCloseTo(89 / 24)
    expect(timeToFrame(frameToTime(1234, 12.5), 12.5)).toBe(1234)
  })

  it('ruler ticks number frames 1-based per shot and keep going past the end', () => {
    // Shots of 10 and 6 frames starting at 0 and 10.
    const ticks = rulerTicks([0, 10], [10, 6], 0, 40, 5)
    expect(ticks.map((t) => [t.frame, t.label, t.major])).toEqual([
      [0, 1, true],
      [4, 5, false],
      [9, 10, false],
      [10, 1, true],
      [14, 5, false],
      [19, 10, false],
      [24, 15, false],
      [29, 20, false],
      [34, 25, false],
      [39, 30, false]
    ])
    // Far past the content (visible range only).
    const far = rulerTicks([0], [5], 480, 520, 20)
    expect(far.map((t) => t.label)).toEqual([500, 520])
    expect(rulerTicks([0], [5], 480, 520, 20).every((t) => t.frame >= 480 && t.frame <= 520)).toBe(true)
    expect(frameInShot([0, 10], 12)).toEqual({ shotIndex: 1, number: 3 })
    expect(frameInShot([0, 10], 99)).toEqual({ shotIndex: 1, number: 90 })
  })
})
