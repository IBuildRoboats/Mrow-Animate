/** Pure helpers for audio scrubbing (audioScrub.ts): what to play for one project frame. No Web Audio here. */
import type { AudioClip, AudioLane } from '@shared/project'

/** Shortest / longest scrub snippet (seconds): one frame, but long enough to hear at 24 fps and short when dragging. */
export const SCRUB_MIN = 0.06
export const SCRUB_MAX = 0.15

/** How long a scrub snippet lasts at this frame rate: about one frame, clamped to SCRUB_MIN..SCRUB_MAX. */
export function scrubLength(fps: number): number {
  const frame = fps > 0 && Number.isFinite(fps) ? 1 / fps : SCRUB_MAX
  return Math.min(SCRUB_MAX, Math.max(SCRUB_MIN, frame))
}

export interface ScrubSlice {
  laneId: string
  file: string
  /** Seconds after the snippet starts that this slice begins (a clip can start inside the window). */
  delay: number
  /** Offset into the source file, seconds. */
  offset: number
  duration: number
}

/**
 * The audible pieces of the clips inside [frame / fps, + len): one per clip that overlaps the window, on lanes
 * that aren't muted or at 0 volume (the same lanes playback would hear).
 */
export function scrubSlices(clips: AudioClip[], lanes: AudioLane[], frame: number, fps: number, len: number): ScrubSlice[] {
  if (!(fps > 0) || !(len > 0)) return []
  const audible = new Set(lanes.filter((l) => !l.muted && l.gain > 0).map((l) => l.id))
  const from = frame / fps
  const to = from + len
  const out: ScrubSlice[] = []
  for (const c of clips) {
    if (!audible.has(c.laneId)) continue
    const a = Math.max(from, c.start)
    const b = Math.min(to, c.start + c.duration)
    // Sub-millisecond overlaps are float noise at clip edges, not sound.
    if (b - a <= 0.001) continue
    out.push({ laneId: c.laneId, file: c.file, delay: a - from, offset: c.offset + (a - c.start), duration: b - a })
  }
  return out
}
