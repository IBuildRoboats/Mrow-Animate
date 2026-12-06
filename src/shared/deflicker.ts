/**
 * Deflicker: removes small frame-to-frame exposure changes (stop-motion flicker) with ONE gain per image.
 *
 * 1. Measure (once per asset, from its ~320px thumbnail): `measureLuma` -> mean R, G, B of each block of a
 *    4 x 4 grid (sRGB-encoded 0..255). Stored on the asset as `FrameAsset.luma`.
 * 2. Compare: the brightness ratio between two images is the MEDIAN over blocks of the per-block ratios
 *    (`blockRatio`). A puppet moving, entering or leaving changes only the blocks it covers, so as long as it
 *    covers fewer than half of the 16 blocks the median ignores it; a plain (or trimmed) mean over all pixels
 *    would still drift with it. Exposure flicker scales every block alike, which is exactly what the median sees.
 * 3. Gain (`sequenceGains`): gain_i = smoothed target / frame value, where the target is a centred,
 *    triangular-weighted moving average over +-radius neighbouring images of the same track. Since every
 *    ratio is relative to frame i, that is the weighted (geometric) mean of ratio(j -> i) over the window, self
 *    included at ratio 1. Neighbours that differ by more than SCENE_STEP are treated as a deliberate lighting
 *    change (not flicker) and left out, so a real light cue isn't smeared over the window.
 * 4. The gain is split into a luma part (clamped to GAIN_MIN..GAIN_MAX) and a small per-channel colour part
 *    (each channel within about +-CHROMA_MAX of it, for white-balance flicker) so content colour changes
 *    can't tint the image much.
 *
 * Applying it is a plain multiply of the sRGB-encoded colour. Since sRGB encoding is (close to) a power law,
 * (k * L)^(1/2.2) = k^(1/2.2) * L^(1/2.2): multiplying encoded values IS an exposure change in linear light,
 * and the ratios are measured on encoded values too, so they match.
 *
 * Holds count once per image: a track is collapsed to one sample per placement (and consecutive placements
 * of the same asset share one sample), so a long hold doesn't outweigh its neighbours.
 */
import type { FrameAsset, Id, Track } from './project'

export const LUMA_VERSION = 1
export const LUMA_GRID_W = 4
export const LUMA_GRID_H = 4
const BLOCKS = LUMA_GRID_W * LUMA_GRID_H

/** Brightness stats of one image (see file comment). */
export interface FrameLuma {
  /** Stats version: assets with another version are measured again. */
  v: number
  /** Mean R, G, B (0..255, sRGB-encoded, 1 decimal) per block of a 4 x 4 grid, row-major: [r0, g0, b0, r1, …]. */
  grid: number[]
}

/** Per-channel multipliers (R, G, B). */
export type Gain = [number, number, number]
export const UNITY: Gain = [1, 1, 1]

export const GAIN_MIN = 0.8
export const GAIN_MAX = 1.25
/** Max per-channel deviation from the luma gain (colour / white-balance flicker). */
export const CHROMA_MAX = 0.05
/** Neighbours brighter/darker than this ratio are a deliberate lighting change: left out of the average. */
export const SCENE_STEP = 1.3
/** Blocks darker than this (0..255) are too noisy / crushed to give a ratio. */
const DARK = 4
/** At least this many usable blocks for a block ratio, else the whole-frame ratio is used. */
const MIN_BLOCKS = 4
const LUMA: Gain = [0.2126, 0.7152, 0.0722]

export interface DeflickerSettings {
  enabled: boolean
  /** Moving-average half window in images (strength). */
  radius: number
}

export const DEFLICKER_STRENGTHS: { value: number; label: string; title: string }[] = [
  { value: 2, label: 'Light', title: 'Evens out the flicker between neighbouring frames only (±2 frames)' },
  { value: 4, label: 'Normal', title: 'Averages exposure over ±4 frames' },
  { value: 8, label: 'Strong', title: 'Averages exposure over ±8 frames (also slow drifts)' }
]

export function defaultDeflicker(): DeflickerSettings {
  return { enabled: false, radius: 4 }
}

/** Block stats of an RGBA image (any size; e.g. a thumbnail drawn into a small canvas). */
export function measureLuma(rgba: ArrayLike<number>, w: number, h: number): FrameLuma {
  const sum = new Float64Array(BLOCKS * 3)
  const cnt = new Float64Array(BLOCKS)
  for (let y = 0; y < h; y++) {
    const by = Math.min(LUMA_GRID_H - 1, Math.floor((y * LUMA_GRID_H) / h))
    for (let x = 0; x < w; x++) {
      const bx = Math.min(LUMA_GRID_W - 1, Math.floor((x * LUMA_GRID_W) / w))
      const b = by * LUMA_GRID_W + bx
      const i = (y * w + x) * 4
      sum[b * 3] += rgba[i]
      sum[b * 3 + 1] += rgba[i + 1]
      sum[b * 3 + 2] += rgba[i + 2]
      cnt[b]++
    }
  }
  const grid: number[] = []
  for (let b = 0; b < BLOCKS; b++)
    for (let c = 0; c < 3; c++) grid.push(cnt[b] ? Math.round((sum[b * 3 + c] / cnt[b]) * 10) / 10 : 0)
  return { v: LUMA_VERSION, grid }
}

