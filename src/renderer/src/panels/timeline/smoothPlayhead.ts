/**
 * Smooth playhead while playing: the picture still steps frame by frame, but the timeline's playhead line
 * (and its ruler flag) glide along with the playback clock every animation frame, sweeping across the frame
 * that is on screen. Idle, they sit on the middle of the playhead frame as usual (React positions them).
 */
import { useLayoutEffect, useRef, type RefObject } from 'react'
import { useProjectStore } from '@/state/projectStore'
import { playbackClock, usePlaybackStore } from '@/state/playback'

/** True while playing (play or short play): the element's `left` is then driven by useSmoothLeft. */
export function usePlaying(): boolean {
  return usePlaybackStore((s) => s.mode !== 'idle')
}

/**
 * While playing, sets `ref.current.style.left` every animation frame to `leftOf(frame)`, with `frame` the
 * playback clock's exact (fractional) position in project frames. The component must leave `left` out of its
 * style while playing so React doesn't fight it.
 */
export function useSmoothLeft(ref: RefObject<HTMLElement | null>, playing: boolean, leftOf: (frame: number) => number): void {
  const leftRef = useRef(leftOf)
  leftRef.current = leftOf
  // Layout effect: positioned before the first paint without React's `left` (no flash at x = 0).
  useLayoutEffect(() => {
    if (!playing) return
    let raf = 0
    const step = (): void => {
      const el = ref.current
      const clock = playbackClock()
      const fps = useProjectStore.getState().project?.fps ?? 24
      if (el && clock) el.style.left = `${leftRef.current(clock.sec * fps)}px`
      raf = requestAnimationFrame(step)
    }
    step()
    return () => cancelAnimationFrame(raf)
  }, [ref, playing])
}
