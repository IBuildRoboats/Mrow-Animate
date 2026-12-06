/**
 * Pure helpers for camera properties, presets, capture paths and focus stepping.
 * No stores, no DOM, no aliases — unit-tested in propUtils.test.ts.
 */
import { PROP, type CameraProperty } from '../../../shared/camera'
import type { CameraPreset } from '../../../shared/project'

// ---------------------------------------------------------------------------------------------
// Property options

export function findProp(props: CameraProperty[], id: string): CameraProperty | undefined {
  return props.find((p) => p.id === id)
}

/** Label of a value (falls back to the raw value). */
export function optionLabel(prop: CameraProperty, value: string = prop.value): string {
  return prop.options.find((o) => o.value === value)?.label ?? value
}

/**
 * Next option value in direction `dir` (+1 / -1). Clamps at the ends (no wrap-around: stepping
 * ISO up past the max must not jump to the min). Returns null if nothing changes.
 */
export function stepOption(prop: CameraProperty, dir: number): string | null {
  if (prop.readonly || prop.options.length === 0 || dir === 0) return null
  const i = prop.options.findIndex((o) => o.value === prop.value)
  let next: number
  if (i < 0) next = dir > 0 ? 0 : prop.options.length - 1
  else next = Math.max(0, Math.min(prop.options.length - 1, i + Math.sign(dir)))
  const v = prop.options[next].value
  return v === prop.value ? null : v
}

/** Options for a numeric range, thinned so there are at most `maxCount` entries (both ends included). */
export function rangeOptions(
  min: number,
  max: number,
  step: number,
  maxCount = 60,
  label: (v: number) => string = (v) => String(v)
): { value: string; label: string }[] {
  if (!(max >= min)) return []
  let s = step > 0 ? step : (max - min) / Math.max(1, maxCount - 1)
  if (s <= 0) return [{ value: String(min), label: label(min) }]
  const count = Math.floor((max - min) / s + 1e-9) + 1
  if (count > maxCount) s = s * Math.ceil(count / maxCount)
  const out: { value: string; label: string }[] = []
  const decimals = Math.max(0, Math.min(6, -Math.floor(Math.log10(s)) + 1))
  for (let v = min; v <= max + 1e-9; v += s) {
    const r = Number(v.toFixed(decimals))
    out.push({ value: String(r), label: label(r) })
  }
  if (out[out.length - 1].value !== String(max)) out.push({ value: String(max), label: label(max) })
  return out
}

/** Picks the option closest to a numeric value (for driver settings that come back unrounded). */
export function nearestOption(options: { value: string }[], value: number): string | null {
  let best: string | null = null
  let bestD = Infinity
  for (const o of options) {
    const d = Math.abs(Number(o.value) - value)
    if (d < bestD) {
      bestD = d
      best = o.value
    }
  }
  return best
}

/** Quality choices for a project: single-format only (no "RAW+JPEG" style combos). */
export function singleFormatOptions(prop: CameraProperty): { value: string; label: string }[] {
  return prop.options.filter((o) => !/\+/.test(o.label) && !/\+/.test(o.value))
}

/** True when the white-balance property means "use the Kelvin value". */
export function isKelvinWb(wb: CameraProperty | undefined): boolean {
  if (!wb) return true
  return /kelvin|colou?r ?temp|manual|^k$/i.test(wb.value) || /kelvin|colou?r ?temp|manual/i.test(optionLabel(wb))
}

// ---------------------------------------------------------------------------------------------
// Battery

export interface BatteryInfo {
  /** 0..100 (approximate for word levels like "Half"); null when on mains power. */
  level: number | null
  ac: boolean
  /** Short text for the header: "75%", "AC", "Low". */
  text: string
  /** 'low' at <= 25 %, 'critical' at <= 10 %. */
  status: 'ok' | 'low' | 'critical'
}

/** Level words some cameras report instead of a percentage (libgphoto2 on Canon EOS, PTP enums). */
const BATTERY_WORDS: Record<string, number> = {
  full: 100,
  high: 100,
  normal: 100,
  half: 50,
  medium: 50,
  low: 10,
  empty: 0
}

/**
 * Parses the batteryLevel property value ("75%", "75", "AC", "Low", …). Null when the camera doesn't report a
 * usable battery level ("Undefined", unknown text, empty).
 */
export function parseBattery(value: string | undefined | null): BatteryInfo | null {
  const v = (value ?? '').trim()
  if (!v) return null
  if (/^(ac|ac power|ac adapter|dc|mains|external)$/i.test(v)) return { level: null, ac: true, text: 'AC', status: 'ok' }
  const m = /^(\d{1,3}(?:\.\d+)?)\s*%?$/.exec(v)
  let level: number
  let text: string
  if (m) {
    level = Math.max(0, Math.min(100, Math.round(Number(m[1]))))
    text = `${level}%`
  } else {
    const w = BATTERY_WORDS[v.toLowerCase()]
    if (w == null) return null
    level = w
    text = v[0].toUpperCase() + v.slice(1).toLowerCase()
  }
  return { level, ac: false, text, status: level <= 10 ? 'critical' : level <= 25 ? 'low' : 'ok' }
}

// ---------------------------------------------------------------------------------------------
// Presets

/** Property ids that always belong in a preset (the "big four" and friends). */
export const PRESET_IDS: string[] = [
  PROP.iso,
  PROP.aperture,
  PROP.shutter,
  PROP.whiteBalance,
  PROP.colorTemp,
  PROP.exposureComp,
  PROP.pictureStyle,
  PROP.meteringMode
]

