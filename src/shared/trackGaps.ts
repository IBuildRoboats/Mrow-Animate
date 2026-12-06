/**
 * Gap arithmetic for track frames. Frames keep their position on the timeline: each frame stores the empty
 * project frames before it (`TrackFrame.gapBefore`, see project.ts), so a track can have holes.
 *
 * Rules (all functions mutate the given frames array in place, so they work on immer drafts):
 * - Removing frames leaves a gap: the removed frame's gap + hold is added to the next frame's gap, so later
 *   frames stay put. Ripple removal (Shift+Delete) only adds the gap, so later frames slide left by the removed
 *   holds. Trailing gaps are dropped (a track just ends).
 * - Making room (inserting, longer holds): the frames after the change are pushed right, but each gap they meet
 *   swallows what it can first; frames beyond a gap that absorbed the whole change stay put.
 * - Shorter holds: the frames attached right after it (no gap in between) follow it left, and the next gap grows,
 *   so frames beyond that gap stay put. Without a gap after it the track just gets shorter.
 */
import type { TrackFrame } from './project'
import { gapOf } from './project'

type GapFrame = Pick<TrackFrame, 'hold' | 'gapBefore'>

/** Sets a frame's gap (0 removes the field, so files stay clean). */
export function setGap(f: GapFrame, gap: number): void {
  const g = Math.max(0, Math.round(gap))
  if (g > 0) f.gapBefore = g
  else delete f.gapBefore
}

/** End (shot frames) of the frame before `index` (index 0 → 0, index >= length → track end). */
export function endBefore(frames: readonly GapFrame[], index: number): number {
  let acc = 0
  for (let i = 0; i < Math.min(index, frames.length); i++) acc += gapOf(frames[i]) + frames[i].hold
  return acc
}

/**
 * Shifts `frames[from..]` right by `amount`, using up gaps first: each gap met swallows what it can, and once the
 * shift is used up the rest of the track stays where it is.
 */
export function pushRight(frames: GapFrame[], from: number, amount: number): void {
  let left = Math.max(0, Math.round(amount))
  for (let k = Math.max(0, from); k < frames.length && left > 0; k++) {
    const g = gapOf(frames[k])
    const take = Math.min(g, left)
    if (take) setGap(frames[k], g - take)
    left -= take
  }
}

/** Length of a block of frames (gaps between them included, the first frame's own gap not). */
export function blockLength(block: readonly GapFrame[]): number {
  let n = 0
  block.forEach((f, i) => (n += (i > 0 ? gapOf(f) : 0) + f.hold))
  return n
}

/**
 * Where a block placed at `start` lands: the index it is inserted at and its actual start. In empty space (a gap
 * or past the end) it starts at `start`; inside an existing frame it goes right before that frame (its start).
 */
export function placementAt(frames: readonly GapFrame[], start: number): { index: number; start: number } {
  const want = Math.max(0, Math.round(start))
  let acc = 0
  for (let i = 0; i < frames.length; i++) {
    acc += gapOf(frames[i])
    const s = acc
    acc += frames[i].hold
    if (acc > want) return { index: i, start: Math.min(want, s) }
  }
  return { index: frames.length, start: Math.max(want, acc) }
}

/**
 * Inserts `block` (frames in order; gaps between them are kept, the first frame's gap is replaced) so it starts at
 * shot frame `start` (see `placementAt`). Following frames make room per the rules above. Returns the index of
 * the first inserted frame.
 */
export function insertBlock<T extends GapFrame>(frames: T[], start: number, block: T[]): number {
  if (!block.length) return placementAt(frames, start).index
  const at = placementAt(frames, start)
  const prevEnd = endBefore(frames, at.index)
  setGap(block[0], at.start - prevEnd)
  if (at.index < frames.length) {
    const next = frames[at.index]
    const room = prevEnd + gapOf(next) - (at.start + blockLength(block))
    if (room >= 0) setGap(next, room)
    else {
      setGap(next, 0)
      pushRight(frames, at.index + 1, -room)
    }
  }
  frames.splice(at.index, 0, ...block)
  return at.index
}

