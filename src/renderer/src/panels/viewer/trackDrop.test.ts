import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const g = globalThis as unknown as { window: unknown }
  g.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    mrow: { project: { save: () => Promise.resolve() } }
  }
})

import { regionKey } from '@shared/project'
import { newProject } from '@shared/factory'
import { getProject, undo, useProjectStore } from '@/state/projectStore'
import { dropTrackOnRegion } from './trackDrop'

const shot = () => getProject().shots[0]

describe('dropTrackOnRegion', () => {
  beforeEach(() => useProjectStore.getState().load('/tmp/p', newProject('T')))

  it('creates the missing track and a default split line, other half gets Track 1', () => {
    const name = dropTrackOnRegion(shot().id, { laneIndex: 1 }, { x: 0.85, y: 0.5 })
    expect(name).toBe('Track 2')
    const s = shot()
    expect(s.tracks).toHaveLength(2)
    expect(s.splitLines).toHaveLength(1)
    expect(s.regions[regionKey(s.splitLines, { x: 0.85, y: 0.5 })]).toBe(s.tracks[1].id)
    expect(s.regions[regionKey(s.splitLines, { x: 0.15, y: 0.5 })]).toBe(s.tracks[0].id)
    expect(getProject().session.guides.splitLines).toBe(true)
  })

  it('reassigns a region of an existing split and is one undo step', () => {
    dropTrackOnRegion(shot().id, { laneIndex: 1 }, { x: 0.85, y: 0.5 })
    dropTrackOnRegion(shot().id, { newTrack: true }, { x: 0.15, y: 0.5 })
    const s = shot()
    expect(s.tracks).toHaveLength(3)
    expect(s.splitLines).toHaveLength(1)
    expect(s.regions[regionKey(s.splitLines, { x: 0.15, y: 0.5 })]).toBe(s.tracks[2].id)
    undo()
    expect(shot().tracks).toHaveLength(2)
    expect(shot().regions[regionKey(s.splitLines, { x: 0.15, y: 0.5 })]).toBe(shot().tracks[0].id)
  })

  it('dropping Track 1 gives the other half to Track 2 when it exists', () => {
    dropTrackOnRegion(shot().id, { newTrack: true }, { x: 0.5, y: 0.5 }) // creates Track 2 + line
    useProjectStore.getState().load('/tmp/p', { ...getProject(), shots: [{ ...shot(), splitLines: [], regions: {} }] })
    dropTrackOnRegion(shot().id, { laneIndex: 0 }, { x: 0.85, y: 0.5 })
    const s = shot()
    expect(s.regions[regionKey(s.splitLines, { x: 0.85, y: 0.5 })]).toBe(s.tracks[0].id)
    expect(s.regions[regionKey(s.splitLines, { x: 0.15, y: 0.5 })]).toBe(s.tracks[1].id)
  })
})
