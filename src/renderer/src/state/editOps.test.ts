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
import { frameStarts, shotStarts, trackLength } from '@shared/project'
import { migrateProject, newProject, newTrack, newShot } from '@shared/factory'
import { getProject, mutateSession, redo, undo, useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'
import { captureSlot } from './selectors'
import { addShot, addTrack, goToShotEnd, placeCapturedAsset, setActiveTrack, setAlternateLanes, setCaptureStyle, setInsertIndex, setPlayhead } from './actions'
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
  renameTrack,
  setTrackFlags,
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

/** Shot-frame start of every frame of a track (gaps included). */
const starts = (trackPath: [number, number]): number[] => frameStarts(getProject().shots[trackPath[0]].tracks[trackPath[1]])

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
    // It left a gap: the playhead stays on it and the next capture fills it there (no insert point needed).
    expect(getProject().session.insertIndex).toBeNull()
    expect(getProject().session.playhead).toBe(2)
    expect(captureSlot(getProject())).toMatchObject({ mode: 'place', start: 2, index: 2 })
    expect(useUiStore.getState().viewMode).toBe('live')
  })

  it('ripple deleting the frame being viewed inserts the retake into its slot', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, playhead: 2 } } }))
    useUiStore.getState().set({ viewMode: 'frame' })
    deleteFrames(['f-a3'], true)
    expect(getProject().session.insertIndex).toBe(2) // next capture lands where a3 was, before a4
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
  it('reorders within a track: the moved frames leave a gap, the drop spot makes room', () => {
    const t1 = getProject().shots[0].tracks[0].id
    moveFrames(['f-a1', 'f-a2'], t1, 4) // onto a5's start: inserted before it, a5 pushed
    expect(ids([0, 0])).toEqual(['f-a3', 'f-a4', 'f-a1', 'f-a2', 'f-a5'])
    expect(starts([0, 0])).toEqual([2, 3, 4, 5, 6])
    expect(useUiStore.getState().selection).toEqual(['f-a1', 'f-a2'])
    undo()
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a3', 'f-a4', 'f-a5'])
    expect(starts([0, 0])).toEqual([0, 1, 2, 3, 4])
  })

  it('moves to the end', () => {
    const t1 = getProject().shots[0].tracks[0].id
    moveFrames(['f-a2'], t1, 5)
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a3', 'f-a4', 'f-a5', 'f-a2'])
    expect(starts([0, 0])).toEqual([0, 2, 3, 4, 5])
  })

  it('is a no-op (no history entry) when dropped in place', () => {
    const t1 = getProject().shots[0].tracks[0].id
    const before = useProjectStore.getState().past.length
    moveFrames(['f-a2', 'f-a3'], t1, 1)
    moveFrames(['f-a4'], t1, 3)
    expect(useProjectStore.getState().past.length).toBe(before)
  })

  it('moves across tracks and shots in timeline order', () => {
    const s2t1 = getProject().shots[1].tracks[0].id
    moveFrames(['f-b1', 'f-a3'], s2t1, 0)
    expect(ids([1, 0])).toEqual(['f-a3', 'f-b1', 'f-c1'])
    expect(starts([1, 0])).toEqual([0, 1, 2])
    expect(ids([0, 0])).toEqual(['f-a1', 'f-a2', 'f-a4', 'f-a5'])
    expect(starts([0, 0])).toEqual([0, 1, 3, 4]) // a4, a5 stay put
    expect(ids([0, 1])).toEqual(['f-b2'])
    expect(starts([0, 1])).toEqual([1])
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
    const out = placeAssets(['loose', 'missing', 'a1'], t2, 1) // onto b2's start: before it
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

describe('tracks are shared by every shot', () => {
  it('adds a track to every shot, and new shots get all tracks', () => {
    // setup(): shot A has 2 tracks, shot B 1 (as an old project could).
    addTrack()
    expect(getProject().shots.map((s) => s.tracks.map((t) => t.name))).toEqual([
      ['Track 1', 'Track 2', 'Track 3'],
      ['Track 1', 'Track 2', 'Track 3']
    ])
    addShot()
    const p = getProject()
    expect(p.shots[2].tracks.map((t) => t.name)).toEqual(['Track 1', 'Track 2', 'Track 3'])
    const ids = p.shots.flatMap((s) => s.tracks.map((t) => t.id))
    expect(new Set(ids).size).toBe(ids.length) // each shot still has its own track objects
  })

  it('renames, hides, locks and deletes a track in every shot', () => {
    addTrack()
    const [a, b] = getProject().shots
    renameTrack(a.tracks[1].id, 'Cat')
    setTrackFlags(b.tracks[1].id, { visible: false, locked: true })
    for (const s of getProject().shots) expect(s.tracks[1]).toMatchObject({ name: 'Cat', visible: false, locked: true })
    const confirm = vi.fn(() => true)
    expect(deleteTrack(getProject().shots[1].tracks[1].id, confirm)).toBe(true)
    expect(confirm.mock.calls[0]).toEqual([expect.stringContaining('from every shot and its 2 frame placements')])
    expect(getProject().shots.map((s) => s.tracks.map((t) => t.name))).toEqual([
      ['Track 1', 'Track 3'],
      ['Track 1', 'Track 3']
    ])
    undo()
    expect(getProject().shots.map((s) => s.tracks.length)).toEqual([3, 3])
  })

  it('fills in missing tracks when an older project opens', () => {
    const p = migrateProject(setup())
    expect(p.shots.map((s) => s.tracks.map((t) => t.name))).toEqual([
      ['Track 1', 'Track 2'],
      ['Track 1', 'Track 2']
    ])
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

describe('gaps: frames keep their position', () => {
  const T1: [number, number] = [0, 0]
  const T2: [number, number] = [0, 1]
  let n = 0
  /** Simulates a capture: a fresh asset placed where the next capture lands. */
  const capture = (): string => {
    const id = `cap${++n}`
    return placeCapturedAsset(asset(id))
  }

  it('Delete leaves a gap (later frames stay put); Shift+Delete closes it; undo / redo', () => {
    deleteFrames(['f-a2', 'f-a3'])
    expect(ids(T1)).toEqual(['f-a1', 'f-a4', 'f-a5'])
    expect(starts(T1)).toEqual([0, 3, 4])
    expect(getProject().shots[0].tracks[0].frames[1].gapBefore).toBe(2)
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Delete 2 frames')
    deleteFrames(['f-a5']) // trailing gap isn't kept: the track just ends
    expect(trackLength(getProject().shots[0].tracks[0])).toBe(4)
    undo()
    deleteFrames(['f-a4'], true) // ripple: a5 slides left by a4's hold, the gap before a4 stays
    expect(starts(T1)).toEqual([0, 3])
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Ripple delete frame')
    undo()
    expect(starts(T1)).toEqual([0, 3, 4])
    undo()
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    redo()
    expect(starts(T1)).toEqual([0, 3, 4])
  })

  it('a playhead parked at the end of the working track stays at its end', () => {
    setPlayhead(5) // T1 ends at 5: the append slot
    deleteFrames(['f-a3'], true)
    expect(getProject().session.playhead).toBe(4)
    expect(captureSlot(getProject())).toMatchObject({ start: 4, index: 4 }) // no stray gap
    deleteFrames(['f-a5']) // the trailing gap isn't kept, the playhead follows the end
    expect(getProject().session.playhead).toBe(3)
    changeHold(['f-a4'], 2)
    expect(getProject().session.playhead).toBe(5)
  })

  it('ripple deleting frames closes their time', () => {
    deleteFrames(['f-a2', 'f-a3'], true)
    expect(starts(T1)).toEqual([0, 1, 2])
    expect(trackLength(getProject().shots[0].tracks[0])).toBe(3)
  })

  it('moving frames 1-4 elsewhere leaves frame 5 at 5', () => {
    const t2 = getProject().shots[0].tracks[1].id
    moveFrames(['f-a1', 'f-a2', 'f-a3', 'f-a4'], t2, 10)
    expect(ids(T1)).toEqual(['f-a5'])
    expect(starts(T1)).toEqual([4])
    expect(ids(T2)).toEqual(['f-b1', 'f-b2', 'f-a1', 'f-a2', 'f-a3', 'f-a4'])
    expect(starts(T2)).toEqual([0, 1, 10, 11, 12, 13])
    undo()
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    expect(starts(T2)).toEqual([0, 1])
  })

  it('drops at frame 50 on an empty track start at 50', () => {
    useProjectStore.setState((s) => {
      const q = structuredClone(s.project!)
      q.shots[1].tracks.push(newTrack(1)) // last shot: room for frame 50
      return { project: q }
    })
    const t3 = getProject().shots[1].tracks[1].id
    moveFrames(['f-a5'], t3, 50)
    expect(starts([1, 1])).toEqual([50])
    placeAssets(['loose'], t3, 60)
    expect(starts([1, 1])).toEqual([50, 60])
    expect(getProject().shots[1].tracks[1].frames[1].gapBefore).toBe(9)
    // Dropping onto an existing frame inserts before it; the gap after it absorbs the push.
    placeAssets(['a1'], t3, 50)
    expect(starts([1, 1])).toEqual([50, 51, 60])
  })

  it('drops onto frames push them, gaps absorbing first; frames past the gap stay put', () => {
    deleteFrames(['f-a3']) // a1 a2 _ a4 a5
    const t1 = getProject().shots[0].tracks[0].id
    placeAssets(['loose'], t1, 1) // before a2: a2 pushed into the gap
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    placeAssets(['loose'], t1, 0) // no gap left: everything after slides
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5])
  })

  it('a longer hold absorbs the following gap, then pushes; a shorter hold grows it', () => {
    deleteFrames(['f-a3']) // a1@0 a2@1 _ a4@3 a5@4
    changeHold(['f-a1'], 1) // a2 → 2, gap used up, a4 stays at 3
    expect(starts(T1)).toEqual([0, 2, 3, 4])
    changeHold(['f-a1'], 1) // no gap left: a2, a4, a5 pushed
    expect(starts(T1)).toEqual([0, 3, 4, 5])
    undo()
    undo()
    expect(starts(T1)).toEqual([0, 1, 3, 4])
    setHold(['f-a2'], 4) // gap of 1 absorbs 1 of the 3 extra frames, a4/a5 pushed by 2
    expect(starts(T1)).toEqual([0, 1, 5, 6])
  })

  it('a shorter hold pulls the attached frames along and grows the next gap', () => {
    setHold(['f-a1'], 3) // a1@0 ×3, a2@3, a3@4, a4@5, a5@6
    deleteFrames(['f-a4']) // ... a3@4, gap, a5@6
    changeHold(['f-a1'], -2) // a2, a3 follow a1; a5 (past the gap) stays at 6
    expect(starts(T1)).toEqual([0, 1, 2, 6])
  })

  it('duplicates land after the selection, using the gap after it', () => {
    deleteFrames(['f-a3', 'f-a4']) // a1 a2 _ _ a5
    duplicateFrames(['f-a2'])
    expect(starts(T1)).toEqual([0, 1, 2, 4])
  })

  it('capture fills a gap at the playhead, left to right, then inserts before the next frame', () => {
    deleteFrames(['f-a2', 'f-a3']) // a1 _ _ a4 a5
    setPlayhead(1)
    expect(captureSlot(getProject())).toMatchObject({ mode: 'place', start: 1, index: 1 })
    const c1 = capture()
    expect(ids(T1)).toEqual(['f-a1', c1, 'f-a4', 'f-a5'])
    expect(starts(T1)).toEqual([0, 1, 3, 4]) // gap shrank around it, a4 untouched
    expect(getProject().session.playhead).toBe(2)
    expect(getProject().session.insertIndex).toBeNull()
    const c2 = capture()
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    // Gap full: the next spot is a4, so it carries on as an insert before a4.
    expect(getProject().session.playhead).toBe(3)
    expect(getProject().session.insertIndex).toBe(3)
    const c3 = capture()
    expect(ids(T1)).toEqual(['f-a1', c1, c2, c3, 'f-a4', 'f-a5'])
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5])
    undo()
    undo()
    expect(starts(T1)).toEqual([0, 1, 3, 4])
  })

  it('a capture bigger than the gap pushes what follows (gaps absorbing first)', () => {
    useProjectStore.setState((s) => ({ project: { ...s.project!, defaultHold: 3 } }))
    deleteFrames(['f-a2']) // a1 _ a3 a4 a5
    setPlayhead(1)
    capture()
    expect(starts(T1)).toEqual([0, 1, 4, 5, 6])
  })

  it('capture past the end of a track lands at the playhead; at the end it appends', () => {
    const t2 = getProject().shots[0].tracks[1].id
    setActiveTrack(t2)
    setPlayhead(4) // T2 = b1 b2, shot 1 is 5 long (T1)
    capture()
    expect(starts(T2)).toEqual([0, 1, 4])
    expect(getProject().session.playhead).toBe(5)
    // Playhead on one of the track's frames (no insert point): append, like before.
    setPlayhead(0)
    capture()
    expect(starts(T2)).toEqual([0, 1, 4, 5])
    // Last shot: the timeline goes on forever, so frame 50 is reachable.
    const s2t1 = getProject().shots[1].tracks[0].id
    setActiveTrack(s2t1)
    const s2start = 6 // shot 1 is now 6 long
    setPlayhead(s2start + 50)
    capture()
    expect(starts([1, 0])).toEqual([0, 50])
    expect(getProject().session.playhead).toBe(s2start + 51)
    capture() // playhead at the track end: plain append
    expect(starts([1, 0])).toEqual([0, 50, 51])
  })

  it('an insert point still wins over the playhead', () => {
    deleteFrames(['f-a3']) // a1 a2 _ a4 a5
    setInsertIndex(1) // before a2
    setPlayhead(2) // in the gap
    const c = capture()
    expect(ids(T1)).toEqual(['f-a1', c, 'f-a2', 'f-a4', 'f-a5'])
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4]) // a2 pushed into the gap, a4 stays
    expect(getProject().session.insertIndex).toBe(2) // still before a2
  })

  it('capture style "alternate" shoots the same moment on the next track', () => {
    setCaptureStyle('alternate')
    mutateSession((d) => {
      d.session.playhead = 5
    })
    capture() // T1 append at 5
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5])
    expect(getProject().session.activeTrackId).toBe(getProject().shots[0].tracks[1].id)
    expect(getProject().session.playhead).toBe(5)
    capture() // T2 at 5 (empty there)
    expect(starts(T2)).toEqual([0, 1, 5])
    capture() // back on T1: it has a frame at 5, so append at 6
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  it('capture style "normal" stays on the working track', () => {
    expect(getProject().session.captureStyle).toBe('normal')
    const t1 = getProject().session.activeTrackId
    capture()
    capture()
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(getProject().session.activeTrackId).toBe(t1)
  })

  it('"alternate" with a single track captures straight through', () => {
    setCaptureStyle('alternate')
    mutateSession((d) => {
      d.shots[0].tracks.splice(1)
    })
    const t1 = getProject().session.activeTrackId
    capture()
    capture()
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4, 5, 6])
    expect(getProject().session.activeTrackId).toBe(t1)
  })

  const lane = (): number => getProject().shots[0].tracks.findIndex((t) => t.id === getProject().session.activeTrackId)

  it('alternates between the chosen pair of tracks (T2 / T3)', () => {
    addTrack() // T3, empty
    setActiveTrack(getProject().shots[0].tracks[0].id)
    setPlayhead(2)
    setAlternateLanes([1, 2])
    expect(getProject().session.captureStyle).toBe('alternate')
    expect(lane()).toBe(1) // T1 isn't in the pair: T2 becomes the working track right away
    capture() // T2 at 2 (empty there)
    expect(lane()).toBe(2)
    expect(getProject().session.playhead).toBe(2)
    capture() // T3 at 2
    expect(lane()).toBe(1)
    capture() // T2 has a frame at 2 now: append at 3
    expect(starts(T2)).toEqual([0, 1, 2, 3])
    expect(starts([0, 2])).toEqual([2])
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4]) // never touched
  })

  it('a capture from a track outside the pair goes on the first of the pair', () => {
    addTrack()
    setAlternateLanes([1, 2])
    setActiveTrack(getProject().shots[0].tracks[0].id)
    setPlayhead(2)
    capture()
    expect(starts(T2)).toEqual([0, 1, 2])
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    expect(lane()).toBe(2)
  })

  it('falls back to a real track when a chosen one is deleted', () => {
    addTrack()
    setAlternateLanes([0, 2])
    deleteTrack(getProject().shots[0].tracks[2].id, () => true)
    setActiveTrack(getProject().shots[0].tracks[0].id)
    capture() // pair is now T1 / T2
    expect(lane()).toBe(1)
    capture()
    expect(lane()).toBe(0)
  })

  it('migrates autoAlternate to captureStyle and adds testShots', () => {
    const old = (session: Record<string, unknown>): Project => migrateProject({ ...newProject('Old'), session: { ...newProject('Old').session, ...session } })
    const on = old({ autoAlternate: true, captureStyle: undefined, testShots: undefined })
    expect(on.session.captureStyle).toBe('alternate')
    expect(on.session.testShots).toEqual([])
    expect('autoAlternate' in on.session).toBe(false)
    expect(old({ autoAlternate: false, captureStyle: undefined }).session.captureStyle).toBe('normal')
    expect(old({ captureStyle: 'test' }).session.captureStyle).toBe('test')
    expect(old({ captureStyle: 'bogus' }).session.captureStyle).toBe('normal')
    expect(on.session.alternateLanes).toEqual([0, 1])
    expect(old({ alternateLanes: [1, 2] }).session.alternateLanes).toEqual([1, 2])
    expect(old({ alternateLanes: [2, 2] }).session.alternateLanes).toEqual([0, 1])
  })

  it('test shots live in the session, so undo / redo never drop them', () => {
    capture()
    mutateSession((d) => {
      d.session.testShots.push(asset('test1'))
    })
    undo()
    expect(getProject().session.testShots.map((t) => t.id)).toEqual(['test1'])
    redo()
    expect(getProject().session.testShots.map((t) => t.id)).toEqual(['test1'])
  })

  it('old frames without gapBefore load and lay out as before', () => {
    expect(starts(T1)).toEqual([0, 1, 2, 3, 4])
    expect(getProject().shots[0].tracks[0].frames.every((f) => f.gapBefore === undefined)).toBe(true)
  })
})

