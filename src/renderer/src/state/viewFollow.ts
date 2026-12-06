/**
 * Timeline navigation shows the frame under the playhead, or the live view when the track you're working
 * on has no frame there (instead of a black "no frame" screen), so you can shoot that frame.
 */
import type { Project } from '@shared/project'
import { frameIndexAt } from '@shared/project'
import { useProjectStore } from './projectStore'
import { activeShot, activeTrack, shotAt } from './selectors'
import { useUiStore } from './uiStore'

/** True when the working track (same lane, in the shot under `frame`) has an image at `frame` (false in a gap). */
export function workingTrackHasFrameAt(p: Project, frame: number): boolean {
  const { shotIndex, inShot } = shotAt(p, frame)
  const shot = p.shots[shotIndex]
  if (!shot) return false
  const cur = activeShot(p)
  const track = activeTrack(p)
  const lane = Math.max(0, cur.tracks.indexOf(track))
  const t = shot.id === cur.id ? track : shot.tracks[lane]
  return !!t && frameIndexAt(t, inShot) >= 0
}

/** Picks frame view or live view for the current playhead (clears any library preview). */
export function showPlayhead(): void {
  const p = useProjectStore.getState().project
  if (!p) return
  const ui = useUiStore.getState()
  const view = workingTrackHasFrameAt(p, p.session.playhead) ? 'frame' : 'live'
  if (ui.viewMode !== view || ui.previewAssetId) ui.set({ viewMode: view, previewAssetId: null })
}
