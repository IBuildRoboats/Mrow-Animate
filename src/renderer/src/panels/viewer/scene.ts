/** Pure helpers that turn project/camera state into what the viewer should draw / display. */
import type { FrameAsset, OnionSettings, Project, Shot, SplitLine, Track } from '@shared/project'
import { frameIndexAt, shotLength } from '@shared/project'
import { PROP, type CameraProperty } from '@shared/camera'
import { isKelvinWb } from '@/camera/propUtils'
import { splitAt, type SplitState } from '@shared/splits'
import { activeShot, activeTrack, captureSlot, shotAt } from '@/state/selectors'
import { linePoints, regionPolygons, type RegionPoly } from '@shared/splitGeometry'
import type { FramesInput } from '@/gl/compositor'
import { gainAt } from '@/lib/frameLuma'

const regionCache = new WeakMap<SplitLine[], RegionPoly[]>()

/** Region polygons of a shot's split lines (memoized per lines array — immer keeps it stable). */
export function shotRegions(lines: SplitLine[]): RegionPoly[] {
  let r = regionCache.get(lines)
  if (!r) {
    r = regionPolygons(lines)
    regionCache.set(lines, r)
  }
  return r
}

/** Track a region is assigned to, else Track 1. */
export function regionTrack(shot: Shot, regions: Record<string, string>, key: string): Track {
  const id = regions[key]
  const t = id ? shot.tracks.find((x) => x.id === id) : undefined
  return t ?? shot.tracks[0]
}

export function trackShortName(shot: Shot, track: Track): string {
  return `T${shot.tracks.indexOf(track) + 1}`
}

/** "T1 | T2" — tracks used by the regions, left to right. */
export function splitReadout(shot: Shot, split: SplitState): string {
  if (!split.lines.length) return 'Off'
  const regions = [...shotRegions(split.lines)].sort((a, b) => a.centroid.x - b.centroid.x)
  const names: string[] = []
  for (const r of regions) {
    const n = trackShortName(shot, regionTrack(shot, split.regions, r.key))
    if (!names.includes(n)) names.push(n)
  }
  return names.join(' | ')
}

export interface FrameScene extends FramesInput {
  shotIndex: number
  inShot: number
  /** Track named in the HUD. */
  track: Track
}

function assetAt(p: Project, t: Track | undefined, inShot: number): FrameAsset | undefined {
  if (!t) return undefined
  const i = frameIndexAt(t, inShot)
  return i >= 0 ? p.assets[t.frames[i].assetId] : undefined
}

/**
 * What frame mode shows at `playhead`: a stitched composite when the shot has split lines with
 * region assignments, else the active track's frame there (falling back to Track 1).
 * `deflickerRadius` > 0 gives each region the deflicker gain of the track its image comes from
 * (library previews stay uncorrected).
 */
export function frameSceneAt(p: Project, playhead: number, previewAssetId: string | null, deflickerRadius = 0): FrameScene | null {
  const { shotIndex, inShot } = shotAt(p, playhead)
  const shot = p.shots[shotIndex]
  if (!shot) return null
  const t1 = shot.tracks[0]
  if (previewAssetId) {
    // Library previews can also be test shots (Library › Test), which aren't project assets.
    const a = p.assets[previewAssetId] ?? p.session.testShots?.find((t) => t.id === previewAssetId)
    if (!a) return null
    return single(a, shotIndex, inShot, shot.id === p.session.activeShotId ? activeTrack(p) : t1)
  }
  const split = splitAt(shot.splits, inShot)
  const hasSplit = split.lines.length > 0 && Object.keys(split.regions).length > 0
  if (hasSplit) {
    const assets: FrameAsset[] = []
    const regions: FramesInput['regions'] = []
    const fallbackTrack = assetAt(p, t1, inShot) ? t1 : shot.tracks.find((t) => assetAt(p, t, inShot))
    const fallback = assetAt(p, fallbackTrack, inShot)
    for (const r of shotRegions(split.lines)) {
      const t = regionTrack(shot, split.regions, r.key)
      const ownA = t.visible ? assetAt(p, t, inShot) : undefined
      const a = ownA ?? fallback
      if (!a) continue
      let idx = assets.indexOf(a)
      if (idx < 0) idx = assets.push(a) - 1
      regions.push({ mask: r.mask, asset: idx, gain: gainAt(p, ownA ? t : fallbackTrack, inShot, deflickerRadius) })
    }
    if (!assets.length) return null
    if (assets.length === 1) return single(assets[0], shotIndex, inShot, t1, regions[0].gain)
    const lines = split.lines.map((l) => ({ points: linePoints(l), feather: l.feather }))
    return { assets, regions, lines, aspect: aspectOf(assets[0]), shotIndex, inShot, track: t1 }
  }
  const track = shot.id === p.session.activeShotId ? activeTrack(p) : t1
  // A gap (or the end) in that track: another track shows through (first visible one with a frame there, like
  // export/plan.ts), else Track 1, else nothing (black).
  const shown = assetAt(p, track, inShot) ? track : (shot.tracks.find((t) => t.visible && assetAt(p, t, inShot)) ?? t1)
  const a = assetAt(p, shown, inShot)
  if (!a) return null
  return single(a, shotIndex, inShot, shown, gainAt(p, shown, inShot, deflickerRadius))
}

