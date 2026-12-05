import { describe, expect, it } from 'vitest'
import { newProject, newShot, newTrack } from '@shared/factory'
import { shotStarts, type FrameAsset } from '@shared/project'
import { buildLanes, dropIndex, indexStart, laneCountOf, presetShort, rulerStep, shotIndexAt, sliceVisible } from './timelineMath'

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

  it('computes drop indices against frame midpoints', () => {
    const t = project().shots[0].tracks[0] // holds 1,2,1
    expect(dropIndex(t, 0.2)).toBe(0)
    expect(dropIndex(t, 0.6)).toBe(1)
    expect(dropIndex(t, 1.9)).toBe(1)
    expect(dropIndex(t, 2.1)).toBe(2)
    expect(dropIndex(t, 50)).toBe(3)
    expect(indexStart(t, 2)).toBe(3)
    expect(indexStart(t, 3)).toBe(4)
  })

  it('misc helpers', () => {
    expect(shotIndexAt([0, 4, 9], 4)).toBe(1)
    expect(shotIndexAt([0, 4, 9], 100)).toBe(2)
    expect(rulerStep(38)).toBe(4)
    expect(rulerStep(6)).toBe(20)
    expect(presetShort('Key Light Warm')).toBe('KLW')
    expect(presetShort('Night Blue')).toBe('Night')
  })
})
