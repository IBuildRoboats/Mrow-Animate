/**
 * Runs an export: plan (plan.ts) -> composite each run of identical frames on the GPU (exportRenderer.ts)
 * -> stream raw RGBA to ffmpeg in the main process (window.mrow.export), repeated for holds.
 *
 * Modes:
 *  - video:  stitched MP4 (H.264) or MOV (ProRes 422 HQ)
 *  - images: stitched PNG / JPEG sequence, one file per project frame (holds repeated)
 *  - tracks: per track, a PNG sequence with alpha (+ a grayscale matte sequence) for Premiere: stack
 *            Track 1 at the bottom and the others above it in order and you get the final picture back.
 *
 * Exports bigger than the previews read the originals; RAW originals are developed first (rawSource.ts).
 */
import type { FrameAsset, Id, Project } from '@shared/project'
import { shotStarts } from '@shared/project'
import { fileUrl, joinPath, type RawDevelopResult } from '@shared/ipc'
import { audioMix, type AudioMix, type EncodeJob } from '@shared/exporting'
import { absPath, getProjectDir } from '@/state/projectStore'
import { clipAsset } from '@/audio/audioOps'
import { frameLumaIdle, gainAt } from '@/lib/frameLuma'
import type { Gain } from '@shared/deflicker'
import { buildPlan, laneCount, planLength, stepAssets, type PlanRange, type PlanStep } from './plan'
import { ExportRenderer } from './exportRenderer'
import { chooseRawSource, fallbackNotice, isRawAsset, mapLimit, rawAssetsInPlan, rawCachePath, type RawSource } from './rawSource'

export { isRawAsset }

export type ExportMode = 'video' | 'images' | 'tracks'
export type ExportQuality = 'high' | 'standard' | 'small'

export interface ExportOptions {
  mode: ExportMode
  videoFormat: 'mp4' | 'prores'
  imageFormat: 'png' | 'jpeg'
  /** Long edge in pixels; 'source' = the camera's size. */
  size: 'source' | number
  quality: ExportQuality
  range: PlanRange
  /** Video: file path. Images / tracks: folder. */
  out: string
  /** File name stem for image sequences. */
  name: string
  /** Reduce flicker: deflicker half window (shared/deflicker.ts); 0 / undefined = off. */
  deflickerRadius?: number
}

export interface ExportProgress {
  /** 'develop': RAW frames being developed before encoding starts. */
  stage?: 'develop' | 'frames'
  done: number
  total: number
  label: string
}

/** Preview JPEGs are about this long on their long edge. */
const PREVIEW_EDGE = 1920

export const CRF: Record<ExportQuality, number> = { high: 16, standard: 20, small: 25 }
const JPEG_Q: Record<ExportQuality, number> = { high: 2, standard: 4, small: 7 }

