/**
 * Project data model. Serialized as `project.mrow.json` in the project folder.
 * All file paths are relative to the project folder, with forward slashes.
 *
 * Timing rules:
 * - Track frames are measured in project frames (holds). Changing fps re-times holds.
 * - Audio clips, markers and storyboard pins are positioned in SECONDS on the project timeline,
 *   so they keep real-time sync when fps changes.
 */

import type { SplitKey } from './splits'
import { splitSide } from './splitGeometry'
import { defaultDeflicker, type DeflickerSettings, type FrameLuma } from './deflicker'

export type Id = string

export const PROJECT_FILE = 'project.mrow.json'
export const PROJECT_VERSION = 1

export interface Project {
  version: typeof PROJECT_VERSION
  name: string
  fps: number
  /** Default hold for new captures (1 = ones, 2 = twos). */
  defaultHold: number
  /** Camera image-quality value chosen for the project (driver-specific, e.g. "RAW", "JPEG_L"). */
  captureFormat: string | null
  /** Output aspect / resolution hint for guides and export. */
  aspect: { w: number; h: number }
  shots: Shot[]
  /** Every captured / imported image, keyed by id. Track frames reference these. */
  assets: Record<Id, FrameAsset>
  presets: CameraPreset[]
  /** Imported sound files (Library > Audio), keyed by id. Audio clips reference these. */
  audioAssets: Record<Id, AudioAsset>
  audioLanes: AudioLane[]
  audioClips: AudioClip[]
  markers: Marker[]
  storyboard: StoryboardPin[]
  /** Saved focus points (Focus panel). */
  focusPoints: FocusPoint[]
  /** Monotonic counter used to name captured files (never reused, even after deletes). */
  captureCounter: number
  /** Persisted session state so reopening a project restores the working context. */
  session: SessionState
}

export interface FrameAsset {
  id: Id
  /** Original file from the camera (RAW or JPEG), relative path. */
  file: string
  /** JPEG preview (~1920px) used for UI, onion skin and playback. */
  preview: string
  /** Small thumbnail (~320px) for library/timeline. */
  thumb: string
  width: number
  height: number
  capturedAt: string
  /** Shot / track the asset was originally captured into (library grouping). */
  originShotId: Id | null
  originTrackIndex: number | null
  /** Preset used at capture time (snapshot of name+color so renames don't rewrite history). */
  preset: { id: Id | null; name: string; color: string } | null
  /** Camera settings at capture time (property id -> value). */
  settings: Record<string, string>
  kind: 'capture' | 'import' | 'storyboard'
  /**
   * Brightness stats measured once from the thumbnail, for deflicker (shared/deflicker.ts). Written in the
   * background without an undo entry; missing until measured.
   */
  luma?: FrameLuma
}

export interface Shot {
  id: Id
  name: string
  tracks: Track[]
  /**
   * Per-frame split lines + region->track maps, as keys sorted by position (see shared/splits.ts).
   * A region is identified by its side-of-line signature (see `regionKey`).
   */
  splits: SplitKey[]
}

export interface Track {
  id: Id
  name: string
  color: string
  visible: boolean
  locked: boolean
  frames: TrackFrame[]
}

/** One placement of an asset on a track. The same asset may be placed several times. */
export interface TrackFrame {
  id: Id
  assetId: Id
  /** Number of project frames this image is held for (>= 1). */
  hold: number
  /**
   * Empty project frames on the track right before this frame (a gap: the track shows nothing there).
   * Missing = 0, so frames stay put on the timeline. Trailing gaps aren't stored: a track just ends.
   * Edit helpers live in shared/trackGaps.ts.
   */
  gapBefore?: number
}

/** Gap (empty project frames) before a track frame; missing / invalid = 0. */
export function gapOf(f: Pick<TrackFrame, 'gapBefore'>): number {
  const g = f.gapBefore
  return typeof g === 'number' && g > 0 ? Math.round(g) : 0
}

/**
 * Split line: a polyline through 2+ points in normalized image coords (0..1). The first and last
 * segments extend as infinite rays, so 2 points = an infinite straight line. Files from before polylines
 * stored `a` / `b` instead of `points` (upgraded on load, see shared/splitGeometry.ts).
 */
export interface SplitLine {
  id: Id
  points: { x: number; y: number }[]
  /** Feather width as a fraction of image width (0 = hard cut). */
  feather: number
}

export interface FocusPoint {
  id: Id
  name: string
  /** Where to zoom live view to check this point (normalized). */
  center: { x: number; y: number }
  zoom: number
  /**
   * Legacy (points saved before lens homing): lens position in small-step units relative to an arbitrary
   * per-session reference. Kept so old points still load; recall can't use it, the UI marks them "approximate".
   * New points write null and use `lens`.
   */
  steps: number | null
  /**
   * Lens position measured from the near end stop: net focus-drive steps of each size since the lens was homed
   * (+ = toward far). Recall homes the lens and replays these. Absent / null = no lens position saved.
   */
  lens?: LensSteps | null
}

/** Net focus-drive steps per step size (large = Near/Far 3, medium = 2, small = 1). Sizes are lens-dependent. */
export interface LensSteps {
  large: number
  medium: number
  small: number
}

export interface CameraPreset {
  id: Id
  name: string
  color: string
  /** Camera property id -> value. */
  settings: Record<string, string>
}

export interface AudioLane {
  id: Id
  name: string
  gain: number
  muted: boolean
}

/** An imported sound file, copied (or converted to WAV) into the project's Audio/ folder. */
export interface AudioAsset {
  id: Id
  /** Original file name, for display (e.g. "line 3.mp4"). */
  name: string
  /** Playable copy inside the project, relative path (e.g. "Audio/line 3.wav"). */
  file: string
  /** Full length of the file, seconds. */
  duration: number
  /** Channel count of the decoded audio (1 = mono). */
  channels: number
  importedAt: string
}

