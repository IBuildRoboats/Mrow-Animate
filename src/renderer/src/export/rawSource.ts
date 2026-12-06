/**
 * Which picture a RAW frame exports from. Big exports use the RAW original, developed once by the camera bridge
 * (window.mrow.raw.develop) into <project>/.mrow/cache/raw/<assetId>.jpg. Fallback order:
 *   1. developed from the sensor data (LibRaw)
 *   2. the camera's full-size JPEG embedded in the RAW file (LibRaw failed)
 *   3. the ~1920 px preview (no bridge, or nothing usable in the file)
 */
import type { FrameAsset, Id } from '@shared/project'
import type { RawDevelopResult } from '@shared/ipc'
import { joinPath } from '@shared/ipc'
import { stepAssets, type PlanStep } from './plan'

export type RawSourceKind = 'raw' | 'embedded' | 'preview'

export interface RawSource {
  kind: RawSourceKind
  /** Absolute path to read ('' = use the asset's preview). */
  path: string
  /** Why it isn't 'raw'. */
  reason?: string
}

const RASTER = /\.(jpe?g|png)$/i

export function isRawAsset(a: Pick<FrameAsset, 'file'>): boolean {
  return !RASTER.test(a.file)
}

/**
 * The RAW frames a plan shows, each once, in the order they first appear. `allLanes` (per-track export) also takes
 * lanes that no split region shows, since each track is exported whole.
 */
export function rawAssetsInPlan(assets: Record<Id, FrameAsset>, steps: PlanStep[], allLanes = false): Id[] {
  const seen = new Set<Id>()
  for (const s of steps)
    for (const id of allLanes ? s.lanes : stepAssets(s)) {
      if (!id) continue
      const a = assets[id]
      if (a && isRawAsset(a)) seen.add(id)
    }
  return [...seen]
}

export function rawCachePath(projectDir: string, assetId: Id): string {
  return joinPath(projectDir, '.mrow', 'cache', 'raw', `${assetId}.jpg`)
}

/**
 * Picks the source from a develop result. A result whose shape doesn't match the asset (e.g. a rotated portrait
 * frame) would be stretched to the frame size, so it is refused in favour of the preview.
 */
export function chooseRawSource(a: Pick<FrameAsset, 'width' | 'height'>, r: RawDevelopResult | Error, outAbs: string): RawSource {
  if (r instanceof Error) return { kind: 'preview', path: '', reason: r.message }
  if (!r.ok) return { kind: 'preview', path: '', reason: r.error }
  if (a.width > 0 && a.height > 0 && r.width > 0 && r.height > 0) {
    const want = a.width / a.height
    const got = r.width / r.height
    if (Math.abs(got / want - 1) > 0.01) {
      return { kind: 'preview', path: '', reason: `developed image is ${r.width}×${r.height}, the frame is ${a.width}×${a.height}` }
    }
  }
  return r.source === 'raw' ? { kind: 'raw', path: outAbs } : { kind: 'embedded', path: outAbs, reason: r.note }
}

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p

/** One message naming the frames that didn't export from their RAW data, or null when all did. */
export function fallbackNotice(assets: Record<Id, FrameAsset>, sources: Map<Id, RawSource>): string | null {
  const groups: Record<'embedded' | 'preview', { names: string[]; reasons: Set<string> }> = {
    embedded: { names: [], reasons: new Set() },
    preview: { names: [], reasons: new Set() }
  }
  for (const [id, s] of sources) {
    if (s.kind === 'raw') continue
    const g = groups[s.kind]
    g.names.push(baseName(assets[id]?.file ?? id))
    if (s.reason) g.reasons.add(s.reason)
  }
  const list = (names: string[]): string => {
    const sorted = [...names].sort()
    return sorted.length <= 4 ? sorted.join(', ') : `${sorted.slice(0, 3).join(', ')} and ${sorted.length - 3} more`
  }
  const why = (r: Set<string>): string => (r.size ? ` (${[...r].slice(0, 2).join('; ')})` : '')
  const parts: string[] = []
  const { embedded, preview } = groups
  if (embedded.names.length) {
    parts.push(`${embedded.names.length} RAW frame${embedded.names.length === 1 ? '' : 's'} used the camera's built-in JPEG instead: ${list(embedded.names)}${why(embedded.reasons)}.`)
  }
  if (preview.names.length) {
    parts.push(`${preview.names.length} RAW frame${preview.names.length === 1 ? '' : 's'} used the 1920px preview: ${list(preview.names)}${why(preview.reasons)}.`)
  }
  return parts.length ? `Couldn't develop every RAW frame. ${parts.join(' ')}` : null
}

/** Runs `fn` over `items` with at most `limit` running at once, in order of starting. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker))
  return out
}
