import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const g = globalThis as unknown as { window: unknown }
  g.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    confirm: () => true,
    mrow: { project: { save: () => Promise.resolve() } }
  }
})

import type { FrameAsset, Id, Project } from '@shared/project'
import { newProject, newTrack, newShot } from '@shared/factory'
import { getProject, redo, undo, useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'
import {
  addMarker,
  addStoryboardPin,
  assetUsage,
  changeHold,
  deleteAssets,
  deleteFrames,
  deleteMarker,
  deleteShot,
  deleteTrack,
  duplicateFrames,
  fileStem,
  moveFrames,
  moveStoryboardPin,
  placeAssets,
  removeStoryboardPin,
  renameShot,
  replaceFrameAsset,
  setHold,
  updateMarker
} from './editOps'

function asset(id: Id, shotId: Id | null = null, trackIndex: number | null = 0): FrameAsset {
  return {
    id,
    file: `captures/${id}.jpg`,
    preview: `.mrow/previews/${id}.jpg`,
    thumb: `.mrow/thumbs/${id}.jpg`,
    width: 100,
    height: 100,
    capturedAt: new Date(0).toISOString(),
    originShotId: shotId,
    originTrackIndex: trackIndex,
    preset: null,
    settings: {},
    kind: 'capture'
  }
}

/** Project with shot A (T1: a1..a5, T2: b1,b2) and shot B (T1: c1). Frame ids = "f-" + asset id. */
function setup(): Project {
  const p = newProject('Test')
  const s1 = p.shots[0]
  s1.tracks.push(newTrack(1))
  const s2 = newShot(1)
  p.shots.push(s2)
  const put = (trackFrames: { id: Id; assetId: Id; hold: number }[], ids: string[], shotId: Id, ti: number): void => {
    for (const id of ids) {
      p.assets[id] = asset(id, shotId, ti)
      trackFrames.push({ id: `f-${id}`, assetId: id, hold: 1 })
    }
  }
  put(s1.tracks[0].frames, ['a1', 'a2', 'a3', 'a4', 'a5'], s1.id, 0)
  put(s1.tracks[1].frames, ['b1', 'b2'], s1.id, 1)
  put(s2.tracks[0].frames, ['c1'], s2.id, 0)
  p.assets.loose = asset('loose', null, null)
  useProjectStore.getState().load('/tmp/x', p)
  useUiStore.getState().set({ selection: [], retakeTarget: null, librarySelection: [], previewAssetId: null })
  return p
}

const ids = (trackPath: [number, number]): string[] =>
  getProject().shots[trackPath[0]].tracks[trackPath[1]].frames.map((f) => f.id)

beforeEach(() => {
  setup()
})

describe('deleteFrames', () => {
  it('removes placements, keeps assets, cleans selection/retake, undo/redo', () => {
    useUiStore.getState().set({ selection: ['f-a2', 'f-a1'], retakeTarget: 'f-a2' })
    deleteFrames(['f-a2', 'f-b1'])
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a3', 'f-a4', 'f-a5'])
    expect(ids([0, 1])).toEqual(['f-b2'])
    expect(getProject().assets.a2).toBeTruthy()
    expect(useUiStore.getState().selection).toEqual(['f-a1'])
    expect(useUiStore.getState().retakeTarget).toBeNull()
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Delete 2 frames')
    undo()
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a3', 'f-a4', 'f-a5'])
    expect(ids([0, 1])).toEqual(['f-b1', 'f-b2'])
    redo()
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a3', 'f-a4', 'f-a5'])
  })

  it('keeps the insert point attached to the frame it precedes', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, insertIndex: 3, playhead: 4 } } }))
    deleteFrames(['f-a1'])
    expect(getProject().session.insertIndex).toBe(2) // still before a4
    expect(ids([0, 0])[2]).toBe('f-a4')
  })

  it('deleting the frame being viewed goes to live view and retakes into its slot', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, playhead: 2 } } }))
    useUiStore.getState().set({ viewMode: 'frame' })
    deleteFrames(['f-a3'])
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a4', 'f-a5'])
    expect(getProject().session.insertIndex).toBe(2) // next capture lands where a3 was
    expect(getProject().session.playhead).toBe(2)
    expect(useUiStore.getState().viewMode).toBe('live')
  })

  it('deleting the last viewed frame appends the retake', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, playhead: 4 } } }))
    useUiStore.getState().set({ viewMode: 'frame' })
    deleteFrames(['f-a5'])
    expect(getProject().session.insertIndex).toBeNull()
    expect(useUiStore.getState().viewMode).toBe('live')
  })

  it('deleting a frame that is not being viewed leaves the view alone', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, playhead: 0 } } }))
    useUiStore.getState().set({ viewMode: 'frame' })
    deleteFrames(['f-a3'])
    expect(useUiStore.getState().viewMode).toBe('frame')
    expect(getProject().session.insertIndex).toBeNull()
  })

  it('skips locked tracks', () => {
    useProjectStore.setState((s) => {
      const p = structuredClone(s.project!)
      p.shots[0].tracks[0].locked = true
      return { project: p }
    })
    deleteFrames(['f-a1'])
    expect(ids([0, 0])).toHaveLength(5)
  })
})