/** Never stored in presets: capture format is per project, not per lighting setup. */
const PRESET_EXCLUDE = new Set<string>([PROP.quality, 'resolution', PROP.batteryLevel, 'shotsLeft', PROP.driveMode])

/** Current camera values worth saving in a preset: important props + every writable exposure/image prop. */
export function presetSettingsFromProps(props: CameraProperty[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of props) {
    if (p.readonly || PRESET_EXCLUDE.has(p.id)) continue
    if (PRESET_IDS.includes(p.id) || p.group === 'exposure' || p.group === 'image') out[p.id] = p.value
  }
  return out
}

/** True if any property the preset defines differs on the camera (keys the camera lacks are ignored). */
export function isPresetModified(preset: Pick<CameraPreset, 'settings'> | null | undefined, props: CameraProperty[]): boolean {
  if (!preset) return false
  for (const [id, v] of Object.entries(preset.settings)) {
    const p = findProp(props, id)
    if (p && p.value !== v) return true
  }
  return false
}

/**
 * Order in which preset values are applied: mode switches first (white-balance mode before Kelvin,
 * exposure mode before shutter), then the rest in a stable order.
 */
export function orderPresetKeys(keys: string[]): string[] {
  const rank = (k: string): number =>
    k === PROP.whiteBalance || /mode$/i.test(k) ? 0 : k === PROP.colorTemp ? 2 : 1
  return [...keys].sort((a, b) => rank(a) - rank(b))
}

/** Values of a preset that must be sent to the camera (exist, writable, differ). */
export function presetChanges(preset: CameraPreset, props: CameraProperty[]): { id: string; value: string }[] {
  const out: { id: string; value: string }[] = []
  for (const id of orderPresetKeys(Object.keys(preset.settings))) {
    const p = findProp(props, id)
    const value = preset.settings[id]
    if (!p || p.readonly || p.value === value) continue
    if (p.options.length && !p.options.some((o) => o.value === value)) continue
    out.push({ id, value })
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Capture paths

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i

/** Folder-safe version of a user name (Windows rules, which are the strictest). */
export function sanitizeName(name: string): string {
  let s = name
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '')
  if (s === '' || /^_+$/.test(s)) s = 'Untitled'
  if (RESERVED.test(s)) s += '_'
  return s.slice(0, 80)
}

export function frameBaseName(counter: number): string {
  return `F${String(counter).padStart(5, '0')}`
}

function trimSlash(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '')
}

export interface CapturePaths {
  /** Absolute folder of the original. */
  dir: string
  baseName: string
  previewPath: string
  thumbPath: string
}

export function buildCapturePaths(o: {
  projectDir: string
  shotName: string
  trackName: string
  counter: number
  assetId: string
}): CapturePaths {
  const root = trimSlash(o.projectDir)
  return {
    dir: `${root}/${sanitizeName(o.shotName)}/${sanitizeName(o.trackName)}`,
    baseName: frameBaseName(o.counter),
    previewPath: `${root}/.mrow/previews/${o.assetId}.jpg`,
    thumbPath: `${root}/.mrow/thumbs/${o.assetId}.jpg`
  }
}

/** Project-relative forward-slash path (case-insensitive prefix match for Windows drives). */
export function toRelative(projectDir: string, abs: string): string {
  const root = trimSlash(projectDir)
  const p = abs.replace(/\\/g, '/')
  if (p.toLowerCase().startsWith(root.toLowerCase() + '/')) return p.slice(root.length + 1)
  return p
}

// ---------------------------------------------------------------------------------------------
// Focus drive

/**
 * Approximate size of each focus-drive step in "small step" units. Camera SDKs only expose
 * near/far 1-2-3 with no absolute position, so step tracking and focus-point recall are estimates.
 */
export const FOCUS_STEP_UNITS: Record<number, number> = { 1: 1, 2: 5, 3: 25 }

export function focusStepUnits(step: number): number {
  return Math.sign(step) * (FOCUS_STEP_UNITS[Math.abs(step)] ?? 1)
}

/** Greedy decomposition of a unit difference into drive steps (largest first). */
export function planFocusSteps(diff: number): number[] {
  const out: number[] = []
  const sign = Math.sign(diff)
  let rest = Math.abs(Math.round(diff))
  for (const step of [3, 2, 1]) {
    const u = FOCUS_STEP_UNITS[step]
    while (rest >= u) {
      out.push(sign * step)
      rest -= u
    }
  }
  return out
}

// ---------------------------------------------------------------------------------------------
// Live view zoom

/** Keeps a zoom center inside the frame so the crop never leaves it (at zoom 1: just clamps to 0..1). */
export function clampCenter(c: { x: number; y: number }, zoom: number): { x: number; y: number } {
  const half = zoom > 1 ? 0.5 / zoom : 0
  const cl = (v: number): number => Math.max(half, Math.min(1 - half, Number.isFinite(v) ? v : 0.5))
  return { x: cl(c.x), y: cl(c.y) }
}

/** Pixel crop rect for a digital zoom of a w×h frame around a normalized center. */
export function zoomCrop(
  w: number,
  h: number,
  zoom: number,
  center: { x: number; y: number }
): { sx: number; sy: number; sw: number; sh: number } {
  const z = Math.max(1, zoom)
  const sw = Math.max(1, Math.round(w / z))
  const sh = Math.max(1, Math.round(h / z))
  const c = clampCenter(center, z)
  const sx = Math.max(0, Math.min(w - sw, Math.round(c.x * w - sw / 2)))
  const sy = Math.max(0, Math.min(h - sh, Math.round(c.y * h - sh / 2)))
  return { sx, sy, sw, sh }
}
