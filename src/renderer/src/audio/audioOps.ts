/** Project edits for audio: imported files (Library > Audio) and clips on audio lanes. All undoable. */
import type { Draft } from 'immer'
import type { AudioAsset, AudioClip, Id, Project } from '@shared/project'
import { chooseLane } from '@shared/audio'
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

/** Max lane volume (2 = 200%, about +6 dB). */
export const MAX_LANE_GAIN = 2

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

const clampGain = (g: number): number => Math.round(Math.min(MAX_LANE_GAIN, Math.max(0, g)) * 100) / 100

/** Sets a lane's volume (0–2, 1 = 100%) as one undo step. */
export function setAudioLaneGain(laneId: Id, gain: number): void {
  const g = clampGain(gain)
  const lane = getProject().audioLanes.find((l) => l.id === laneId)
  if (!lane || lane.gain === g) return
  mutate(`Volume ${lane.name} ${Math.round(g * 100)}%`, (d) => {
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

/** Project frame -> seconds. Clip starts land on frame boundaries. */
export function frameToSec(frame: number, fps: number): number {
  return Math.max(0, Math.round(frame)) / fps
}
