/** Pure layout math for the timeline (no React). */
import type { FrameAsset, Id, Shot, Track } from '@shared/project'
import { shotLength, trackLength } from '@shared/project'

/** Width of the sticky lane-header column. */
export const HEADER_W = 132
export const SHOTS_H = 20
export const RULER_H = 22
export const VIDEO_LANE_H = 52
export const SB_LANE_H = 34
export const AUDIO_LANE_H = 32
/** Extra room after the last frame so the LIVE slot and drops at the end stay reachable. */
export const TAIL_PX = 320
/** Empty timeline kept to the right of everything (content, or the furthest point scrolled to): the
 *  scrollable area grows as you scroll into it, so the timeline feels endless. */
export const SCROLL_PAD = 2400
export const PPF_MIN = 3
export const PPF_MAX = 80
export const PPF_DEFAULT = 38

/** Custom drag MIME types. */
export const MIME_FRAMES = 'application/x-mrow-frames'
export const MIME_ASSETS = 'application/x-mrow-assets'

export interface CellModel {
  id: Id
  assetId: Id
  hold: number
  /** Project frame where this placement starts. */
  start: number
  shotIndex: number
  trackId: Id
  frameIndex: number
  locked: boolean
}

export interface RunModel {
  key: string
  start: number
  end: number
  name: string
  color: string
}

export interface SegmentModel {
  shotIndex: number
  shotStart: number
  shotLen: number
  trackId: Id | null
  trackLen: number
  locked: boolean
  visible: boolean
}

export interface LaneModel {
  index: number
  cells: CellModel[]
  /** Consecutive frames shot with the same preset (bar + name drawn once per run). */
  runs: RunModel[]
  /** One per shot: the track at this lane index in that shot (or null if the shot has fewer tracks). */
  segments: SegmentModel[]
}

export function laneCountOf(shots: Shot[]): number {
  return Math.max(1, ...shots.map((s) => s.tracks.length))
}

export function buildLanes(shots: Shot[], assets: Record<Id, FrameAsset>, starts: number[]): LaneModel[] {
  const n = laneCountOf(shots)
  const lanes: LaneModel[] = []
  for (let li = 0; li < n; li++) {
    const cells: CellModel[] = []
    const runs: RunModel[] = []
    const segments: SegmentModel[] = []
    shots.forEach((shot, si) => {
      const track: Track | undefined = shot.tracks[li]
      const shotStart = starts[si] ?? 0
      segments.push({
        shotIndex: si,
        shotStart,
        shotLen: shotLength(shot),
        trackId: track?.id ?? null,
        trackLen: track ? trackLength(track) : 0,
        locked: track?.locked ?? false,
        visible: track?.visible ?? true
      })
      if (!track) return
      let acc = 0
      let run: RunModel | null = null
      track.frames.forEach((f, fi) => {
        const start = shotStart + acc
        cells.push({ id: f.id, assetId: f.assetId, hold: f.hold, start, shotIndex: si, trackId: track.id, frameIndex: fi, locked: track.locked })
        const pr = assets[f.assetId]?.preset
        const key = pr ? `${pr.id ?? ''}|${pr.name}|${pr.color}` : null
        if (key && run && run.key === key && run.end === start) run.end = start + f.hold
        else {
          run = key && pr ? { key, start, end: start + f.hold, name: pr.name, color: pr.color } : null
          if (run) runs.push(run)
        }
        acc += f.hold
      })
    })
    lanes.push({ index: li, cells, runs, segments })
  }
  return lanes
}

/** Items (sorted, non-overlapping) intersecting [from, to) frames. */
export function sliceVisible<T extends { start: number }>(items: T[], endOf: (t: T) => number, from: number, to: number): T[] {
  let lo = 0
  let hi = items.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (endOf(items[mid]) <= from) lo = mid + 1
    else hi = mid
  }
  const out: T[] = []
  for (let i = lo; i < items.length && items[i].start < to; i++) out.push(items[i])
  return out
}

/** Insertion index in a track for a drop at `inShot` (fractional shot frames): before the frame whose middle is right of it. */
export function dropIndex(track: Track, inShot: number): number {
  let acc = 0
  for (let i = 0; i < track.frames.length; i++) {
    const h = track.frames[i].hold
    if (inShot < acc + h / 2) return i
    acc += h
  }
  return track.frames.length
}

/** Shot-relative start frame of the slot before `index` (index == length → track end). */
export function indexStart(track: Track, index: number): number {
  let acc = 0
  for (let i = 0; i < Math.min(index, track.frames.length); i++) acc += track.frames[i].hold
  return acc
}

