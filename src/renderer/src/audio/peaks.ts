/** Waveform peak math (pure; see waveform.ts for caching and drawing). */

/** Buckets per second (2.5 ms each at 400): finer than the widest timeline zoom needs for a readable shape. */
export const PEAK_RATE = 400

export interface Peaks {
  min: Float32Array
  max: Float32Array
  /** Loudest sample (absolute), for display scaling. */
  peak: number
}

/** Quiet files are drawn bigger (up to this factor) so their shape stays readable. */
export const MAX_DISPLAY_GAIN = 8

export function computePeaks(channels: Float32Array[], sampleRate: number, rate = PEAK_RATE): Peaks {
  const len = channels[0]?.length ?? 0
  const per = sampleRate / rate
  const n = Math.max(1, Math.ceil(len / per))
  const min = new Float32Array(n)
  const max = new Float32Array(n)
  let peak = 0
  for (let b = 0; b < n; b++) {
    const s0 = Math.floor(b * per)
    const s1 = Math.min(len, Math.floor((b + 1) * per))
    let lo = 0
    let hi = 0
    for (const ch of channels)
      for (let i = s0; i < s1; i++) {
        const v = ch[i]
        if (v < lo) lo = v
        else if (v > hi) hi = v
      }
    min[b] = lo
    max[b] = hi
    peak = Math.max(peak, hi, -lo)
  }
  return { min, max, peak }
}
