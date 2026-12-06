/**
 * Pure helpers for camera properties, presets, capture paths and focus stepping.
 * No stores, no DOM, no aliases — unit-tested in propUtils.test.ts.
 */
import { PROP, type CameraDriverKind, type CameraProperty } from '../../../shared/camera'
import type { CameraPreset, LensSteps } from '../../../shared/project'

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
 * Rough size of each focus-drive step in "small step" units: only for showing an approximate distance. The real
 * ratio depends on the lens (and Canon doesn't document it), so lens positions are tracked as separate per-size
 * counts (LensSteps) and replayed in exactly the same sizes, never converted through this table.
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

/**
 * Homing drives the lens to the NEAR end stop (closest focus). Stop-motion sets sit close to the camera, so their
 * focus is a short drive out from the near stop: fewer steps to replay means less accumulated step error than
 * counting all the way back from infinity. Many AF lenses also travel past infinity (overtravel for temperature
 * compensation), so the infinity end is a less meaningful reference. Step sign: negative = near, positive = far.
 */
export const HOME_DIR = -1

export const ZERO_LENS: LensSteps = { large: 0, medium: 0, small: 0 }

const SIZE_KEY: Record<number, keyof LensSteps> = { 1: 'small', 2: 'medium', 3: 'large' }

/**
 * Large steps used to home. The simulated lens has a 400-unit range with 25-unit large steps (16 steps end to
 * end). Canon doesn't publish how many "Near 3" steps a lens's full range takes: 30 is a generous estimate for
 * kit / STM zooms (overshoot is harmless, the lens just stops at the end). Raise it if a homed lens isn't at the
 * stop (e.g. a macro lens with a long focus throw).
 */
export function homeStepCount(driver: CameraDriverKind | undefined): number {
  return driver === 'simulated' ? 20 : 30
}

/**
 * Pause after a drive step before the next one. Canon bodies acknowledge the command before the lens has finished
 * moving, and a command sent while it's still moving can be dropped, which would make the step count wrong.
 * The simulator moves instantly.
 */
export function focusSettleMs(step: number, driver: CameraDriverKind | undefined): number {
  if (driver === 'simulated') return 0
  return [0, 60, 120, 250][Math.min(3, Math.abs(step))] ?? 0
}

/**
 * Lens position after one drive step. When no count points away from the stop any more (all <= 0), the lens has
 * been driven at least as far back as it went out, so it is sitting on the stop: snap to zero. Without that, steps
 * "into" the stop that didn't move the lens would be subtracted from later moves out.
 */
export function addLensStep(pos: LensSteps, step: number): LensSteps {
  const key = SIZE_KEY[Math.min(3, Math.abs(step))]
  if (!key || step === 0) return pos
  const next = { ...pos, [key]: pos[key] - HOME_DIR * Math.sign(step) }
  return next.large <= 0 && next.medium <= 0 && next.small <= 0 ? { ...ZERO_LENS } : next
}

export function isZeroLens(p: LensSteps): boolean {
  return p.large === 0 && p.medium === 0 && p.small === 0
}

/**
 * Drive steps that take a homed lens (at the stop) to `pos`: every move away from the stop first (large to small),
 * then the moves back toward it. Outward first means a saved position that overshot the far end replays into the
 * same far stop, and the inward moves never run into the home stop.
 */
export function replayLensSteps(pos: LensSteps): number[] {
  const out: number[] = []
  const away = -HOME_DIR
  for (const outward of [true, false]) {
    for (const step of [3, 2, 1]) {
      const n = Math.round(pos[SIZE_KEY[step]])
      if (outward ? n > 0 : n < 0) for (let i = 0; i < Math.abs(n); i++) out.push((outward ? away : -away) * step)
    }
  }
  return out
}

/** Full recall plan: `homeSteps` large steps into the home stop, then the replay out to `pos`. */
export function planHomeAndReplay(pos: LensSteps | null, homeSteps: number): number[] {
  const home = Array.from({ length: Math.max(0, homeSteps) }, () => HOME_DIR * 3)
  return pos ? [...home, ...replayLensSteps(pos)] : home
}

/** Approximate distance from the stop in small-step units (display only; see FOCUS_STEP_UNITS). */
export function lensUnits(pos: LensSteps): number {
  return pos.large * FOCUS_STEP_UNITS[3] + pos.medium * FOCUS_STEP_UNITS[2] + pos.small * FOCUS_STEP_UNITS[1]
}

/** Short label of a lens position: "near stop", "+3L +2M -1S". */
export function formatLensSteps(pos: LensSteps): string {
  if (isZeroLens(pos)) return 'near stop'
  const part = (n: number, s: string): string => (n ? `${n > 0 ? '+' : ''}${n}${s}` : '')
  return [part(pos.large, 'L'), part(pos.medium, 'M'), part(pos.small, 'S')].filter(Boolean).join(' ')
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
