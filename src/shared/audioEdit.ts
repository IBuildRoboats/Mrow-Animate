/**
 * Audio clip editing on the timeline (pure, unit-tested): move, trim either edge, slip the audio inside a
 * clip, razor-cut. Times are seconds; the UI snaps every edge it moves to a frame boundary.
 */
import type { AudioClip, Id } from './project'
import { clipsOverlap } from './audio'

const EPS = 1e-6

/** True if [start, start + duration) on `laneId` is clear of every clip except `ignoreId`. */
export function laneFree(clips: Pick<AudioClip, 'id' | 'laneId' | 'start' | 'duration'>[], laneId: Id, start: number, duration: number, ignoreId?: Id): boolean {
  return !clips.some((c) => c.id !== ignoreId && c.laneId === laneId && clipsOverlap(c, { start, duration }))
}

/** Free space around a clip on its lane: end of the clip before it and start of the clip after it. */
export function neighbourLimits(clips: Pick<AudioClip, 'id' | 'laneId' | 'start' | 'duration'>[], clip: Pick<AudioClip, 'id' | 'laneId' | 'start' | 'duration'>): { minStart: number; maxEnd: number } {
  let minStart = 0
  let maxEnd = Infinity
  for (const c of clips) {
    if (c.id === clip.id || c.laneId !== clip.laneId) continue
    const end = c.start + c.duration
    if (end <= clip.start + EPS) minStart = Math.max(minStart, end)
    else if (c.start >= clip.start + clip.duration - EPS) maxEnd = Math.min(maxEnd, c.start)
  }
  return { minStart, maxEnd }
}

export interface TrimLimits {
  /** Earliest the clip may start (previous clip's end, or 0). */
  minStart: number
  /** Latest the clip may end (next clip's start, or Infinity). */
  maxEnd: number
  /** Length of the source audio; null = unknown (the clip can't be extended past its current audio). */
  sourceDuration: number | null
  /** Shortest clip allowed (one frame). */
  minDuration: number
}

/**
 * Moves one edge of a clip to `edgeTime` (seconds on the timeline), clamped so the clip keeps at least
 * `minDuration`, stays inside its source audio and doesn't run into its neighbours. The audio under the
 * edge that doesn't move stays where it is.
 */
export function trimClip(c: Pick<AudioClip, 'start' | 'offset' | 'duration'>, edge: 'start' | 'end', edgeTime: number, lim: TrimLimits): { start: number; offset: number; duration: number } {
  const end = c.start + c.duration
  if (edge === 'start') {
    // The source audio starts at c.start - c.offset on the timeline; the clip can't begin before it.
    const earliest = Math.max(lim.minStart, c.start - c.offset, 0)
    const start = Math.min(Math.max(edgeTime, earliest), end - lim.minDuration)
    return { start, offset: c.offset + (start - c.start), duration: end - start }
  }
  const sourceEnd = lim.sourceDuration == null ? end : c.start - c.offset + lim.sourceDuration
  const latest = Math.min(lim.maxEnd, Math.max(sourceEnd, end))
  const newEnd = Math.max(Math.min(edgeTime, latest), c.start + lim.minDuration)
  return { start: c.start, offset: c.offset, duration: newEnd - c.start }
}

/**
 * Slips the audio inside a clip: the clip stays put, its content moves by `shift` seconds (positive = the
 * audio moves later, so an earlier part of the file plays). Clamped to the source audio.
 */
export function slipClip(c: Pick<AudioClip, 'offset' | 'duration'>, shift: number, sourceDuration: number): number {
  const maxOffset = Math.max(0, sourceDuration - c.duration)
  return Math.min(Math.max(c.offset - shift, 0), maxOffset)
}

/** Razor: splits a clip at `at` (seconds on the timeline). Null if `at` isn't inside the clip. */
export function splitClip<C extends AudioClip>(c: C, at: number, newId: Id): [C, C] | null {
  if (at <= c.start + EPS || at >= c.start + c.duration - EPS) return null
  const left = { ...c, duration: at - c.start }
  const right = { ...c, id: newId, start: at, offset: c.offset + (at - c.start), duration: c.start + c.duration - at }
  return [left, right]
}
