/**
 * Plays the audio lanes in sync with timeline playback (Web Audio).
 *
 * Sync strategy: the frame clock in state/playback.ts is the master (it is what the viewer shows, and it
 * also handles scrubbing, loops, short play and fps changes). Every animation frame this module compares
 * where the audio is with `playbackClock()`; when the clock restarted (play / scrub → new epoch), the clips or
 * the lane list changed, a file finished decoding, or the two drifted more than RESYNC seconds apart (loop
 * wrap, fps change, slow machine), every source is stopped and rescheduled from the clock's position. The
 * output latency of the sound card is added so you hear a frame when you see it.
 *
 * Mute and volume never reschedule: every lane with clips plays through its own gain node (muted / 0% = gain 0)
 * and changes are a short ramp on that node, so they take effect immediately, mid-playback, without a glitch.
 */
import type { AudioClip, AudioLane, Project } from '@shared/project'
import { useProjectStore } from '@/state/projectStore'
import { playbackClock, usePlaybackStore, type PlaybackClock } from '@/state/playback'
import { audioContext, audioOutput, readyBuffer } from './audioBuffers'
import './audioDrag'

/** Max audio/picture disagreement (seconds) before rescheduling. */
const RESYNC = 0.045
/** Scheduling lead so sources never start in the past. */
const LEAD = 0.03

interface Running {
  epoch: number
  lanes: AudioLane[]
  clips: AudioClip[]
  /** Context time when sources start, and the timeline position (seconds) playing at that moment. */
  ctxT0: number
  sec0: number
  latency: number
  sources: AudioBufferSourceNode[]
  gains: GainNode[]
  /** Gain node of each lane with clips (mute / volume changes ramp these, without rescheduling). */
  laneGain: Map<string, GainNode>
  /** Files not decoded yet when scheduling (reschedule once they are). */
  missing: string[]
}

let running: Running | null = null
let raf = 0

const project = (): Project | null => useProjectStore.getState().project

function stopSources(): void {
  if (!running) return
  for (const s of running.sources) {
    try {
      s.stop()
    } catch {
      /* not started */
    }
    s.disconnect()
  }
  for (const g of running.gains) g.disconnect()
  running = null
}

function schedule(p: Project, clock: PlaybackClock): void {
  stopSources()
  const ctx = audioContext()
  if (ctx.state === 'suspended') void ctx.resume()
  const latency = Math.min(0.25, (ctx.outputLatency || 0) + (ctx.baseLatency || 0))
  const ctxT0 = ctx.currentTime + LEAD
  const sec0 = clock.sec + LEAD + latency
  const r: Running = { epoch: clock.epoch, lanes: p.audioLanes, clips: p.audioClips, ctxT0, sec0, latency, sources: [], gains: [], laneGain: new Map(), missing: [] }
  for (const lane of p.audioLanes) {
    const clips = p.audioClips.filter((c) => c.laneId === lane.id && c.start + c.duration > sec0 && c.start < clock.rangeEnd)
    if (!clips.length) continue
    const gain = ctx.createGain()
    gain.gain.value = laneLevel(lane)
    gain.connect(audioOutput().input)
    r.gains.push(gain)
    r.laneGain.set(lane.id, gain)
    for (const c of clips) {
      const buf = readyBuffer(c.file)
      if (!buf) {
        r.missing.push(c.file)
        continue
      }
      const from = Math.max(sec0, c.start)
      const dur = Math.min(c.start + c.duration, clock.rangeEnd) - from
      const offset = c.offset + (from - c.start)
      if (dur <= 0.001 || offset >= buf.duration) continue
      const src = ctx.createBufferSource()
      src.buffer = buf
      src.connect(gain)
      src.start(ctxT0 + (from - sec0), offset, dur)
      r.sources.push(src)
    }
  }
  running = r
}

function loop(): void {
  raf = 0
  const p = project()
  const clock = playbackClock()
  if (!p || !clock) {
    stopSources()
    return
  }
  const r = running
  // Only mute / volume changed: ramp the running gain nodes (immediate, no rescheduling).
  if (r && r.lanes !== p.audioLanes && r.epoch === clock.epoch && r.clips === p.audioClips && sameLanes(r.lanes, p.audioLanes)) {
    const t = audioContext().currentTime
    for (const l of p.audioLanes) r.laneGain.get(l.id)?.gain.setTargetAtTime(laneLevel(l), t, 0.01)
    r.lanes = p.audioLanes
  }
  let resync = !r || r.epoch !== clock.epoch || r.lanes !== p.audioLanes || r.clips !== p.audioClips
  if (!resync && r) {
    if (r.missing.some((f) => readyBuffer(f))) resync = true
    else {
      const heard = r.sec0 + (audioContext().currentTime - r.ctxT0)
      if (Math.abs(heard - (clock.sec + r.latency)) > RESYNC) resync = true
    }
  }
  if (resync) schedule(p, clock)
  raf = requestAnimationFrame(loop)
}

/** Same lanes in the same order (only mute / volume may differ). */
function sameLanes(a: AudioLane[], b: AudioLane[]): boolean {
  return a.length === b.length && a.every((l, i) => l.id === b[i].id)
}

/** What a lane's gain node is set to: 0 when muted. */
const laneLevel = (l: AudioLane): number => (l.muted ? 0 : Math.max(0, l.gain))

function start(): void {
  if (!raf) raf = requestAnimationFrame(loop)
}

function stop(): void {
  cancelAnimationFrame(raf)
  raf = 0
  stopSources()
}

usePlaybackStore.subscribe((s, prev) => {
  if (s.mode === prev.mode) return
  if (s.mode === 'idle') stop()
  else {
    stopSources()
    start()
  }
})

// Decode placed files ahead of time so playback starts with sound.
useProjectStore.subscribe((s, prev) => {
  const clips = s.project?.audioClips
  if (!clips || (clips === prev.project?.audioClips && s.dir === prev.dir)) return
  for (const c of clips) readyBuffer(c.file)
})

/** For dev automation / diagnostics: number of sources scheduled right now. */
export function audioPlaybackInfo(): { sources: number; missing: number; latency: number } {
  return { sources: running?.sources.length ?? 0, missing: running?.missing.length ?? 0, latency: running?.latency ?? 0 }
}
