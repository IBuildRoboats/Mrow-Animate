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
import { splitAt } from '@shared/splits'
import { getProject, undo, useProjectStore } from '@/state/projectStore'
import { splitContext } from '@/state/splitContext'
import { dropTrackOnRegion } from './trackDrop'

const shot = () => getProject().shots[0]
const LIVE: { viewMode: 'live' | 'frame'; selection: string[]; playing: boolean } = { viewMode: 'live', selection: [], playing: false }
const ctx = (ui: Partial<typeof LIVE> = {}) => splitContext(getProject(), { ...LIVE, ...ui })
const splitOf = (frame: number) => splitAt(shot().splits, frame)
const R = { x: 0.85, y: 0.5 }
const L = { x: 0.15, y: 0.5 }

describe('dropTrackOnRegion', () => {
  beforeEach(() => useProjectStore.getState().load('/tmp/p', newProject('T')))

  it('creates the missing track and a default split line, other half gets Track 1', () => {
    const name = dropTrackOnRegion(ctx(), { laneIndex: 1 }, R)
    expect(name).toBe('Track 2')
    const s = shot()
    const sp = splitOf(0)
    expect(s.tracks).toHaveLength(2)
    expect(sp.lines).toHaveLength(1)
    expect(sp.regions[regionKey(sp.lines, R)]).toBe(s.tracks[1].id)
    expect(sp.regions[regionKey(sp.lines, L)]).toBe(s.tracks[0].id)
    expect(getProject().session.guides.splitLines).toBe(true)
  })

  it('reassigns a region of an existing split and is one undo step', () => {
    dropTrackOnRegion(ctx(), { laneIndex: 1 }, R)
    dropTrackOnRegion(ctx(), { newTrack: true }, L)
    const s = shot()
    const sp = splitOf(0)
    expect(s.tracks).toHaveLength(3)
    expect(sp.lines).toHaveLength(1)
    expect(sp.regions[regionKey(sp.lines, L)]).toBe(s.tracks[2].id)
    undo()
    expect(shot().tracks).toHaveLength(2)
    expect(splitOf(0).regions[regionKey(sp.lines, L)]).toBe(shot().tracks[0].id)
  })

  it('dropping Track 1 gives the other half to Track 2 when it exists', () => {
    dropTrackOnRegion(ctx(), { newTrack: true }, { x: 0.5, y: 0.5 }) // creates Track 2 + line
    useProjectStore.getState().load('/tmp/p', { ...getProject(), shots: [{ ...shot(), splits: [] }] })
    dropTrackOnRegion(ctx(), { laneIndex: 0 }, R)
    const s = shot()
    const sp = splitOf(0)
    expect(sp.regions[regionKey(sp.lines, R)]).toBe(s.tracks[0].id)
    expect(sp.regions[regionKey(sp.lines, L)]).toBe(s.tracks[1].id)
  })

  it('only changes the shown frame, or every selected frame', () => {
    const p = structuredClone(getProject())
    p.shots[0].tracks[0].frames = [0, 1, 2, 3].map((i) => ({ id: `f${i}`, assetId: `a${i}`, hold: 1 }))
    useProjectStore.getState().load('/tmp/p', p)
    const t1 = () => shot().tracks[0].id

    // Frame 2 (playhead) only.
    useProjectStore.setState((st) => ({ project: { ...st.project!, session: { ...st.project!.session, playhead: 2 } } }))
    dropTrackOnRegion(ctx({ viewMode: 'frame' }), { laneIndex: 1 }, R)
    const t2 = shot().tracks[1].id
    expect(splitOf(1).lines).toHaveLength(0)
    expect(splitOf(2).regions[regionKey(splitOf(2).lines, R)]).toBe(t2)
    expect(splitOf(3).lines).toHaveLength(0)

    // Frames 0 and 3 selected (playhead elsewhere): both get the first selected frame's split + the drop; 1 and 2 unchanged.
    dropTrackOnRegion(ctx({ viewMode: 'frame', selection: ['f0', 'f3'] }), { laneIndex: 0 }, R)
    expect(splitOf(0).regions[regionKey(splitOf(0).lines, R)]).toBe(t1())
    expect(splitOf(3).regions[regionKey(splitOf(3).lines, R)]).toBe(t1())
    expect(splitOf(1).lines).toHaveLength(0)
    expect(splitOf(2).regions[regionKey(splitOf(2).lines, R)]).toBe(t2)
  })
})
