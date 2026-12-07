/** Read helpers / hooks over the project store. Pure, no mutations. */
import type { Id, Project, Shot, Track, TrackFrame } from '@shared/project'
import { frameIndexAt, frameStarts, shotLength, shotStarts, trackLength } from '@shared/project'
import { useProjectStore } from './projectStore'

export function useProject(): Project {
  const p = useProjectStore((s) => s.project)
  if (!p) throw new Error('No project open')
  return p
}

export function activeShot(p: Project): Shot {
  return p.shots.find((s) => s.id === p.session.activeShotId) ?? p.shots[0]
}

export function activeTrack(p: Project): Track {
  const shot = activeShot(p)
  return shot.tracks.find((t) => t.id === p.session.activeTrackId) ?? shot.tracks[0]
}

export function useActiveShot(): Shot {
  return activeShot(useProject())
}

export function useActiveTrack(): Track {
  return activeTrack(useProject())
}

export interface FrameLocation {
  shot: Shot
  shotIndex: number
  track: Track
  trackIndex: number
  frame: TrackFrame
  frameIndex: number
  /** Start of this frame on the project timeline (project frames). */
  start: number
}

/** Finds a track frame anywhere in the project. */
export function locateFrame(p: Project, trackFrameId: Id): FrameLocation | null {
  const starts = shotStarts(p)
  for (let si = 0; si < p.shots.length; si++) {
    const shot = p.shots[si]
    for (let ti = 0; ti < shot.tracks.length; ti++) {
      const track = shot.tracks[ti]
      const fi = track.frames.findIndex((f) => f.id === trackFrameId)
      if (fi >= 0) {
        return {
          shot,
          shotIndex: si,
          track,
          trackIndex: ti,
          frame: track.frames[fi],
          frameIndex: fi,
          start: starts[si] + frameStarts(track)[fi]
        }
      }
    }
  }
  return null
}

/** Which shot contains a project-timeline frame, and the frame offset inside it. */
export function shotAt(p: Project, projectFrame: number): { shotIndex: number; inShot: number } {
  const starts = shotStarts(p)
  for (let i = starts.length - 1; i >= 0; i--) {
    if (projectFrame >= starts[i]) return { shotIndex: i, inShot: projectFrame - starts[i] }
  }
  return { shotIndex: 0, inShot: 0 }
}

export interface OnionLayer {
  assetId: Id
  /** 'auto' = one of the last N frames; 'pinned' = chosen manually. */
  source: 'auto' | 'pinned'
  /** 0 = most recent auto frame; pinned layers use their pin order. */
  order: number
  /** Color of the track the asset was captured into (for tint mode). */
  color: string
}

export interface CaptureSlot {
  shotIndex: number
  /** Start of the active shot on the project timeline. */
  shotStart: number
  track: Track
  /** Index in the track the new frame gets. */
  index: number
  /** Shot frame where the new frame starts. */
  start: number
  /**
   * 'insert' = before the frame at session.insertIndex (it and later frames make room);
   * 'place' = in empty space at the playhead (a gap, or past the end of the track);
   * 'append' = right after the last frame;
   * 'end' = at the end of the shot (after its longest track), with the playhead parked on the boundary to the
   *   next shot (the shot bar's + button). The shots after it move right as it grows.
   */
  mode: 'insert' | 'place' | 'append' | 'end'
}

/**
 * Where the next capture lands in the active track:
 * 1. an insert point (session.insertIndex) wins: right before that frame;
 * 2. else, when the playhead is in the active shot on empty space of the track (a gap, or anywhere past its end),
 *    exactly at the playhead;
 * 3. else, when the playhead sits exactly on the start of the next shot (= the end of the active shot, see the
 *    shot bar's + button), at the end of the active shot;
 * 4. else (the playhead is on one of the track's frames, or in another shot) after the track's last frame.
 * Captures fill a gap left to right (see actions.placeCapturedAsset); the timeline's LIVE slot shows this spot.
 */
export function captureSlot(p: Project): CaptureSlot {
  const shot = activeShot(p)
  const track = activeTrack(p)
  const shotIndex = Math.max(0, p.shots.indexOf(shot))
  const shotStart = shotStarts(p)[shotIndex] ?? 0
  const n = track.frames.length
  const starts = frameStarts(track)
  const base = { shotIndex, shotStart, track }
  const ins = p.session.insertIndex
  if (ins != null && ins >= 0 && ins < n) return { ...base, index: ins, start: starts[ins], mode: 'insert' }
  const at = typeof p.session.playhead === 'number' ? shotAt(p, p.session.playhead) : null
  if (at && at.shotIndex === shotIndex && frameIndexAt(track, at.inShot) < 0) {
    let index = 0
    while (index < n && starts[index] < at.inShot) index++
    return { ...base, index, start: at.inShot, mode: 'place' }
  }
  if (at && at.shotIndex === shotIndex + 1 && at.inShot === 0)
    return { ...base, index: n, start: Math.max(trackLength(track), shotLength(shot)), mode: 'end' }
  return { ...base, index: n, start: trackLength(track), mode: 'append' }
}

/**
 * Onion skin layers for the live view:
 * last N frames of the active track before where the next capture lands (gaps skipped) + every pinned asset.
 */
export function onionLayers(p: Project): OnionLayer[] {
  // (UI callers pass a pseudo project without a playhead whose insertIndex is captureSlot(p).index.)
  const { onion } = p.session
  if (!onion.enabled) return []
  const track = activeTrack(p)
  const end = captureSlot(p).index
  const out: OnionLayer[] = []
  if (onion.lastN > 0) {
    const auto = track.frames.slice(Math.max(0, end - onion.lastN), end).reverse()
    auto.forEach((f, i) => out.push({ assetId: f.assetId, source: 'auto', order: i, color: track.color }))
  }
  onion.pinned.forEach((assetId, i) => {
    if (out.some((l) => l.assetId === assetId) || !p.assets[assetId]) return
    out.push({ assetId, source: 'pinned', order: i, color: assetTrackColor(p, assetId) })
  })
  return out
}

/**
 * Onion layers shown over a captured frame (viewer not on live view, not playing): the pinned frames only.
 * The frame being viewed itself is skipped (it would just blend with itself).
 */
export function pinnedOnionLayers(p: Project, shownAssetIds: Id[] = []): OnionLayer[] {
  const { onion } = p.session
  if (!onion.enabled) return []
  const out: OnionLayer[] = []
  onion.pinned.forEach((assetId, i) => {
    if (!p.assets[assetId] || shownAssetIds.includes(assetId) || out.some((l) => l.assetId === assetId)) return
    out.push({ assetId, source: 'pinned', order: i, color: assetTrackColor(p, assetId) })
  })
  return out
}

/** Color of the track an asset was originally captured into (falls back to accent-ish grey). */
export function assetTrackColor(p: Project, assetId: Id): string {
  const a = p.assets[assetId]
  const shot = p.shots.find((s) => s.id === a?.originShotId)
  const t = a?.originTrackIndex != null ? shot?.tracks[a.originTrackIndex] : undefined
  return t?.color ?? '#9aa0a6'
}

export function secondsToFrames(p: Project, sec: number): number {
  return Math.round(sec * p.fps)
}

export function framesToSeconds(p: Project, frames: number): number {
  return frames / p.fps
}

export function formatTimecode(frames: number, fps: number): string {
  const totalSec = Math.floor(frames / fps)
  const ff = Math.floor(frames % fps)
  const ss = totalSec % 60
  const mm = Math.floor(totalSec / 60) % 60
  const hh = Math.floor(totalSec / 3600)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`
}