describe('shot end (+ on the shot bar)', () => {
  let n = 0
  const capture = (): string => placeCapturedAsset(asset(`end${++n}`))

  it('captures onto the end of an earlier shot; the next shot moves right but keeps its frames', () => {
    const [a, b] = getProject().shots
    setActiveTrack(a.tracks[1].id) // Track 2 of shot A: b1, b2 (shot A is 5 long)
    goToShotEnd(a.id)
    expect(getProject().session.playhead).toBe(5) // = start of shot B
    expect(captureSlot(getProject())).toMatchObject({ mode: 'end', start: 5, shotIndex: 0 })
    capture()
    capture()
    expect(starts([0, 1])).toEqual([0, 1, 5, 6])
    expect(ids([1, 0])).toEqual(['f-c1'])
    expect(shotStarts(getProject())).toEqual([0, 7])
    expect(getProject().session.playhead).toBe(7)
    expect(getProject().session.activeShotId).toBe(a.id)
    expect(captureSlot(getProject()).mode).toBe('end')
    // Clicking another shot's + moves there (the test fixture's shot B only has Track 1); the last shot's end works too.
    goToShotEnd(b.id)
    expect(captureSlot(getProject())).toMatchObject({ mode: 'place', start: 1, shotIndex: 1 })
    expect(getProject().session.activeTrackId).toBe(getProject().shots[1].tracks[0].id)
  })
})

