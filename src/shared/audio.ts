/**
 * Audio helpers shared by main (import / probing with ffmpeg) and the renderer (placing clips).
 * Pure functions only.
 */
import type { AudioClip, AudioLane, Id } from './project'

/** Every extension the import dialog / drag-and-drop accepts. Video containers use their first audio track. */
export const AUDIO_EXTENSIONS = ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'aif', 'aiff', 'aifc', 'wma', 'mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi']

/** Files with these extensions are copied as-is when their codec is one Chromium decodes. */
const COPY_EXTENSIONS = new Set(['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus'])
/** Codecs (ffmpeg names) Chromium's decodeAudioData handles. */
const CHROMIUM_CODECS = new Set(['pcm_u8', 'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'mp3', 'aac', 'flac', 'vorbis', 'opus'])

export function extOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
}

export function isAudioPath(path: string): boolean {
  return AUDIO_EXTENSIONS.includes(extOf(path))
}

export interface ProbeInfo {
  /** Container duration in seconds (null if ffmpeg didn't report one). */
  duration: number | null
  /** ffmpeg codec name of the first audio stream, null = no audio track. */
  audioCodec: string | null
  /** Has a real video stream (cover art doesn't count). */
  hasVideo: boolean
  /** ffmpeg couldn't open the file at all. */
  unreadable: boolean
}

/** Parses the stderr of `ffmpeg -i <file>` (no output) into what import needs. */
export function parseProbe(stderr: string): ProbeInfo {
  const d = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(stderr)
  const audio = /Stream #\d+:\d+[^\n]*?: Audio: ([A-Za-z0-9_]+)/.exec(stderr)
  const hasVideo = stderr.split(/\r?\n/).some((l) => /Stream #\d+:\d+[^\n]*?: Video: /.test(l) && !/attached pic/.test(l))
  return {
    duration: d ? Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]) : null,
    audioCodec: audio ? audio[1] : null,
    hasVideo,
    unreadable: !d && !audio && /Invalid data found|could not find codec|No such file|Error opening input/i.test(stderr)
  }
}

/** True if the file must be converted (to WAV) before Chromium can play it. */
export function needsTranscode(path: string, info: ProbeInfo): boolean {
  return !COPY_EXTENSIONS.has(extOf(path)) || info.hasVideo || !info.audioCodec || !CHROMIUM_CODECS.has(info.audioCodec)
}

const EPS = 1e-6

export function clipsOverlap(a: { start: number; duration: number }, b: { start: number; duration: number }): boolean {
  return a.start < b.start + b.duration - EPS && b.start < a.start + a.duration - EPS
}

/**
 * Lane for a new clip [start, start + duration): the preferred lane if it's free there, else the next free
 * lane below it, else null (the caller adds a new lane at the bottom).
 */
export function chooseLane(lanes: Pick<AudioLane, 'id'>[], clips: Pick<AudioClip, 'laneId' | 'start' | 'duration'>[], preferred: Id, start: number, duration: number): Id | null {
  const from = Math.max(0, lanes.findIndex((l) => l.id === preferred))
  for (let i = from; i < lanes.length; i++) {
    const id = lanes[i].id
    if (!clips.some((c) => c.laneId === id && clipsOverlap(c, { start, duration }))) return id
  }
  return null
}

/** "1:05.3" / "0:03.0" */
export function formatDuration(sec: number): string {
  const s = Math.max(0, sec)
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, '0')}`
}
