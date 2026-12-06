import { describe, expect, it } from 'vitest'
import { newProject, newTrack } from '@shared/factory'
import type { FrameAsset, Project } from '@shared/project'
import { buildPlan } from './plan'
import { chooseRawSource, fallbackNotice, isRawAsset, mapLimit, rawAssetsInPlan, rawCachePath, type RawSource } from './rawSource'

const asset = (id: string, file: string): FrameAsset =>
  ({ id, file, preview: `Previews/${id}.jpg`, thumb: '', width: 6000, height: 4000 }) as FrameAsset

function project(): Project {
  const p = newProject('T')
  const s = p.shots[0]
  s.tracks.push(newTrack(1))
  s.tracks[0].frames = [
    { id: 'a1', assetId: 'A1', hold: 2 },
    { id: 'a2', assetId: 'A2', hold: 1 },
    { id: 'a3', assetId: 'A1', hold: 1 }
  ]
  s.tracks[1].frames = [{ id: 'b1', assetId: 'B1', hold: 1 }]
  p.assets = { A1: asset('A1', 'Frames/IMG_1.CR2'), A2: asset('A2', 'Frames/IMG_2.JPG'), B1: asset('B1', 'Frames/IMG_3.CR3') }
  return p
}

describe('isRawAsset', () => {
  it('treats anything but JPEG / PNG as RAW', () => {
    expect(isRawAsset({ file: 'a/IMG_1.CR2' })).toBe(true)
    expect(isRawAsset({ file: 'a/IMG_1.cr3' })).toBe(true)
    expect(isRawAsset({ file: 'a/IMG_1.JPG' })).toBe(false)
    expect(isRawAsset({ file: 'a/IMG_1.SIM.JPG' })).toBe(false)
    expect(isRawAsset({ file: 'a/x.png' })).toBe(false)
  })
})

describe('rawAssetsInPlan', () => {
  it('lists each shown RAW frame once, in order; per-track also takes hidden lanes', () => {
    const p = project()
    const steps = buildPlan(p)
    // Without splits only Track 1 shows, so B1 (Track 2) isn't in the stitched picture.
    expect(rawAssetsInPlan(p.assets, steps)).toEqual(['A1'])
    expect(rawAssetsInPlan(p.assets, steps, true)).toEqual(['A1', 'B1'])
  })
})

describe('rawCachePath', () => {
  it('lives in the project .mrow cache, keyed by asset id', () => {
    expect(rawCachePath('D:\\Films\\Cat', 'abc')).toBe('D:/Films/Cat/.mrow/cache/raw/abc.jpg')
  })
})

describe('chooseRawSource (fallback order)', () => {
  const a = { width: 6000, height: 4000 }
  const out = 'P/.mrow/cache/raw/A1.jpg'

  it('uses the developed RAW', () => {
    expect(chooseRawSource(a, { ok: true, source: 'raw', width: 6000, height: 4000, cached: false }, out)).toEqual({ kind: 'raw', path: out })
  })

  it('then the embedded JPEG, with the reason LibRaw failed', () => {
    expect(chooseRawSource(a, { ok: true, source: 'embedded', width: 6000, height: 4000, cached: false, note: 'LibRaw: unsupported' }, out)).toEqual({
      kind: 'embedded',
      path: out,
      reason: 'LibRaw: unsupported'
    })
  })

  it('then the preview: bridge error, IPC failure, or a picture of the wrong shape', () => {
    expect(chooseRawSource(a, { ok: false, error: 'no bridge' }, out)).toEqual({ kind: 'preview', path: '', reason: 'no bridge' })
    expect(chooseRawSource(a, new Error('ipc'), out)).toEqual({ kind: 'preview', path: '', reason: 'ipc' })
    const rotated = chooseRawSource(a, { ok: true, source: 'raw', width: 4000, height: 6000, cached: true }, out)
    expect(rotated.kind).toBe('preview')
  })

  it('tolerates a few pixels of crop difference', () => {
    expect(chooseRawSource(a, { ok: true, source: 'raw', width: 6024, height: 4020, cached: false }, out).kind).toBe('raw')
  })
})

describe('fallbackNotice', () => {
  const assets = project().assets
  it('is null when every frame developed', () => {
    expect(fallbackNotice(assets, new Map([['A1', { kind: 'raw', path: 'x' }]]))).toBeNull()
  })

  it('names the frames that fell back, grouped by what they used', () => {
    const m = new Map<string, RawSource>([
      ['A1', { kind: 'embedded', path: 'x', reason: 'LibRaw: bad file' }],
      ['B1', { kind: 'preview', path: '', reason: 'no bridge' }]
    ])
    expect(fallbackNotice(assets, m)).toBe(
      "Couldn't develop every RAW frame. 1 RAW frame used the camera's built-in JPEG instead: IMG_1.CR2 (LibRaw: bad file). " +
        '1 RAW frame used the 1920px preview: IMG_3.CR3 (no bridge).'
    )
  })

  it('shortens long lists', () => {
    const many: Record<string, FrameAsset> = {}
    const m = new Map<string, RawSource>()
    for (let i = 1; i <= 6; i++) {
      many[`X${i}`] = asset(`X${i}`, `F/IMG_${i}.CR2`)
      m.set(`X${i}`, { kind: 'preview', path: '' })
    }
    expect(fallbackNotice(many, m)).toBe("Couldn't develop every RAW frame. 6 RAW frames used the 1920px preview: IMG_1.CR2, IMG_2.CR2, IMG_3.CR2 and 3 more.")
  })
})

describe('mapLimit', () => {
  it('keeps order and never runs more than the limit at once', async () => {
    let running = 0
    let peak = 0
    const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
      running++
      peak = Math.max(peak, running)
      await new Promise((r) => setTimeout(r, n))
      running--
      return n * 10
    })
    expect(out).toEqual([50, 10, 40, 20, 30])
    expect(peak).toBe(2)
  })
})
