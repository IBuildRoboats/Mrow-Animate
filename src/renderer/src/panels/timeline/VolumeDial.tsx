/**
 * Small volume knob for an audio lane header. Press and drag up / down to turn it (1 px = 1%, Shift = finer);
 * double-click or right-click resets to 100%. 100% sits at 12 o'clock, 0% at the left stop, 200% at the right stop.
 * Volume changes are heard live during playback; the whole drag is one undo step.
 */
import { useState, type ReactNode } from 'react'
import type { AudioLane } from '@shared/project'
import { MAX_LANE_GAIN, previewAudioLaneGain, setAudioLaneGain } from '@/audio/audioOps'
import { cx } from '@/ui/primitives'

const SWEEP = 270 // degrees from the 0% stop to the max stop
const R = 7

/** Angle (degrees, 0 = up, clockwise) for a gain. */
const angleOf = (g: number): number => -SWEEP / 2 + (Math.min(MAX_LANE_GAIN, Math.max(0, g)) / MAX_LANE_GAIN) * SWEEP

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
  const pct = Math.round(g * 100)
  const a = angleOf(g)
  const [kx, ky] = polar(a, R - 3)

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return
    e.preventDefault()
    e.stopPropagation()
    const laneId = p.lane.id
    const start = g
    const y0 = e.clientY
    let last = start
    setDragging(true)
    document.body.classList.add('resizing-y')
    const move = (ev: PointerEvent): void => {
      let next = start + ((y0 - ev.clientY) * (ev.shiftKey ? 0.2 : 1)) / 100
      if (Math.abs(next - 1) < 0.03) next = 1 // gentle snap to 100%
      next = Math.min(MAX_LANE_GAIN, Math.max(0, next))
      if (Math.round(next * 100) === Math.round(last * 100)) return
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
      if (Math.round(last * 100) === Math.round(start * 100)) return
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
      title={`Volume ${pct}% · drag up / down (Shift = fine) · double-click or right-click = 100%`}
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
      {dragging && <span className="tl-dial-readout mono">{pct}%</span>}
    </div>
  )
}