function aspectOf(a: FrameAsset): number {
  return a.width > 0 && a.height > 0 ? a.width / a.height : 16 / 9
}

function single(a: FrameAsset, shotIndex: number, inShot: number, track: Track, gain?: readonly number[]): FrameScene {
  return { assets: [a], regions: [{ mask: 0, asset: 0, gain }], lines: [], aspect: aspectOf(a), shotIndex, inShot, track }
}

/** Upcoming assets for playback prefetching (next `count` frames of every track of the shot). */
export function upcomingAssets(p: Project, playhead: number, count: number): FrameAsset[] {
  const { shotIndex, inShot } = shotAt(p, playhead)
  const shot = p.shots[shotIndex]
  if (!shot) return []
  const out = new Set<FrameAsset>()
  for (let f = inShot + 1; f <= inShot + count; f++) {
    for (const t of shot.tracks) {
      const a = assetAt(p, t, f)
      if (a) out.add(a)
    }
  }
  return [...out]
}

/** HUD position of the live slot: 1-based frame in the shot + shot length. */
export function liveSlotInfo(p: Project): { shotIndex: number; shot: Shot; track: Track; frame: number; length: number } {
  const shot = activeShot(p)
  const track = activeTrack(p)
  // Where the next capture lands (insert point / gap at the playhead / end of the track).
  const frame = captureSlot(p).start + 1
  return { shotIndex: p.shots.indexOf(shot), shot, track, frame, length: shotLength(shot) }
}

function propLabel(props: CameraProperty[], id: string): string | null {
  const pr = props.find((x) => x.id === id)
  if (!pr || pr.value === '') return null
  return pr.options.find((o) => o.value === pr.value)?.label ?? pr.value
}

/**
 * "ISO 100 · f/8 · 1/10 · 5200K" pieces from camera properties. The color temperature shows only when white balance
 * is set by Kelvin (some cameras report 0 or a stale value otherwise); any other white balance shows its name.
 */
export function exposureSummary(props: CameraProperty[]): string[] {
  const out: string[] = []
  const iso = propLabel(props, PROP.iso)
  if (iso) out.push(/iso/i.test(iso) ? iso : `ISO ${iso}`)
  const ap = propLabel(props, PROP.aperture)
  if (ap) out.push(/^f/i.test(ap) ? ap : `f/${ap}`)
  const sh = propLabel(props, PROP.shutter)
  if (sh) out.push(sh)
  const wbProp = props.find((x) => x.id === PROP.whiteBalance)
  const ct = propLabel(props, PROP.colorTemp)
  const kelvin = ct && /^\d+$/.test(ct) ? (Number(ct) > 0 ? `${ct}K` : null) : ct
  if (kelvin && isKelvinWb(wbProp)) out.push(kelvin)
  else if (wbProp && propLabel(props, PROP.whiteBalance)) out.push(`WB ${propLabel(props, PROP.whiteBalance)}`)
  return out
}

/** "Onion: last 3 + 2 pinned · Smart · 45%". */
export function onionSummary(o: OnionSettings, layerCount: number): string {
  if (!o.enabled || layerCount === 0) return 'Onion off'
  const parts: string[] = []
  const src: string[] = []
  if (o.lastN > 0) src.push(`last ${o.lastN}`)
  if (o.pinned.length) src.push(`${o.pinned.length} pinned`)
  parts.push(`Onion: ${src.join(' + ') || layerCount}`)
  const modeName = { blend: 'Blend', flip: 'Flip', difference: 'Diff', tint: 'Tint' }[o.mode]
  if (o.mode === 'blend') parts.push(o.smartAverage ? 'Smart' : 'Blend')
  else if (o.mode === 'tint') parts.push(o.smartAverage ? 'Smart tint' : 'Tint')
  else parts.push(modeName)
  if (o.mode !== 'flip') parts.push(`${Math.round(o.strength * 100)}%`)
  return parts.join(' · ')
}