/** Shot containing a project frame (frames past the end belong to the last shot). */
export function shotIndexAt(starts: number[], frame: number): number {
  for (let i = starts.length - 1; i >= 0; i--) if (frame >= starts[i]) return i
  return 0
}

const STEPS = [1, 2, 4, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000]

/** Ruler label step (frames) so labels are at least `minPx` apart. */
export function rulerStep(ppf: number, minPx = 90): number {
  return STEPS.find((s) => s * ppf >= minPx) ?? STEPS[STEPS.length - 1]
}

/** Frame window to render for a scroll position (quantized so small scrolls don't re-render lanes). */
export function visibleWindow(scrollLeft: number, viewW: number, ppf: number, chunk = 32): { from: number; to: number } {
  const margin = Math.max(200, viewW * 0.5)
  const from = Math.max(0, Math.floor((scrollLeft - HEADER_W - margin) / ppf))
  const to = Math.ceil((scrollLeft + viewW + margin) / ppf)
  return { from: Math.floor(from / chunk) * chunk, to: Math.ceil(to / chunk) * chunk }
}

/**
 * Width (px) of the scrollable lane bodies: the content (frames + tail), or the furthest frame the view has
 * reached, whichever is further, plus SCROLL_PAD of empty timeline. `reach` only grows (see `reachAfter`), so
 * scrolling toward the right edge keeps extending it.
 */
export function scrollExtent(contentFrames: number, reachFrames: number, ppf: number): number {
  return Math.ceil(Math.max(contentFrames * ppf + TAIL_PX, reachFrames * ppf) + SCROLL_PAD)
}

/** Furthest frame reached after showing [from, to) (monotonic, quantized so it changes rarely). */
export function reachAfter(prev: number, to: number, chunk = 64): number {
  return Math.max(prev, Math.ceil(to / chunk) * chunk)
}

/** Frame under a body x (px from the lane start). Unbounded on the right: frames past the content exist too. */
export function frameAtX(x: number, ppf: number): number {
  return Math.max(0, Math.floor(x / ppf))
}

/** Nearest frame boundary to a body x (markers sit on frame boundaries). */
export function boundaryAtX(x: number, ppf: number): number {
  return Math.max(0, Math.round(x / ppf))
}

/** Marker time (seconds) → project frame (0-based), and back. */
export function timeToFrame(time: number, fps: number): number {
  return Math.max(0, Math.round(time * fps))
}
export function frameToTime(frame: number, fps: number): number {
  return Math.max(0, Math.round(frame)) / fps
}

export interface TickModel {
  frame: number
  /** Ruler label: 1-based frame number within its shot. */
  label: number
  /** First frame of a shot. */
  major: boolean
}

/**
 * Ruler ticks in [from, to] frames. Frames are numbered 1-based within each shot; the last shot's numbering
 * continues past the end of the content (the timeline is endless). Labels land on multiples of `step`.
 */
export function rulerTicks(starts: number[], lens: number[], from: number, to: number, step: number): TickModel[] {
  const out: TickModel[] = []
  const n = Math.max(1, starts.length)
  for (let si = 0; si < n; si++) {
    const s0 = starts[si] ?? 0
    const last = si === n - 1
    const len = last ? Infinity : (lens[si] ?? 0)
    if (s0 + len <= from || s0 > to) continue
    const k0 = Math.max(0, from - s0)
    const k1 = Math.min(len - 1, to - s0)
    if (k0 === 0) out.push({ frame: s0, label: 1, major: true })
    const first = Math.max(step - 1, Math.ceil((k0 + 1) / step) * step - 1)
    for (let k = first; k <= k1; k += step) if (k !== 0) out.push({ frame: s0 + k, label: k + 1, major: false })
  }
  return out
}

/** Where a project frame falls: shot index and 1-based frame number in that shot (as the ruler shows it). */
export function frameInShot(starts: number[], frame: number): { shotIndex: number; number: number } {
  const shotIndex = shotIndexAt(starts, frame)
  return { shotIndex, number: frame - (starts[shotIndex] ?? 0) + 1 }
}

/** "90", or "S2 · 5" when there are several shots (the ruler restarts its numbering per shot). */
export function frameReadout(starts: number[], frame: number): string {
  const { shotIndex, number } = frameInShot(starts, frame)
  return starts.length > 1 ? `S${shotIndex + 1} · ${number}` : String(number)
}

export function clampPpf(v: number): number {
  return Math.max(PPF_MIN, Math.min(PPF_MAX, v))
}

/** Short preset label for small spaces ("Key Light Warm" → "KLW", "Night Blue" → "Night"). */
export function presetShort(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length >= 3) return words.map((w) => w[0].toUpperCase()).join('').slice(0, 4)
  return (words[0] ?? '').slice(0, 6)
}