/** First asset that appears in the plan (sets the aspect and the "source" size). */
export function firstAsset(p: Project, steps: PlanStep[]): FrameAsset | null {
  for (const s of steps)
    for (const id of s.lanes) {
      const a = id ? p.assets[id] : undefined
      if (a) return a
    }
  return null
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** Output size for a long-edge choice, keeping the camera's aspect (even numbers, for video encoders). */
export function outputSize(p: Project, steps: PlanStep[], size: 'source' | number): { w: number; h: number } {
  const a = firstAsset(p, steps)
  const aw = a && a.width > 0 ? a.width : p.aspect.w * 120
  const ah = a && a.height > 0 ? a.height : p.aspect.h * 120
  // RAW frames too: their size is the camera's full-size JPEG, which the developed RAW matches.
  const edge = size === 'source' ? Math.max(aw, ah) : size
  return aw >= ah ? { w: even(edge), h: even((edge * ah) / aw) } : { w: even((edge * aw) / ah), h: even(edge) }
}

/**
 * Sound of the unmuted audio lanes over the export range (a single shot starts at that shot's time),
 * exactly `frames` long at the project fps.
 */
export function exportAudioMix(p: Project, range: PlanRange, frames: number): AudioMix {
  const startFrame = range.shotIndex !== undefined ? (shotStarts(p)[range.shotIndex] ?? 0) : 0
  const lanes = new Map(p.audioLanes.map((l) => [l.id, l]))
  const clips = p.audioClips.flatMap((c) => {
    const lane = lanes.get(c.laneId)
    if (!lane || lane.muted) return []
    return [{ file: absPath(c.file), start: c.start, offset: c.offset, duration: c.duration, gain: lane.gain, channels: clipAsset(p, c)?.channels ?? 2 }]
  })
  return audioMix(clips, startFrame / p.fps, frames / p.fps)
}

/**
 * Deflicker gain of each lane's image for a plan step (indexed by lane). The gain belongs to the track frame at
 * the step's first position; a run of identical frames never spans two different images of a lane, and
 * consecutive placements of one image share one gain (shared/deflicker.ts trackGains), so it holds for the run.
 */
export function stepGains(p: Project, range: PlanRange, s: PlanStep, radius: number): Gain[] | undefined {
  if (!(radius > 0)) return undefined
  const shot = p.shots[s.shotIndex]
  if (!shot) return undefined
  const starts = shotStarts(p)
  const rangeStart = range.shotIndex !== undefined ? (starts[range.shotIndex] ?? 0) : 0
  const inShot = s.start - ((starts[s.shotIndex] ?? 0) - rangeStart)
  return s.lanes.map((_, lane) => gainAt(p, shot.tracks[lane], inShot, radius))
}

/** Decoded images, resized to the output size, with a small LRU so holds/splits don't re-decode. */
class ImageCache {
  private map = new Map<Id, Promise<ImageBitmap>>()
  constructor(
    private p: Project,
    private w: number,
    private h: number,
    /** Developed RAW frames (big exports only). */
    private raws: Map<Id, RawSource>,
    private max = 8
  ) {}

  get(id: Id): Promise<ImageBitmap> {
    let v = this.map.get(id)
    if (v) {
      this.map.delete(id)
      this.map.set(id, v)
      return v
    }
    v = this.load(id)
    this.map.set(id, v)
    while (this.map.size > this.max) {
      const [old, pr] = this.map.entries().next().value as [Id, Promise<ImageBitmap>]
      this.map.delete(old)
      void pr.then((b) => b.close()).catch(() => undefined)
    }
    return v
  }

  private async load(id: Id): Promise<ImageBitmap> {
    const a = this.p.assets[id]
    if (!a) throw new Error(`Missing image ${id}`)
    const big = Math.max(this.w, this.h) > PREVIEW_EDGE
    const preview = absPath(a.preview || a.file)
    const abs = !big ? preview : isRawAsset(a) ? this.raws.get(id)?.path || preview : absPath(a.file)
    const res = await fetch(fileUrl(abs))
    if (!res.ok) throw new Error(`Couldn't read ${abs}`)
    return createImageBitmap(await res.blob(), { resizeWidth: this.w, resizeHeight: this.h, resizeQuality: 'high' })
  }

  dispose(): void {
    for (const pr of this.map.values()) void pr.then((b) => b.close()).catch(() => undefined)
    this.map.clear()
  }
}

function abortError(): Error {
  const e = new Error('Export cancelled')
  e.name = 'AbortError'
  return e
}

/**
 * Develops the plan's RAW frames at full size (cached in the project, see rawSource.ts), a few at a time.
 * Every frame gets a source; ones that couldn't be developed fall back to their embedded JPEG or preview.
 */
async function developRaws(p: Project, steps: PlanStep[], allLanes: boolean, onProgress: (pr: ExportProgress) => void, signal: AbortSignal): Promise<Map<Id, RawSource>> {
  const sources = new Map<Id, RawSource>()
  const ids = rawAssetsInPlan(p.assets, steps, allLanes)
  if (!ids.length) return sources
  const dir = getProjectDir()
  let done = 0
  const report = (): void => onProgress({ stage: 'develop', done, total: ids.length, label: `Developing RAW ${done}/${ids.length}` })
  report()
  // LibRaw runs single-threaded and needs ~0.5 GB per 24 MP frame: a few processes at once is the sweet spot.
  const limit = Math.max(1, Math.min(3, Math.floor((navigator.hardwareConcurrency || 2) / 2)))
  await mapLimit(ids, limit, async (id) => {
    if (signal.aborted) return
    const a = p.assets[id]
    const out = rawCachePath(dir, id)
    let r: RawDevelopResult | Error
    try {
      // A window from before this feature has an old preload without `raw`.
      r = window.mrow.raw ? await window.mrow.raw.develop(absPath(a.file), out) : new Error('the app needs a restart')
    } catch (e) {
      r = e instanceof Error ? e : new Error(String(e))
    }
    sources.set(id, chooseRawSource(a, r, out))
    done++
    report()
  })
  if (signal.aborted) throw abortError()
  return sources
}

/**
 * Runs the export; resolves with the files/folders written. Rejects with AbortError when cancelled.
 * `onNotice` gets one message if some RAW frames couldn't be developed (which frames, and what they used).
 */
export async function runExport(
  p: Project,
  opt: ExportOptions,
  onProgress: (pr: ExportProgress) => void,
  signal: AbortSignal,
  onNotice?: (msg: string) => void
): Promise<string[]> {
  // A window from before export existed has an old preload (window.mrow without `export`).
  if (!window.mrow.export) throw new Error('The app needs a restart to finish updating: close it and run it again.')
  // Deflicker needs every frame's brightness stats: let a running analysis (new captures) finish first.
  if (opt.deflickerRadius) await frameLumaIdle()
  const steps = buildPlan(p, opt.range)
  const total = planLength(steps)
  if (!total) throw new Error('Nothing to export')
  const { w, h } = outputSize(p, steps, opt.size)
  const raws = Math.max(w, h) > PREVIEW_EDGE ? await developRaws(p, steps, opt.mode === 'tracks', onProgress, signal) : new Map<Id, RawSource>()
  const notice = fallbackNotice(p.assets, raws)
  if (notice) onNotice?.(notice)
  const renderer = new ExportRenderer(w, h)
  const cache = new ImageCache(p, w, h, raws)
  const running = new Set<number>()
  const api = window.mrow.export
  const outputs: string[] = []

  const begin = async (job: EncodeJob): Promise<number> => {
    const id = await api.begin(job)
    running.add(id)
    return id
  }
  const end = async (id: number): Promise<void> => {
    await api.end(id)
    running.delete(id)
  }

  /** Decodes what a step needs and uploads it. */
  const prepare = async (ids: Id[]): Promise<void> => {
    const images = new Map<Id, ImageBitmap>()
    await Promise.all(ids.map(async (id) => images.set(id, await cache.get(id))))
    renderer.setImages(images, new Set(ids))
  }

  try {
    if (opt.mode === 'video' || opt.mode === 'images') {
      const job: EncodeJob =
        opt.mode === 'video'
          ? { kind: opt.videoFormat, out: opt.out, w, h, fps: p.fps, quality: CRF[opt.quality], audio: exportAudioMix(p, opt.range, total) }
          : { kind: opt.imageFormat, out: opt.out, name: opt.name, w, h, fps: p.fps, quality: JPEG_Q[opt.quality] }
      const id = await begin(job)
      let done = 0
      for (let i = 0; i < steps.length; i++) {
        if (signal.aborted) throw abortError()
        const s = steps[i]
        const ids = stepAssets(s)
        await prepare(ids)
        // Start decoding the next step while this one encodes.
        for (const n of steps[i + 1] ? stepAssets(steps[i + 1]) : []) void cache.get(n).catch(() => undefined)
        await api.frame(id, renderer.render(s, 'final', 0, stepGains(p, opt.range, s, opt.deflickerRadius ?? 0)), s.count)
        done += s.count
        onProgress({ stage: 'frames', done, total, label: `Frame ${done} of ${total}` })
      }
      await end(id)
      outputs.push(opt.out)
    } else {
      const lanes = laneCount(p, opt.range)
      const empty = new Uint8Array(w * h * 4)
      let done = 0
      for (let lane = 0; lane < lanes; lane++) {
        const name = `Track ${lane + 1}`
        const colorDir = joinPath(opt.out, name)
        const matteDir = joinPath(opt.out, `${name} matte`)
        const color = await begin({ kind: 'png', out: colorDir, name, w, h, fps: p.fps, alpha: true })
        const matte = await begin({ kind: 'png', out: matteDir, name: `${name} matte`, w, h, fps: p.fps })
        for (const s of steps) {
          if (signal.aborted) throw abortError()
          const own = s.lanes[lane] ?? null
          await prepare(own ? [own] : [])
          await api.frame(color, own ? renderer.render(s, 'lane', lane, stepGains(p, opt.range, s, opt.deflickerRadius ?? 0)) : empty, s.count)
          await api.frame(matte, renderer.render(s, 'matte', lane), s.count)
          done += s.count
          onProgress({ stage: 'frames', done, total: total * lanes, label: `${name}: frame ${done - lane * total} of ${total}` })
        }
        await end(color)
        await end(matte)
        outputs.push(colorDir, matteDir)
      }
      // The sound mix next to the sequences (same length), for the editor.
      const audio = exportAudioMix(p, opt.range, total)
      if (audio.inputs.length) {
        const wav = joinPath(opt.out, 'Audio.wav')
        await end(await begin({ kind: 'wav', out: wav, w, h, fps: p.fps, audio }))
        outputs.push(wav)
      }
      await window.mrow.fs.writeFile(
        joinPath(opt.out, 'README.txt'),
        new TextEncoder().encode(premiereNotes(p, lanes, w, h, audio.inputs.length > 0)).buffer as ArrayBuffer
      )
    }
    return outputs
  } catch (e) {
    await Promise.all([...running].map((id) => api.cancel(id).catch(() => undefined)))
    throw signal.aborted ? abortError() : e
  } finally {
    cache.dispose()
    renderer.dispose()
  }
}

function premiereNotes(p: Project, lanes: number, w: number, h: number, audio: boolean): string {
  const names = Array.from({ length: lanes }, (_, i) => `Track ${i + 1}`)
  return [
    `${p.name}: per-track export (${w}x${h}, ${p.fps} fps)`,
    '',
    'Each "Track N" folder is a PNG sequence with transparency: the track is opaque where it shows in the',
    'final picture (split regions, feathered edges included) and transparent elsewhere.',
    'Each "Track N matte" folder is the same mask as black-and-white images (for Track Matte Key).',
    '',
    'In Premiere Pro:',
    '  1. Import each folder: File > Import, select the first image, tick "Image Sequence".',
    `     (Set Preferences > Media > Indeterminate Media Timebase to ${p.fps} fps first.)`,
    `  2. Put ${names[0]} on V1, ${names.slice(1).join(', ') || 'the others'} on V2, V3, ... in that order.`,
    '  3. That stack rebuilds the stitched picture. To change a split edge, hide a track\'s own alpha',
    '     (Effect: Alpha Adjust > Ignore Alpha) and use its matte with Track Matte Key instead.',
    '',
    'Frames where a track has no image are fully transparent. Holds are written as repeated files, so',
    'frame numbers match the timeline.'
  ].join('\r\n')
}