/**
 * Frames without the removed ones. Default: later frames stay put (the removed time becomes a gap).
 * `ripple`: later frames slide left by the removed holds (gaps that were already there are kept).
 */
export function removeFrames<T extends GapFrame>(frames: readonly T[], removed: (f: T) => boolean, ripple = false): T[] {
  const out: T[] = []
  let carry = 0
  for (const f of frames) {
    if (removed(f)) {
      carry += gapOf(f) + (ripple ? 0 : f.hold)
      continue
    }
    if (carry) setGap(f, gapOf(f) + carry)
    carry = 0
    out.push(f)
  }
  return out
}

/** Changes the hold of `frames[index]`: longer pushes (gaps absorb first), shorter grows the next gap. */
export function setFrameHold(frames: GapFrame[], index: number, hold: number): void {
  const f = frames[index]
  if (!f) return
  const delta = hold - f.hold
  f.hold = hold
  if (delta > 0) pushRight(frames, index + 1, delta)
  else if (delta < 0) {
    for (let k = index + 1; k < frames.length; k++) {
      const g = gapOf(frames[k])
      if (g > 0) {
        setGap(frames[k], g - delta)
        break
      }
    }
  }
}

/**
 * Where frames dropped at `x` (fractional shot frames) start. Over a frame: its start (left half) or its end
 * (right half), which inserts next to it. Over empty space: the frame under the pointer. Frames for which
 * `ignore` is true count as empty (they are the ones being moved away).
 */
export function dropStart<T extends GapFrame>(frames: readonly T[], x: number, ignore?: (f: T) => boolean): number {
  let acc = 0
  for (const f of frames) {
    acc += gapOf(f)
    const s = acc
    acc += f.hold
    if (ignore?.(f)) continue
    if (x < s) break
    if (x < acc) return x < s + f.hold / 2 ? s : acc
  }
  return Math.max(0, Math.floor(x))
}

/**
 * Cuts a track's frames at shot frame `cut` (razor). Frames before it stay (`keep`), frames from it on go to
 * `rest`; a held frame that spans the cut is split into two placements of the same image (the second half gets
 * `newId()` and no gap). `restStart` = where the first `rest` frame starts (shot frames, before the cut is
 * re-based). Gaps between frames are kept; the caller sets the first rest frame's gap.
 */
export function cutFrames<T extends GapFrame & { id: string }>(
  frames: readonly T[],
  cut: number,
  newId: () => string
): { keep: T[]; rest: T[]; restStart: number } {
  const keep: T[] = []
  const rest: T[] = []
  let restStart = -1
  let acc = 0
  for (const f of frames) {
    acc += gapOf(f)
    const s = acc
    acc += f.hold
    if (acc <= cut) keep.push({ ...f })
    else if (s >= cut) {
      if (restStart < 0) restStart = s
      rest.push({ ...f })
    } else {
      keep.push({ ...f, hold: cut - s })
      const second = { ...f, id: newId(), hold: acc - cut }
      delete second.gapBefore
      restStart = cut
      rest.push(second)
    }
  }
  return { keep, rest, restStart }
}

/**
 * Slip: moves a whole track (all its frames, keeping their relative timing) by `delta` project frames, by changing
 * the first frame's leading gap. Never further left than the shot start; returns the delta actually applied.
 */
export function slipFrames(frames: GapFrame[], delta: number): number {
  const first = frames[0]
  if (!first) return 0
  const g = gapOf(first)
  const d = Math.max(-g, Math.round(delta))
  if (d) setGap(first, g + d)
  return d
}

/** Smallest slip delta allowed for a track (its first frame can't go left of the shot start). */
export function slipMin(frames: readonly GapFrame[]): number {
  return frames.length ? -gapOf(frames[0]) : 0
}
