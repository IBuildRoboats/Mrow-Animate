/**
 * Frame / shot / track / marker / storyboard editing operations (timeline + library).
 * Every structural change goes through `mutate` (undoable) with a readable label.
 * Ops also clean up UI references (selection, retake target, preview, onion pins) to things they remove.
 */
import { current, type Draft } from 'immer'
import { cutSplits, dropTrackFromSplits } from '@shared/splits'
import type { FrameAsset, Id, Marker, Project, Shot, StoryboardPin, Track, TrackFrame } from '@shared/project'
import { MARKER_COLORS, frameIndexAt, frameStarts, gapOf, shotLength, shotStarts, trackLength } from '@shared/project'
import { cutFrames, insertBlock, removeFrames, setFrameHold, setGap, slipFrames, slipMin } from '@shared/trackGaps'
import { newId } from '@shared/factory'
import { getProject, mutate } from './projectStore'
import { activeTrack, captureSlot, shotAt } from './selectors'
import { toast, useUiStore } from './uiStore'

type D = Draft<Project>

export const MAX_HOLD = 999

export interface FrameRef {
  shot: Shot
  shotIndex: number
  track: Track
  trackIndex: number
  frame: TrackFrame
  frameIndex: number
}

/** All placements whose id is in `ids`, in timeline order (shot, track, frame). */
export function collectFrames(p: Project, ids: Iterable<Id>): FrameRef[] {
  const want = new Set(ids)
  const out: FrameRef[] = []
  if (!want.size) return out
  p.shots.forEach((shot, shotIndex) =>
    shot.tracks.forEach((track, trackIndex) =>
      track.frames.forEach((frame, frameIndex) => {
        if (want.has(frame.id)) out.push({ shot, shotIndex, track, trackIndex, frame, frameIndex })
      })
    )
  )
  return out
}

export function findTrack(p: Project, trackId: Id): { shot: Shot; track: Track; shotIndex: number; trackIndex: number } | null {
  for (let si = 0; si < p.shots.length; si++) {
    const ti = p.shots[si].tracks.findIndex((t) => t.id === trackId)
    if (ti >= 0) return { shot: p.shots[si], track: p.shots[si].tracks[ti], shotIndex: si, trackIndex: ti }
  }
  return null
}

function draftTrack(d: D, trackId: Id): Draft<Track> | undefined {
  for (const s of d.shots) for (const t of s.tracks) if (t.id === trackId) return t
  return undefined
}

function draftActiveTrack(d: D): Draft<Track> | undefined {
  const shot = d.shots.find((s) => s.id === d.session.activeShotId) ?? d.shots[0]
  return shot?.tracks.find((t) => t.id === d.session.activeTrackId) ?? shot?.tracks[0]
}

/** Project frame where the active track ends (its append slot). */
function activeTrackEnd(d: D): number | null {
  const t = draftActiveTrack(d)
  if (!t) return null
  const si = d.shots.findIndex((s) => s.tracks.includes(t))
  return (shotStarts(d as Project)[si] ?? 0) + trackLength(t)
}

/**
 * Runs a structural edit while keeping the capture insert point attached to the frame it precedes
 * (so inserting/removing frames earlier in the active track doesn't shift where the next capture lands).
 * A playhead parked at the end of the active track (the append slot) stays at its end, so shortening the track
 * doesn't leave the next capture floating past the end (which would leave a gap).
 */
function preserveInsertPoint(d: D, edit: () => void): void {
  const idx = d.session.insertIndex
  const before = draftActiveTrack(d)
  const anchor = idx != null && before ? before.frames[idx]?.id : undefined
  const atEnd = d.session.playhead === activeTrackEnd(d)
  edit()
  if (atEnd) d.session.playhead = activeTrackEnd(d) ?? d.session.playhead
  if (idx == null) return
  const t = draftActiveTrack(d)
  if (!t) {
    d.session.insertIndex = null
    return
  }
  let next = anchor ? t.frames.findIndex((f) => f.id === anchor) : -1
  if (next < 0) next = Math.min(idx, t.frames.length)
  d.session.insertIndex = next >= t.frames.length ? null : next
}

