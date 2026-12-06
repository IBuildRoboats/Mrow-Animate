/**
 * Turns camera live view off after a period without activity (saves the camera's battery and sensor)
 * and back on when the user returns. Setting: prefsStore.liveViewShutoffSec (0 = never).
 *
 * Activity = pointer / wheel / keys anywhere in the window, window focus, captures, focus commands,
 * live view zoom changes and playback. Only a shutoff made here is resumed automatically.
 *
 * Call `initLiveViewIdle()` once the editor is up (returns a cleanup).
 */
import { create } from 'zustand'
import { useCameraStore } from '@/state/cameraStore'
import { useUiStore } from '@/state/uiStore'
import { usePrefsStore } from '@/state/prefsStore'
import { cameraActions, useLensStore } from './manager'
import { IdleShutoff, type IdlePhase } from './idleShutoff'

interface LiveViewIdleState {
  phase: IdlePhase
  /** Timeout (s) that caused the current pause; null when not paused. */
  pausedAfterSec: number | null
}

export const useLiveViewIdleStore = create<LiveViewIdleState>(() => ({ phase: 'active', pausedAfterSec: null }))

const TICK_MS = 1000
/** Pointer / wheel events are only forwarded this often while nothing is paused. */
const THROTTLE_MS = 1000
const WINDOW_EVENTS = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focus'] as const

let ctl: IdleShutoff | null = null

/** The running controller (dev automation / tests). */
export function liveViewIdle(): IdleShutoff | null {
  return ctl
}

export function initLiveViewIdle(): () => void {
  if (ctl) return () => {}
  const c = new IdleShutoff({
    now: () => Date.now(),
    timeoutSec: () => usePrefsStore.getState().liveViewShutoffSec,
    liveViewOn: () => useCameraStore.getState().liveView,
    busy: () => {
      const s = useCameraStore.getState()
      return s.capturing || s.connecting || useLensStore.getState().busy > 0
    },
    stop: () => cameraActions.stopLiveView(),
    start: () => cameraActions.startLiveView(),
    onChange: (phase, pausedAfterSec) => useLiveViewIdleStore.setState({ phase, pausedAfterSec })
  })
  ctl = c

  let lastEvent = 0
  const onEvent = (): void => {
    const t = Date.now()
    if (t - lastEvent < THROTTLE_MS && c.state === 'active') return
    lastEvent = t
    c.activity()
  }
  // Capture phase so a key that also triggers an action (capture, focus) resumes live view first.
  for (const ev of WINDOW_EVENTS) window.addEventListener(ev, onEvent, { capture: true, passive: true })

  const unsubs = [
    useCameraStore.subscribe((s, prev) => {
      if (s.connected?.id !== prev.connected?.id) c.reset()
      else if (s.liveView !== prev.liveView) c.liveViewChanged(s.liveView)
      if ((s.capturing && !prev.capturing) || s.lvZoom !== prev.lvZoom || s.lvZoomCenter !== prev.lvZoomCenter) c.activity()
    }),
    useLensStore.subscribe((s, prev) => {
      if (s.busy > prev.busy) c.activity()
    })
  ]

  const timer = setInterval(() => {
    if (useUiStore.getState().playing) c.touch()
    c.tick()
  }, TICK_MS)

  return () => {
    clearInterval(timer)
    for (const u of unsubs) u()
    for (const ev of WINDOW_EVENTS) window.removeEventListener(ev, onEvent, { capture: true })
    if (ctl === c) ctl = null
    useLiveViewIdleStore.setState({ phase: 'active', pausedAfterSec: null })
  }
}
