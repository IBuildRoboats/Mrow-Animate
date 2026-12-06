/**
 * Playback engine: requestAnimationFrame clock at project fps over the project timeline.
 *
 * - play / pause / toggle: plays from the playhead. Loop on = loop the shot under the playhead,
 *   loop off = play to the end of the project and stop.
 * - shortPlay: plays the last `uiStore.shortPlayFrames` frames before the live slot of the active track,
 *   then returns to live view. With loop on it repeats (N frames + one frame of live view) until stopped.
 * - While playing, `uiStore.playing` is true and the viewer shows frames (viewMode 'frame');
 *   the previous view mode is restored on stop (short play always returns to 'live').
 */
import { create } from 'zustand'
import type { Project } from '@shared/project'
import { projectLength, shotLength, shotStarts } from '@shared/project'
import { useHotkey } from '@/app/hotkeys'
import { useProjectStore } from './projectStore'
import { activeShot, activeTrack, shotAt } from './selectors'
import { setActiveShot, setPlayhead } from './actions'
import { toast, useUiStore, type ViewMode } from './uiStore'
import { showPlayhead } from './viewFollow'

// ---------------------------------------------------------------- pure timing math

/** Half-open range of project frames [start, end). */
export interface PlayRange {
  start: number
  end: number
}

/**
 * Frame to show `elapsedSec` after starting playback at `startFrame` inside `range`.
 * `done` = a non-looping range has finished (the last frame has been shown for its full duration).
 */
export function playbackFrame(
  elapsedSec: number,
  fps: number,
  startFrame: number,
  range: PlayRange,
  loop: boolean
): { frame: number; done: boolean } {
  const len = range.end - range.start
  if (len <= 0) return { frame: range.start, done: true }
  const first = Math.max(range.start, Math.min(range.end - 1, startFrame))
  const offset = first - range.start + Math.floor(Math.max(0, elapsedSec) * fps + 1e-6)
  if (offset < len) return { frame: range.start + offset, done: false }
  if (loop) return { frame: range.start + (offset % len), done: false }
  return { frame: range.end - 1, done: true }
}

/** Project-frame range of one shot. */
export function shotRange(p: Project, shotIndex: number): PlayRange {
  const starts = shotStarts(p)
  const s = p.shots[shotIndex] ?? p.shots[0]
  const start = starts[shotIndex] ?? 0
  return { start, end: start + shotLength(s) }
}

/** Project frame where the active track's live slot (next capture) sits. */
export function liveSlotFrame(p: Project): number {
  const shot = activeShot(p)
  const track = activeTrack(p)
  const si = p.shots.indexOf(shot)
  const at = Math.min(p.session.insertIndex ?? track.frames.length, track.frames.length)
  let acc = 0
  for (let i = 0; i < at; i++) acc += track.frames[i].hold
  return (shotStarts(p)[si] ?? 0) + acc
}

/** Short-play range: last `n` frames before the live slot (never crossing into the previous shot). */
export function shortPlayRange(p: Project, n: number): { range: PlayRange; live: number } {
  const live = liveSlotFrame(p)
  const shotStart = shotStarts(p)[p.shots.indexOf(activeShot(p))] ?? 0
  return { range: { start: Math.max(shotStart, live - Math.max(1, Math.round(n))), end: live }, live }
}

/** True if the project has at least one placed frame. */
export function hasFrames(p: Project): boolean {
  return p.shots.some((s) => s.tracks.some((t) => t.frames.length > 0))
}

// ---------------------------------------------------------------- store

export type PlaybackMode = 'idle' | 'play' | 'short'

interface PlaybackState {
  loop: boolean
  mode: PlaybackMode
  setLoop(loop: boolean): void
}

export const usePlaybackStore = create<PlaybackState>((set) => ({
  loop: false,
  mode: 'idle',
  setLoop: (loop) => set({ loop })
}))

// ---------------------------------------------------------------- engine

let raf = 0
let t0 = 0
let startFrame = 0
let range: PlayRange = { start: 0, end: 0 }
let lastFrame = -1
let liveFrame = -1
let prevView: ViewMode = 'live'
/** Bumped whenever the clock restarts (play, scrub while playing) so followers (audio) re-sync. */
let epoch = 0

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now())

function project(): Project | null {
  return useProjectStore.getState().project
}

function begin(mode: Exclude<PlaybackMode, 'idle'>, from: number): void {
  cancelAnimationFrame(raf)
  usePlaybackStore.setState({ mode })
  startFrame = from
  lastFrame = -1
  epoch++
  t0 = now()
  useUiStore.getState().set({ playing: true, viewMode: 'frame', previewAssetId: null })
  setPlayhead(from)
  lastFrame = from
  raf = requestAnimationFrame(tick)
}

function tick(time: number): void {
  const p = project()
  const mode = usePlaybackStore.getState().mode
  if (!p || mode === 'idle') {
    stop()
    return
  }
  // Someone scrubbed / clicked the timeline while playing: continue from there.
  const ph = p.session.playhead
  if (lastFrame >= 0 && ph !== lastFrame) {
    startFrame = Math.max(range.start, Math.min(range.end - 1, ph))
    t0 = time
    epoch++
  }
  const loop = usePlaybackStore.getState().loop
  const { frame, done } = playbackFrame((time - t0) / 1000, p.fps, startFrame, range, loop)
  if (frame !== lastFrame) {
    lastFrame = frame
    setPlayhead(frame)
    if (mode === 'short') {
      const view: ViewMode = frame >= liveFrame ? 'live' : 'frame'
      if (useUiStore.getState().viewMode !== view) useUiStore.getState().set({ viewMode: view })
    }
  }
  if (done) {
    stop()
    return
  }
  raf = requestAnimationFrame(tick)
}

