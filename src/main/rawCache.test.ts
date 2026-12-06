import { describe, expect, it } from 'vitest'
import { DEVELOP_VERSION, cacheFresh, parseBridgeReply, parseMeta, type RawCacheMeta } from './rawCache'

const meta: RawCacheMeta = { version: DEVELOP_VERSION, size: 26798010, mtimeMs: 1765000000123.5, source: 'raw', width: 6000, height: 4000 }
const original = { size: 26798010, mtimeMs: 1765000000123.5 }

describe('cacheFresh', () => {
  it('reuses a development of the same original', () => {
    expect(cacheFresh(meta, original, true)).toBe(true)
  })

  it('redoes it when the original changed (size or mtime), the image is gone, or the recipe changed', () => {
    expect(cacheFresh(meta, { ...original, size: original.size + 1 }, true)).toBe(false)
    expect(cacheFresh(meta, { ...original, mtimeMs: original.mtimeMs + 1000 }, true)).toBe(false)
    expect(cacheFresh(meta, original, false)).toBe(false)
    expect(cacheFresh({ ...meta, version: DEVELOP_VERSION - 1 }, original, true)).toBe(false)
    expect(cacheFresh(null, original, true)).toBe(false)
  })

  it('never reuses an embedded-JPEG fallback (LibRaw gets another try)', () => {
    expect(cacheFresh({ ...meta, source: 'embedded' }, original, true)).toBe(false)
  })
})

describe('parseMeta', () => {
  it('round-trips and rejects junk', () => {
    expect(parseMeta(JSON.stringify(meta))).toEqual(meta)
    expect(parseMeta('')).toBeNull()
    expect(parseMeta('{"version":1}')).toBeNull()
    expect(parseMeta(JSON.stringify({ ...meta, source: 'other' }))).toBeNull()
  })
})

describe('parseBridgeReply', () => {
  it('reads the JSON line, ignoring anything else printed', () => {
    expect(parseBridgeReply('noise\n{"ok":true,"source":"raw","width":6000,"height":4000,"ms":1801}\n')).toEqual({
      ok: true,
      source: 'raw',
      width: 6000,
      height: 4000,
      rawError: undefined
    })
    expect(parseBridgeReply('{"ok":true,"source":"embedded","width":6000,"height":4000,"rawError":"LibRaw: x"}')).toMatchObject({
      ok: true,
      source: 'embedded',
      rawError: 'LibRaw: x'
    })
    expect(parseBridgeReply('{"ok":false,"error":"no embedded JPEG"}')).toEqual({ ok: false, error: 'no embedded JPEG' })
    expect(parseBridgeReply('')).toEqual({ ok: false, error: 'no reply from the camera bridge' })
  })
})
