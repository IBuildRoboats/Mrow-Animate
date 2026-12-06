/**
 * Export plan: what every project frame of the timeline looks like, as runs of identical frames.
 *
 * The final picture follows the viewer's frame view (panels/viewer/scene.ts frameSceneAt):
 *  - a shot frame with split lines + region assignments is stitched: each region shows its track's image
 *    (hidden tracks / tracks without a frame there fall back to Track 1's image, else any track's);
 *  - otherwise the first visible track that has a frame there fills the picture;
 *  - positions where no track has a frame are black.
 *
 * Per-track ("lane" = track index, Track 1 = lane 0) output uses `lanes` (each lane's own image) and the
 * same regions to derive mattes.
 */
import type { Id, Project, Shot, Track } from '@shared/project'
import { frameIndexAt, shotLength, shotStarts } from '@shared/project'
import { splitAt } from '@shared/splits'
import { linePoints, regionPolygons } from '@shared/splitGeometry'

/** A split polyline (see shared/splitGeometry.ts). */
export interface PlanLine {
  points: { x: number; y: number }[]
  feather: number
}

export interface PlanStep {
  /** Output frame index (0-based, relative to the exported range) where this run starts. */
  start: number
  /** Number of identical output frames (holds). */
  count: number
  shotIndex: number
  lines: PlanLine[]
  /** Regions of the final picture (bit i of mask = '+' side of line i) and the lane filling each. Empty = black. */
  regions: { mask: number; lane: number }[]
  /** Asset id of each lane's own frame at this position (null = no frame). */
  lanes: (Id | null)[]
}

export interface PlanRange {
  /** Only this shot (index); undefined = whole project. */
  shotIndex?: number
}

function assetAt(t: Track | undefined, inShot: number): Id | null {
  if (!t) return null
  const i = frameIndexAt(t, inShot)
  return i >= 0 ? t.frames[i].assetId : null
}

/** Lane used when the wanted one has nothing to show: Track 1, else the first track with a frame. */
function fallbackLane(lanes: (Id | null)[]): number {
  if (lanes[0]) return 0
  return lanes.findIndex(Boolean)
}

export function positionStep(shot: Shot, shotIndex: number, inShot: number): Omit<PlanStep, 'start' | 'count'> {
  const lanes = shot.tracks.map((t) => assetAt(t, inShot))
  const split = splitAt(shot.splits, inShot)
  const lines: PlanLine[] = split.lines.map((l) => ({ points: linePoints(l).map((q) => ({ x: q.x, y: q.y })), feather: l.feather }))
  const regions: PlanStep['regions'] = []
  if (split.lines.length > 0 && Object.keys(split.regions).length > 0) {
    for (const r of regionPolygons(split.lines)) {
      const id = split.regions[r.key]
      let lane = id ? shot.tracks.findIndex((t) => t.id === id) : 0
      if (lane < 0) lane = 0
      if (!shot.tracks[lane]?.visible || !lanes[lane]) lane = fallbackLane(lanes)
      if (lane >= 0) regions.push({ mask: r.mask, lane })
    }
    // All regions show one image: no stitching needed.
    if (regions.length && regions.every((r) => lanes[r.lane] === lanes[regions[0].lane]))
      return { shotIndex, lines: [], regions: [{ mask: 0, lane: regions[0].lane }], lanes }
    return { shotIndex, lines, regions, lanes }
  }
  let lane = shot.tracks.findIndex((t, i) => t.visible && lanes[i])
  if (lane < 0) lane = fallbackLane(lanes)
  return { shotIndex, lines: [], regions: lane >= 0 ? [{ mask: 0, lane }] : [], lanes }
}

/** Runs of identical frames over the range (holds and repeated frames are merged). */
export function buildPlan(p: Project, range: PlanRange = {}): PlanStep[] {
  const steps: PlanStep[] = []
  const starts = shotStarts(p)
  const first = range.shotIndex ?? 0
  const last = range.shotIndex ?? p.shots.length - 1
  let out = 0
  let prevKey = ''
  for (let si = first; si <= last; si++) {
    const shot = p.shots[si]
    if (!shot || starts[si] === undefined) continue
    const len = shotLength(shot)
    for (let f = 0; f < len; f++, out++) {
      const s = positionStep(shot, si, f)
      const key = JSON.stringify([s.shotIndex, s.lines, s.regions, s.lanes])
      const prev = steps[steps.length - 1]
      if (prev && key === prevKey) prev.count++
      else steps.push({ ...s, start: out, count: 1 })
      prevKey = key
    }
  }
  return steps
}

/** Total output frames of a plan. */
export function planLength(steps: PlanStep[]): number {
  return steps.reduce((a, s) => a + s.count, 0)
}

/** Number of lanes (tracks) of the widest shot in the range. */
export function laneCount(p: Project, range: PlanRange = {}): number {
  const shots = range.shotIndex === undefined ? p.shots : [p.shots[range.shotIndex]].filter(Boolean)
  return Math.max(1, ...shots.map((s) => s.tracks.length))
}

/** Asset ids the final picture of a step needs, in slot order (index = texture slot). */
export function stepAssets(s: PlanStep): Id[] {
  const out: Id[] = []
  for (const r of s.regions) {
    const a = s.lanes[r.lane]
    if (a && !out.includes(a)) out.push(a)
  }
  return out
}
