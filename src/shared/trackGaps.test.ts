import { describe, expect, it } from 'vitest'
import type { TrackFrame } from './project'
import { frameIndexAt, frameStarts, trackLength } from './project'
import { blockLength, dropStart, insertBlock, placementAt, pushRight, removeFrames, setFrameHold } from './trackGaps'

/** Frames from a compact layout: "a:1 _2 b:2" = a (hold 1), 2 empty frames, b (hold 2). */
function track(layout: string): TrackFrame[] {
  const out: TrackFrame[] = []
  let gap = 0
  for (const tok of layout.split(/\s+/).filter(Boolean)) {
    if (tok.startsWith('_')) gap += Number(tok.slice(1) || 1)
    else {
      const [id, hold] = tok.split(':')
      out.push({ id, assetId: id, hold: Number(hold ?? 1), ...(gap ? { gapBefore: gap } : {}) })
      gap = 0
    }
  }
  return out
}
const layout = (frames: TrackFrame[]): string => frames.map((f) => `${f.id}@${frameStarts({ frames })[frames.indexOf(f)]}`).join(' ')
const f = (id: string, hold = 1, gapBefore?: number): TrackFrame => ({ id, assetId: id, hold, ...(gapBefore ? { gapBefore } : {}) })

describe('track gaps', () => {
  it('lays out gaps: starts, lengths, frame lookup', () => {
    const t = track('a:1 _2 b:2 c')
    expect(frameStarts({ frames: t })).toEqual([0, 3, 5])
    expect(trackLength({ frames: t })).toBe(6)
    expect([0, 1, 2, 3, 4, 5, 6].map((x) => frameIndexAt({ frames: t }, x))).toEqual([0, -1, -1, 1, 1, 2, -1])
  })

  it('removing leaves a gap; ripple removes only the removed holds; trailing gaps drop', () => {
    const t = track('a b:2 c _1 d')
    expect(layout(removeFrames(structuredClone(t), (x) => x.id === 'b'))).toBe('a@0 c@3 d@5')
    expect(layout(removeFrames(structuredClone(t), (x) => x.id === 'b', true))).toBe('a@0 c@1 d@3')
    expect(layout(removeFrames(structuredClone(t), (x) => x.id === 'c' || x.id === 'd', false))).toBe('a@0 b@1')
    const cleaned = removeFrames(structuredClone(track('a _2 b c')), (x) => x.id === 'b', true)
    expect(layout(cleaned)).toBe('a@0 c@3') // the gap before b stays before c
  })

  it('pushes right, gaps absorbing first', () => {
    const t = track('a b _2 c _1 d _4 e') // b@1 c@4 d@6 e@11
    t[0].hold += 3
    pushRight(t, 1, 3) // b moves 3; the 2-gap takes 2 of it, the 1-gap the rest; e stays
    expect(layout(t)).toBe('a@0 b@4 c@5 d@6 e@11')
    expect(t.map((x) => x.gapBefore ?? 0)).toEqual([0, 0, 0, 0, 4])
  })

  it('places blocks in empty space exactly, before a frame when inside one', () => {
    const t = track('a:2 _3 b')
    expect(placementAt(t, 1)).toEqual({ index: 0, start: 0 }) // inside a → before it
    expect(placementAt(t, 3)).toEqual({ index: 1, start: 3 })
    expect(placementAt(t, 50)).toEqual({ index: 2, start: 50 })
    expect(blockLength([f('x', 2), f('y', 1, 3)])).toBe(6)

    const g = structuredClone(t)
    insertBlock(g, 2, [f('x'), f('y')]) // fits in the gap: b stays
    expect(layout(g)).toBe('a@0 x@2 y@3 b@5')
    const h = structuredClone(t)
    insertBlock(h, 4, [f('x'), f('y')]) // 1 frame too long: b pushed by 1
    expect(layout(h)).toBe('a@0 x@4 y@5 b@6')
    const e = structuredClone(t)
    insertBlock(e, 50, [f('x')])
    expect(layout(e)).toBe('a@0 b@5 x@50')
    const i = structuredClone(t)
    insertBlock(i, 0, [f('x', 1), f('y', 1, 2)]) // block keeps its inner gap; a pushed, gap absorbs it
    expect(layout(i)).toBe('x@0 y@3 a@4 b@6')
  })

  it('longer holds push (gaps first); shorter holds pull the attached frames and grow the next gap', () => {
    const t = track('a b _2 c d')
    setFrameHold(t, 0, 3)
    expect(layout(t)).toBe('a@0 b@3 c@4 d@5')
    setFrameHold(t, 0, 1)
    expect(layout(t)).toBe('a@0 b@1 c@2 d@3') // everything was attached: the track just gets shorter
    const u = track('a b _2 c')
    setFrameHold(u, 0, 2)
    setFrameHold(u, 0, 1)
    expect(layout(u)).toBe('a@0 b@1 c@4')
  })

  it('drop positions', () => {
    const t = track('a:2 _2 b')
    expect(dropStart(t, 0.9)).toBe(0)
    expect(dropStart(t, 1.1)).toBe(2)
    expect(dropStart(t, 3.5)).toBe(3)
    expect(dropStart(t, 4.6)).toBe(5)
    expect(dropStart(t, 50.2)).toBe(50)
    expect(dropStart(t, 1.1, (x) => x.id === 'a')).toBe(1)
  })
})
