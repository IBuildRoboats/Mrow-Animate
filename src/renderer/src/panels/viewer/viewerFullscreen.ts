/**
 * Full-screen viewer: the screen shows only the viewer column (picture + transport bar, without the toolbar).
 * The whole page goes full screen (so popups, menus and toasts keep working) and `body.viewer-full` lets the
 * viewer column cover everything else (app.css). Esc, Shift+F or the transport bar's button leave it.
 */
import { create } from 'zustand'

export const useViewerFullscreen = create<{ on: boolean }>(() => ({ on: false }))

export function isViewerFullscreen(): boolean {
  return useViewerFullscreen.getState().on
}

function apply(on: boolean): void {
  document.body.classList.toggle('viewer-full', on)
  if (useViewerFullscreen.getState().on !== on) useViewerFullscreen.setState({ on })
}

export async function setViewerFullscreen(on: boolean): Promise<void> {
  if (typeof document === 'undefined' || on === isViewerFullscreen()) return
  if (on) {
    apply(true)
    try {
      if (!document.fullscreenElement) await document.documentElement.requestFullscreen()
    } catch {
      // Not allowed (no user gesture): still covers the window.
    }
  } else {
    apply(false)
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined)
  }
}

export function toggleViewerFullscreen(): void {
  void setViewerFullscreen(!isViewerFullscreen())
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  // Leaving page full screen some other way (Esc handled by Chromium, F11) also leaves the full-screen viewer.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && isViewerFullscreen()) apply(false)
  })
  // Esc leaves the full-screen viewer before anything else handles it (stop, deselect…).
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.code !== 'Escape' || !isViewerFullscreen()) return
      e.preventDefault()
      e.stopImmediatePropagation()
      void setViewerFullscreen(false)
    },
    true
  )
}
