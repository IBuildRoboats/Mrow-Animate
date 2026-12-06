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
 */
import type { AudioAsset } from '@shared/project'
import { getProject } from '@/state/projectStore'
import { useUiStore } from '@/state/uiStore'
import { play, stop } from '@/state/playback'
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
    log(`AUDIO clips=${JSON.stringify(p.audioClips.map((c) => ({ lane: p.audioLanes.findIndex((l) => l.id === c.laneId), file: c.file, start: +c.start.toFixed(4), startFrame: +(c.start * p.fps).toFixed(3), d: +c.duration.toFixed(4) })))}`)
  }
}
