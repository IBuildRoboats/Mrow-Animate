/**
 * Asset preview loader: decodes `asset.preview` JPEGs into ImageBitmaps (off the main thread, via
 * fetch + createImageBitmap) with an LRU cache and in-flight de-duplication.
 *
 * Bitmaps can be requested at an exact size (`width`+`height`, used by the GL compositor so a bitmap can
 * be uploaded straight into a fixed-size texture-array layer) or bounded by `maxEdge` (aspect kept).
 * The size is part of the cache key.
 *
 * Ownership: returned bitmaps belong to the cache. Never `close()` them. Evicted bitmaps are simply
 * dropped and left to GC (a consumer may still be holding/drawing one), so consumers that need the
 * pixels long-term should upload/copy them rather than keeping references around forever.
 */
import type { FrameAsset } from '@shared/project'
import { fileUrl } from '@shared/ipc'
import { absPath, useProjectStore } from '@/state/projectStore'

export interface AssetImageOptions {
  /** Exact output size (both required for exact sizing; aspect is NOT preserved). */
  width?: number
  height?: number
  /** Bound the long edge, keeping aspect (ignored when width+height are given). */
  maxEdge?: number
  /** Use the thumbnail instead of the preview. */
  thumb?: boolean
}

interface Entry {
  bitmap: ImageBitmap
  bytes: number
}

const MAX_BYTES = 640 * 1024 * 1024
const MAX_ENTRIES = 600
/** Failed loads are not retried for this long (avoids hammering a missing file every frame). */
const FAIL_RETRY_MS = 10_000

/** Map iteration order = insertion order, so re-inserting on access gives us LRU for free. */
const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<ImageBitmap>>()
const failed = new Map<string, number>()
let totalBytes = 0
let cacheDir: string | null = null

function ensureProject(): void {
  const dir = useProjectStore.getState().dir
  if (dir !== cacheDir) {
    clearAssetImages()
    cacheDir = dir
  }
}

function sizeKey(o: AssetImageOptions | undefined): string {
  if (!o) return 'orig'
  if (o.width && o.height) return `${Math.round(o.width)}x${Math.round(o.height)}`
  if (o.maxEdge) return `e${Math.round(o.maxEdge)}`
  return 'orig'
}

function relPath(asset: FrameAsset, o?: AssetImageOptions): string {
  return o?.thumb ? asset.thumb : asset.preview
}

function keyOf(asset: FrameAsset, o?: AssetImageOptions): string {
  return `${relPath(asset, o)}|${sizeKey(o)}`
}

/** `mrow-file://` URL of an asset's preview (or thumb). */
export function assetImageUrl(asset: FrameAsset, thumb = false): string {
  return fileUrl(absPath(thumb ? asset.thumb : asset.preview))
}

function touch(key: string, e: Entry): void {
  cache.delete(key)
  cache.set(key, e)
}

function insert(key: string, bitmap: ImageBitmap): void {
  const bytes = bitmap.width * bitmap.height * 4
  const old = cache.get(key)
  if (old) totalBytes -= old.bytes
  cache.delete(key)
  cache.set(key, { bitmap, bytes })
  totalBytes += bytes
  // Evict least recently used (never the entry we just inserted).
  for (const [k, e] of cache) {
    if (totalBytes <= MAX_BYTES && cache.size <= MAX_ENTRIES) break
    if (k === key) continue
    cache.delete(k)
    totalBytes -= e.bytes
  }
}

/** Synchronous cache lookup (marks the entry as recently used). Null when not decoded yet. */
export function peekAssetImage(asset: FrameAsset, opts?: AssetImageOptions): ImageBitmap | null {
  ensureProject()
  const key = keyOf(asset, opts)
  const e = cache.get(key)
  if (!e) return null
  touch(key, e)
  return e.bitmap
}

/** True when a recent load of this asset/size failed (consumers can skip it instead of waiting). */
export function assetImageFailed(asset: FrameAsset, opts?: AssetImageOptions): boolean {
  const t = failed.get(keyOf(asset, opts))
  return t !== undefined && performance.now() - t < FAIL_RETRY_MS
}

/** Decodes (or returns the cached) bitmap for an asset. Concurrent calls share one load. */
export function loadAssetImage(asset: FrameAsset, opts?: AssetImageOptions): Promise<ImageBitmap> {
  ensureProject()
  const key = keyOf(asset, opts)
  const hit = cache.get(key)
  if (hit) {
    touch(key, hit)
    return Promise.resolve(hit.bitmap)
  }
  const pending = inflight.get(key)
  if (pending) return pending
  const failedAt = failed.get(key)
  if (failedAt !== undefined && performance.now() - failedAt < FAIL_RETRY_MS)
    return Promise.reject(new Error(`Failed to load ${relPath(asset, opts)}`))

  const dirAtStart = cacheDir
  const p = (async () => {
    const res = await fetch(fileUrl(absPath(relPath(asset, opts))))
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${relPath(asset, opts)}`)
    const blob = await res.blob()
    const o: ImageBitmapOptions = { imageOrientation: 'from-image', premultiplyAlpha: 'none' }
    if (opts?.width && opts.height) {
      o.resizeWidth = Math.max(1, Math.round(opts.width))
      o.resizeHeight = Math.max(1, Math.round(opts.height))
      o.resizeQuality = 'high'
    } else if (opts?.maxEdge && asset.width > 0 && asset.height > 0) {
      const s = Math.min(1, opts.maxEdge / Math.max(asset.width, asset.height))
      if (s < 1) {
        o.resizeWidth = Math.max(1, Math.round(asset.width * s))
        o.resizeHeight = Math.max(1, Math.round(asset.height * s))
        o.resizeQuality = 'high'
      }
    }
    return createImageBitmap(blob, o)
  })()
  inflight.set(key, p)
  p.then(
    (bmp) => {
      inflight.delete(key)
      // Project switched while loading: drop the result.
      if (cacheDir !== dirAtStart) return
      failed.delete(key)
      insert(key, bmp)
    },
    () => {
      inflight.delete(key)
      if (cacheDir === dirAtStart) failed.set(key, performance.now())
    }
  )
  return p
}

/** Warms the cache (e.g. upcoming playback frames). Errors are ignored. */
export function prefetchAssetImages(assets: FrameAsset[], opts?: AssetImageOptions): void {
  for (const a of assets) {
    if (!peekAssetImage(a, opts) && !assetImageFailed(a, opts)) loadAssetImage(a, opts).catch(() => {})
  }
}

export function clearAssetImages(): void {
  cache.clear()
  inflight.clear()
  failed.clear()
  totalBytes = 0
}

/** Debug/info: current cache usage. */
export function assetImageStats(): { entries: number; bytes: number; inflight: number } {
  return { entries: cache.size, bytes: totalBytes, inflight: inflight.size }
}