export interface AudioClip {
  id: Id
  laneId: Id
  /** Audio asset this clip plays (clips from before the audio library may only have `file`). */
  assetId?: Id
  file: string
  /** Position on the project timeline, seconds. */
  start: number
  /** Offset into the source file, seconds. */
  offset: number
  duration: number
}

export interface Marker {
  id: Id
  /** Seconds on the project timeline. */
  time: number
  label: string
  color: string
}

export interface StoryboardPin {
  id: Id
  /** Seconds on the project timeline. */
  time: number
  assetId: Id
  note: string
}

export type OnionMode = 'blend' | 'flip' | 'difference' | 'tint'

export interface OnionSettings {
  enabled: boolean
  /** Auto onion: previous N frames of the active track (0 = off). */
  lastN: number
  /** Manually pinned ASSET ids (from timeline frames or the library, any shot/track). */
  pinned: Id[]
  strength: number
  mode: OnionMode
  smartAverage: boolean
}

export interface GuideSettings {
  thirds: boolean
  grid: boolean
  center: boolean
  safe: boolean
  /** Aspect mask, e.g. 2.39 for scope; null = off. */
  aspectMask: number | null
  splitLines: boolean
}

/**
 * Capture mode: 'normal' = straight through on the working track; 'alternate' = after each capture, switch to the
 * other track of session.alternateLanes and shoot the same moment there (T2, T3, T2, …; needs 2+ tracks); 'test' = test shot into
 * `.mrow/tests/`, nothing added to the timeline.
 */
export type CaptureStyle = 'normal' | 'alternate' | 'test'
export const CAPTURE_STYLES: readonly CaptureStyle[] = ['normal', 'alternate', 'test']

export interface SessionState {
  activeShotId: Id | null
  activeTrackId: Id | null
  /** Insert position for the next capture inside the active track (index), null = append. */
  insertIndex: number | null
  /** Playhead, in project frames. */
  playhead: number
  activePresetId: Id | null
  onion: OnionSettings
  guides: GuideSettings
  /** What the capture button / Enter does (see CaptureStyle). Replaces the old `autoAlternate` boolean. */
  captureStyle: CaptureStyle
  /** The two lanes (0-based track indexes, same in every shot) that 'alternate' switches between. */
  alternateLanes: [number, number]
  /**
   * Test shots (files in `.mrow/tests/`), oldest first. Not project assets: never on the timeline. Kept in the
   * session because undo restores everything but the session, and test shots must not come and go with undo.
   */
  testShots: FrameAsset[]
  /** Deflicker in frame view / playback (and the export default). */
  deflicker: DeflickerSettings
  /**
   * In / Out play range: half-open [start, end) in project frames (Out is the frame after the last one played).
   * Space plays it (looping when Loop is on). Null = no range. Not undoable, like the playhead.
   */
  playRange: { start: number; end: number } | null
}

export const TRACK_COLORS = ['#3fb6b2', '#e0a03a', '#b47ce8', '#e06a8a', '#6aa8e0', '#9fcf5a']
export const PRESET_COLORS = ['#e0a03a', '#5b8ee6', '#3fb6b2', '#d0607a', '#9a7de0', '#88b04b']
export const MARKER_COLORS = ['#e05a5a', '#e0b23a', '#9a7de0', '#3fb6b2', '#5b8ee6']

/** Side-of-line signature for a point (normalized coords) against all split lines of a shot. */
export function regionKey(lines: Pick<SplitLine, 'points'>[], p: { x: number; y: number }, aspect = 1): string {
  return lines.map((l) => splitSide(l, p, aspect)).join('')
}

/** Total length of a track in project frames. */
export function trackLength(t: Pick<Track, 'frames'>): number {
  let n = 0
  for (const f of t.frames) n += gapOf(f) + f.hold
  return n
}

/** Length of a shot = its longest track (min 1 so empty shots stay visible). */
export function shotLength(s: Shot): number {
  return Math.max(1, ...s.tracks.map(trackLength))
}

/** Start frame of each shot on the project timeline. */
export function shotStarts(p: Project): number[] {
  const out: number[] = []
  let acc = 0
  for (const s of p.shots) {
    out.push(acc)
    acc += shotLength(s)
  }
  return out
}

export function projectLength(p: Project): number {
  return p.shots.reduce((a, s) => a + shotLength(s), 0)
}

/** Index of the track frame shown at `frameInShot` (respecting holds), or -1 (in a gap / past the end). */
export function frameIndexAt(t: Pick<Track, 'frames'>, frameInShot: number): number {
  let acc = 0
  for (let i = 0; i < t.frames.length; i++) {
    acc += gapOf(t.frames[i])
    if (frameInShot < acc) return -1
    acc += t.frames[i].hold
    if (frameInShot < acc) return i
  }
  return -1
}

/** Start (in shot frames) of each frame in a track (gaps included). */
export function frameStarts(t: Pick<Track, 'frames'>): number[] {
  const out: number[] = []
  let acc = 0
  for (const f of t.frames) {
    acc += gapOf(f)
    out.push(acc)
    acc += f.hold
  }
  return out
}

export function defaultSession(): SessionState {
  return {
    activeShotId: null,
    activeTrackId: null,
    insertIndex: null,
    playhead: 0,
    activePresetId: null,
    onion: { enabled: true, lastN: 3, pinned: [], strength: 0.45, mode: 'blend', smartAverage: true },
    guides: { thirds: true, grid: false, center: false, safe: false, aspectMask: null, splitLines: true },
    captureStyle: 'normal',
    alternateLanes: [0, 1],
    testShots: [],
    deflicker: defaultDeflicker(),
    playRange: null
  }
}
