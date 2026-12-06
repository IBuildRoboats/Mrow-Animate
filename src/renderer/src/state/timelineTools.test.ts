/** Razor (split shot), Slip and the In / Out play range. */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const rafs = vi.hoisted(() => {
  const cbs: ((t: number) => void)[] = []
  const g = globalThis as unknown as { window: unknown; requestAnimationFrame: unknown; cancelAnimationFrame: unknown }
  g.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    confirm: () => true,
    mrow: { project: { save: () => Promise.resolve() } }
  }
  g.requestAnimationFrame = (cb: (t: number) => void) => {
    cbs.push(cb)
    return 1
  }
  g.cancelAnimationFrame = () => undefined
  return cbs
})

import type { FrameAsset, Id, Project } from '@shared/project'
import { frameStarts, gapOf, shotLength, shotStarts } from '@shared/project'
import { newProject, newShot, newTrack } from '@shared/factory'
import { cutFrames } from '@shared/trackGaps'
import { cutSplits, splitAt } from '@shared/splits'
import { getProject, redo, undo, useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'
import { cutTarget, planShotCut, slipTrack, splitShotAt } from './editOps'
import {
  cleanRange,
  clearPlayRange,
  play,
  playbackClock,
  playRangeFor,
  rangeWithIn,
  rangeWithOut,
  setPlayIn,
  setPlayOut,
  setPlayRange,
  stop,
  usePlaybackStore
} from './playback'

function asset(id: Id): FrameAsset {
  return {
    id,
    file: `captures/${id}.jpg`,
    preview: `p/${id}.jpg`,
    thumb: `t/${id}.jpg`,
    width: 100,
    height: 100,
    capturedAt: new Date(0).toISOString(),
    originShotId: null,
    originTrackIndex: 0,
    preset: null,
    settings: {},
    kind: 'capture'
  }
}

const line = (id: string, x: number) => ({ id, points: [{ x, y: 0 }, { x, y: 1 }], feather: 0 })

/**
 * Shot A: T1 = a1..a5 (hold 1, frames 0..4); T2 = b1 @0, then a 2-frame gap, b2 @3 held 3 (3..5) → A is 6 long.
 * Shot B: T1 = c1. Splits on A: keys at 0, 3 and 4 (regions point at A's tracks). T2 is locked = false, hidden.
 */
function setup(): Project {
  const p = newProject('T')
  const a = p.shots[0]
  a.tracks.push(newTrack(1))
  a.tracks[1].visible = false
  a.tracks[1].name = 'Double'
  const b = newShot(1)
  b.tracks.push(newTrack(1))
  p.shots.push(b)
  for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'b1', 'b2', 'c1']) p.assets[id] = asset(id)
  a.tracks[0].frames = ['a1', 'a2', 'a3', 'a4', 'a5'].map((id) => ({ id: `f-${id}`, assetId: id, hold: 1 }))
  a.tracks[1].frames = [
    { id: 'f-b1', assetId: 'b1', hold: 1 },
    { id: 'f-b2', assetId: 'b2', hold: 3, gapBefore: 2 }
  ]
  b.tracks[0].frames = [{ id: 'f-c1', assetId: 'c1', hold: 1 }]
  const [t1, t2] = a.tracks.map((t) => t.id)
  a.splits = [
    { frame: 0, lines: [line('L1', 0.5)], regions: { '+': t1, '-': t2 } },
    { frame: 3, lines: [line('L1', 0.4)], regions: { '+': t1, '-': t2 } },
    { frame: 4, lines: [line('L1', 0.3)], regions: { '+': t2, '-': t1 } }
  ]
  useProjectStore.getState().load('/tmp/x', p)
  useUiStore.getState().set({ selection: [], retakeTarget: null })
  usePlaybackStore.setState({ loop: false, mode: 'idle' })
  return p
}

/** asset id -> [project frame, hold] of every placement (split placements show up twice). */
function positions(p: Project): Record<string, [number, number][]> {
  const out: Record<string, [number, number][]> = {}
  const st = shotStarts(p)
  p.shots.forEach((s, si) =>
    s.tracks.forEach((t) => {
      const fs = frameStarts(t)
      t.frames.forEach((f, i) => (out[f.assetId] ??= []).push([st[si] + fs[i], f.hold]))
    })
  )
  return out
}

