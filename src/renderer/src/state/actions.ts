/** Core project actions shared by several panels. Panel-specific edit ops live next to their panel. */
import { current, type Draft } from 'immer'
import { scaleSplits } from '@shared/splits'
import type { DeflickerSettings } from '@shared/deflicker'
import type { CaptureStyle, FrameAsset, GuideSettings, Id, OnionSettings, Project, Shot, Track } from '@shared/project'
import { frameStarts, gapOf, shotLength, shotStarts } from '@shared/project'
import { insertBlock, setGap } from '@shared/trackGaps'
import { newId, newShot, newTrack, syncTrackLanes } from '@shared/factory'
import { alternatePair, alternateStep } from '@shared/captureStyle'
import { mutate, mutateSession, getProject } from './projectStore'
import { activeShot, captureSlot } from './selectors'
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

/**
 * The shot bar's + button: the next captures go onto the end of this shot (same lane as the working track),
 * after its last frame; the shots after it move right. Parks the playhead on the shot's end (= the start of
 * the next shot) and switches to live view.
 */
export function goToShotEnd(shotId: Id): void {
  mutateSession((d) => {
    const si = d.shots.findIndex((s) => s.id === shotId)
    const shot = d.shots[si]
    if (!shot) return
    const cur = d.shots.find((s) => s.id === d.session.activeShotId)
    const lane = Math.max(0, cur?.tracks.findIndex((t) => t.id === d.session.activeTrackId) ?? 0)
    d.session.activeShotId = shot.id
    d.session.activeTrackId = (shot.tracks[lane] ?? shot.tracks[0])?.id ?? null
    d.session.insertIndex = null
    d.session.playhead = (shotStarts(d as Project)[si] ?? 0) + shotLength(shot)
  })
  useUiStore.getState().set({ viewMode: 'live', previewAssetId: null, retakeTarget: null })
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

/** Deflicker on/off + strength (frame view / playback; the export dialog defaults to it). */
export function updateDeflicker(patch: Partial<DeflickerSettings>): void {
  mutateSession((d) => {
    Object.assign(d.session.deflicker, patch)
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

/** Capture drop-down: what the capture button / Enter does next (straight through, alternate tracks, test shot). */
export function setCaptureStyle(style: CaptureStyle): void {
  mutateSession((d) => {
    d.session.captureStyle = style
    if (style === 'alternate') joinAlternatePair(d)
  })
}

/** Capture drop-down: alternate between these two lanes (switches the capture style to 'alternate'). */
export function setAlternateLanes(lanes: [number, number]): void {
  mutateSession((d) => {
    d.session.captureStyle = 'alternate'
    d.session.alternateLanes = [Math.min(...lanes), Math.max(...lanes)]
    joinAlternatePair(d)
  })
}

/**
 * Alternate: when the working track isn't one of the pair, the first of the pair becomes the working track, so the
 * viewer / LIVE slot show where the next capture really goes. Returns the pair (null with fewer than 2 tracks).
 */
function joinAlternatePair(d: Draft<Project>): [number, number] | null {
  const shot = activeShot(d as Project)
  const pair = alternatePair(shot.tracks.length, d.session.alternateLanes)
  if (!pair) return null
  const lane = shot.tracks.findIndex((t) => t.id === d.session.activeTrackId)
  if (!pair.includes(lane)) {
    d.session.activeTrackId = shot.tracks[pair[0]].id
    d.session.insertIndex = null
  }
  return pair
}

export function updateGuides(patch: Partial<GuideSettings>): void {
  mutateSession((d) => {
    Object.assign(d.session.guides, patch)
  })
}

export function addShot(): void {
  mutate('Add shot', (d) => {
    d.shots.push(newShot(d.shots.length))
    syncTrackLanes(d.shots) // the new shot gets every track the others have
    const shot = d.shots[d.shots.length - 1]
    d.session.activeShotId = shot.id
    d.session.activeTrackId = shot.tracks[0].id
    d.session.insertIndex = null
  })
}

/** Adds a track to every shot (tracks are shared by all shots) and makes it the working track. */
export function addTrack(shotId?: Id): void {
  mutate('Add track', (d) => {
    const shot = draftShot(d, shotId ?? activeShot(getProject()).id)
    if (!shot) return
    const index = Math.max(...d.shots.map((s) => s.tracks.length))
    syncTrackLanes(d.shots)
    for (const s of d.shots) s.tracks.push(newTrack(index))
    d.session.activeShotId = shot.id
    d.session.activeTrackId = shot.tracks[index].id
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
      for (const t of s.tracks)
        for (const f of t.frames) {
          f.hold = Math.max(1, Math.round(f.hold * ratio))
          if (gapOf(f)) setGap(f, gapOf(f) * ratio)
        }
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
 * (the old asset stays in the library). Handles the 'alternate' capture style (session.alternateLanes).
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
    const pair = d.session.captureStyle === 'alternate' ? joinAlternatePair(d) : null
    // Where it lands (insert point / gap at the playhead / end of the track): see selectors.captureSlot.
    const slot = captureSlot(d as Project)
    const shot = d.shots[slot.shotIndex]
    const track = slot.track as Draft<Track>
    const at = insertBlock(track.frames, slot.start, [{ id: trackFrameId, assetId: asset.id, hold: d.defaultHold }])
    const starts = frameStarts(track)
    const end = starts[at] + track.frames[at].hold

    // Playhead to just after the new frame (= next live position): repeated captures fill a gap left to right.
    d.session.playhead = slot.shotStart + end
    // Inserting continues before the same frame; a filled gap carries on as an insert before the frame after it.
    d.session.insertIndex = at + 1 < track.frames.length && starts[at + 1] === end ? at + 1 : null

    if (pair) {
      const next = shot.tracks[alternateStep(pair, shot.tracks.indexOf(track)).to]
      d.session.activeTrackId = next.id
      d.session.insertIndex = null
      // The next track shoots the same moment: at the playhead if it has room there, else after its last frame.
      d.session.playhead = slot.shotStart + starts[at]
    }
  })
  return trackFrameId
}
