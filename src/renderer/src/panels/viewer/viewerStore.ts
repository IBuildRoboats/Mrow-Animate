/**
 * Viewer-local transient state shared between LiveView, its overlays and ViewerToolbar
 * (kept out of the global uiStore on purpose).
 */
import { create } from 'zustand'
import type { Id } from '@shared/project'
import type { Histogram } from '@/gl/compositor'

export interface ViewerState {
  /** Split line selected in split-edit mode. */
  selectedLineId: Id | null
  /** Toolbar 5x/10x clicked while at fit: the next click on the image picks the zoom center. */
  zoomPick: number | null
  /** Flip hotkey currently held. */
  flipHeld: boolean
  /** What the viewer actually shows right now (set by the render engine). */
  showing: 'live' | 'frame' | 'onion' | 'empty'
  /** Index of the onion layer shown while flipping/toggling (for the HUD). */
  showingLayer: number
  /** Aspect (w/h) of the image currently drawn. */
  aspect: number | null
  histogram: Histogram | null
  set(patch: Partial<Omit<ViewerState, 'set'>>): void
}

export const useViewerStore = create<ViewerState>((set) => ({
  selectedLineId: null,
  zoomPick: null,
  flipHeld: false,
  showing: 'empty',
  showingLayer: 0,
  aspect: null,
  histogram: null,
  set: (patch) => set(patch)
}))
