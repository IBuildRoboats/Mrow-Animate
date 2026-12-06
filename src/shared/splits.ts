/**
 * Per-frame split lines.
 *
 * A shot stores split "keys": the split (lines + region→track map) that applies from `frame` (a position
 * inside the shot, in project frames) until the next key. Positions without their own key show the
 * previous key's split, so a newly captured frame starts with the split of the frame before it.
 *
 * Editing writes ONLY the targeted positions: `applySplit` also pins the old split right after each edited
 * run, so untouched frames never change. Keys equal to their predecessor are dropped to keep data small.
 */
import type { Id, SplitLine } from './project'

export interface SplitState {
  lines: SplitLine[]
  /** Region key (see `regionKey`) -> track id. */
  regions: Record<string, Id>
}

export interface SplitKey extends SplitState {
  /** Position inside the shot (project frames, 0-based) where this split starts. */
  frame: number
}

export const NO_SPLIT: SplitState = Object.freeze({ lines: [], regions: {} }) as SplitState

/** The split shown at `frame` (position inside the shot). */
export function splitAt(keys: readonly SplitKey[], frame: number): SplitState {
  let found: SplitState = NO_SPLIT
  for (const k of keys) {
    if (k.frame > frame) break
    found = k
  }
  return found
}

function canonical(s: SplitState): string {
  const regions = Object.keys(s.regions)
    .sort()
    .map((k) => [k, s.regions[k]])
  return JSON.stringify([s.lines.map((l) => [l.id, l.points.flatMap((p) => [p.x, p.y]), l.feather]), regions])
}

export function sameSplit(a: SplitState, b: SplitState): boolean {
  return canonical(a) === canonical(b)
}

function clone(s: SplitState): SplitState {
  return {
    lines: s.lines.map((l) => ({ id: l.id, points: l.points.map((p) => ({ x: p.x, y: p.y })), feather: l.feather })),
    regions: { ...s.regions }
  }
}

/** Sorted, de-duplicated keys (a key equal to the split before it is redundant). */
export function normalizeSplits(keys: readonly SplitKey[]): SplitKey[] {
  const sorted = [...keys].sort((a, b) => a.frame - b.frame)
  const out: SplitKey[] = []
  let prev: SplitState = NO_SPLIT
  for (const k of sorted) {
    if (out.length && out[out.length - 1].frame === k.frame) out.pop()
    out.push(k)
  }
  const result: SplitKey[] = []
  for (const k of out) {
    if (sameSplit(prev, k)) continue
    result.push(k)
    prev = k
  }
  return result
}

/**
 * Sets `value` at every target position without changing any other position.
 * `limit` = number of positions that hold a frame in some track (longest track). Positions at/after it
 * aren't shot yet, so they keep inheriting (the next capture starts with the split you just set).
 */
export function applySplit(keys: readonly SplitKey[], targets: readonly number[], value: SplitState, limit: number): SplitKey[] {
  const set = new Set(targets.filter((t) => t >= 0).map((t) => Math.round(t)))
  const next = new Map<number, SplitKey>()
  for (const k of keys) next.set(k.frame, k)
  // Pin the old split right after each edited run so later frames keep what they showed.
  for (const t of set) {
    const after = t + 1
    if (set.has(after) || after >= limit || next.has(after)) continue
    next.set(after, { frame: after, ...clone(splitAt(keys, after)) })
  }
  for (const t of set) next.set(t, { frame: t, ...clone(value) })
  return normalizeSplits([...next.values()])
}

/** Re-times keys when the frame rate changes (holds are scaled by the same ratio). */
export function scaleSplits(keys: readonly SplitKey[], ratio: number): SplitKey[] {
  return normalizeSplits(keys.map((k) => ({ ...k, frame: Math.round(k.frame * ratio) })))
}

/** Removes a track from every key's region map (when the track is deleted). */
export function dropTrackFromSplits(keys: readonly SplitKey[], trackId: Id): SplitKey[] {
  return normalizeSplits(
    keys.map((k) => ({
      ...k,
      regions: Object.fromEntries(Object.entries(k.regions).filter(([, v]) => v !== trackId))
    }))
  )
}

/**
 * Razor: splits a shot's keys at shot frame `at`. `keep` = keys before it (the shot that stays). `rest` = the keys
 * of the new shot starting at `at`, re-based to 0: the split in effect at `at` becomes its first key. Region maps
 * point at the new shot's tracks through `trackMap` (old track id -> new track id).
 */
export function cutSplits(
  keys: readonly SplitKey[],
  at: number,
  trackMap: ReadonlyMap<Id, Id>
): { keep: SplitKey[]; rest: SplitKey[] } {
  const keep = normalizeSplits(keys.filter((k) => k.frame < at).map((k) => ({ frame: k.frame, ...clone(k) })))
  const remap = (s: SplitState, frame: number): SplitKey => {
    const c = clone(s)
    return { frame, lines: c.lines, regions: Object.fromEntries(Object.entries(c.regions).map(([r, t]) => [r, trackMap.get(t) ?? t])) }
  }
  const rest: SplitKey[] = []
  const first = splitAt(keys, at)
  if (first.lines.length || Object.keys(first.regions).length) rest.push(remap(first, 0))
  for (const k of keys) if (k.frame > at) rest.push(remap(k, k.frame - at))
  return { keep, rest: normalizeSplits(rest) }
}
