/** Read helpers / hooks over the project store. Pure, no mutations. */
import type { Id, Project, Shot, Track, TrackFrame } from '@shared/project'
import { frameStarts, shotStarts } from '@shared/project'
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

/**
 * Track frames used as onion skins for the live view:
 * last N frames of the active track before the insert point + all pinned frames.
 */
export function onionFrameIds(p: Project): Id[] {
  const { onion } = p.session
  if (!onion.enabled) return []
  const track = activeTrack(p)
  const end = p.session.insertIndex ?? track.frames.length
  const auto = onion.lastN > 0 ? track.frames.slice(Math.max(0, end - onion.lastN), end).map((f) => f.id) : []
  const out = [...auto]
  for (const id of onion.pinned) if (!out.includes(id)) out.push(id)
  return out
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
