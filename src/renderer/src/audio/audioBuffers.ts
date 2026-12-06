/** Shared AudioContext + decoded-buffer cache (each file is fetched and decoded once per project). */
import { fileUrl, joinPath } from '@shared/ipc'
import { useProjectStore } from '@/state/projectStore'

let ctx: AudioContext | null = null

export function audioContext(): AudioContext {
  if (!ctx) ctx = new AudioContext({ latencyHint: 'interactive' })
  return ctx
}

let out: { input: GainNode; meter: AnalyserNode } | null = null

/**
 * Where playback connects: master -> limiter -> meter -> speakers. The limiter (a fast, hard compressor just
 * under full scale) keeps lanes turned above 100% from clipping into distortion, so they actually get louder.
 * The export mix uses the same kind of limiter (shared/exporting.ts audioFilter).
 */
export function audioOutput(): { input: GainNode; meter: AnalyserNode } {
  if (out) return out
  const c = audioContext()
  const input = c.createGain()
  const limiter = c.createDynamicsCompressor()
  limiter.threshold.value = -1
  limiter.knee.value = 0
  limiter.ratio.value = 20
  limiter.attack.value = 0.002
  limiter.release.value = 0.1
  const meter = c.createAnalyser()
  meter.fftSize = 2048
  input.connect(limiter)
  limiter.connect(meter)
  meter.connect(c.destination)
  out = { input, meter }
  return out
}

/** Current output level (RMS, 0..1) after the limiter: dev automation / diagnostics. */
export function outputLevel(): number {
  const m = audioOutput().meter
  const buf = new Float32Array(m.fftSize)
  m.getFloatTimeDomainData(buf)
  let sum = 0
  for (const v of buf) sum += v * v
  return Math.sqrt(sum / buf.length)
}

const cache = new Map<string, Promise<AudioBuffer>>()
const ready = new Map<string, AudioBuffer>()
/** Files that failed to decode: readyBuffer() doesn't retry them (decodeAudio() does). */
const failed = new Set<string>()

const keyOf = (dir: string, file: string): string => `${dir}|${file}`

async function load(dir: string, file: string): Promise<AudioBuffer> {
  const res = await fetch(fileUrl(joinPath(dir, file)))
  if (!res.ok) throw new Error(`Couldn't read ${file} (${res.status})`)
  return audioContext().decodeAudioData(await res.arrayBuffer())
}

/** Decoded buffer for a project-relative file (cached; a failed decode is not cached). */
export function decodeAudio(file: string, dir = useProjectStore.getState().dir ?? ''): Promise<AudioBuffer> {
  const key = keyOf(dir, file)
  let p = cache.get(key)
  if (!p) {
    p = load(dir, file)
    cache.set(key, p)
    failed.delete(key)
    p.then(
      (b) => ready.set(key, b),
      (err) => {
        cache.delete(key)
        failed.add(key)
        console.warn('audio decode failed', file, err)
      }
    )
  }
  return p
}

/** Already-decoded buffer, or null (and starts decoding it). */
export function readyBuffer(file: string): AudioBuffer | null {
  const dir = useProjectStore.getState().dir ?? ''
  const key = keyOf(dir, file)
  const b = ready.get(key)
  if (b || failed.has(key)) return b ?? null
  void decodeAudio(file, dir).catch(() => undefined)
  return null
}

export function forgetAudio(file?: string): void {
  if (!file) {
    cache.clear()
    ready.clear()
    failed.clear()
    return
  }
  const key = keyOf(useProjectStore.getState().dir ?? '', file)
  cache.delete(key)
  ready.delete(key)
  failed.delete(key)
}

// Drop decoded audio when the project closes / another one opens.
useProjectStore.subscribe((s, prev) => {
  if (s.dir !== prev.dir) forgetAudio()
})
