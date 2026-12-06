import { describe, expect, it } from 'vitest'
import { newProject, newTrack } from '@shared/factory'
import type { Project } from '@shared/project'
import { buildPlan, laneCount, planLength } from './plan'

function project(): Project {
  const p = newProject('T')
  const s = p.shots[0]
  s.tracks.push(newTrack(1))
  s.tracks[0].frames = [
    { id: 'a1', assetId: 'A1', hold: 2 },
    { id: 'a2', assetId: 'A2', hold: 1 }
  ]
  s.tracks[1].frames = [{ id: 'b1', assetId: 'B1', hold: 1 }]
  return p
}

const LINE = { id: 'l', points: [{ x: 0.5, y: 0 }, { x: 0.5, y: 1 }], feather: 0.02 }

describe('buildPlan', () => {
  it('merges holds and picks Track 1 without splits', () => {
    const steps = buildPlan(project())
    expect(planLength(steps)).toBe(3)
    expect(steps.map((s) => [s.start, s.count, s.regions[0].lane, s.lanes])).toEqual([
      [0, 1, 0, ['A1', 'B1']],
      [1, 1, 0, ['A1', null]],
      [2, 1, 0, ['A2', null]]
    ])
  })

  it('stitches split frames, and falls back to Track 1 where the region track has no frame', () => {
    const p = project()
    const s = p.shots[0]
    s.splits = [{ frame: 0, lines: [LINE], regions: { '+': s.tracks[1].id, '-': s.tracks[0].id } }]
    const steps = buildPlan(p)
    expect(steps[0].lines).toHaveLength(1)
    expect(steps[0].regions.map((r) => r.lane).sort()).toEqual([0, 1])
    // Frame 2: Track 2 has nothing -> both regions show Track 1 -> plain frame.
    expect(steps[1].lines).toHaveLength(0)
    expect(steps[1].regions).toEqual([{ mask: 0, lane: 0 }])
  })

  it('carries bent (polyline) split lines through to the renderer', () => {
    const p = project()
    const s = p.shots[0]
    const bent = { id: 'v', points: [{ x: 0.3, y: 0 }, { x: 0.5, y: 0.8 }, { x: 0.7, y: 0 }], feather: 0 }
    s.splits = [{ frame: 0, lines: [bent], regions: { '+': s.tracks[0].id, '-': s.tracks[1].id } }]
    const steps = buildPlan(p)
    expect(steps[0].lines).toEqual([{ points: bent.points, feather: 0 }])
    expect(steps[0].regions.map((r) => [r.mask, r.lane]).sort()).toEqual([
      [0, 1],
      [1, 0]
    ])
  })

  it('uses a later track when Track 1 is hidden, black where nothing exists', () => {
    const p = project()
    p.shots[0].tracks[0].visible = false
    p.shots[0].tracks[0].frames[1].hold = 1
    p.shots[0].tracks[0].frames = [{ id: 'a1', assetId: 'A1', hold: 1 }]
    p.shots[0].tracks[1].frames = [
      { id: 'b1', assetId: 'B1', hold: 1 },
      { id: 'b2', assetId: 'B2', hold: 1 }
    ]
    const steps = buildPlan(p)
    expect(steps[0].regions).toEqual([{ mask: 0, lane: 1 }])
    expect(steps[1].regions).toEqual([{ mask: 0, lane: 1 }])
    p.shots[0].tracks[1].frames = []
    p.shots[0].tracks[0].frames = []
    expect(buildPlan(p)[0].regions).toEqual([])
  })

  it('limits to one shot and counts lanes', () => {
    const p = project()
    p.shots.push({ ...p.shots[0], id: 's2', tracks: [{ ...newTrack(0), frames: [{ id: 'c', assetId: 'C', hold: 4 }] }] })
    expect(planLength(buildPlan(p))).toBe(7)
    const only2 = buildPlan(p, { shotIndex: 1 })
    expect(only2).toHaveLength(1)
    expect(only2[0]).toMatchObject({ start: 0, count: 4, shotIndex: 1 })
    expect(laneCount(p)).toBe(2)
    expect(laneCount(p, { shotIndex: 1 })).toBe(1)
  })
})
