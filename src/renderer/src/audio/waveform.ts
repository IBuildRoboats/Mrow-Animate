/**
 * Waveform peaks: min/max per bucket (all channels mixed), computed once per file from the decoded buffer
 * and kept in memory. Drawing aggregates buckets per screen pixel, so any zoom uses the same peaks.
 */
import { useEffect, useReducer } from 'react'
import { useProjectStore } from '@/state/projectStore'
import { decodeAudio } from './audioBuffers'
import { MAX_DISPLAY_GAIN, PEAK_RATE, computePeaks, type Peaks } from './peaks'

export type { Peaks }

const peaks = new Map<string, Peaks>()
const pending = new Set<string>()
const listeners = new Set<() => void>()

const keyOf = (file: string): string => `${useProjectStore.getState().dir ?? ''}|${file}`

/** Peaks for a project file, or null while they're being computed (subscribers are told when ready). */
export function getPeaks(file: string): Peaks | null {
  const key = keyOf(file)
  const p = peaks.get(key)
  if (p || pending.has(key)) return p ?? null
  pending.add(key)
  decodeAudio(file)
    .then((buf) => {
      const chans = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i))
      peaks.set(key, computePeaks(chans, buf.sampleRate))
      for (const l of listeners) l()
    })
    .catch(() => undefined) // stays pending: no retry loop for undecodable files
  return null
}

/** Peaks for a file; re-renders the component when they become available. */
export function usePeaks(file: string): Peaks | null {
  const [, bump] = useReducer((x: number) => x + 1, 0)
  useEffect(() => {
    listeners.add(bump)
    return () => {
      listeners.delete(bump)
    }
  }, [])
  return getPeaks(file)
}

/**
 * Draws the part of a clip's waveform covering canvas pixels [0, width) — `fromPx` is the canvas's left edge
 * measured in pixels from the clip's start, `offset` the clip's offset into the file (seconds).
 */
export function drawPeaks(
  g: CanvasRenderingContext2D,
  pk: Peaks,
  o: { offset: number; pxPerSec: number; fromPx: number; width: number; height: number; color: string; alpha: number; dpr: number }
): void {
  const { width, height, dpr } = o
  g.clearRect(0, 0, width * dpr, height * dpr)
  g.fillStyle = o.color
  g.globalAlpha = o.alpha
  const mid = (height * dpr) / 2
  const amp = mid * Math.min(MAX_DISPLAY_GAIN, 0.92 / Math.max(1e-6, pk.peak))
  const n = pk.min.length
  const cols = Math.ceil(width * dpr)
  const secPerCol = 1 / (o.pxPerSec * dpr)
  for (let x = 0; x < cols; x++) {
    const t0 = o.offset + o.fromPx / o.pxPerSec + x * secPerCol
    let b0 = Math.floor(t0 * PEAK_RATE)
    let b1 = Math.ceil((t0 + secPerCol) * PEAK_RATE)
    if (b0 >= n) break
    if (b1 <= b0) b1 = b0 + 1
    if (b0 < 0) b0 = 0
    let lo = 0
    let hi = 0
    for (let b = b0; b < Math.min(n, b1); b++) {
      if (pk.min[b] < lo) lo = pk.min[b]
      if (pk.max[b] > hi) hi = pk.max[b]
    }
    const y0 = mid - hi * amp
    const y1 = mid - lo * amp
    g.fillRect(x, y0, 1, Math.max(1, y1 - y0))
  }
  g.globalAlpha = 1
}

// Forget peaks when the project changes.
useProjectStore.subscribe((s, prev) => {
  if (s.dir !== prev.dir) {
    peaks.clear()
    pending.clear()
  }
})