export function isValidLuma(l: FrameLuma | null | undefined): l is FrameLuma {
  return !!l && l.v === LUMA_VERSION && Array.isArray(l.grid) && l.grid.length === BLOCKS * 3
}

function median(v: number[]): number {
  v.sort((a, b) => a - b)
  const m = v.length >> 1
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2
}

/**
 * Brightness of `a` relative to `b`, per channel: median over blocks of a_block / b_block (dark blocks skipped).
 * Falls back to the whole-frame ratio when too few blocks are usable; null when even that is impossible.
 */
export function blockRatio(a: FrameLuma, b: FrameLuma): Gain | null {
  const out: Gain = [1, 1, 1]
  for (let c = 0; c < 3; c++) {
    const r: number[] = []
    let sa = 0
    let sb = 0
    for (let k = 0; k < BLOCKS; k++) {
      const va = a.grid[k * 3 + c]
      const vb = b.grid[k * 3 + c]
      sa += va
      sb += vb
      if (va >= DARK && vb >= DARK) r.push(va / vb)
    }
    if (r.length >= MIN_BLOCKS) out[c] = median(r)
    else if (sa >= DARK && sb >= DARK) out[c] = sa / sb
    else return null
  }
  return out
}

const lumaOf = (g: Gain): number => LUMA[0] * g[0] + LUMA[1] * g[1] + LUMA[2] * g[2]
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

/**
 * Gains for a sequence of distinct images (one sample per image, in order). Missing stats -> UNITY for that
 * image (and it is skipped as a neighbour).
 */
export function sequenceGains(samples: readonly (FrameLuma | null | undefined)[], radius: number): Gain[] {
  const R = Math.max(0, Math.round(radius))
  const valid = samples.map((s) => (isValidLuma(s) ? s : null))
  return valid.map((self, i) => {
    if (!self || R === 0) return UNITY
    const logSum = [0, 0, 0]
    let wSum = 1 // self: weight 1, ratio 1 (log 0)
    for (let j = Math.max(0, i - R); j <= Math.min(valid.length - 1, i + R); j++) {
      const other = valid[j]
      if (j === i || !other) continue
      const r = blockRatio(other, self)
      if (!r || r.some((x) => !(x > 0))) continue
      const y = lumaOf(r)
      if (y > SCENE_STEP || y < 1 / SCENE_STEP) continue
      const w = 1 - Math.abs(j - i) / (R + 1)
      for (let c = 0; c < 3; c++) logSum[c] += w * Math.log(r[c])
      wSum += w
    }
    const g: Gain = [Math.exp(logSum[0] / wSum), Math.exp(logSum[1] / wSum), Math.exp(logSum[2] / wSum)]
    const y = lumaOf(g)
    const yc = clamp(y, GAIN_MIN, GAIN_MAX)
    // Colour part: each channel within +-CHROMA_MAX of the luma gain, renormalized so the luma gain stays yc.
    const c = g.map((x) => clamp(x / y, 1 - CHROMA_MAX, 1 + CHROMA_MAX)) as Gain
    const n = lumaOf(c)
    return c.map((x) => (yc * x) / n) as Gain
  })
}

/**
 * Gain of every frame (placement) of a track, indexed like `track.frames`. Consecutive placements of the same
 * asset (and holds) are one sample. `lumaOf` returns an asset's stats (undefined = not measured yet).
 */
export function trackGains(track: Pick<Track, 'frames'>, luma: (assetId: Id) => FrameLuma | null | undefined, radius: number): Gain[] {
  const sampleOf: number[] = []
  const samples: (FrameLuma | null | undefined)[] = []
  let prev: Id | null = null
  for (const f of track.frames) {
    if (f.assetId !== prev) samples.push(luma(f.assetId))
    sampleOf.push(samples.length - 1)
    prev = f.assetId
  }
  const g = sequenceGains(samples, radius)
  return sampleOf.map((s) => g[s])
}

/** Stats of an asset when present and current. */
export function assetLuma(a: Pick<FrameAsset, 'luma'> | undefined): FrameLuma | undefined {
  return a && isValidLuma(a.luma) ? a.luma : undefined
}
