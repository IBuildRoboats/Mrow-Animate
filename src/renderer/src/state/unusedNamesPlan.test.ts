import { describe, expect, it } from 'vitest'
import type { FrameAsset, Id, Project } from '@shared/project'
import { newProject } from '@shared/factory'
import {
  alternateFile,
  desiredFile,
  desiredStem,
  isRenameable,
  renamePlan,
  rewriteAssetFiles,
  rewriteHistory,
  usedAssetIds
} from './unusedNamesPlan'

function asset(id: Id, file: string, kind: FrameAsset['kind'] = 'capture'): FrameAsset {
  return {
    id,
    file,
    preview: `.mrow/previews/${id}.jpg`,
    thumb: `.mrow/thumbs/${id}.jpg`,
    width: 100,
    height: 100,
    capturedAt: new Date(0).toISOString(),
    originShotId: null,
    originTrackIndex: 0,
    preset: null,
    settings: {},
    kind
  }
}

/** a: placed, b: unused (F), c: unused already U, d: pinned on the storyboard (U → F), e: import, s: storyboard image. */
function project(): Project {
  const p = newProject('T')
  p.assets = {
    a: asset('a', 'Shot 1/Track 1/F00001.CR3'),
    b: asset('b', 'Shot 1/Track 1/F00002.CR3'),
    c: asset('c', 'Shot 1/Track 1/U00003.JPG'),
    d: asset('d', 'Shot 1/Track 1/U00004.CR3'),
    e: asset('e', 'imports/F00005.jpg', 'import'),
    s: asset('s', 'storyboard/U00006.png', 'storyboard')
  }
  p.shots[0].tracks[0].frames = [{ id: 'fa', assetId: 'a', hold: 1 }]
  p.storyboard = [{ id: 'pd', assetId: 'd', time: 0, note: '' } as Project['storyboard'][number]]
  return p
}

describe('desiredStem / desiredFile', () => {
  it('names used captures F and unused ones U, keeping the digits', () => {
    expect(desiredStem(asset('x', 'S/T/F00012.CR3'), true)).toBe('F00012')
    expect(desiredStem(asset('x', 'S/T/F00012.CR3'), false)).toBe('U00012')
    expect(desiredStem(asset('x', 'S/T/U00012.CR3'), true)).toBe('F00012')
    expect(desiredStem(asset('x', 'S/T/F123456.CR3'), false)).toBe('U123456')
    expect(desiredFile(asset('x', 'S/T/F00012.CR3'), false)).toBe('S/T/U00012.CR3')
    expect(desiredFile(asset('x', 'S/T/U00012.CR3'), true)).toBe('S/T/F00012.CR3')
  })
  it('returns null when the name is already right', () => {
    expect(desiredFile(asset('x', 'S/T/F00012.CR3'), true)).toBeNull()
    expect(desiredFile(asset('x', 'S/T/U00012.CR3'), false)).toBeNull()
  })
  it('leaves imports, storyboard images and non-scheme names alone', () => {
    expect(desiredStem(asset('x', 'imports/F00001.jpg', 'import'), false)).toBeNull()
    expect(desiredStem(asset('x', 'storyboard/U00001.png', 'storyboard'), true)).toBeNull()
    for (const f of ['S/T/IMG_0001.CR3', 'S/T/f00001.CR3', 'S/T/F00001_2.CR3', 'S/T/F.CR3', 'S/T/TEST_x.jpg', 'S/T/FX0001.jpg']) {
      expect(desiredFile(asset('x', f), false)).toBeNull()
      expect(isRenameable(asset('x', f))).toBe(false)
    }
  })
  it('only renames the file name, not folders that look like frame names', () => {
    expect(desiredFile(asset('x', 'F00001/U00002/F00003.jpg'), false)).toBe('F00001/U00002/U00003.jpg')
    expect(desiredFile(asset('x', 'F00009'), false)).toBe('U00009')
    expect(desiredFile(asset('x', 'S\\T\\F00009.CR2'), false)).toBe('S\\T\\U00009.CR2')
  })
  it('alternateFile flips the prefix', () => {
    expect(alternateFile(asset('x', 'S/T/F00012.CR3'))).toBe('S/T/U00012.CR3')
    expect(alternateFile(asset('x', 'S/T/U00012.CR3'))).toBe('S/T/F00012.CR3')
    expect(alternateFile(asset('x', 'imports/F00012.jpg', 'import'))).toBeNull()
  })
})

describe('renamePlan', () => {
  it('lists exactly the captures whose names disagree with their usage', () => {
    const p = project()
    expect([...usedAssetIds(p)].sort()).toEqual(['a', 'd'])
    expect(renamePlan(p)).toEqual([
      { assetId: 'b', from: 'Shot 1/Track 1/F00002.CR3', to: 'Shot 1/Track 1/U00002.CR3' },
      { assetId: 'd', from: 'Shot 1/Track 1/U00004.CR3', to: 'Shot 1/Track 1/F00004.CR3' }
    ])
  })
  it('is idempotent once applied', () => {
    const p = project()
    const files = new Map(renamePlan(p).map((op) => [op.assetId, op.to]))
    expect(renamePlan(rewriteAssetFiles(p, files))).toEqual([])
  })
  it('skips the given asset ids', () => {
    expect(renamePlan(project(), new Set(['b'])).map((op) => op.assetId)).toEqual(['d'])
  })
})

describe('rewriteAssetFiles / rewriteHistory', () => {
  it('keeps structural sharing', () => {
    const p = project()
    expect(rewriteAssetFiles(p, new Map())).toBe(p)
    expect(rewriteAssetFiles(p, new Map([['a', p.assets.a.file]]))).toBe(p)
    expect(rewriteAssetFiles(p, new Map([['missing', 'x']]))).toBe(p)
    const q = rewriteAssetFiles(p, new Map([['b', 'Shot 1/Track 1/U00002.CR3']]))
    expect(q).not.toBe(p)
    expect(q.assets.b.file).toBe('Shot 1/Track 1/U00002.CR3')
    expect(q.assets.b.preview).toBe(p.assets.b.preview)
    expect(q.assets.a).toBe(p.assets.a)
    expect(q.shots).toBe(p.shots)
    expect(p.assets.b.file).toBe('Shot 1/Track 1/F00002.CR3') // input untouched
  })
  it('rewrites every snapshot that has the asset, and only those', () => {
    const p1 = project()
    const p2 = { ...p1, assets: { ...p1.assets } }
    delete (p2.assets as Record<Id, FrameAsset>).b
    const p3 = rewriteAssetFiles(p1, new Map([['b', 'Shot 1/Track 1/U00002.CR3']]))
    const past = [
      { label: 'one', project: p1 },
      { label: 'two', project: p2 },
      { label: 'three', project: p3 }
    ]
    const files = new Map([['b', 'Shot 1/Track 1/U00002.CR3']])
    const out = rewriteHistory(past, files)
    expect(out).not.toBe(past)
    expect(out[0].project.assets.b.file).toBe('Shot 1/Track 1/U00002.CR3')
    expect(out[0].label).toBe('one')
    expect(out[1]).toBe(past[1]) // no asset b in this snapshot
    expect(out[2]).toBe(past[2]) // already right
    expect(past[0].project.assets.b.file).toBe('Shot 1/Track 1/F00002.CR3')
    expect(rewriteHistory(out, files)).toBe(out)
    expect(rewriteHistory([], files)).toEqual([])
  })
})