describe('audio tracks', () => {
  it('new projects start with one Music track; add / rename / volume / delete', async () => {
    const { addAudioLane, deleteAudioLane, renameAudioLane, setAudioLaneGain, previewAudioLaneGain } = await import('@/audio/audioOps')
    useProjectStore.getState().load('/tmp/y', newProject('Audio'))
    expect(getProject().audioLanes.map((l) => l.name)).toEqual(['Music'])
    addAudioLane()
    addAudioLane()
    expect(getProject().audioLanes.map((l) => l.name)).toEqual(['Music', 'Audio 2', 'Audio 3'])
    const [music, a2] = getProject().audioLanes
    renameAudioLane(a2.id, ' Dialogue ')
    expect(getProject().audioLanes[1].name).toBe('Dialogue')
    // Dragging the dial: live previews are not undo steps; the result is one.
    const before = useProjectStore.getState().past.length
    previewAudioLaneGain(music.id, 1.5)
    previewAudioLaneGain(music.id, 1.7)
    previewAudioLaneGain(music.id, 1)
    setAudioLaneGain(music.id, 1.7)
    expect(useProjectStore.getState().past.length).toBe(before + 1)
    expect(getProject().audioLanes[0].gain).toBe(1.7)
    setAudioLaneGain(music.id, 9)
    expect(getProject().audioLanes[0].gain).toBe(4)
    undo()
    undo()
    expect(getProject().audioLanes[0].gain).toBe(1)
    expect(deleteAudioLane(a2.id, () => true)).toBe(true)
    expect(getProject().audioLanes.map((l) => l.name)).toEqual(['Music', 'Audio 3'])
    deleteAudioLane(getProject().audioLanes[1].id, () => true)
    expect(deleteAudioLane(music.id, () => true)).toBe(false) // the last one stays
  })
})
