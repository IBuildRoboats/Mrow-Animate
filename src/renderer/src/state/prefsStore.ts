/**
 * App preferences: per user, kept across restarts and projects (not saved in the project file).
 * Stored in localStorage; every access is guarded (storage can be unavailable or full).
 */
import { create } from 'zustand'

export interface Prefs {
  /** Turn camera live view off after this many seconds without activity. 0 = never. */
  liveViewShutoffSec: number
  /** Library: show frames that are neither on the timeline nor pinned on the storyboard. */
  showUnusedFrames: boolean
  /** Editor panel sizes in px (dragged on their edges): library width, camera column width, timeline height. */
  panelLeft: number
  panelRight: number
  panelBottom: number
  /** Play the sound under the playhead for a moment whenever it moves while not playing (transport bar speaker button). */
  audioScrub: boolean
}

/** Allowed panel sizes (px); the editor also keeps the viewer at a usable size when the window is small. */
export const PANEL_LIMITS = {
  panelLeft: { min: 180, max: 700 },
  panelRight: { min: 240, max: 700 },
  panelBottom: { min: 120, max: 1200 }
} as const

export const DEFAULT_PREFS: Prefs = {
  liveViewShutoffSec: 180,
  showUnusedFrames: true,
  panelLeft: 260,
  panelRight: 300,
  panelBottom: 290,
  audioScrub: true
}
export const LIVE_VIEW_SHUTOFF_MAX = 3600

const KEY = 'mrow.prefs'

/** Keeps known keys with valid values; anything else falls back to the default. */
export function sanitizePrefs(raw: unknown): Prefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const sec = o.liveViewShutoffSec
  return {
    liveViewShutoffSec:
      typeof sec === 'number' && Number.isFinite(sec)
        ? Math.min(LIVE_VIEW_SHUTOFF_MAX, Math.max(0, Math.round(sec)))
        : DEFAULT_PREFS.liveViewShutoffSec,
    showUnusedFrames: typeof o.showUnusedFrames === 'boolean' ? o.showUnusedFrames : DEFAULT_PREFS.showUnusedFrames,
    panelLeft: panelSize(o, 'panelLeft'),
    panelRight: panelSize(o, 'panelRight'),
    panelBottom: panelSize(o, 'panelBottom'),
    audioScrub: typeof o.audioScrub === 'boolean' ? o.audioScrub : DEFAULT_PREFS.audioScrub
  }
}

function panelSize(o: Record<string, unknown>, key: keyof typeof PANEL_LIMITS): number {
  const v = o[key]
  const { min, max } = PANEL_LIMITS[key]
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : DEFAULT_PREFS[key]
}

function load(): Prefs {
  try {
    const s = localStorage.getItem(KEY)
    return sanitizePrefs(s ? JSON.parse(s) : null)
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

function save(p: Prefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p))
  } catch {
    /* ignore */
  }
}

interface PrefsState extends Prefs {
  set(patch: Partial<Prefs>): void
}

export const usePrefsStore = create<PrefsState>((set, get) => ({
  ...load(),
  set: (patch) => {
    const { set: _set, ...cur } = get()
    const next = sanitizePrefs({ ...cur, ...patch })
    set(next)
    save(next)
  }
}))
