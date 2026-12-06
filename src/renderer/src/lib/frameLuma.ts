/**
 * Deflicker data in the renderer:
 *
 * - Analyzer (app-wide, like unusedNames.ts): ~300 ms after assets change (capture, import, project open), every
 *   asset without current `luma` stats gets its thumbnail decoded at 128 x 96 and measured (shared/deflicker.ts
 *   measureLuma). Runs one image at a time, pauses while playback runs, and writes results in batches into the
 *   project (no undo entry) and into every undo/redo snapshot, so undo never drops them. Measured once per
 *   asset; reopening and exports reuse the stored stats.
 * - `gainsOf(p, track, radius)`: memoized per-track gains (recomputed only when the track, the assets or the
 *   strength change), so the viewer's per-frame cost is a lookup.
 */
import type { FrameAsset, Id, Project, Track } from '@shared/project'
import { frameIndexAt } from '@shared/project'
import { fileUrl } from '@shared/ipc'
import { assetLuma, isValidLuma, measureLuma, trackGains, UNITY, type FrameLuma, type Gain } from '@shared/deflicker'
import { absPath, mutateSession, useProjectStore } from '@/state/projectStore'
import { useUiStore } from '@/state/uiStore'

const MEASURE_W = 128
const MEASURE_H = 96
const BATCH = 24
const DEBOUNCE_MS = 300

/** Stats measured this session (survive history snapshots that lack them). Cleared when the project changes. */
const measured = new Map<Id, FrameLuma>()
/** Assets whose images couldn't be read (not retried until the project reopens). */
const failed = new Set<Id>()
let cacheDir: string | null = null
let timer: ReturnType<typeof setTimeout> | null = null
let running = false
let again = false

const stillOpen = (dir: string): boolean => useProjectStore.getState().dir === dir && !!useProjectStore.getState().project

function lumaOf(p: Pick<Project, 'assets'>, id: Id): FrameLuma | undefined {
  return assetLuma(p.assets[id]) ?? measured.get(id)
}

// ---------------------------------------------------------------- gains

interface GainEntry {
  assets: Project['assets']
  radius: number
  gains: Gain[]
}
const gainCache = new WeakMap<Track, GainEntry>()

/** Gains of every frame of `track` (indexed like track.frames). */
export function gainsOf(p: Pick<Project, 'assets'>, track: Track, radius: number): Gain[] {
  const hit = gainCache.get(track)
  if (hit && hit.assets === p.assets && hit.radius === radius) return hit.gains
  const gains = trackGains(track, (id) => lumaOf(p, id), radius)
  gainCache.set(track, { assets: p.assets, radius, gains })
  return gains
}

/** Gain of the frame `track` shows at `inShot` (UNITY when off / nothing there). */
export function gainAt(p: Pick<Project, 'assets'>, track: Track | undefined, inShot: number, radius: number): Gain {
  if (!track || radius <= 0) return UNITY
  const i = frameIndexAt(track, inShot)
  return i >= 0 ? (gainsOf(p, track, radius)[i] ?? UNITY) : UNITY
}

// ---------------------------------------------------------------- analyzer

async function measureAsset(dir: string, a: FrameAsset): Promise<FrameLuma | null> {
  for (const rel of [a.thumb, a.preview]) {
    if (!rel) continue
    try {
      const res = await fetch(fileUrl(absPath(rel)))
      if (!res.ok) continue
      const bmp = await createImageBitmap(await res.blob(), { resizeWidth: MEASURE_W, resizeHeight: MEASURE_H, resizeQuality: 'medium' })
      try {
        if (!stillOpen(dir)) return null
        const c = new OffscreenCanvas(MEASURE_W, MEASURE_H)
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (!ctx) return null
        ctx.drawImage(bmp, 0, 0)
        return measureLuma(ctx.getImageData(0, 0, MEASURE_W, MEASURE_H).data, MEASURE_W, MEASURE_H)
      } finally {
        bmp.close()
      }
    } catch {
      // try the next image
    }
  }
  return null
}

function withLuma<P extends Pick<Project, 'assets'>>(p: P, stats: ReadonlyMap<Id, FrameLuma>): P {
  let assets: Record<Id, FrameAsset> | null = null
  for (const [id, luma] of stats) {
    const a = p.assets[id]
    if (!a || isValidLuma(a.luma)) continue
    assets ??= { ...p.assets }
    assets[id] = { ...a, luma }
  }
  return assets ? { ...p, assets } : p
}

/** Writes stats into the project (no undo entry) and every history snapshot. */
function apply(dir: string, stats: Map<Id, FrameLuma>): void {
  if (!stats.size || !stillOpen(dir)) return
  mutateSession((d) => {
    for (const [id, luma] of stats) {
      const a = d.assets[id]
      if (a && !isValidLuma(a.luma)) a.luma = luma
    }
  })
  const s = useProjectStore.getState()
  const rewrite = <E extends { project: Project }>(entries: E[]): E[] => {
    let out: E[] | null = null
    entries.forEach((e, i) => {
      const project = withLuma(e.project, stats)
      if (project === e.project) return
      out ??= entries.slice()
      out[i] = { ...e, project }
    })
    return out ?? entries
  }
  const past = rewrite(s.past)
  const future = rewrite(s.future)
  if (past !== s.past || future !== s.future) useProjectStore.setState({ past, future })
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function pass(): Promise<void> {
  const { dir, project } = useProjectStore.getState()
  if (!dir || !project) return
  if (dir !== cacheDir) {
    measured.clear()
    failed.clear()
    cacheDir = dir
  }
  const todo = Object.values(project.assets).filter((a) => !isValidLuma(a.luma) && !failed.has(a.id))
  if (!todo.length) return
  // Newest first: the frames just captured are the ones being looked at.
  todo.sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1))
  let batch = new Map<Id, FrameLuma>()
  for (const a of todo) {
    if (!stillOpen(dir)) return
    // Stay out of playback's way (image decoding competes with frame prefetch).
    while (useUiStore.getState().playing && stillOpen(dir)) await sleep(250)
    let l = measured.get(a.id) ?? null
    if (!l) {
      l = await measureAsset(dir, a)
      if (!stillOpen(dir)) return
      if (!l) {
        failed.add(a.id)
        continue
      }
      measured.set(a.id, l)
    }
    batch.set(a.id, l)
    if (batch.size >= BATCH) {
      apply(dir, batch)
      batch = new Map()
    }
  }
  apply(dir, batch)
}

async function run(): Promise<void> {
  if (running) {
    again = true
    return
  }
  running = true
  try {
    do {
      again = false
      await pass()
    } while (again)
  } catch (e) {
    console.warn('[deflicker] analysis failed', e)
  } finally {
    running = false
  }
}

function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void run()
  }, DEBOUNCE_MS)
}

/** Starts the analyzer (app-wide; follows whichever project is open). Returns a stop function. */
export function initFrameLuma(): () => void {
  const unsub = useProjectStore.subscribe((s, prev) => {
    if (s.dir !== prev.dir || s.project?.assets !== prev.project?.assets) schedule()
  })
  schedule()
  return () => {
    unsub()
    if (timer) clearTimeout(timer)
    timer = null
  }
}

/** Dev automation: resolves once no analysis is pending or running. */
export async function frameLumaIdle(): Promise<void> {
  while (timer || running) await sleep(50)
}

/** Assets of the open project still waiting for stats (UI hint). */
export function pendingLumaCount(p: Pick<Project, 'assets'>): number {
  let n = 0
  for (const a of Object.values(p.assets)) if (!isValidLuma(a.luma) && !failed.has(a.id)) n++
  return n
}
