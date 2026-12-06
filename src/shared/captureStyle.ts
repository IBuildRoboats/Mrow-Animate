/**
 * Capture style "alternate": captures switch between two chosen lanes (session.alternateLanes), shooting the same
 * moment on both. Lanes are indexes because tracks are shared by every shot: lane N is "Track N+1" everywhere.
 */

export const DEFAULT_ALTERNATE_LANES: [number, number] = [0, 1]

/** Two distinct non-negative integer lanes, else the default (old / hand-edited project files). */
export function sanitizeAlternateLanes(raw: unknown): [number, number] {
  if (!Array.isArray(raw) || raw.length !== 2) return [...DEFAULT_ALTERNATE_LANES]
  const [a, b] = raw as unknown[]
  const ok = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0
  return ok(a) && ok(b) && a !== b ? [a, b] : [...DEFAULT_ALTERNATE_LANES]
}

/**
 * The two lanes alternate captures switch between in a shot with `trackCount` tracks, or null with fewer than 2.
 * A chosen lane that no longer exists (its track was deleted) is replaced by the lowest other lane, so the pair
 * always has two real tracks.
 */
export function alternatePair(trackCount: number, lanes: readonly number[] | undefined): [number, number] | null {
  if (trackCount < 2) return null
  const out: number[] = []
  for (const l of lanes ?? []) if (Number.isInteger(l) && l >= 0 && l < trackCount && !out.includes(l) && out.length < 2) out.push(l)
  for (let l = 0; out.length < 2; l++) if (!out.includes(l)) out.push(l)
  return [out[0], out[1]]
}

/**
 * Lane the next alternate capture goes on (`from`) and the lane after it (`to`): the working lane when it is one of
 * the pair, else the first of the pair.
 */
export function alternateStep(pair: readonly [number, number], workingLane: number): { from: number; to: number } {
  const from = pair.includes(workingLane) ? workingLane : pair[0]
  return { from, to: from === pair[0] ? pair[1] : pair[0] }
}

/** Every pair of lanes for the drop-down, e.g. 3 tracks: [0,1], [0,2], [1,2]. */
export function allLanePairs(trackCount: number): [number, number][] {
  const out: [number, number][] = []
  for (let a = 0; a < trackCount; a++) for (let b = a + 1; b < trackCount; b++) out.push([a, b])
  return out
}