/** Every project frame each asset covers (a held frame split in two covers the same frames). */
function coverage(p: Project): Record<string, number[]> {
  const out: Record<string, number[]> = {}
  for (const [a, list] of Object.entries(positions(p))) out[a] = list.flatMap(([s, h]) => Array.from({ length: h }, (_, k) => s + k)).sort((x, y) => x - y)
  return out
}

beforeEach(() => {
  setup()
})

describe('cutFrames (shared)', () => {
  it('splits a held frame across the cut into two placements', () => {
    const frames = [
      { id: 'x', hold: 1 },
      { id: 'y', hold: 3, gapBefore: 2 }
    ]
    let n = 0
    const r = cutFrames(frames, 4, () => `new${++n}`)
    expect(r.keep).toEqual([{ id: 'x', hold: 1 }, { id: 'y', hold: 1, gapBefore: 2 }])
    expect(r.rest).toEqual([{ id: 'new1', hold: 2 }])
    expect(r.restStart).toBe(4)
    expect(frames[1].hold).toBe(3) // input untouched
  })
})

describe('cutSplits (shared)', () => {
  it('keeps keys before the cut, re-bases the rest and remaps region tracks', () => {
    const keys = getProject().shots[0].splits
    const [t1, t2] = getProject().shots[0].tracks.map((t) => t.id)
    const map = new Map([
      [t1, 'N1'],
      [t2, 'N2']
    ])
    const at3 = cutSplits(keys, 3, map)
    expect(at3.keep.map((k) => k.frame)).toEqual([0])
    expect(at3.rest.map((k) => k.frame)).toEqual([0, 1])
    expect(at3.rest[0].lines[0].points[0].x).toBe(0.4)
    expect(at3.rest[1].regions).toEqual({ '+': 'N2', '-': 'N1' })
    // Between keys: the split in effect at the cut becomes the new shot's first key.
    const at2 = cutSplits(keys, 2, map)
    expect(at2.rest.map((k) => [k.frame, k.lines[0].points[0].x])).toEqual([
      [0, 0.5],
      [1, 0.4],
      [2, 0.3]
    ])
  })
})

