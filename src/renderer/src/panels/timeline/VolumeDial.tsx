/**
 * Small volume knob for an audio lane header. Press and drag up / down to turn it (Shift = finer);
 * double-click or right-click resets to 100%. The knob is in decibels like a mixer: 100% (0 dB) at 12 o'clock,
 * +12 dB at the right stop, off at the left stop. Changes are heard live during playback; a drag is one undo step.
 */
import { useState, type ReactNode } from 'react'
import type { AudioLane } from '@shared/project'
import { formatGain, gainToKnob, knobToGain, previewAudioLaneGain, setAudioLaneGain } from '@/audio/audioOps'
import { cx } from '@/ui/primitives'

const SWEEP = 270 // degrees from the left stop to the right stop
const R = 7
/** Drag distance (px) for the whole sweep. */
const TRAVEL = 200

/** Angle (degrees, 0 = up, clockwise) for a knob position 0..1. */
const angleOf = (pos: number): number => -SWEEP / 2 + Math.min(1, Math.max(0, pos)) * SWEEP

function polar(deg: number, r = R): [number, number] {
  const a = ((deg - 90) * Math.PI) / 180
  return [9 + r * Math.cos(a), 9 + r * Math.sin(a)]
}

function arc(from: number, to: number): string {
  const [x0, y0] = polar(from)
  const [x1, y1] = polar(to)
  const large = Math.abs(to - from) > 180 ? 1 : 0
  return `M ${x0} ${y0} A ${R} ${R} 0 ${large} ${to > from ? 1 : 0} ${x1} ${y1}`
}

export function VolumeDial(p: { lane: AudioLane }): ReactNode {
  const [dragging, setDragging] = useState(false)
  const g = p.lane.gain
  const pos = gainToKnob(g)
  const a = angleOf(pos)
  const [kx, ky] = polar(a, R - 3)
  const label = formatGain(g)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const laneId = p.lane.id
    const start = g
    const pos0 = gainToKnob(start)
    const y0 = e.clientY
    let last = start
    setDragging(true)
    document.body.classList.add('resizing-y')
    const move = (ev: PointerEvent): void => {
      let k = pos0 + ((y0 - ev.clientY) * (ev.shiftKey ? 0.2 : 1)) / TRAVEL
      if (Math.abs(k - 0.5) < 0.012) k = 0.5 // gentle snap to 100%
      const next = knobToGain(Math.min(1, Math.max(0, k)))
      if (Math.abs(next - last) < 1e-4) return
      last = next
      previewAudioLaneGain(laneId, next)
    }
    const up = (): void => {
      setDragging(false)
      document.body.classList.remove('resizing-y')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.removeEventListener('blur', up)
      if (Math.abs(last - start) < 1e-4) return
      // Back to where the drag started (not an undo step), then the result as one undo step.
      previewAudioLaneGain(laneId, start)
      setAudioLaneGain(laneId, last)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    window.addEventListener('blur', up)
  }

  return (
    <div
      className={cx('tl-dial', dragging && 'dragging', g === 0 && 'silent')}
      title={`Volume ${label} · drag up / down (Shift = fine) · double-click or right-click = 100%`}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => {
        e.stopPropagation()
        setAudioLaneGain(p.lane.id, 1)
      }}
      onContextMenu={(e) => {
        // Right-click resets to 100% (instead of opening the track menu).
        e.preventDefault()
        e.stopPropagation()
        setAudioLaneGain(p.lane.id, 1)
      }}
    >
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <path className="tl-dial-track" d={arc(-SWEEP / 2, SWEEP / 2)} />
        {Math.abs(a) > 0.5 && <path className="tl-dial-value" d={a > 0 ? arc(0, a) : arc(a, 0)} />}
        <circle className="tl-dial-cap" cx="9" cy="9" r="4.2" />
        <line className="tl-dial-tick" x1="9" y1="9" x2={kx} y2={ky} />
      </svg>
      {dragging && <span className="tl-dial-readout mono">{label}</span>}
    </div>
  )
}
