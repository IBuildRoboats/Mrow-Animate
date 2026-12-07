/** Project edits for audio: imported files (Library > Audio) and clips on audio lanes. All undoable. */
import type { Draft } from 'immer'
import type { AudioAsset, AudioClip, Id, Project } from '@shared/project'
import { chooseLane } from '@shared/audio'
import { laneFree, splitClip } from '@shared/audioEdit'
import { newId } from '@shared/factory'
import { getProject, mutate, mutateSession } from '@/state/projectStore'

/** Asset a clip plays: by id, else (older clips) by file. */
export function clipAsset(p: Pick<Project, 'audioAssets'>, c: AudioClip): AudioAsset | undefined {
  return (c.assetId && p.audioAssets[c.assetId]) || Object.values(p.audioAssets).find((a) => a.file === c.file)
}

/** Lane names each asset is used on (asset id -> names, in lane order, deduped). */
export function audioUsage(p: Pick<Project, 'audioAssets' | 'audioLanes' | 'audioClips'>): Map<Id, string[]> {
  const out = new Map<Id, string[]>()
  for (const lane of p.audioLanes)
    for (const c of p.audioClips) {
      if (c.laneId !== lane.id) continue
      const a = clipAsset(p, c)
      if (!a) continue
      const list = out.get(a.id) ?? []
      if (!list.includes(lane.name)) list.push(lane.name)
      out.set(a.id, list)
    }
  return out
}

export function addAudioAssets(assets: AudioAsset[]): void {
  if (!assets.length) return
  mutate(assets.length === 1 ? 'Import audio' : `Import ${assets.length} audio files`, (d) => {
    for (const a of assets) d.audioAssets[a.id] = a
  })
}

/** Removes UNUSED audio assets (files on disk are kept). Returns how many were removed. */
export function removeAudioAssets(ids: Id[]): number {
  const p = getProject()
  const used = audioUsage(p)
  const gone = ids.filter((id) => p.audioAssets[id] && !used.has(id))
  if (!gone.length) return 0
  mutate(gone.length === 1 ? 'Remove audio from project' : `Remove ${gone.length} audio files from project`, (d) => {
    for (const id of gone) delete d.audioAssets[id]
  })
  return gone.length
}

export interface ClipPlacement {
  assetId: Id
  /** Seconds on the project timeline. */
  start: number
}

/**
 * Places clips (full file length each). Each goes on `laneId` if it's free there, else the next free lane
 * below, else a new lane at the bottom. Returns the new clip ids.
 */
export function placeAudioClips(items: ClipPlacement[], laneId: Id): Id[] {
  const p = getProject()
  const valid = items.filter((it) => p.audioAssets[it.assetId])
  if (!valid.length) return []
  const ids: Id[] = []
  mutate(valid.length === 1 ? 'Place audio clip' : `Place ${valid.length} audio clips`, (d) => {
    for (const it of valid) {
      const a = d.audioAssets[it.assetId]
      const start = Math.max(0, it.start)
      let lane = chooseLane(d.audioLanes, d.audioClips, laneId, start, a.duration)
      if (!lane) lane = addLane(d)
      const clip: AudioClip = { id: newId(), laneId: lane, assetId: a.id, file: a.file, start, offset: 0, duration: a.duration }
      d.audioClips.push(clip)
      ids.push(clip.id)
    }
    d.audioClips.sort((x, y) => x.start - y.start)
  })
  return ids
}

/** Adds an audio lane ("Audio N") at the bottom. Returns its id. */
function addLane(d: Draft<Project>): Id {
  const id = newId()
  let n = d.audioLanes.length + 1
  while (d.audioLanes.some((l) => l.name === `Audio ${n}`)) n++
  d.audioLanes.push({ id, name: `Audio ${n}`, gain: 1, muted: false })
  return id
}

// ---------------------------------------------------------------- audio lanes

/** Max lane volume: 4 = +12 dB (twice as loud to the ear; the output limiter keeps it from clipping). */
export const MAX_LANE_GAIN = 4
/** Volume knob taper: 0 dB at the middle, +12 dB at the right stop, -48 dB just above the left stop (= off). */
const DB_MAX = 12
const DB_MIN = -48

/** Knob position (0..1) -> lane gain (linear). 0 = off, 0.5 = 100%, 1 = +12 dB. */
export function knobToGain(pos: number): number {
  if (pos <= 0.001) return 0
  const x = Math.min(1, pos)
  const db = x >= 0.5 ? (x - 0.5) * 2 * DB_MAX : (0.5 - x) * 2 * DB_MIN
  return Math.pow(10, db / 20)
}

/** Lane gain -> knob position (0..1). */
export function gainToKnob(gain: number): number {
  if (!(gain > 0)) return 0
  const db = 20 * Math.log10(Math.min(MAX_LANE_GAIN, gain))
  return db >= 0 ? 0.5 + db / DB_MAX / 2 : Math.max(0.001, 0.5 - db / DB_MIN / 2)
}

/** "100% · 0 dB", "251% · +8 dB", "Off". */
export function formatGain(gain: number): string {
  if (!(gain > 0)) return 'Off'
  const db = 20 * Math.log10(gain)
  const d = Math.abs(db) < 0.05 ? '0' : `${db > 0 ? '+' : '−'}${Math.abs(db).toFixed(Math.abs(db) < 10 ? 1 : 0)}`
  return `${Math.round(gain * 100)}% · ${d} dB`
}