describe('razor: splitShotAt', () => {
  it('cuts every track at the boundary, keeping every frame where it was', () => {
    const before = getProject()
    const cover = coverage(before)
    const bStart = shotStarts(before)[1]
    const id = splitShotAt(4)
    const p = getProject()
    expect(id).toBeTruthy()
    expect(p.shots.map((s) => s.name)).toEqual(['Shot 1', 'Shot 1 (2)', 'Shot 2'])
    expect(p.shots[1].id).toBe(id)
    expect(shotLength(p.shots[0])).toBe(4)
    expect(shotLength(p.shots[1])).toBe(2)
    expect(shotStarts(p)[2]).toBe(bStart) // later shots don't move
    expect(coverage(p)).toEqual(cover) // every image still covers the same project frames
    // Held b2 (3..5) became two placements: 3 (old shot) and 4..5 (new shot, new id).
    expect(positions(p).b2).toEqual([
      [3, 1],
      [4, 2]
    ])
    const b2rest = p.shots[1].tracks[1].frames[0]
    expect(b2rest.id).not.toBe('f-b2')
    expect(gapOf(b2rest)).toBe(0)
    expect(p.shots[0].tracks[1].frames[1]).toMatchObject({ id: 'f-b2', hold: 1, gapBefore: 2 })
  })

  it('gives the new shot the same tracks (names, colours, flags) with new ids', () => {
    splitShotAt(4)
    const [a, n] = getProject().shots
    expect(n.tracks.map((t) => [t.name, t.color, t.visible, t.locked])).toEqual(a.tracks.map((t) => [t.name, t.color, t.visible, t.locked]))
    expect(n.tracks.some((t) => a.tracks.some((x) => x.id === t.id))).toBe(false)
  })

  it('partitions and re-bases the per-frame splits', () => {
    const [t1, t2] = getProject().shots[0].tracks.map((t) => t.id)
    splitShotAt(4)
    const [a, n] = getProject().shots
    expect(a.splits.map((k) => k.frame)).toEqual([0, 3])
    expect(n.splits.map((k) => k.frame)).toEqual([0])
    expect(n.splits[0].lines[0].points[0].x).toBe(0.3)
    expect(n.splits[0].regions).toEqual({ '+': n.tracks[1].id, '-': n.tracks[0].id })
    expect(Object.values(n.splits[0].regions).some((v) => v === t1 || v === t2)).toBe(false)
    // What every frame shows is unchanged: split at old frame 5 = new shot frame 1.
    expect(splitAt(n.splits, 1).lines[0].points[0].x).toBe(0.3)
  })

  it('cuts where every track has empty space: the new shot starts after the last frame, frames stay put', () => {
    useProjectStore.setState((s) => {
      const p = structuredClone(s.project!)
      p.shots[0].tracks[0].frames = [
        { id: 'f-a1', assetId: 'a1', hold: 1 },
        { id: 'f-a2', assetId: 'a2', hold: 1, gapBefore: 3 }
      ]
      p.shots[0].tracks[1].frames = [{ id: 'f-b1', assetId: 'b1', hold: 2 }]
      return { project: p }
    })
    const cover = coverage(getProject())
    expect(cutTarget(getProject(), 3)?.at).toBe(2)
    splitShotAt(3)
    const p = getProject()
    expect(shotLength(p.shots[0])).toBe(2)
    expect(p.shots[1].tracks[0].frames[0].gapBefore).toBe(2)
    expect(p.shots[1].tracks[1].frames).toEqual([])
    expect(coverage(p)).toEqual(cover)
  })

  it('does nothing at a shot start / end, past the end, or before any frame', () => {
    const past = useProjectStore.getState().past.length
    expect(splitShotAt(0)).toBeNull()
    expect(splitShotAt(6)).toBeNull() // end of shot A = start of shot B
    expect(splitShotAt(7)).toBeNull() // end of shot B (1 long)
    expect(splitShotAt(99)).toBeNull()
    expect(useProjectStore.getState().past.length).toBe(past)
    expect(planShotCut(getProject().shots[0], 0)).toBeNull()
  })

  it('is one undo step, and redo cuts again', () => {
    const before = getProject()
    const past = useProjectStore.getState().past.length
    splitShotAt(2)
    expect(useProjectStore.getState().past.length).toBe(past + 1)
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Split Shot 1')
    undo()
    expect(getProject().shots).toEqual(before.shots)
    redo()
    expect(getProject().shots.length).toBe(3)
  })

  it('moves the working track into the new shot when the playhead / insert point is there', () => {
    const p0 = getProject()
    useProjectStore.setState({ project: { ...p0, session: { ...p0.session, activeTrackId: p0.shots[0].tracks[1].id, playhead: 5 } } })
    splitShotAt(4)
    const p = getProject()
    expect(p.session.activeShotId).toBe(p.shots[1].id)
    expect(p.session.activeTrackId).toBe(p.shots[1].tracks[1].id)
    undo()
    setup()
    const p1 = getProject()
    useProjectStore.setState({ project: { ...p1, session: { ...p1.session, insertIndex: 4, playhead: 0 } } }) // before a5
    splitShotAt(4)
    const q = getProject()
    expect(q.session.activeShotId).toBe(q.shots[1].id)
    expect(q.session.insertIndex).toBe(0)
  })

  it('undo keeps working in the shot under the playhead (same lane), not shot 1', () => {
    const p0 = getProject()
    // Working on track 2 of the cut-off half, with the playhead there; shot B starts at 6 before the cut.
    useProjectStore.setState({ project: { ...p0, session: { ...p0.session, activeTrackId: p0.shots[0].tracks[1].id, playhead: 6 } } })
    splitShotAt(4)
    expect(getProject().session.activeShotId).toBe(getProject().shots[1].id)
    undo()
    const p = getProject()
    expect(p.shots).toHaveLength(2)
    expect(p.session.activeShotId).toBe(p.shots[1].id) // playhead 6 = shot B again
    expect(p.session.activeTrackId).toBe(p.shots[1].tracks[1].id)
  })
})

