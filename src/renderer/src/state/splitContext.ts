/**
 * Which per-frame split the viewer shows and which frames a split edit writes to.
 *
 * - Shown frame: the playhead (frame view / playback) or the live slot of the active track (live view).
 * - Edit targets: every position covered by the selected timeline frames of the active shot; with no
 *   selection, just the shown frame. Editing with several frames selected snaps them all to the split
 *   being edited.
 */
import { current, isDraft } from 'immer'
import type { Id, Project, Shot } from '@shared/project'
import { frameStarts, shotStarts, trackLength } from '@shared/project'
import { applySplit, splitAt, type SplitState } from '@shared/splits'
import { mutate } from './projectStore'
import { activeShot, activeTrack, locateFrame } from './selectors'
import { useUiStore, type ViewMode } from './uiStore'
import { useProject } from './selectors'

export interface SplitContext {
  shot: Shot
  /** Position inside the shot whose split is shown. */
  frame: number
  /** Positions an edit writes to. */
  targets: number[]
  split: SplitState
  /** Positions that hold a frame in some track (longest track). */
  limit: number
}

/** Live slot position (where the next capture lands) inside the active shot. */
export function liveSlotPosition(p: Project): number {
  const track = activeTrack(p)
  const ins = p.session.insertIndex
  return ins === null || ins >= track.frames.length ? trackLength(track) : (frameStarts(track)[ins] ?? 0)
}

export function splitContext(p: Project, ui: { viewMode: ViewMode; selection: Id[]; playing: boolean }): SplitContext {
  const shot = activeShot(p)
  const si = p.shots.indexOf(shot)
  const start = shotStarts(p)[si] ?? 0
  const inShot = p.session.playhead - start
  const showingFrame = ui.viewMode === 'frame' || ui.playing
  let frame = showingFrame && inShot >= 0 && inShot < Math.max(1, ...shot.tracks.map(trackLength)) ? inShot : liveSlotPosition(p)

  const targetSet = new Set<number>()
  for (const id of ui.selection) {
    const loc = locateFrame(p, id)
    if (!loc || loc.shot.id !== shot.id) continue
    const s = frameStarts(loc.track)[loc.frameIndex]
    for (let i = 0; i < loc.frame.hold; i++) targetSet.add(s + i)
  }
  const targets = targetSet.size ? [...targetSet].sort((a, b) => a - b) : [frame]
  if (!targetSet.has(frame) && targetSet.size) frame = targets[0]

  return {
    shot,
    frame,
    targets,
    split: splitAt(shot.splits, frame),
    limit: Math.max(0, ...shot.tracks.map(trackLength))
  }
}

export function useSplitContext(): SplitContext {
  const p = useProject()
  const viewMode = useUiStore((s) => s.viewMode)
  const selection = useUiStore((s) => s.selection)
  const playing = useUiStore((s) => s.playing)
  return splitContext(p, { viewMode, selection, playing })
}

/**
 * Edits the shown split and writes the result to every target frame (one undo step).
 * `recipe` mutates a private copy of the shown split.
 */
export function editSplit(ctx: SplitContext, label: string, recipe: (s: SplitState) => void): void {
  mutate(label, (d) => {
    const shot = d.shots.find((s) => s.id === ctx.shot.id)
    if (!shot) return
    const keys = isDraft(shot.splits) ? current(shot.splits) : shot.splits
    const base = splitAt(keys, ctx.frame)
    const next: SplitState = structuredClone({ lines: base.lines, regions: base.regions })
    recipe(next)
    shot.splits = applySplit(keys, ctx.targets, next, ctx.limit)
  })
}

/** Human-readable scope of an edit, e.g. "frame 12" or "8 frames". */
export function splitScopeLabel(ctx: SplitContext): string {
  return ctx.targets.length > 1 ? `${ctx.targets.length} frames` : `frame ${ctx.frame + 1}`
}
