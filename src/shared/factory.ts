import { nanoid } from 'nanoid'
import {
  PROJECT_VERSION,
  PRESET_COLORS,
  TRACK_COLORS,
  CAPTURE_STYLES,
  defaultSession,
  type SessionState,
  type Project,
  type Shot,
  type SplitLine,
  type Track
} from './project'
import { migrateSplitLine } from './splitGeometry'
import { sanitizeAlternateLanes } from './captureStyle'

export const newId = (): string => nanoid(10)

export function newTrack(index: number): Track {
  return {
    id: newId(),
    name: `Track ${index + 1}`,
    color: TRACK_COLORS[index % TRACK_COLORS.length],
    visible: true,
    locked: false,
    frames: []
  }
}

/**
 * Tracks are shared by every shot: lane N is "Track N" in all of them. Each shot keeps its own Track object
 * (own id, own frames) but every shot has the same number of tracks, with the same name, colour, visibility
 * and lock. Pads shots that are short of tracks, copying those settings from the first shot that has them.
 * Mutates `shots` (works on immer drafts too).
 */
export function syncTrackLanes(shots: Shot[]): void {
  const n = Math.max(1, ...shots.map((s) => s.tracks.length))
  for (let i = 0; i < n; i++) {
    const model = shots.find((s) => s.tracks[i])?.tracks[i]
    for (const s of shots) {
      while (s.tracks.length <= i) {
        const t = newTrack(s.tracks.length)
        if (model && s.tracks.length === i)
          Object.assign(t, { name: model.name, color: model.color, visible: model.visible, locked: model.locked })
        s.tracks.push(t)
      }
    }
  }
}

export function newShot(index: number): Shot {
  return { id: newId(), name: `Shot ${index + 1}`, tracks: [newTrack(0)], splits: [] }
}

export function newProject(name: string): Project {
  const shot = newShot(0)
  const presetId = newId()
  return {
    version: PROJECT_VERSION,
    name,
    fps: 24,
    defaultHold: 1,
    captureFormat: null,
    aspect: { w: 16, h: 9 },
    shots: [shot],
    assets: {},
    presets: [{ id: presetId, name: 'Default', color: PRESET_COLORS[0], settings: {} }],
    audioAssets: {},
    // New projects start with one audio lane; right-click an audio lane to add more.
    audioLanes: [{ id: newId(), name: 'Music', gain: 1, muted: false }],
    audioClips: [],
    markers: [],
    storyboard: [],
    focusPoints: [],
    captureCounter: 0,
    session: {
      ...defaultSession(),
      activeShotId: shot.id,
      activeTrackId: shot.tracks[0].id,
      activePresetId: presetId
    }
  }
}

/** Upgrades older / partial project files to the current shape. */
export function migrateProject(raw: unknown): Project {
  const p = raw as Partial<Project>
  const base = newProject(p.name ?? 'Untitled')
  const merged: Project = {
    ...base,
    ...p,
    version: PROJECT_VERSION,
    session: { ...defaultSession(), ...(p.session ?? {}) }
  } as Project
  merged.session.onion = { ...defaultSession().onion, ...(p.session?.onion ?? {}) }
  merged.session.guides = { ...defaultSession().guides, ...(p.session?.guides ?? {}) }
  merged.session.deflicker = { ...defaultSession().deflicker, ...(p.session?.deflicker ?? {}) }
  // The old `autoAlternate` boolean (no UI) became the capture style drop-down.
  const oldSession = (p.session ?? {}) as Partial<SessionState> & { autoAlternate?: boolean }
  if (!oldSession.captureStyle || !CAPTURE_STYLES.includes(oldSession.captureStyle))
    merged.session.captureStyle = oldSession.autoAlternate ? 'alternate' : 'normal'
  delete (merged.session as SessionState & { autoAlternate?: boolean }).autoAlternate
  if (!Array.isArray(merged.session.testShots)) merged.session.testShots = []
  merged.session.alternateLanes = sanitizeAlternateLanes(merged.session.alternateLanes)
  if (!merged.shots?.length) merged.shots = base.shots
  // Projects from before the audio library have no audioAssets.
  if (!merged.audioAssets || typeof merged.audioAssets !== 'object') merged.audioAssets = {}
  if (!Array.isArray(merged.audioLanes) || !merged.audioLanes.length) merged.audioLanes = base.audioLanes
  if (!Array.isArray(merged.audioClips)) merged.audioClips = []
  // v1 projects stored one split per shot (splitLines + regions): it becomes the split of every frame.
  merged.shots = merged.shots.map((s) => {
    const old = s as Shot & { splitLines?: SplitLine[]; regions?: Record<string, string> }
    if (Array.isArray(old.splits)) return s
    const { splitLines, regions, ...rest } = old
    return { ...rest, splits: splitLines?.length ? [{ frame: 0, lines: splitLines, regions: regions ?? {} }] : [] }
  })
  // Split lines from before polylines stored two points `a` / `b`: they become `points: [a, b]`.
  merged.shots = merged.shots.map((s) => ({
    ...s,
    splits: s.splits.map((k) => ({ ...k, lines: (k.lines ?? []).map(migrateSplitLine) }))
  }))
  // Older projects could have a different number of tracks per shot: every shot now has them all.
  syncTrackLanes(merged.shots)
  if (!merged.session.activeShotId || !merged.shots.some((s) => s.id === merged.session.activeShotId)) {
    merged.session.activeShotId = merged.shots[0].id
    merged.session.activeTrackId = merged.shots[0].tracks[0]?.id ?? null
  }
  return merged
}