describe('slip: slipTrack', () => {
  const t2 = (): Project['shots'][0]['tracks'][0] => getProject().shots[0].tracks[1]

  it('shifts all of a track’s frames, keeping their relative timing, and may lengthen the shot', () => {
    const bStart = shotStarts(getProject())[1]
    expect(slipTrack(t2().id, 2)).toBe(2)
    expect(frameStarts(t2())).toEqual([2, 5])
    expect(shotLength(getProject().shots[0])).toBe(8)
    expect(shotStarts(getProject())[1]).toBe(bStart + 2)
    expect(useProjectStore.getState().past.at(-1)?.label).toBe('Slip Double +2')
  })

  it('cannot go left of the shot start', () => {
    slipTrack(t2().id, 3)
    expect(slipTrack(t2().id, -10)).toBe(-3)
    expect(frameStarts(t2())).toEqual([0, 3])
    const past = useProjectStore.getState().past.length
    expect(slipTrack(t2().id, -1)).toBe(0) // already at the start: nothing happens
    expect(useProjectStore.getState().past.length).toBe(past)
  })

  it('is one undo step and skips locked tracks', () => {
    const before = getProject().shots
    slipTrack(t2().id, 4)
    undo()
    expect(getProject().shots).toEqual(before)
    useProjectStore.setState((s) => {
      const p = structuredClone(s.project!)
      p.shots[0].tracks[1].locked = true
      return { project: p }
    })
    expect(slipTrack(t2().id, 1)).toBe(0)
  })
})

describe('play range maths', () => {
  it('cleans ranges', () => {
    expect(cleanRange(null)).toBeNull()
    expect(cleanRange({ start: 5, end: 5 })).toBeNull()
    expect(cleanRange({ start: -2, end: 3.4 })).toEqual({ start: 0, end: 3 })
  })
  it('sets In / Out (Out includes the frame it is set on)', () => {
    expect(rangeWithIn(null, 3, 20)).toEqual({ start: 3, end: 20 })
    expect(rangeWithIn({ start: 0, end: 10 }, 4, 20)).toEqual({ start: 4, end: 10 })
    expect(rangeWithIn({ start: 0, end: 10 }, 12, 20)).toEqual({ start: 12, end: 20 }) // Out before In: moves to the end
    expect(rangeWithIn(null, 30, 20)).toEqual({ start: 30, end: 31 })
    expect(rangeWithOut(null, 7)).toEqual({ start: 0, end: 8 })
    expect(rangeWithOut({ start: 3, end: 10 }, 5)).toEqual({ start: 3, end: 6 })
    expect(rangeWithOut({ start: 6, end: 10 }, 2)).toEqual({ start: 0, end: 3 }) // In after Out: back to the start
  })
  it('chooses what Space plays', () => {
    const p = getProject()
    expect(playRangeFor(p, false)).toEqual({ start: 0, end: 7 })
    expect(playRangeFor(p, true)).toEqual({ start: 0, end: 6 })
    setPlayRange({ start: 2, end: 5 })
    expect(playRangeFor(getProject(), false)).toEqual({ start: 2, end: 5 })
    expect(playRangeFor(getProject(), true)).toEqual({ start: 2, end: 5 })
  })
  it('stores the range in the session without an undo step', () => {
    const past = useProjectStore.getState().past.length
    setPlayIn(2)
    setPlayOut(4)
    expect(getProject().session.playRange).toEqual({ start: 2, end: 5 })
    clearPlayRange()
    expect(getProject().session.playRange).toBeNull()
    expect(useProjectStore.getState().past.length).toBe(past)
  })
})

describe('playing a range', () => {
  const tickAt = (sec: number): void => {
    const cb = rafs.pop()
    rafs.length = 0
    cb?.(performance.now() + sec * 1000)
  }

  it('starts at In and stops at Out without loop', () => {
    setPlayRange({ start: 2, end: 5 })
    play()
    expect(getProject().session.playhead).toBe(2)
    const c = playbackClock()!
    expect([c.rangeStart, c.rangeEnd]).toEqual([2 / 24, 5 / 24])
    tickAt(10)
    expect(usePlaybackStore.getState().mode).toBe('idle')
    expect(getProject().session.playhead).toBe(4)
  })

  it('loops the range with loop on', () => {
    usePlaybackStore.setState({ loop: true })
    setPlayRange({ start: 2, end: 5 })
    play()
    tickAt(4.5 / 24) // 4 frames after In: 2,3,4,2,[3]
    expect(usePlaybackStore.getState().mode).toBe('play')
    expect(getProject().session.playhead).toBe(3)
    stop()
  })

  it('starts from the playhead when it is inside the range', () => {
    setPlayRange({ start: 1, end: 6 })
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, playhead: 3 } } }))
    play()
    expect(getProject().session.playhead).toBe(3)
    stop()
  })
})
