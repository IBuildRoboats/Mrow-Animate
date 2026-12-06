/**
 * Frame / shot / track / marker / storyboard editing operations (timeline + library).
 * Every structural change goes through `mutate` (undoable) with a readable label.
 * Ops also clean up UI references (selection, retake target, preview, onion pins) to things they remove.
 */
import { current, type Draft } from 'immer'
import { dropTrackFromSplits } from '@shared/splits'
import type { FrameAsset, Id, Marker, Project, Shot, StoryboardPin, Track, TrackFrame } from '@shared/project'
import { MARKER_COLORS, frameIndexAt, shotStarts } from '@shared/project'
import { newId } from '@shared/factory'
import { getProject, mutate } from './projectStore'
import { activeTrack, shotAt } from './selectors'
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

/**
 * Runs a structural edit while keeping the capture insert point attached to the frame it precedes
 * (so inserting/removing frames earlier in the active track doesn't shift where the next capture lands).
 */
function preserveInsertPoint(d: D, edit: () => void): void {
  const idx = d.session.insertIndex
  const before = draftActiveTrack(d)
  const anchor = idx != null && before ? before.frames[idx]?.id : undefined
  edit()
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

// ---------------------------------------------------------------- frames

/** Deletes placements. Their assets stay in the library. */
export function deleteFrames(ids: Id[]): void {
  const p = getProject()
  const refs = skipLocked(collectFrames(p, ids))
  if (!refs.length) return
  const gone = new Set(refs.map((r) => r.frame.id))
  const retake = viewedFrameSlot(p, gone)
  mutate(refs.length === 1 ? 'Delete frame' : `Delete ${refs.length} frames`, (d) => {
    preserveInsertPoint(d, () => {
      for (const s of d.shots)
        for (const t of s.tracks) if (t.frames.some((f) => gone.has(f.id))) t.frames = t.frames.filter((f) => !gone.has(f.id))
    })
    if (retake) {
      // The frame being viewed was deleted: the next capture goes into its slot.
      const t = draftActiveTrack(d)
      const n = t ? t.frames.filter((f) => !gone.has(f.id)).length : 0
      d.session.insertIndex = retake.index >= n ? null : retake.index
      d.session.playhead = retake.playhead
    }
  })
  forgetFrames(gone)
  // ...and the viewer goes back to live view so it can be reshot straight away.
  if (retake) useUiStore.getState().set({ viewMode: 'live', previewAssetId: null })
}

/**
 * When the working track's frame under the playhead is among `gone`: its index in that track (counting only
 * frames that survive before it) and the playhead at its start.
 */
function viewedFrameSlot(p: Project, gone: Set<Id>): { index: number; playhead: number } | null {
  const { shotIndex, inShot } = shotAt(p, p.session.playhead)
  const shot = p.shots[shotIndex]
  const track = activeTrack(p)
  if (!shot || !shot.tracks.some((t) => t.id === track.id)) return null
  const i = frameIndexAt(track, inShot)
  if (i < 0 || !gone.has(track.frames[i].id)) return null
  const index = track.frames.slice(0, i).filter((f) => !gone.has(f.id)).length
  let start = 0
  for (let k = 0; k < i; k++) if (!gone.has(track.frames[k].id)) start += track.frames[k].hold
  return { index, playhead: shotStarts(p)[shotIndex] + start }
}

/**
 * Moves (or copies with `copy`) placements to `targetTrackId`, inserting them before `index`
 * (index into the target track as it is *before* the move). Frames keep timeline order.
 * Returns the ids of the placed frames (new ids when copying) and selects them.
 */
export function moveFrames(ids: Id[], targetTrackId: Id, index: number, copy = false): Id[] {
  const p = getProject()
  const target = findTrack(p, targetTrackId)
  if (!target) return []
  if (target.track.locked) {
    toast('Target track is locked')
    return []
  }
  const refs = copy ? collectFrames(p, ids) : skipLocked(collectFrames(p, ids))
  if (!refs.length) return []
  const placed: TrackFrame[] = refs.map((r) => (copy ? { id: newId(), assetId: r.frame.assetId, hold: r.frame.hold } : { ...r.frame }))
  const moving = new Set(refs.map((r) => r.frame.id))
  const at0 = Math.max(0, Math.min(index, target.track.frames.length))

  if (!copy) {
    // No-op check: same resulting order in the target track and nothing comes from elsewhere.
    if (refs.every((r) => r.track.id === targetTrackId)) {
      const rest = target.track.frames.filter((f) => !moving.has(f.id))
      const at = at0 - target.track.frames.slice(0, at0).filter((f) => moving.has(f.id)).length
      const result = [...rest.slice(0, at), ...placed, ...rest.slice(at)].map((f) => f.id)
      if (result.join() === target.track.frames.map((f) => f.id).join()) return placed.map((f) => f.id)
    }
  }

  const n = placed.length
  mutate(copy ? `Copy ${plural(n, 'frame')}` : `Move ${plural(n, 'frame')}`, (d) =>
    preserveInsertPoint(d, () => {
      const t = draftTrack(d, targetTrackId)
      if (!t) return
      let at = at0
      if (!copy) {
        at -= t.frames.slice(0, at0).filter((f) => moving.has(f.id)).length
        for (const s of d.shots)
          for (const tr of s.tracks) if (tr.frames.some((f) => moving.has(f.id))) tr.frames = tr.frames.filter((f) => !moving.has(f.id))
      }
      t.frames.splice(Math.max(0, Math.min(at, t.frames.length)), 0, ...placed)
    })
  )
  const out = placed.map((f) => f.id)
  useUiStore.getState().set({ selection: out })
  return out
}

/** Duplicates placements; copies land right after the last selected frame of each track. Selects the copies. */
export function duplicateFrames(ids: Id[]): Id[] {
  const refs = skipLocked(collectFrames(getProject(), ids))
  if (!refs.length) return []
  const byTrack = new Map<Id, FrameRef[]>()
  for (const r of refs) byTrack.set(r.track.id, [...(byTrack.get(r.track.id) ?? []), r])
  const created: Id[] = []
  const plan = [...byTrack].map(([trackId, list]) => {
    const copies = list.map((r) => ({ id: newId(), assetId: r.frame.assetId, hold: r.frame.hold }))
    created.push(...copies.map((c) => c.id))
    return { trackId, after: list[list.length - 1].frame.id, copies }
  })
  mutate(refs.length === 1 ? 'Duplicate frame' : `Duplicate ${refs.length} frames`, (d) =>
    preserveInsertPoint(d, () => {
      for (const step of plan) {
        const t = draftTrack(d, step.trackId)
        if (!t) continue
        const i = t.frames.findIndex((f) => f.id === step.after)
        t.frames.splice(i + 1, 0, ...step.copies)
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
  mutate(`Hold ×${h}`, (d) => {
    for (const s of d.shots) for (const t of s.tracks) for (const f of t.frames) if (set.has(f.id)) f.hold = h
  })
}

/** Adds `delta` to each frame's hold (min 1). */
export function changeHold(ids: Id[], delta: number): void {
  const refs = skipLocked(collectFrames(getProject(), ids))
  const set = new Set(refs.filter((r) => clampHold(r.frame.hold + delta) !== r.frame.hold).map((r) => r.frame.id))
  if (!set.size) return
  mutate(delta > 0 ? 'Increase hold' : 'Decrease hold', (d) => {
    for (const s of d.shots) for (const t of s.tracks) for (const f of t.frames) if (set.has(f.id)) f.hold = clampHold(f.hold + delta)
  })
}

/** Places library assets (new placements, default hold) into a track before `index`. Selects them. */
export function placeAssets(assetIds: Id[], trackId: Id, index: number): Id[] {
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
      t.frames.splice(Math.max(0, Math.min(index, t.frames.length)), 0, ...placed)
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
  mutate('Rename track', (d) => {
    const t = draftTrack(d, trackId)
    if (t) t.name = n
  })
}

export function setTrackFlags(trackId: Id, patch: { visible?: boolean; locked?: boolean }): void {
  const found = findTrack(getProject(), trackId)
  if (!found) return
  const label =
    patch.locked !== undefined ? (patch.locked ? 'Lock track' : 'Unlock track') : patch.visible ? 'Show track' : 'Hide track'
  mutate(label, (d) => {
    const t = draftTrack(d, trackId)
    if (t) Object.assign(t, patch)
  })
}

/** Deletes a track from its shot (asks first if it has frames). Returns true if deleted. */
export function deleteTrack(trackId: Id, confirm: Confirm = defaultConfirm): boolean {
  const found = findTrack(getProject(), trackId)
  if (!found) return false
  if (found.shot.tracks.length <= 1) {
    toast('A shot needs at least one track')
    return false
  }
  const n = found.track.frames.length
  if (n > 0 && !confirm(`Delete "${found.track.name}" of ${found.shot.name} and its ${plural(n, 'frame placement')}?\nThe captured images stay in the library.`))
    return false
  const gone = new Set(found.track.frames.map((f) => f.id))
  mutate(`Delete ${found.track.name}`, (d) => {
    const shot = d.shots[found.shotIndex]
    shot.tracks.splice(found.trackIndex, 1)
    shot.splits = dropTrackFromSplits(current(shot.splits), trackId)
    if (d.session.activeTrackId === trackId) {
      d.session.activeTrackId = shot.tracks[Math.min(found.trackIndex, shot.tracks.length - 1)].id
      d.session.insertIndex = null
    }
  })
  forgetFrames(gone)
  return true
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

/** The active track's insert slot (where the next capture lands). */
export function liveInsertIndex(p: Project): number {
  const t = activeTrack(p)
  return Math.min(p.session.insertIndex ?? t.frames.length, t.frames.length)
}
