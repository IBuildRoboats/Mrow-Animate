/**
 * Playback engine: requestAnimationFrame clock at project fps over the project timeline.
 *
 * - play / pause / toggle: plays from the playhead. With an In / Out play range (session.playRange) it plays that
 *   range: looping when Loop is on, stopping at Out otherwise. Without one, Loop on = loop the shot under the
 *   playhead, loop off = play to the end of the project and stop.
 * - shortPlay (N = `uiStore.shortPlayFrames`): with the playhead on the live slot of the active track, plays the
 *   last N frames before it, then returns to live view (loop on: repeats N frames + one frame of live view).
 *   With the playhead anywhere else, plays the N frames from the playhead and puts the playhead back there.
 * - While playing, `uiStore.playing` is true and the viewer shows frames (viewMode 'frame');
 *   the previous view mode is restored on stop (short play to the live slot always returns to 'live').
 */
import { create } from 'zustand'
import type { Project } from '@shared/project'
import { projectLength, shotLength, shotStarts } from '@shared/project'
import { useHotkey } from '@/app/hotkeys'
import { mutateSession, useProjectStore } from './projectStore'
import { activeShot, captureSlot, shotAt } from './selectors'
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
  const slot = captureSlot(p)
  return slot.shotStart + slot.start
}

/** Short-play range: last `n` frames before the live slot (never crossing into the previous shot). */
export function shortPlayRange(p: Project, n: number): { range: PlayRange; live: number } {
  const live = liveSlotFrame(p)
  const shotStart = shotStarts(p)[p.shots.indexOf(activeShot(p))] ?? 0
  return { range: { start: Math.max(shotStart, live - Math.max(1, Math.round(n))), end: live }, live }
}

/**
 * Short play from a playhead away from the live slot: the `n` frames starting at the playhead (never crossing into
 * the next shot). Null when the playhead is on the live slot (short play then leads up to live) or nothing follows it.
 */
export function shortPlayForwardRange(p: Project, n: number): PlayRange | null {
  const ph = p.session.playhead
  if (ph === liveSlotFrame(p)) return null
  const shot = shotRange(p, shotAt(p, ph).shotIndex)
  const end = Math.min(shot.end, ph + Math.max(1, Math.round(n)))
  return end > ph ? { start: ph, end } : null
}

// ---------------------------------------------------------------- In / Out play range

/** A usable play range (whole frames, at least one frame long), or null. */
export function cleanRange(r: PlayRange | null | undefined): PlayRange | null {
  if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.end)) return null
  const start = Math.max(0, Math.round(r.start))
  const end = Math.round(r.end)
  return end > start ? { start, end } : null
}

/**
 * Range after setting In at project frame `frame` (that frame is the first one played). An Out at or before it
 * moves to the end of the project (at least one frame after In).
 */
export function rangeWithIn(r: PlayRange | null, frame: number, total: number): PlayRange {
  const start = Math.max(0, Math.round(frame))
  const end = r && r.end > start ? r.end : Math.max(start + 1, total)
  return { start, end }
}

/**
 * Range after setting Out at project frame `frame` (that frame is the last one played, so `end` = frame + 1).
 * An In after it moves back to the start of the project.
 */
export function rangeWithOut(r: PlayRange | null, frame: number): PlayRange {
  const end = Math.max(1, Math.round(frame) + 1)
  const start = r && r.start < end ? r.start : 0
  return { start, end }
}

/** The session's play range, if any. */
export function sessionRange(p: Project): PlayRange | null {
  return cleanRange(p.session.playRange)
}

/** What Space plays: the In / Out range when set, else the shot under the playhead (loop) or the whole project. */
export function playRangeFor(p: Project, loop: boolean): PlayRange {
  const r = sessionRange(p)
  if (r) return r
  return loop ? shotRange(p, shotAt(p, p.session.playhead).shotIndex) : { start: 0, end: projectLength(p) }
}

/** Sets (or clears, with null) the In / Out range. Not undoable (session state). */
export function setPlayRange(r: PlayRange | null): void {
  const next = cleanRange(r)
  mutateSession((d) => {
    const cur = d.session.playRange
    if (cur && next && cur.start === next.start && cur.end === next.end) return
    if (!cur && !next) return
    d.session.playRange = next
  })
}

export function setPlayIn(frame: number): void {
  const p = project()
  if (p) setPlayRange(rangeWithIn(sessionRange(p), frame, projectLength(p)))
}

export function setPlayOut(frame: number): void {
  const p = project()
  if (p) setPlayRange(rangeWithOut(sessionRange(p), frame))
}

export function clearPlayRange(): void {
  setPlayRange(null)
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
/** Short play from the playhead: where the playhead returns on stop (-1 = short play leads up to live). */
let shortReturn = -1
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
    if (mode === 'short' && shortReturn < 0) {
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
  range = playRangeFor(p, loop)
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
  if (mode === 'short' && shortReturn >= 0) {
    if (project()) setPlayhead(shortReturn)
    useUiStore.getState().set({ playing: false, viewMode: prevView })
  } else if (mode === 'short') {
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

/**
 * Playhead on the live slot: plays the last N frames before it, then returns to live view.
 * Playhead elsewhere: plays the N frames from the playhead, then returns the playhead there.
 * Loop on repeats. Toggles off if already running.
 */
export function shortPlay(): void {
  let p = project()
  if (!p) return
  if (usePlaybackStore.getState().mode !== 'idle') {
    const wasShort = usePlaybackStore.getState().mode === 'short'
    stop()
    if (wasShort) return
    p = project()
    if (!p) return
  }
  const n = useUiStore.getState().shortPlayFrames
  const fwd = shortPlayForwardRange(p, n)
  if (fwd) {
    shortReturn = fwd.start
    liveFrame = -1
    range = fwd
    prevView = useUiStore.getState().viewMode
    begin('short', fwd.start)
    return
  }
  shortReturn = -1
  const sp = shortPlayRange(p, n)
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
  useHotkey('Numpad0', 'Short play (N frames from the playhead, or last N + live)', () => shortPlay())
  useHotkey('Digit0', 'Short play (N frames from the playhead, or last N + live)', () => shortPlay())
  // Plain I (insert) and O (onion) are taken, so In / Out use Alt.
  useHotkey('Alt+KeyI', 'Set play range In at the playhead', () => setPlayIn(project()?.session.playhead ?? 0))
  useHotkey('Alt+KeyO', 'Set play range Out at the playhead', () => setPlayOut(project()?.session.playhead ?? 0))
  useHotkey('Alt+KeyX', 'Clear the play range', () => clearPlayRange())
}

// Stop playback when the project closes.
useProjectStore.subscribe((s, prev) => {
  if (!s.project && prev.project && isPlaying()) stop()
})
