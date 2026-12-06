/**
 * Cache bookkeeping for developed RAW frames (raw.ts). Pure, so it can be unit-tested without Electron.
 * Each developed image `<id>.jpg` has a sidecar `<id>.jpg.json` describing the original it came from.
 */
import type { RawDevelopSource } from '@shared/ipc'

/** Bump when the development recipe changes (bridge Imaging/RawDevelop.cs) so old caches are redone. */
export const DEVELOP_VERSION = 1

export interface RawCacheMeta {
  version: number
  /** The original's size and mtime when it was developed. */
  size: number
  mtimeMs: number
  source: RawDevelopSource
  width: number
  height: number
  /** Why LibRaw wasn't used (embedded fallback). */
  note?: string
}

export const metaPath = (outAbs: string): string => `${outAbs}.json`

/**
 * True when the cached image can be reused: same recipe, same original (size + mtime), and a real development.
 * An embedded-JPEG fallback is never reused, so a fixed LibRaw (or a newer bridge) gets another try; it's cheap
 * when LibRaw fails fast.
 */
export function cacheFresh(meta: RawCacheMeta | null, original: { size: number; mtimeMs: number }, outExists: boolean): boolean {
  if (!meta || !outExists) return false
  return (
    meta.version === DEVELOP_VERSION &&
    meta.source === 'raw' &&
    meta.size === original.size &&
    Math.abs(meta.mtimeMs - original.mtimeMs) < 1 &&
    meta.width > 0 &&
    meta.height > 0
  )
}

/** Parses a sidecar; null when it's missing fields or isn't JSON. */
export function parseMeta(text: string): RawCacheMeta | null {
  try {
    const m = JSON.parse(text) as Partial<RawCacheMeta>
    if (typeof m.version !== 'number' || typeof m.size !== 'number' || typeof m.mtimeMs !== 'number') return null
    if (m.source !== 'raw' && m.source !== 'embedded') return null
    if (typeof m.width !== 'number' || typeof m.height !== 'number') return null
    return m as RawCacheMeta
  } catch {
    return null
  }
}

/** The bridge's one-line JSON reply (`--develop-raw`); the last JSON line wins if anything else got printed. */
export function parseBridgeReply(
  stdout: string
): { ok: true; source: RawDevelopSource; width: number; height: number; rawError?: string } | { ok: false; error: string } {
  const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.startsWith('{'))
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const r = JSON.parse(lines[i]) as { ok?: boolean; source?: string; width?: number; height?: number; error?: string; rawError?: string }
      if (r.ok === true && (r.source === 'raw' || r.source === 'embedded') && typeof r.width === 'number' && typeof r.height === 'number') {
        return { ok: true, source: r.source, width: r.width, height: r.height, rawError: r.rawError }
      }
      if (r.ok === false) return { ok: false, error: r.error || 'RAW development failed' }
    } catch {
      /* not JSON: keep looking */
    }
  }
  return { ok: false, error: 'no reply from the camera bridge' }
}
