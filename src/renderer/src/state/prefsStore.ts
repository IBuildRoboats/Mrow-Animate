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
}

export const DEFAULT_PREFS: Prefs = { liveViewShutoffSec: 180, showUnusedFrames: true }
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
    showUnusedFrames: typeof o.showUnusedFrames === 'boolean' ? o.showUnusedFrames : DEFAULT_PREFS.showUnusedFrames
  }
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
    const cur = get()
    const next = sanitizePrefs({ liveViewShutoffSec: cur.liveViewShutoffSec, showUnusedFrames: cur.showUnusedFrames, ...patch })
    set(next)
    save(next)
  }
}))
