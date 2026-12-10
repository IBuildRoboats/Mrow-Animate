import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const g = globalThis as unknown as { window: unknown; requestAnimationFrame: unknown; cancelAnimationFrame: unknown }
  g.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    mrow: { project: { save: () => Promise.resolve() } }
  }
  g.requestAnimationFrame = () => 1
  g.cancelAnimationFrame = () => undefined
})

import { newProject, newShot } from '@shared/factory'
import type { Project } from '@shared/project'
import { getProject, useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'
import { setPlayhead } from './actions'
import {
  jumpShot,
  liveSlotFrame,
  play,
  playbackFrame,
  shortPlay,
  shortPlayForwardRange,
  shortPlayRange,
  shotRange,
  stepFrame,
  stop,
  usePlaybackStore
} from './playback'

describe('playbackFrame', () => {
  const r = { start: 10, end: 20 }
  it('advances at fps from the start frame', () => {
    expect(playbackFrame(0, 24, 12, r, false)).toEqual({ frame: 12, done: false })
    expect(playbackFrame(1 / 24, 24, 12, r, false)).toEqual({ frame: 13, done: false })
    expect(playbackFrame(0.999 / 24, 24, 12, r, false).frame).toBe(12)
    expect(playbackFrame(7 / 24, 24, 12, r, false)).toEqual({ frame: 19, done: false })
  })
  it('finishes a non-looping range after the last frame was shown', () => {
    expect(playbackFrame(8 / 24, 24, 12, r, false)).toEqual({ frame: 19, done: true })
  })
  it('wraps when looping', () => {
    expect(playbackFrame(8 / 24, 24, 12, r, true)).toEqual({ frame: 10, done: false })
    expect(playbackFrame(25 / 24, 24, 12, r, true)).toEqual({ frame: 17, done: false })
  })
  it('clamps a start outside the range and handles empty ranges', () => {
    expect(playbackFrame(0, 24, 3, r, false).frame).toBe(10)
    expect(playbackFrame(0, 24, 3, { start: 5, end: 5 }, true)).toEqual({ frame: 5, done: true })
  })
})

function load(): Project {
  const p = newProject('T')
  p.shots.push(newShot(1))
  const [s1, s2] = p.shots
  for (let i = 0; i < 4; i++) s1.tracks[0].frames.push({ id: `a${i}`, assetId: `x${i}`, hold: 2 }) // 8 frames
  for (let i = 0; i < 3; i++) s2.tracks[0].frames.push({ id: `b${i}`, assetId: `y${i}`, hold: 1 }) // 3 frames
  useProjectStore.getState().load('/tmp/p', p)
  useUiStore.getState().set({ viewMode: 'live', playing: false, shortPlayFrames: 6 })
  usePlaybackStore.setState({ loop: false, mode: 'idle' })
  return p
}

beforeEach(() => {
  load()
})

describe('ranges', () => {
  it('shot ranges and the live slot', () => {
    const p = getProject()
    expect(shotRange(p, 0)).toEqual({ start: 0, end: 8 })
    expect(shotRange(p, 1)).toEqual({ start: 8, end: 11 })
    expect(liveSlotFrame(p)).toBe(8) // active = shot 1 track 1, append
    useProjectStore.setState((s) => ({ project: { ...s.project!, session: { ...s.project!.session, insertIndex: 1 } } }))
    expect(liveSlotFrame(getProject())).toBe(2)
  })
  it('short play range stays inside the active shot', () => {
    expect(shortPlayRange(getProject(), 6)).toEqual({ range: { start: 2, end: 8 }, live: 8 })
    expect(shortPlayRange(getProject(), 20).range.start).toBe(0)
    const s2 = getProject().shots[1]
    useProjectStore.setState((s) => ({
      project: { ...s.project!, session: { ...s.project!.session, activeShotId: s2.id, activeTrackId: s2.tracks[0].id } }
    }))
    expect(shortPlayRange(getProject(), 6)).toEqual({ range: { start: 8, end: 11 }, live: 11 })
  })
})

describe('engine state', () => {
  it('play switches to frame view and stop restores it', () => {
    useUiStore.getState().set({ viewMode: 'toggle' })
    play()
    expect(useUiStore.getState()).toMatchObject({ playing: true, viewMode: 'frame' })
    expect(usePlaybackStore.getState().mode).toBe('play')
    stop()
    expect(useUiStore.getState()).toMatchObject({ playing: false, viewMode: 'toggle' })
  })

  it('short play from the live slot starts N frames before it and returns to live', () => {
    setPlayhead(8)
    shortPlay()
    expect(getProject().session.playhead).toBe(2)
    expect(usePlaybackStore.getState().mode).toBe('short')
    shortPlay() // toggles off
    expect(usePlaybackStore.getState().mode).toBe('idle')
    expect(useUiStore.getState().viewMode).toBe('live')
    expect(getProject().session.playhead).toBe(8)
  })

  it('short play from a playhead before the live slot plays forward and returns to the playhead', () => {
    setPlayhead(3)
    useUiStore.getState().set({ viewMode: 'frame' })
    expect(shortPlayForwardRange(getProject(), 6)).toEqual({ start: 3, end: 8 }) // stops at the shot's end
    expect(shortPlayForwardRange(getProject(), 2)).toEqual({ start: 3, end: 5 })
    shortPlay()
    expect(getProject().session.playhead).toBe(3)
    expect(usePlaybackStore.getState().mode).toBe('short')
    setPlayhead(6) // playback moved on
    shortPlay() // toggles off
    expect(usePlaybackStore.getState().mode).toBe('idle')
    expect(getProject().session.playhead).toBe(3)
    expect(useUiStore.getState().viewMode).toBe('frame')
  })

  it('short play forward is off on the live slot', () => {
    setPlayhead(8)
    expect(shortPlayForwardRange(getProject(), 6)).toBeNull()
  })

  it('steps frames and jumps shots', () => {
    stepFrame(1)
    expect(getProject().session.playhead).toBe(1)
    expect(useUiStore.getState().viewMode).toBe('frame')
    jumpShot(1)
    expect(getProject().session.playhead).toBe(8)
    expect(getProject().session.activeShotId).toBe(getProject().shots[1].id)
    jumpShot(-1)
    expect(getProject().session.playhead).toBe(0)
    stepFrame(100)
    expect(getProject().session.playhead).toBe(11)
    expect(useUiStore.getState().viewMode).toBe('live')
  })
})