/** Adds an audio lane ("Audio N") at the bottom. Returns its id. */
export function addAudioLane(): Id {
  let id = ''
  mutate('Add audio track', (d) => {
    id = addLane(d)
  })
  return id
}

export function renameAudioLane(laneId: Id, name: string): void {
  const n = name.trim()
  const lane = getProject().audioLanes.find((l) => l.id === laneId)
  if (!n || !lane || lane.name === n) return
  mutate('Rename audio track', (d) => {
    const l = d.audioLanes.find((x) => x.id === laneId)
    if (l) l.name = n
  })
}

/** Deletes an audio lane and its clips (the imported files stay in the library). Keeps at least one lane. */
export function deleteAudioLane(laneId: Id, confirm: (msg: string) => boolean = (m) => window.confirm(m)): boolean {
  const p = getProject()
  const lane = p.audioLanes.find((l) => l.id === laneId)
  if (!lane || p.audioLanes.length <= 1) return false
  const n = p.audioClips.filter((c) => c.laneId === laneId).length
  if (n > 0 && !confirm(`Delete "${lane.name}" and its ${n} clip${n === 1 ? '' : 's'}?
The audio files stay in the library.`))
    return false
  mutate(`Delete ${lane.name}`, (d) => {
    d.audioLanes = d.audioLanes.filter((l) => l.id !== laneId)
    d.audioClips = d.audioClips.filter((c) => c.laneId !== laneId)
  })
  return true
}

const clampGain = (g: number): number => Math.round(Math.min(MAX_LANE_GAIN, Math.max(0, g)) * 10000) / 10000

/** Sets a lane's volume (0–4, 1 = 100%) as one undo step. */
export function setAudioLaneGain(laneId: Id, gain: number): void {
  const g = clampGain(gain)
  const lane = getProject().audioLanes.find((l) => l.id === laneId)
  if (!lane || lane.gain === g) return
  mutate(`Volume ${lane.name} ${formatGain(g)}`, (d) => {
    const l = d.audioLanes.find((x) => x.id === laneId)
    if (l) l.gain = g
  })
}

/** Live volume while dragging the dial (heard during playback; not an undo step: see setAudioLaneGain). */
export function previewAudioLaneGain(laneId: Id, gain: number): void {
  const g = clampGain(gain)
  mutateSession((d) => {
    const l = d.audioLanes.find((x) => x.id === laneId)
    if (l) l.gain = g
  })
}

export function removeAudioClips(ids: Id[]): void {
  const gone = new Set(ids)
  if (!getProject().audioClips.some((c) => gone.has(c.id))) return
  mutate(ids.length === 1 ? 'Remove audio clip' : `Remove ${ids.length} audio clips`, (d) => {
    d.audioClips = d.audioClips.filter((c) => !gone.has(c.id))
  })
}

// ---------------------------------------------------------------- clip edits (timeline)

const findClip = (d: { audioClips: AudioClip[] }, id: Id): AudioClip | undefined => d.audioClips.find((c) => c.id === id)

/**
 * Moves a clip to `start` (seconds) on `laneId` as one undo step. Refused (false) if it would overlap
 * another clip there.
 */
export function moveAudioClip(id: Id, laneId: Id, start: number): boolean {
  const p = getProject()
  const c = findClip(p, id)
  if (!c || !p.audioLanes.some((l) => l.id === laneId)) return false
  const s = Math.max(0, start)
  if (c.laneId === laneId && Math.abs(c.start - s) < 1e-9) return true
  if (!laneFree(p.audioClips, laneId, s, c.duration, id)) return false
  const lane = p.audioLanes.find((l) => l.id === laneId)!
  mutate(laneId === c.laneId ? 'Move audio clip' : `Move audio clip to ${lane.name}`, (d) => {
    const x = findClip(d, id)
    if (!x) return
    x.laneId = laneId
    x.start = s
    d.audioClips.sort((a, b) => a.start - b.start)
  })
  return true
}

/** Sets a clip's timing after a trim or slip (one undo step). */
export function setAudioClipTiming(id: Id, t: { start: number; offset: number; duration: number }, label: string): void {
  const c = findClip(getProject(), id)
  if (!c) return
  const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9
  if (same(c.start, t.start) && same(c.offset, t.offset) && same(c.duration, t.duration)) return
  mutate(label, (d) => {
    const x = findClip(d, id)
    if (!x) return
    x.start = t.start
    x.offset = t.offset
    x.duration = t.duration
    d.audioClips.sort((a, b) => a.start - b.start)
  })
}

/** Razor: cuts a clip in two at `at` seconds. Returns the new (right-hand) clip's id, or null. */
export function splitAudioClip(id: Id, at: number): Id | null {
  const c = findClip(getProject(), id)
  if (!c) return null
  const parts = splitClip(c, at, newId())
  if (!parts) return null
  mutate('Cut audio clip', (d) => {
    const i = d.audioClips.findIndex((x) => x.id === id)
    if (i < 0) return
    d.audioClips.splice(i, 1, parts[0], parts[1])
  })
  return parts[1].id
}

/** Project frame -> seconds. Clip starts land on frame boundaries. */
export function frameToSec(frame: number, fps: number): number {
  return Math.max(0, Math.round(frame)) / fps
}
