/**
 * Audio scrubbing: while playback is idle, every playhead move (ruler drag, timeline click, ←/→, Home/End…)
 * plays the sound under the new frame for about one frame (scrubLength), with short fades so it doesn't click.
 *
 * Only one snippet ("voice") sounds at a time: a new move fades the previous one out in a few ms and replaces it,
 * and moves closer together than MIN_GAP_MS collapse into one snippet of the latest frame, so a fast drag stays
 * responsive instead of queueing sound. Lanes mix like playback (muted / 0% lanes are skipped, lane volume
 * applies) into the same master chain (audioOutput: limiter + meter). Files that aren't decoded yet are silent
 * rather than waited for (readyBuffer starts the decode). Off while playing: audioPlayback.ts plays then.
 */
import type { Project } from '@shared/project'
import { useProjectStore } from '@/state/projectStore'
import { usePlaybackStore } from '@/state/playback'
import { usePrefsStore } from '@/state/prefsStore'
import { useCameraStore } from '@/state/cameraStore'
import { audioContext, audioOutput, readyBuffer } from './audioBuffers'
import { scrubLength, scrubSlices } from './scrubSlices'

/** Fade in / out (seconds): long enough to avoid clicks, short enough that one frame is still mostly sound. */
const FADE = 0.005
/** Scheduling lead so the fade-in never starts in the past. */
const LEAD = 0.005
/** Moves closer together than this (ms) play only the latest frame. */
const MIN_GAP_MS = 25

interface Voice {
  env: GainNode
  nodes: AudioNode[]
  sources: AudioBufferSourceNode[]
  disposed: boolean
}

let voice: Voice | null = null
let pending: ReturnType<typeof setTimeout> | null = null
let lastStart = -Infinity
/** Set for the rest of the current task after playback stops: the stop itself may move the playhead (short play). */
let justStopped = false
let started = 0

const project = (): Project | null => useProjectStore.getState().project

function dispose(v: Voice): void {
  if (v.disposed) return
  v.disposed = true
  for (const s of v.sources) s.disconnect()
  for (const n of v.nodes) n.disconnect()
}

/** Fades a voice out from `at` and stops it (the replacement starts on top of the fade, so there's no gap or click). */
function release(v: Voice, at: number): void {
  const g = v.env.gain
  if (typeof g.cancelAndHoldAtTime === 'function') g.cancelAndHoldAtTime(at)
  else {
    g.cancelScheduledValues(at)
    g.setValueAtTime(g.value, at)
  }
  g.linearRampToValueAtTime(0, at + FADE)
  for (const s of v.sources) {
    try {
      s.stop(at + FADE + 0.002)
    } catch {
      /* already stopped */
    }
  }
  setTimeout(() => dispose(v), FADE * 1000 + 50)
}

function silence(): void {
  if (pending) clearTimeout(pending)
  pending = null
  if (voice) release(voice, audioContext().currentTime)
  voice = null
}

function playFrame(frame: number): void {
  const p = project()
  if (!p || usePlaybackStore.getState().mode !== 'idle' || !usePrefsStore.getState().audioScrub) return
  const ctx = audioContext()
  if (ctx.state === 'suspended') void ctx.resume()
  const now = ctx.currentTime
  if (voice) release(voice, now)
  voice = null
  const len = scrubLength(p.fps)
  const slices = scrubSlices(p.audioClips, p.audioLanes, frame, p.fps, len)
  if (!slices.length) return
  const t0 = now + LEAD
  const env = ctx.createGain()
  env.gain.setValueAtTime(0, t0)
  env.gain.linearRampToValueAtTime(1, t0 + FADE)
  env.gain.setValueAtTime(1, t0 + len - FADE)
  env.gain.linearRampToValueAtTime(0, t0 + len)
  env.connect(audioOutput().input)
  const v: Voice = { env, nodes: [env], sources: [], disposed: false }
  const laneGain = new Map<string, GainNode>()
  for (const s of slices) {
    const buf = readyBuffer(s.file)
    if (!buf || s.offset >= buf.duration) continue
    let g = laneGain.get(s.laneId)
    if (!g) {
      g = ctx.createGain()
      g.gain.value = Math.max(0, p.audioLanes.find((l) => l.id === s.laneId)?.gain ?? 0)
      g.connect(env)
      laneGain.set(s.laneId, g)
      v.nodes.push(g)
    }
    const src = ctx.createBufferSource()
    src.buffer = buf
    src.connect(g)
    src.start(t0 + s.delay, s.offset, s.duration)
    v.sources.push(src)
  }
  if (!v.sources.length) {
    dispose(v)
    return
  }
  voice = v
  started++
  setTimeout(() => {
    if (voice === v) voice = null
    dispose(v)
  }, len * 1000 + 100)
}

/** Plays the frame now, or (during a fast drag) once MIN_GAP_MS has passed, replacing any snippet still waiting. */
function request(): void {
  if (pending) clearTimeout(pending)
  pending = null
  const wait = lastStart + MIN_GAP_MS - performance.now()
  const go = (): void => {
    pending = null
    lastStart = performance.now()
    const ph = project()?.session.playhead
    if (ph !== undefined) playFrame(ph)
  }
  if (wait <= 0) go()
  else pending = setTimeout(go, wait)
}

usePlaybackStore.subscribe((s, prev) => {
  if (s.mode === prev.mode) return
  silence()
  if (s.mode === 'idle') {
    justStopped = true
    queueMicrotask(() => {
      justStopped = false
    })
  }
})

useProjectStore.subscribe((s, prev) => {
  const ph = s.project?.session.playhead
  if (ph === undefined || !prev.project || s.dir !== prev.dir || ph === prev.project.session.playhead) return
  if (justStopped || usePlaybackStore.getState().mode !== 'idle' || !usePrefsStore.getState().audioScrub) return
  // A capture moves the playhead to the next live slot: that's not a scrub, stay quiet.
  if (useCameraStore.getState().capturing) return
  request()
})

usePrefsStore.subscribe((s, prev) => {
  if (prev.audioScrub && !s.audioScrub) silence()
})

/** For dev automation / diagnostics: snippets started so far, and whether one is sounding. */
export function audioScrubInfo(): { started: number; active: boolean } {
  return { started, active: !!voice }
}
