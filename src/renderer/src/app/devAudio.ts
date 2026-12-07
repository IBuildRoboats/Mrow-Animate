/**
 * Dev automation steps for audio (used from devAutomation.ts as `{"audio": {...}}`):
 *   {"import": ["C:/x/tone.wav", ...]}                    import files (Library > Audio)
 *   {"place": {"asset": 0, "lane": 0, "frame": 12}}         place the n-th imported asset (import order)
 *   {"drag": {"asset": 0, "lane": 0, "x": 200}}             synthetic drag from the Audio tab onto lane, x px into it
 *   {"play": 1500}                                          play for N ms, logging the scheduled audio sources
 *   {"log": true}                                           log assets / lanes / clips
 *   {"deleteClip": 0}                                       focus the n-th clip on the timeline and press Delete
 *   {"start": true} / {"stop": true}                         start / stop playback (other steps run while it plays)
 *   {"level": 300}                                          log the mean output level (after the limiter) over N ms
 *   {"peak": {"ms": 250, "step": 1}}                        move the playhead (step N frames, "frame": n, "sweep": n = n
 *                                                           one-frame moves 5 ms apart like a fast drag, or none),
 *                                                           then log the loudest output level over N ms (audio scrubbing;
 *                                                           turn it off with the top-level {"prefs": {"audioScrub": false}})
 *   {"mute": {"lane": 0, "muted": true}}                    mute / unmute an audio lane
 */
import type { AudioAsset } from '@shared/project'
import { getProject } from '@/state/projectStore'
import { useUiStore } from '@/state/uiStore'
import { play, stepFrame, stop } from '@/state/playback'
import { setPlayhead } from '@/state/actions'
import { setAudioLaneMuted } from '@/state/editOps'
import { usePrefsStore } from '@/state/prefsStore'
import { audioScrubInfo } from '@/audio/audioScrub'
import { importAudioFiles } from '@/audio/importAudio'
import { placeAudioClips } from '@/audio/audioOps'
import { audioPlaybackInfo } from '@/audio/audioPlayback'
import { outputLevel } from '@/audio/audioBuffers'

export type AudioDevStep =
  | { import: string[] }
  | { place: { asset: number; lane: number; frame: number } }
  | { drag: { asset: number; lane: number; x: number; drop?: boolean } }
  | { play: number }
  | { log: true }
  | { deleteClip: number }
  | { start: true }
  | { stop: true }
  | { level: number }
  | { peak: { ms: number; step?: number; frame?: number; sweep?: number } }
  | { mute: { lane: number; muted: boolean } }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

function assetsInOrder(): AudioAsset[] {
  return Object.values(getProject().audioAssets).sort((a, b) => a.importedAt.localeCompare(b.importedAt))
}

export async function runAudioStep(s: AudioDevStep, log: (m: string) => void): Promise<void> {
  if ('import' in s) {
    const added = await importAudioFiles(s.import)
    log(`AUDIO imported ${added.map((a) => `${a.name} -> ${a.file} (${a.duration.toFixed(3)} s, ${a.channels} ch)`).join(' | ') || 'nothing'}`)
  } else if ('place' in s) {
    const p = getProject()
    const a = assetsInOrder()[s.place.asset]
    placeAudioClips([{ assetId: a.id, start: s.place.frame / p.fps }], p.audioLanes[s.place.lane].id)
  } else if ('drag' in s) {
    useUiStore.getState().set({ libraryTab: 'audio' })
    await sleep(150)
    const items = document.querySelectorAll<HTMLElement>('.alib-item')
    const lane = document.querySelectorAll<HTMLElement>('.tl-alane')[s.drag.lane]
    const src = items[s.drag.asset]
    if (!src || !lane) throw new Error('audio drag: elements not found')
    const dt = new DataTransfer()
    src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
    const r = lane.getBoundingClientRect()
    const at = { clientX: r.left + s.drag.x, clientY: r.top + r.height / 2 }
    lane.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
    if (s.drag.drop !== false) {
      lane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
    }
  } else if ('play' in s) {
    play()
    await sleep(Math.min(400, s.play / 2))
    const info = audioPlaybackInfo()
    log(`AUDIO playing: sources=${info.sources} missing=${info.missing} latency=${info.latency.toFixed(3)}s playhead=${getProject().session.playhead}`)
    await sleep(Math.max(0, s.play - 400))
    stop()
    log(`AUDIO stopped: sources=${audioPlaybackInfo().sources}`)
  } else if ('start' in s) {
    play()
  } else if ('stop' in s) {
    stop()
  } else if ('level' in s) {
    let sum = 0
    let n = 0
    const t0 = performance.now()
    while (performance.now() - t0 < s.level) {
      sum += outputLevel()
      n++
      await sleep(20)
    }
    const rms = sum / Math.max(1, n)
    log(`AUDIO level rms=${rms.toFixed(4)} (${rms > 0 ? (20 * Math.log10(rms)).toFixed(1) : '-inf'} dBFS) lanes=${JSON.stringify(getProject().audioLanes.map((l) => [l.muted ? 'M' : '', +l.gain.toFixed(3)]))}`)
  } else if ('peak' in s) {
    // A scrub snippet is ~60-150 ms, so sample the meter (a ~43 ms window) often and keep the maximum.
    const before = audioScrubInfo().started
    if (s.peak.step !== undefined) stepFrame(s.peak.step)
    else if (s.peak.frame !== undefined) setPlayhead(s.peak.frame)
    let peak = 0
    let moves = s.peak.sweep ?? 0
    const t0 = performance.now()
    while (performance.now() - t0 < s.peak.ms) {
      if (moves-- > 0) setPlayhead(getProject().session.playhead + 1)
      peak = Math.max(peak, outputLevel())
      await sleep(4)
    }
    const db = peak > 0 ? (20 * Math.log10(peak)).toFixed(1) : '-inf'
    log(`AUDIO peak rms=${peak.toFixed(4)} (${db} dBFS) playhead=${getProject().session.playhead} snippets=+${audioScrubInfo().started - before} scrub=${usePrefsStore.getState().audioScrub}`)
  } else if ('mute' in s) {
    setAudioLaneMuted(getProject().audioLanes[s.mute.lane].id, s.mute.muted)
  } else if ('deleteClip' in s) {
    const el = document.querySelectorAll<HTMLElement>('.tl-aclip')[s.deleteClip]
    if (!el) throw new Error('deleteClip: clip not found')
    el.focus()
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true }))
    const frames = getProject().shots.reduce((n, sh) => n + sh.tracks.reduce((m, t) => m + t.frames.length, 0), 0)
    log(`AUDIO after Delete: clips=${getProject().audioClips.length} trackFrames=${frames}`)
  } else if ('log' in s) {
    const p = getProject()
    log(`AUDIO assets=${JSON.stringify(Object.values(p.audioAssets).map((a) => ({ name: a.name, file: a.file, d: +a.duration.toFixed(4), ch: a.channels })))}`)
    log(`AUDIO lanes=${JSON.stringify(p.audioLanes.map((l) => ({ name: l.name, muted: l.muted, gain: l.gain })))}`)
    log(`AUDIO clips=${JSON.stringify(p.audioClips.map((c) => ({ lane: p.audioLanes.findIndex((l) => l.id === c.laneId), file: c.file, start: +c.start.toFixed(4), off: +c.offset.toFixed(4), startFrame: +(c.start * p.fps).toFixed(3), d: +c.duration.toFixed(4) })))}`)
  }
}
