/** Transient UI state (not saved in the project). */
import { create } from 'zustand'
import type { Id } from '@shared/project'

export type LibraryTab = 'storyboard' | 'all' | 'tests' | 'audio' | `track:${number}`
export type ViewMode = 'live' | 'frame' | 'toggle'

interface UiState {
  /** Selected track-frame ids (timeline) — the first is the "focused" one. */
  selection: Id[]
  /** Selected asset ids in the library. */
  librarySelection: Id[]
  libraryTab: LibraryTab
  /** What the main viewer shows: live camera, the frame under the playhead, or toggling. */
  viewMode: ViewMode
  /** True while playback is running. */
  playing: boolean
  /** Short-play loop length (frames) for "loop last N + live". */
  shortPlayFrames: number
  /** Live-view zoom shown in the viewer (1 = fit). */
  zoom: number
  /** Split-line editing mode in the viewer. */
  editingSplitLines: boolean
  /** Focus peaking overlay on the live view. */
  peaking: boolean
  /**
   * Library double-click preview: show this asset (or test shot, session.testShots) in the viewer (viewMode 'frame').
   * Null = frame under playhead.
   */
  previewAssetId: Id | null
  /** Next capture replaces this track-frame placement (retake). */
  retakeTarget: Id | null
  /** Show live histogram overlay. */
  histogram: boolean
  /** Export dialog open. */
  exportOpen: boolean
  /** Toast / status message. */
  toast: { text: string; tone: 'info' | 'error' } | null
  set(patch: Partial<Omit<UiState, 'set'>>): void
}

export const useUiStore = create<UiState>((set) => ({
  selection: [],
  librarySelection: [],
  libraryTab: 'track:0',
  viewMode: 'live',
  playing: false,
  shortPlayFrames: 6,
  zoom: 1,
  editingSplitLines: false,
  peaking: false,
  previewAssetId: null,
  retakeTarget: null,
  exportOpen: false,
  histogram: false,
  toast: null,
  set: (patch) => set(patch)
}))

let toastTimer: ReturnType<typeof setTimeout> | null = null
export function toast(text: string, tone: 'info' | 'error' = 'info'): void {
  useUiStore.getState().set({ toast: { text, tone } })
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => useUiStore.getState().set({ toast: null }), tone === 'error' ? 6000 : 2500)
}