/** Removes references to deleted placements from transient UI state. */
function forgetFrames(ids: Set<Id>): void {
  const ui = useUiStore.getState()
  const patch: Parameters<typeof ui.set>[0] = {}
  if (ui.selection.some((id) => ids.has(id))) patch.selection = ui.selection.filter((id) => !ids.has(id))
  if (ui.retakeTarget && ids.has(ui.retakeTarget)) patch.retakeTarget = null
  if (Object.keys(patch).length) ui.set(patch)
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`

function skipLocked(refs: FrameRef[]): FrameRef[] {
  const ok = refs.filter((r) => !r.track.locked)
  if (ok.length < refs.length) toast(ok.length ? 'Frames on locked tracks were skipped' : 'Track is locked')
  return ok
}

// ---------------------------------------------------------------- project

/** Renames the project (the display name; the folder on disk is unchanged). */
export function renameProject(name: string): void {
  const n = name.trim()
  if (!n || n === getProject().name) return
  mutate('Rename project', (d) => {
    d.name = n
  })
}

// ---------------------------------------------------------------- frames

/**
 * Deletes placements (their assets stay in the library). Default: a gap is left and later frames keep their
 * position. `ripple` (Shift+Delete): later frames slide left to close the deleted frames' time.
 */
export function deleteFrames(ids: Id[], ripple = false): void {
  const p = getProject()
  const refs = skipLocked(collectFrames(p, ids))
  if (!refs.length) return
  const gone = new Set(refs.map((r) => r.frame.id))
  const retake = viewedFrameSlot(p, gone, ripple)
  const what = refs.length === 1 ? 'frame' : `${refs.length} frames`
  mutate(ripple ? `Ripple delete ${what}` : `Delete ${what}`, (d) => {
    preserveInsertPoint(d, () => {
      for (const s of d.shots)
        for (const t of s.tracks) if (t.frames.some((f) => gone.has(f.id))) t.frames = removeFrames(t.frames, (f) => gone.has(f.id), ripple)
    })
    if (retake) {
      // The frame being viewed was deleted: the next capture goes into its place (playhead on that spot; an insert
      // point when a frame now starts right there, else it's empty space the capture fills at the playhead).
      const t = draftActiveTrack(d)
      const starts = t ? frameStarts(t) : []
      const next = starts.indexOf(retake.inShot)
      d.session.insertIndex = next >= 0 ? next : null
      d.session.playhead = retake.shotStart + retake.inShot
    }
  })
  forgetFrames(gone)
  // ...and the viewer goes back to live view so it can be reshot straight away.
  if (retake) useUiStore.getState().set({ viewMode: 'live', previewAssetId: null })
}

/**
 * When the working track's frame under the playhead is among `gone`: where that frame starts after the delete
 * (shot frame; with `ripple`, earlier deleted frames of the track pull it left).
 */
function viewedFrameSlot(p: Project, gone: Set<Id>, ripple: boolean): { shotStart: number; inShot: number } | null {
  const { shotIndex, inShot } = shotAt(p, p.session.playhead)
  const shot = p.shots[shotIndex]
  const track = activeTrack(p)
  if (!shot || !shot.tracks.some((t) => t.id === track.id)) return null
  const i = frameIndexAt(track, inShot)
  if (i < 0 || !gone.has(track.frames[i].id)) return null
  let start = frameStarts(track)[i]
  if (ripple) for (let k = 0; k < i; k++) if (gone.has(track.frames[k].id)) start -= track.frames[k].hold
  return { shotStart: shotStarts(p)[shotIndex], inShot: start }
}

/**
 * The frames of `refs` as one block to place elsewhere (timeline order). A gap between two frames that follow
 * each other directly in the same source track comes along; anything else is packed tightly.
 */
function blockOf(refs: FrameRef[], make: (r: FrameRef) => TrackFrame): TrackFrame[] {
  return refs.map((r, i) => {
    const f = make(r)
    const prev = refs[i - 1]
    setGap(f, prev && prev.track.id === r.track.id && prev.frameIndex === r.frameIndex - 1 ? gapOf(r.frame) : 0)
    return f
  })
}

/**
 * Moves (or copies with `copy`) placements to `targetTrackId` so the first one starts at shot frame `start`.
 * Moved frames leave a gap behind (nothing else moves there). In empty space the block lands exactly at `start`;
 * inside an existing frame it goes right before it. Frames in the way make room: gaps after them absorb the
 * push first (shared/trackGaps.ts). Frames keep timeline order.
 * Returns the ids of the placed frames (new ids when copying) and selects them.
 */
export function moveFrames(ids: Id[], targetTrackId: Id, start: number, copy = false): Id[] {
  const p = getProject()
  const target = findTrack(p, targetTrackId)
  if (!target) return []
  if (target.track.locked) {
    toast('Target track is locked')
    return []
  }
  const refs = copy ? collectFrames(p, ids) : skipLocked(collectFrames(p, ids))
  if (!refs.length) return []
  const placed = blockOf(refs, (r) => (copy ? { id: newId(), assetId: r.frame.assetId, hold: r.frame.hold } : { ...r.frame }))
  const moving = new Set(refs.map((r) => r.frame.id))
  const apply = (frames: TrackFrame[], block: TrackFrame[]): TrackFrame[] => {
    const out = copy ? frames : removeFrames(frames, (f) => moving.has(f.id))
    insertBlock(out, start, block)
    return out
  }

  // No-op check: dropped where they already are (same track, same layout).
  if (!copy && refs.every((r) => r.track.id === targetTrackId)) {
    const before = target.track.frames
    const after = apply(structuredClone(before), structuredClone(placed))
    if (JSON.stringify(after) === JSON.stringify(before)) return placed.map((f) => f.id)
  }

  const n = placed.length
  mutate(copy ? `Copy ${plural(n, 'frame')}` : `Move ${plural(n, 'frame')}`, (d) =>
    preserveInsertPoint(d, () => {
      if (!draftTrack(d, targetTrackId)) return
      if (!copy)
        for (const s of d.shots)
          for (const tr of s.tracks) if (tr.frames.some((f) => moving.has(f.id))) tr.frames = removeFrames(tr.frames, (f) => moving.has(f.id))
      insertBlock(draftTrack(d, targetTrackId)!.frames, start, placed)
    })
  )
  const out = placed.map((f) => f.id)
  useUiStore.getState().set({ selection: out })
  return out
}

/**
 * Duplicates placements; copies land right after the last selected frame of each track (following frames make
 * room, gaps absorbing first). Selects the copies.
 */
export function duplicateFrames(ids: Id[]): Id[] {
  const refs = skipLocked(collectFrames(getProject(), ids))
  if (!refs.length) return []
  const byTrack = new Map<Id, FrameRef[]>()
  for (const r of refs) byTrack.set(r.track.id, [...(byTrack.get(r.track.id) ?? []), r])
  const created: Id[] = []
  const plan = [...byTrack].map(([trackId, list]) => {
    const copies = blockOf(list, (r) => ({ id: newId(), assetId: r.frame.assetId, hold: r.frame.hold }))
    created.push(...copies.map((c) => c.id))
    return { trackId, after: list[list.length - 1].frame.id, copies }
  })
  mutate(refs.length === 1 ? 'Duplicate frame' : `Duplicate ${refs.length} frames`, (d) =>
    preserveInsertPoint(d, () => {
      for (const step of plan) {
        const t = draftTrack(d, step.trackId)
        if (!t) continue
        const i = t.frames.findIndex((f) => f.id === step.after)
        if (i < 0) continue
        insertBlock(t.frames, frameStarts(t)[i] + t.frames[i].hold, step.copies)
      }
    })
  )
  useUiStore.getState().set({ selection: created })
  return created
}

export function clampHold(h: number): number {
  return Math.max(1, Math.min(MAX_HOLD, Math.round(h) || 1))
}

export function setHold(ids: Id[], hold: number): void {
  const refs = skipLocked(collectFrames(getProject(), ids))
  const h = clampHold(hold)
  const change = refs.filter((r) => r.frame.hold !== h)
  if (!change.length) return
  const set = new Set(change.map((r) => r.frame.id))
  mutate(`Hold ×${h}`, (d) => retime(d, set, () => h))
}

/** Adds `delta` to each frame's hold (min 1). */
export function changeHold(ids: Id[], delta: number): void {
  const refs = skipLocked(collectFrames(getProject(), ids))
  const set = new Set(refs.filter((r) => clampHold(r.frame.hold + delta) !== r.frame.hold).map((r) => r.frame.id))
  if (!set.size) return
  mutate(delta > 0 ? 'Increase hold' : 'Decrease hold', (d) => retime(d, set, (old) => clampHold(old + delta)))
}

/**
 * New holds for the frames in `ids`. Longer: later frames are pushed, gaps absorbing first. Shorter: the frames
 * attached after it follow and the next gap grows (frames past a gap stay put). See shared/trackGaps.ts.
 */
function retime(d: D, ids: Set<Id>, hold: (old: number) => number): void {
  preserveInsertPoint(d, () => {
    for (const s of d.shots)
      for (const t of s.tracks) t.frames.forEach((f, i) => ids.has(f.id) && setFrameHold(t.frames, i, hold(f.hold)))
  })
}

/**
 * Places library assets (new placements, default hold) into a track starting at shot frame `start` (same rules
 * as `moveFrames`). Selects them.
 */
export function placeAssets(assetIds: Id[], trackId: Id, start: number): Id[] {
  const p = getProject()
  const target = findTrack(p, trackId)
  if (!target) return []
  if (target.track.locked) {
    toast('Target track is locked')
    return []
  }
  const placed = assetIds.filter((a) => p.assets[a]).map((assetId) => ({ id: newId(), assetId, hold: p.defaultHold }))
  if (!placed.length) return []
  mutate(placed.length === 1 ? 'Place frame' : `Place ${placed.length} frames`, (d) =>
    preserveInsertPoint(d, () => {
      const t = draftTrack(d, trackId)
      if (!t) return
      insertBlock(t.frames, start, placed)
    })
  )
  const out = placed.map((f) => f.id)
  useUiStore.getState().set({ selection: out })
  return out
}

/** Points a placement at a different asset (the old asset stays in the library). */
export function replaceFrameAsset(trackFrameId: Id, assetId: Id): void {
  const p = getProject()
  if (!p.assets[assetId]) return
  const [ref] = collectFrames(p, [trackFrameId])
  if (!ref || ref.frame.assetId === assetId) return
  mutate('Replace frame', (d) => {
    for (const s of d.shots) for (const t of s.tracks) for (const f of t.frames) if (f.id === trackFrameId) f.assetId = assetId
  })
}

// ---------------------------------------------------------------- shots & tracks

type Confirm = (message: string) => boolean
const defaultConfirm: Confirm = (message) =>
  typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(message) : true

export function renameShot(shotId: Id, name: string): void {
  const n = name.trim()
  const shot = getProject().shots.find((s) => s.id === shotId)
  if (!n || !shot || shot.name === n) return
  mutate('Rename shot', (d) => {
    const s = d.shots.find((x) => x.id === shotId)
    if (s) s.name = n
  })
}

/** Deletes a shot (asks first if it has frames). Captured images stay in the library. Returns true if deleted. */
export function deleteShot(shotId: Id, confirm: Confirm = defaultConfirm): boolean {
  const p = getProject()
  const si = p.shots.findIndex((s) => s.id === shotId)
  if (si < 0) return false
  if (p.shots.length <= 1) {
    toast('A project needs at least one shot')
    return false
  }
  const shot = p.shots[si]
  const n = shot.tracks.reduce((a, t) => a + t.frames.length, 0)
  if (n > 0 && !confirm(`Delete "${shot.name}" and its ${plural(n, 'frame placement')}?\nThe captured images stay in the library.`))
    return false
  const gone = new Set(shot.tracks.flatMap((t) => t.frames.map((f) => f.id)))
  mutate(`Delete ${shot.name}`, (d) => {
    d.shots.splice(si, 1)
    if (d.session.activeShotId === shotId) {
      const next = d.shots[Math.min(si, d.shots.length - 1)]
      d.session.activeShotId = next.id
      d.session.activeTrackId = next.tracks[0]?.id ?? null
      d.session.insertIndex = null
    }
  })
  forgetFrames(gone)
  return true
}

export function renameTrack(trackId: Id, name: string): void {
  const n = name.trim()
  const found = findTrack(getProject(), trackId)
  if (!n || !found || found.track.name === n) return
  // Tracks are shared by all shots: rename lane N everywhere.
  mutate('Rename track', (d) => {
    for (const s of d.shots) {
      const t = s.tracks[found.trackIndex]
      if (t) t.name = n
    }
  })
}

export function setTrackFlags(trackId: Id, patch: { visible?: boolean; locked?: boolean }): void {
  const found = findTrack(getProject(), trackId)
  if (!found) return
  const label =
    patch.locked !== undefined ? (patch.locked ? 'Lock track' : 'Unlock track') : patch.visible ? 'Show track' : 'Hide track'
  mutate(label, (d) => {
    for (const s of d.shots) {
      const t = s.tracks[found.trackIndex]
      if (t) Object.assign(t, patch)
    }
  })
}

/**
 * Deletes a track from every shot (tracks are shared by all shots; asks first if any shot has frames on it).
 * Returns true if deleted.
 */
export function deleteTrack(trackId: Id, confirm: Confirm = defaultConfirm): boolean {
  const p = getProject()
  const found = findTrack(p, trackId)
  if (!found) return false
  const ti = found.trackIndex
  if (found.shot.tracks.length <= 1) {
    toast('A shot needs at least one track')
    return false
  }
  const lane = p.shots.map((s) => s.tracks[ti]).filter((t): t is Track => !!t)
  const n = lane.reduce((a, t) => a + t.frames.length, 0)
  const where = p.shots.length > 1 ? ' from every shot' : ''
  if (n > 0 && !confirm(`Delete "${found.track.name}"${where} and its ${plural(n, 'frame placement')}?\nThe captured images stay in the library.`))
    return false
  const gone = new Set(lane.flatMap((t) => t.frames.map((f) => f.id)))
  const goneIds = new Set(lane.map((t) => t.id))
  mutate(`Delete ${found.track.name}`, (d) => {
    for (const shot of d.shots) {
      const t = shot.tracks[ti]
      if (!t || shot.tracks.length <= 1) continue
      shot.tracks.splice(ti, 1)
      shot.splits = dropTrackFromSplits(current(shot.splits), t.id)
    }
    if (d.session.activeTrackId && goneIds.has(d.session.activeTrackId)) {
      const shot = d.shots.find((s) => s.id === d.session.activeShotId) ?? d.shots[0]
      d.session.activeTrackId = shot.tracks[Math.min(ti, shot.tracks.length - 1)].id
      d.session.insertIndex = null
    }
  })
  forgetFrames(gone)
  return true
}

// ---------------------------------------------------------------- razor / slip

export interface ShotCut {
  /** Where the shot is really cut (shot frames): `cut`, or the end of the last frame before it when every track has
   *  empty space there (a shot can't end on a gap, so the new shot starts right after the last kept frame). */
  at: number
  /** Frames per track index that stay in the shot / move to the new shot (first gaps re-based to the new shot). */
  keep: TrackFrame[][]
  rest: TrackFrame[][]
}

/**
 * Plans a razor cut of `shot` at shot frame `cut` (all tracks). Frames keep their place on the timeline: the new
 * shot starts exactly where the kept part ends. Null when there'd be nothing on one side (the shot's start or end).
 */
export function planShotCut(shot: Shot, cut: number, makeId: () => Id = newId): ShotCut | null {
  const c = Math.round(cut)
  if (!(c > 0 && c < shotLength(shot))) return null
  const parts = shot.tracks.map((t) => cutFrames(t.frames, c, makeId))
  const at = Math.max(0, ...parts.map((x) => trackLength({ frames: x.keep })))
  if (at <= 0 || parts.every((x) => !x.rest.length)) return null
  for (const x of parts) if (x.rest[0]) setGap(x.rest[0], x.restStart - at)
  return { at, keep: parts.map((x) => x.keep), rest: parts.map((x) => x.rest) }
}

/** Shot + shot frame a razor at project frame boundary `frame` would cut (null on a shot boundary / past the end). */
export function cutTarget(p: Project, frame: number): { shot: Shot; shotIndex: number; inShot: number; at: number } | null {
  const starts = shotStarts(p)
  const f = Math.round(frame)
  for (let i = p.shots.length - 1; i >= 0; i--) {
    if (f < starts[i]) continue
    const plan = planShotCut(p.shots[i], f - starts[i], () => 'preview')
    return plan ? { shot: p.shots[i], shotIndex: i, inShot: f - starts[i], at: starts[i] + plan.at } : null
  }
  return null
}

/** Name for the second half of a cut shot: "Shot 1" -> "Shot 1 (2)" (the next free number). */
function cutShotName(p: Project, name: string): string {
  const base = name.replace(/\s+\(\d+\)$/, '')
  const taken = new Set(p.shots.map((s) => s.name))
  let n = 2
  while (taken.has(`${base} (${n})`)) n++
  return `${base} (${n})`
}

/**
 * Razor: cuts the shot containing project frame boundary `frame` in two, for every track. Everything from the cut
 * on becomes a new shot right after it with the same tracks (names, colours, flags), so every frame keeps its place
 * on the timeline; per-frame splits are divided and re-based. A held frame across the cut becomes two placements.
 * One undo step. Returns the new shot's id, or null if nothing was cut (a shot's start or end).
 */
export function splitShotAt(frame: number): Id | null {
  const p = getProject()
  const target = cutTarget(p, frame)
  if (!target) return null
  const { shot, shotIndex: si } = target
  const plan = planShotCut(shot, target.inShot)
  if (!plan) return null
  const shotId = shot.id
  const newShotId = newId()
  const tracks: Track[] = shot.tracks.map((t, i) => ({
    id: newId(),
    name: t.name,
    color: t.color,
    visible: t.visible,
    locked: t.locked,
    frames: plan.rest[i]
  }))
  const trackMap = new Map(shot.tracks.map((t, i) => [t.id, tracks[i].id]))
  const splits = cutSplits(shot.splits, plan.at, trackMap)
  const name = cutShotName(p, shot.name)
  const cutAbs = target.at
  mutate(`Split ${shot.name}`, (d) => {
    const ds = d.shots[si]
    const ti = ds.tracks.findIndex((t) => t.id === d.session.activeTrackId)
    const working = d.session.activeShotId === shotId && ti >= 0
    const ins = d.session.insertIndex
    const anchor = working && ins != null ? ds.tracks[ti].frames[ins]?.id : undefined
    ds.tracks.forEach((t, i) => (t.frames = plan.keep[i]))
    ds.splits = splits.keep
    d.shots.splice(si + 1, 0, { id: newShotId, name, tracks, splits: splits.rest })
    if (!working) return
    // Working in this shot: the insert point (else the playhead) decides which half you keep working in.
    const restIndex = anchor ? tracks[ti].frames.findIndex((f) => f.id === anchor) : -1
    const toNew = anchor ? restIndex >= 0 : d.session.playhead >= cutAbs
    if (!toNew) return
    d.session.activeShotId = newShotId
    d.session.activeTrackId = tracks[ti].id
    d.session.insertIndex = restIndex >= 0 ? restIndex : null
  })
  toast(`Split ${shot.name}: ${name} starts at frame ${plan.at + 1}`)
  return newShotId
}

/**
 * Slip: shifts all of a track's frames in its shot by `delta` whole frames, keeping their relative timing (the first
 * frame's leading gap changes). Can't go left of the shot start; going right may lengthen the shot. One undo step.
 * Returns the delta applied.
 */
export function slipTrack(trackId: Id, delta: number): number {
  const found = findTrack(getProject(), trackId)
  if (!found || !found.track.frames.length) return 0
  if (found.track.locked) {
    toast('Track is locked')
    return 0
  }
  const d0 = Math.max(slipMin(found.track.frames), Math.round(delta))
  if (!d0) return 0
  mutate(`Slip ${found.track.name} ${d0 > 0 ? '+' : ''}${d0}`, (d) =>
    preserveInsertPoint(d, () => {
      const t = draftTrack(d, trackId)
      if (t) slipFrames(t.frames, d0)
    })
  )
  return d0
}

// ---------------------------------------------------------------- markers

export function addMarker(time: number, label?: string, color?: string): Id {
  const p = getProject()
  const id = newId()
  const marker: Marker = {
    id,
    time: Math.max(0, time),
    label: label?.trim() || `M${p.markers.length + 1}`,
    color: color ?? MARKER_COLORS[p.markers.length % MARKER_COLORS.length]
  }
  mutate('Add marker', (d) => {
    d.markers.push(marker)
    d.markers.sort((a, b) => a.time - b.time)
  })
  return id
}

export function updateMarker(id: Id, patch: Partial<Omit<Marker, 'id'>>): void {
  const m = getProject().markers.find((x) => x.id === id)
  if (!m) return
  const clean = { ...patch }
  if (clean.time !== undefined) clean.time = Math.max(0, clean.time)
  if (clean.label !== undefined) clean.label = clean.label.trim() || m.label
  if ((Object.keys(clean) as (keyof typeof clean)[]).every((k) => m[k] === clean[k])) return
  const label = Object.keys(clean).length === 1 && clean.time !== undefined ? 'Move marker' : 'Edit marker'
  mutate(label, (d) => {
    const dm = d.markers.find((x) => x.id === id)
    if (dm) Object.assign(dm, clean)
    d.markers.sort((a, b) => a.time - b.time)
  })
}

export function deleteMarker(id: Id): void {
  if (!getProject().markers.some((m) => m.id === id)) return
  mutate('Delete marker', (d) => {
    d.markers = d.markers.filter((m) => m.id !== id)
  })
}

// ---------------------------------------------------------------- storyboard

export function addStoryboardPin(assetId: Id, time: number, note = ''): Id | null {
  if (!getProject().assets[assetId]) return null
  const pin: StoryboardPin = { id: newId(), assetId, time: Math.max(0, time), note }
  mutate('Add storyboard pin', (d) => {
    d.storyboard.push(pin)
    d.storyboard.sort((a, b) => a.time - b.time)
  })
  return pin.id
}

export function moveStoryboardPin(id: Id, time: number): void {
  const pin = getProject().storyboard.find((s) => s.id === id)
  const t = Math.max(0, time)
  if (!pin || pin.time === t) return
  mutate('Move storyboard pin', (d) => {
    const dp = d.storyboard.find((s) => s.id === id)
    if (dp) dp.time = t
    d.storyboard.sort((a, b) => a.time - b.time)
  })
}

export function removeStoryboardPin(id: Id): void {
  if (!getProject().storyboard.some((s) => s.id === id)) return
  mutate('Remove storyboard pin', (d) => {
    d.storyboard = d.storyboard.filter((s) => s.id !== id)
  })
}

// ---------------------------------------------------------------- assets / audio

export interface AssetUsage {
  /** Track placements per asset. */
  placements: Map<Id, number>
  /** Storyboard pins per asset. */
  pins: Map<Id, number>
}

export function assetUsage(p: Pick<Project, 'shots' | 'storyboard'>): AssetUsage {
  const placements = new Map<Id, number>()
  const pins = new Map<Id, number>()
  for (const s of p.shots) for (const t of s.tracks) for (const f of t.frames) placements.set(f.assetId, (placements.get(f.assetId) ?? 0) + 1)
  for (const pin of p.storyboard) pins.set(pin.assetId, (pins.get(pin.assetId) ?? 0) + 1)
  return { placements, pins }
}

export function isAssetUsed(u: AssetUsage, assetId: Id): boolean {
  return (u.placements.get(assetId) ?? 0) + (u.pins.get(assetId) ?? 0) > 0
}

export function addAssets(assets: FrameAsset[], label = assets.length === 1 ? 'Import image' : `Import ${assets.length} images`): void {
  if (!assets.length) return
  mutate(label, (d) => {
    for (const a of assets) d.assets[a.id] = a as Draft<FrameAsset>
  })
}

/**
 * Removes UNUSED assets from the project (no placements, no storyboard pins). Files on disk are untouched.
 * Returns the number removed.
 */
export function deleteAssets(assetIds: Id[]): number {
  const p = getProject()
  const usage = assetUsage(p)
  const ids = assetIds.filter((id) => p.assets[id] && !isAssetUsed(usage, id))
  if (!ids.length) return 0
  const gone = new Set(ids)
  mutate(ids.length === 1 ? 'Remove image from project' : `Remove ${ids.length} images from project`, (d) => {
    for (const id of ids) delete d.assets[id]
    d.session.onion.pinned = d.session.onion.pinned.filter((a) => !gone.has(a))
  })
  const ui = useUiStore.getState()
  ui.set({
    librarySelection: ui.librarySelection.filter((a) => !gone.has(a)),
    previewAssetId: ui.previewAssetId && gone.has(ui.previewAssetId) ? null : ui.previewAssetId
  })
  return ids.length
}

export function setAudioLaneMuted(laneId: Id, muted: boolean): void {
  if (!getProject().audioLanes.some((l) => l.id === laneId)) return
  mutate(muted ? 'Mute audio lane' : 'Unmute audio lane', (d) => {
    const l = d.audioLanes.find((x) => x.id === laneId)
    if (l) l.muted = muted
  })
}

// ---------------------------------------------------------------- helpers for UI

/** File name without folder / extension ("captures/shot1/F012.CR3" -> "F012"). */
export function fileStem(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

/** Display name of a placement (its asset's file stem). */
export function frameName(p: Project, trackFrameId: Id): string {
  const [ref] = collectFrames(p, [trackFrameId])
  const a = ref ? p.assets[ref.frame.assetId] : undefined
  return a ? fileStem(a.file) : 'frame'
}

/** Shot frame in the active track where the next capture lands (insert point / gap at the playhead / end). */
export function liveSlotStart(p: Project): number {
  return captureSlot(p).start
}