export interface PlaybackClock {
  /** Changes when playback (re)starts from a new position. */
  epoch: number
  /** Exact (fractional) position on the project timeline, seconds. */
  sec: number
  /** Played range, seconds. */
  rangeStart: number
  rangeEnd: number
}

/**
 * The running playback clock (null when idle). The frame clock is the master: audio playback follows it
 * (audio/audioPlayback.ts), so what you see and hear can't drift apart.
 */
export function playbackClock(): PlaybackClock | null {
  const p = project()
  if (!p || usePlaybackStore.getState().mode === 'idle' || !raf) return null
  const len = range.end - range.start
  if (len <= 0) return null
  const first = Math.max(range.start, Math.min(range.end - 1, startFrame))
  let off = first - range.start + Math.max(0, (now() - t0) / 1000) * p.fps
  if (off >= len) off = usePlaybackStore.getState().loop ? off % len : len
  return { epoch, sec: (range.start + off) / p.fps, rangeStart: range.start / p.fps, rangeEnd: range.end / p.fps }
}

/** Plays from the playhead (restarts from the range start if at its end). */
export function play(): void {
  const p = project()
  if (!p) return
  const mode = usePlaybackStore.getState().mode
  if (mode === 'play') return
  if (mode === 'short') stop()
  if (!hasFrames(p)) {
    toast('Nothing to play yet')
    return
  }
  const loop = usePlaybackStore.getState().loop
  const ph = p.session.playhead
  range = loop ? shotRange(p, shotAt(p, ph).shotIndex) : { start: 0, end: projectLength(p) }
  const from = ph < range.start || ph >= range.end - 1 ? range.start : ph
  prevView = useUiStore.getState().viewMode
  begin('play', from)
}

/** Stops playback (pause keeps the playhead where it is). */
export function stop(): void {
  cancelAnimationFrame(raf)
  raf = 0
  const mode = usePlaybackStore.getState().mode
  usePlaybackStore.setState({ mode: 'idle' })
  if (mode === 'idle') {
    if (useUiStore.getState().playing) useUiStore.getState().set({ playing: false })
    return
  }
  if (mode === 'short') {
    if (project() && liveFrame >= 0) setPlayhead(liveFrame)
    useUiStore.getState().set({ playing: false, viewMode: 'live' })
  } else {
    useUiStore.getState().set({ playing: false, viewMode: prevView })
  }
  lastFrame = -1
}

export const pause = stop

export function toggle(): void {
  if (usePlaybackStore.getState().mode === 'idle') play()
  else stop()
}

export function isPlaying(): boolean {
  return usePlaybackStore.getState().mode !== 'idle'
}

/** Loop last N frames before the live slot, then return to live view. Toggles off if already running. */
export function shortPlay(): void {
  const p = project()
  if (!p) return
  if (usePlaybackStore.getState().mode !== 'idle') {
    const wasShort = usePlaybackStore.getState().mode === 'short'
    stop()
    if (wasShort) return
  }
  const sp = shortPlayRange(p, useUiStore.getState().shortPlayFrames)
  if (sp.range.end <= sp.range.start) {
    toast('No frames before the live slot')
    return
  }
  liveFrame = sp.live
  // With loop on, the live frame is part of the cycle (shown as live view for one frame).
  range = { start: sp.range.start, end: sp.live + 1 }
  if (!usePlaybackStore.getState().loop) range = sp.range
  begin('short', sp.range.start)
}

/** Moves the playhead one frame (or more) and shows that frame. */
export function stepFrame(delta: number): void {
  if (isPlaying()) stop()
  const p = project()
  if (!p) return
  const total = projectLength(p)
  const next = Math.max(0, Math.min(total, p.session.playhead + delta))
  setPlayhead(next)
  showPlayhead()
}

/** Jumps to the start of the previous / next shot (and makes it active). */
export function jumpShot(delta: number): void {
  if (isPlaying()) stop()
  const p = project()
  if (!p) return
  const { shotIndex, inShot } = shotAt(p, p.session.playhead)
  // "Previous" from inside a shot goes to that shot's start first.
  const target = delta < 0 && inShot > 0 ? shotIndex : shotIndex + delta
  const s = p.shots[Math.max(0, Math.min(p.shots.length - 1, target))]
  if (s) setActiveShot(s.id)
}

export function goStart(): void {
  if (isPlaying()) stop()
  if (!project()) return
  setPlayhead(0)
  showPlayhead()
}

export function goEnd(): void {
  if (isPlaying()) stop()
  const p = project()
  if (!p) return
  setPlayhead(Math.max(0, projectLength(p) - 1))
  showPlayhead()
}

/** Registers playback hotkeys. Mount once (TransportBar does). */
export function usePlaybackHotkeys(): void {
  useHotkey('Space', 'Play / pause', () => toggle())
  useHotkey('ArrowLeft', 'Previous frame', () => stepFrame(-1), true)
  useHotkey('ArrowRight', 'Next frame', () => stepFrame(1), true)
  useHotkey('Shift+ArrowLeft', 'Previous shot', () => jumpShot(-1))
  useHotkey('Shift+ArrowRight', 'Next shot', () => jumpShot(1))
  useHotkey('Home', 'Go to start', () => goStart())
  useHotkey('End', 'Go to end', () => goEnd())
  useHotkey('Numpad0', 'Short play (last N + live)', () => shortPlay())
  useHotkey('Digit0', 'Short play (last N + live)', () => shortPlay())
}

// Stop playback when the project closes.
useProjectStore.subscribe((s, prev) => {
  if (!s.project && prev.project && isPlaying()) stop()
})