describe('moveFrames', () => {
  it('reorders within a track (index counted before removal)', () => {
    const t1 = getProject().shots[0].tracks[0].id
    moveFrames(['f-a1', 'f-a2'], t1, 4)
    expect(ids([0, 0])).toEqual(['f-a3', 'f-a4', 'f-a1', 'f-a2', 'f-a5'])
    expect(useUiStore.getState().selection).toEqual(['f-a1', 'f-a2'])
    undo()
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a3', 'f-a4', 'f-a5'])
  })

  it('moves to the end', () => {
    const t1 = getProject().shots[0].tracks[0].id
    moveFrames(['f-a2'], t1, 5)
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a3', 'f-a4', 'f-a5', 'f-a2'])
  })

  it('is a no-op (no history entry) when dropped in place', () => {
    const t1 = getProject().shots[0].tracks[0].id
    const before = useProjectStore.getState().past.length
    moveFrames(['f-a2', 'f-a3'], t1, 1)
    moveFrames(['f-a2', 'f-a3'], t1, 3)
    expect(useProjectStore.getState().past.length).toBe(before)
  })

  it('moves across tracks and shots in timeline order', () => {
    const s2t1 = getProject().shots[1].tracks[0].id
    moveFrames(['f-b1', 'f-a3'], s2t1, 0)
    expect(ids([1, 0])).toEqual(['f-a3', 'f-b1', 'f-c1'])
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a4', 'f-a5'])
    expect(ids([0, 1])).toEqual(['f-b2'])
  })

  it('copies with new ids and the same assets', () => {
    const t2 = getProject().shots[0].tracks[1].id
    const out = moveFrames(['f-a1'], t2, 1, true)
    expect(out).toHaveLength(1)
    expect(out[0]).not.toBe('f-a1')
    const t = getProject().shots[0].tracks[1].frames
    expect(t.map((f) => f.assetId)).toEqual(['b1', 'a1', 'b2'])
    expect(ids([0, 0])).toHaveLength(5)
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Copy 1 frame')
  })
})

describe('duplicate / hold / place / replace', () => {
  it('duplicates after the last selected frame of each track', () => {
    const out = duplicateFrames(['f-a2', 'f-a3', 'f-b1'])
    const t1 = getProject().shots[0].tracks[0].frames
    expect(t1.map((f) => f.assetId)).toEqual(['a1', 'a2', 'a3', 'a2', 'a3', 'a4', 'a5'])
    expect(getProject().shots[0].tracks[1].frames.map((f) => f.assetId)).toEqual(['b1', 'b1', 'b2'])
    expect(out).toHaveLength(3)
    expect(new Set([...out, ...t1.map((f) => f.id)]).size).toBe(7 + 1) // copies have fresh ids
    expect(useUiStore.getState().selection).toEqual(out)
  })

  it('sets and changes holds (min 1)', () => {
    setHold(['f-a1', 'f-a2'], 3)
    expect(getProject().shots[0].tracks[0].frames.slice(0, 2).map((f) => f.hold)).toEqual([3, 3])
    changeHold(['f-a1', 'f-a3'], -1)
    expect(getProject().shots[0].tracks[0].frames.slice(0, 3).map((f) => f.hold)).toEqual([2, 3, 1])
    const n = useProjectStore.getState().past.length
    changeHold(['f-a3'], -1) // already 1: no-op
    expect(useProjectStore.getState().past.length).toBe(n)
    undo()
    undo()
    expect(getProject().shots[0].tracks[0].frames.slice(0, 3).map((f) => f.hold)).toEqual([1, 1, 1])
  })

  it('places assets with the default hold', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, defaultHold: 2 } }))
    const t2 = getProject().shots[0].tracks[1].id
    const out = placeAssets(['loose', 'missing', 'a1'], t2, 1)
    expect(out).toHaveLength(2)
    const t = getProject().shots[0].tracks[1].frames
    expect(t.map((f) => f.assetId)).toEqual(['b1', 'loose', 'a1', 'b2'])
    expect(t[1].hold).toBe(2)
  })

  it('replaces a frame asset', () => {
    replaceFrameAsset('f-a1', 'loose')
    expect(getProject().shots[0].tracks[0].frames[0].assetId).toBe('loose')
    expect(getProject().assets.a1).toBeTruthy()
    undo()
    expect(getProject().shots[0].tracks[0].frames[0].assetId).toBe('a1')
  })
})

