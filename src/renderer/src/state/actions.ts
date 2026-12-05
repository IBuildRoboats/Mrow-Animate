/** Core project actions shared by several panels. Panel-specific edit ops live next to their panel. */
import { current, type Draft } from 'immer'
import { scaleSplits } from '@shared/splits'
import type { FrameAsset, GuideSettings, Id, OnionSettings, Project, Shot } from '@shared/project'
import { shotStarts } from '@shared/project'
import { newId, newShot, newTrack } from '@shared/factory'
import { mutate, mutateSession, getProject } from './projectStore'
import { activeShot } from './selectors'
import { useUiStore } from './uiStore'

function draftShot(d: Draft<Project>, shotId: Id): Draft<Shot> | undefined {
  return d.shots.find((s) => s.id === shotId)
}

export function setActiveShot(shotId: Id): void {
  mutateSession((d) => {
    const shot = draftShot(d, shotId)
    if (!shot) return
    d.session.activeShotId = shotId
    if (!shot.tracks.some((t) => t.id === d.session.activeTrackId)) d.session.activeTrackId = shot.tracks[0]?.id ?? null
    d.session.insertIndex = null
    const starts = shotStarts(d as Project)
    const si = d.shots.findIndex((s) => s.id === shotId)
    d.session.playhead = starts[si] ?? 0
  })
}

export function setActiveTrack(trackId: Id): void {
  mutateSession((d) => {
    for (const s of d.shots) {
      if (s.tracks.some((t) => t.id === trackId)) {
        d.session.activeShotId = s.id
        d.session.activeTrackId = trackId
        d.session.insertIndex = null
      }
    }
  })
}

export function setPlayhead(frame: number): void {
  mutateSession((d) => {
    d.session.playhead = Math.max(0, Math.round(frame))
  })
}

/** Next capture goes before this index in the active track (null = append). */
export function setInsertIndex(index: number | null): void {
  mutateSession((d) => {
    d.session.insertIndex = index
  })
}

export function updateOnion(patch: Partial<OnionSettings>): void {
  mutateSession((d) => {
    Object.assign(d.session.onion, patch)
  })
}

/** Pin/unpin an asset as an onion skin (works from timeline frames and the library). */
export function togglePinnedOnion(assetId: Id): void {
  mutateSession((d) => {
    const pins = d.session.onion.pinned
    const i = pins.indexOf(assetId)
    if (i >= 0) pins.splice(i, 1)
    else pins.push(assetId)
    d.session.onion.enabled = true
  })
}

export function updateGuides(patch: Partial<GuideSettings>): void {
  mutateSession((d) => {
    Object.assign(d.session.guides, patch)
  })
}

export function addShot(): void {
  mutate('Add shot', (d) => {
    const shot = newShot(d.shots.length)
    d.shots.push(shot)
    d.session.activeShotId = shot.id
    d.session.activeTrackId = shot.tracks[0].id
    d.session.insertIndex = null
  })
}

export function addTrack(shotId?: Id): void {
  mutate('Add track', (d) => {
    const shot = draftShot(d, shotId ?? activeShot(getProject()).id)
    if (!shot) return
    const t = newTrack(shot.tracks.length)
    shot.tracks.push(t)
    d.session.activeTrackId = t.id
    d.session.insertIndex = null
  })
}

/** Changes fps while keeping real-time sync: holds are scaled, seconds-based items untouched. */
export function setFps(fps: number): void {
  mutate(`Frame rate ${fps}`, (d) => {
    const ratio = fps / d.fps
    if (ratio === 1) return
    for (const s of d.shots)
    {
      for (const t of s.tracks) for (const f of t.frames) f.hold = Math.max(1, Math.round(f.hold * ratio))
      s.splits = scaleSplits(current(s.splits), ratio)
    }
    d.session.playhead = Math.round(d.session.playhead * ratio)
    d.fps = fps
  })
}

export function setDefaultHold(hold: number): void {
  mutate('Default hold', (d) => {
    d.defaultHold = Math.max(1, Math.round(hold))
  })
}

/**
 * Adds a newly captured asset to the active track at the insert point.
 * If a retake target is set (uiStore.retakeTarget), the asset replaces that placement instead
 * (the old asset stays in the library). Handles auto-alternate.
 */
export function placeCapturedAsset(asset: FrameAsset): Id {
  const retake = useUiStore.getState().retakeTarget
  if (retake) {
    let replaced = false
    mutate('Retake frame', (d) => {
      d.assets[asset.id] = asset as Draft<FrameAsset>
      d.captureCounter += 1
      for (const s of d.shots)
        for (const t of s.tracks)
          for (const f of t.frames)
            if (f.id === retake) {
              f.assetId = asset.id
              replaced = true
            }
    })
    useUiStore.getState().set({ retakeTarget: null })
    if (replaced) return retake
  }
  const trackFrameId = newId()
  mutate('Capture frame', (d) => {
    d.assets[asset.id] = asset as Draft<FrameAsset>
    d.captureCounter += 1
    const shot = draftShot(d, d.session.activeShotId ?? d.shots[0].id) ?? d.shots[0]
    const track = shot.tracks.find((t) => t.id === d.session.activeTrackId) ?? shot.tracks[0]
    const at = d.session.insertIndex ?? track.frames.length
    track.frames.splice(at, 0, { id: trackFrameId, assetId: asset.id, hold: d.defaultHold })
    if (d.session.insertIndex !== null) d.session.insertIndex = at + 1

    // Move playhead to just after the new frame (= next live position).
    const starts = shotStarts(d as Project)
    const si = d.shots.indexOf(shot)
    let acc = 0
    for (let i = 0; i <= at; i++) acc += track.frames[i].hold
    d.session.playhead = starts[si] + acc

    if (d.session.autoAlternate && shot.tracks.length > 1) {
      const ti = shot.tracks.indexOf(track)
      const next = shot.tracks[(ti + 1) % shot.tracks.length]
      d.session.activeTrackId = next.id
      d.session.insertIndex = null
    }
  })
  return trackFrameId
}
