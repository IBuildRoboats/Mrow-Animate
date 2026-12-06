/**
 * Drag a track from the timeline (lane header or "+ Track") onto a split region in the viewer to put
 * that track in that region. Missing tracks are created on drop; if the shot has no split line yet,
 * a default one is added so the drop has two halves to choose from.
 */
import { current as currentDraft, isDraft } from 'immer'
import type { Id, Project, SplitLine } from '@shared/project'
import { applySplit, splitAt, type SplitState } from '@shared/splits'
import type { SplitContext } from '@/state/splitContext'
import { regionKey } from '@shared/project'
import { newId, newTrack } from '@shared/factory'
import { mutate } from '@/state/projectStore'
import { updateGuides } from '@/state/actions'
import { regionsAfterAddLine } from '@/gl/math'

export const TRACK_DRAG_MIME = 'application/x-mrow-track'

/** `laneIndex` = track index in the shot (created if missing); `newTrack` = append a new track. */
export type TrackDragPayload = { laneIndex: number } | { newTrack: true }

/**
 * dataTransfer payloads can't be read during dragover, so the drag source also records what is being
 * dragged here (for the "Drop Track 2 here" hint).
 */
let current: { payload: TrackDragPayload; label: string } | null = null

export function beginTrackDrag(e: React.DragEvent, payload: TrackDragPayload, label: string): void {
  current = { payload, label }
  e.dataTransfer.setData(TRACK_DRAG_MIME, JSON.stringify(payload))
  e.dataTransfer.effectAllowed = 'copy'
}

export function endTrackDrag(): void {
  current = null
}

export function currentTrackDrag(): { payload: TrackDragPayload; label: string } | null {
  return current
}

export function isTrackDrag(e: React.DragEvent): boolean {
  return e.dataTransfer.types.includes(TRACK_DRAG_MIME)
}

/** Same placement as the first line added from the split-line toolbar. */
export const DEFAULT_SPLIT_LINE: Pick<SplitLine, 'points'> = {
  points: [
    { x: 0.55, y: 0 },
    { x: 0.45, y: 1 }
  ]
}

/** Lines to use for hit-testing a drop: the shot's own, or the default line it would get. */
export function dropLines(lines: Pick<SplitLine, 'points'>[]): Pick<SplitLine, 'points'>[] {
  return lines.length ? lines : [DEFAULT_SPLIT_LINE]
}

/** Display name of the dragged track for the drop hint. */
export function trackDragLabel(p: Project, shotId: Id, payload: TrackDragPayload): string {
  const shot = p.shots.find((s) => s.id === shotId)
  if (!shot) return 'track'
  if ('newTrack' in payload) return `new Track ${shot.tracks.length + 1}`
  return shot.tracks[payload.laneIndex]?.name ?? `new Track ${payload.laneIndex + 1}`
}

/**
 * Assigns the dragged track to the region containing `p` (normalized full-frame coords) for the frames in
 * `ctx.targets` (the shown frame, or every selected frame), in one undo step.
 * Returns the name of the track placed, or null if nothing changed.
 */
export function dropTrackOnRegion(ctx: SplitContext, payload: TrackDragPayload, p: { x: number; y: number }): string | null {
  let placed: string | null = null
  mutate('Put track in split region', (d) => {
    const shot = d.shots.find((s) => s.id === ctx.shot.id)
    if (!shot) return

    // Resolve (or create) the track.
    let index = 'newTrack' in payload ? shot.tracks.length : payload.laneIndex
    // A new track is added to every shot (tracks are shared by all shots).
    while (shot.tracks.length <= index)
      for (const s of d.shots) if (s.tracks.length <= index) s.tracks.push(newTrack(s.tracks.length))
    index = Math.min(index, shot.tracks.length - 1)
    const track = shot.tracks[index]

    const keys = isDraft(shot.splits) ? currentDraft(shot.splits) : shot.splits
    const split: SplitState = structuredClone(splitAt(keys, ctx.frame))
    // No split line yet: add the default one; the other half gets Track 1 (or Track 2 if Track 1 was dropped).
    if (split.lines.length === 0) {
      split.lines.push({ id: newId(), ...structuredClone(DEFAULT_SPLIT_LINE), feather: 0 })
      split.regions = regionsAfterAddLine(split.regions)
      const key = regionKey(split.lines, p)
      const other = key === '+' ? '-' : '+'
      const otherTrack = index === 0 ? shot.tracks[1] : shot.tracks[0]
      if (otherTrack) split.regions[other] = otherTrack.id
    }
    split.regions[regionKey(split.lines, p)] = track.id
    shot.splits = applySplit(keys, ctx.targets, split, ctx.limit)
    placed = track.name
  })
  if (placed) updateGuides({ splitLines: true })
  return placed
}