describe('shots & tracks', () => {
  it('renames and deletes shots (with confirm), fixing the active shot', () => {
    const [s1, s2] = getProject().shots
    renameShot(s1.id, '  Opening ')
    expect(getProject().shots[0].name).toBe('Opening')
    expect(deleteShot(s1.id, () => false)).toBe(false)
    expect(getProject().shots).toHaveLength(2)
    useUiStore.getState().set({ selection: ['f-a1', 'f-c1'] })
    expect(deleteShot(s1.id, () => true)).toBe(true)
    expect(getProject().shots.map((s) => s.id)).toEqual([s2.id])
    expect(getProject().session.activeShotId).toBe(s2.id)
    expect(getProject().session.activeTrackId).toBe(s2.tracks[0].id)
    expect(useUiStore.getState().selection).toEqual(['f-c1'])
    expect(deleteShot(s2.id, () => true)).toBe(false) // last shot stays
    undo()
    expect(getProject().shots).toHaveLength(2)
  })

  it('deletes tracks and their region assignments', () => {
    useProjectStore.setState((s) => {
      const p = structuredClone(s.project!)
      p.shots[0].splits = [{ frame: 0, lines: [], regions: { '+': p.shots[0].tracks[1].id, '-': p.shots[0].tracks[0].id } }]
      p.session.activeTrackId = p.shots[0].tracks[1].id
      return { project: p }
    })
    const t2 = getProject().shots[0].tracks[1].id
    expect(deleteTrack(t2, () => true)).toBe(true)
    expect(getProject().shots[0].tracks).toHaveLength(1)
    expect(getProject().shots[0].splits[0].regions).toEqual({ '-': getProject().shots[0].tracks[0].id })
    expect(getProject().session.activeTrackId).toBe(getProject().shots[0].tracks[0].id)
    expect(deleteTrack(getProject().shots[0].tracks[0].id, () => true)).toBe(false)
  })
})

describe('markers & storyboard', () => {
  it('adds, edits, moves and deletes markers (kept sorted)', () => {
    const a = addMarker(2, 'door slam')
    const b = addMarker(1)
    expect(getProject().markers.map((m) => m.id)).toEqual([b, a])
    expect(getProject().markers[0].label).toBe('M2')
    updateMarker(b, { time: 3 })
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Move marker')
    expect(getProject().markers.map((m) => m.id)).toEqual([a, b])
    updateMarker(a, { label: 'jump!', color: '#fff' })
    expect(getProject().markers[0]).toMatchObject({ label: 'jump!', color: '#fff' })
    deleteMarker(a)
    expect(getProject().markers).toHaveLength(1)
    undo()
    expect(getProject().markers).toHaveLength(2)
  })

  it('adds, moves and removes storyboard pins', () => {
    const id = addStoryboardPin('loose', 1.5)!
    expect(getProject().storyboard[0]).toMatchObject({ assetId: 'loose', time: 1.5 })
    expect(addStoryboardPin('missing', 1)).toBeNull()
    moveStoryboardPin(id, -2)
    expect(getProject().storyboard[0].time).toBe(0)
    removeStoryboardPin(id)
    expect(getProject().storyboard).toHaveLength(0)
  })
})

describe('assets', () => {
  it('counts usage and deletes only unused assets, cleaning onion pins', () => {
    addStoryboardPin('a1', 0)
    deleteFrames(['f-a2'])
    useProjectStore.setState((s) => ({
      project: { ...s.project!, session: { ...s.project!.session, onion: { ...s.project!.session.onion, pinned: ['a2', 'a3'] } } }
    }))
    useUiStore.getState().set({ librarySelection: ['a2', 'loose'], previewAssetId: 'a2' })
    const u = assetUsage(getProject())
    expect(u.placements.get('a1')).toBe(1)
    expect(u.pins.get('a1')).toBe(1)
    expect(u.placements.get('a2')).toBeUndefined()
    expect(deleteAssets(['a1', 'a2', 'a3', 'loose'])).toBe(2)
    expect(getProject().assets.a2).toBeUndefined()
    expect(getProject().assets.loose).toBeUndefined()
    expect(getProject().assets.a1).toBeTruthy()
    expect(getProject().session.onion.pinned).toEqual(['a3'])
    expect(useUiStore.getState().librarySelection).toEqual([])
    expect(useUiStore.getState().previewAssetId).toBeNull()
    undo()
    expect(getProject().assets.loose).toBeTruthy()
  })

  it('fileStem', () => {
    expect(fileStem('captures/shot 1/F012.CR3')).toBe('F012')
    expect(fileStem('C:\\a\\b.c\\img.final.jpg')).toBe('img.final')
    expect(fileStem('noext')).toBe('noext')
  })
})
