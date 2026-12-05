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

export interface OnionLayer {
  assetId: Id
  /** 'auto' = one of the last N frames; 'pinned' = chosen manually. */
  source: 'auto' | 'pinned'
  /** 0 = most recent auto frame; pinned layers use their pin order. */
  order: number
  /** Color of the track the asset was captured into (for tint mode). */
  color: string
}

/**
 * Onion skin layers for the live view:
 * last N frames of the active track before the insert point + every pinned asset.
 */
export function onionLayers(p: Project): OnionLayer[] {
  const { onion } = p.session
  if (!onion.enabled) return []
  const track = activeTrack(p)
  const end = p.session.insertIndex ?? track.frames.length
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
