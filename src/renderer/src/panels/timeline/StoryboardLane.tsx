/** Storyboard pins lane (pins are positioned in seconds) and audio lanes. */
import { memo, useState, type ReactNode } from 'react'
import type { AudioClip, AudioLane, FrameAsset, Id, StoryboardPin } from '@shared/project'
import { fileUrl, joinPath } from '@shared/ipc'
import { cx } from '@/ui/primitives'
import { fileStem, moveStoryboardPin } from '@/state/editOps'
import { setPlayhead } from '@/state/actions'

export const StoryboardLane = memo(function StoryboardLane(p: {
  pins: StoryboardPin[]
  assets: Record<Id, FrameAsset>
  dir: string
  fps: number
  ppf: number
  width: number
  height: number
  snap: boolean
  onPinMenu(pin: StoryboardPin, e: React.MouseEvent): void
  onDragOver(e: React.DragEvent<HTMLDivElement>): void
  onDrop(e: React.DragEvent<HTMLDivElement>): void
  onDragLeave(e: React.DragEvent<HTMLDivElement>): void
}): ReactNode {
  const [drag, setDrag] = useState<{ id: Id; x0: number; t0: number; time: number; moved: boolean } | null>(null)
  const pxPerSec = p.fps * p.ppf

  return (
    <div
      className="tl-rowbody tl-sblane"
      style={{ width: p.width, height: p.height }}
      onDragOver={p.onDragOver}
      onDrop={p.onDrop}
      onDragLeave={p.onDragLeave}
    >
      {p.pins.map((pin) => {
        const a = p.assets[pin.assetId]
        const time = drag?.id === pin.id ? drag.time : pin.time
        return (
          <div
            key={pin.id}
            className={cx('tl-pin', drag?.id === pin.id && 'dragging')}
            style={{ left: time * pxPerSec }}
            title={`${pin.note || (a ? fileStem(a.file) : 'Storyboard')} · ${time.toFixed(2)}s — drag to move, right-click for options`}
            onPointerDown={(e) => {
              if (e.button !== 0) return
              e.currentTarget.setPointerCapture(e.pointerId)
              setDrag({ id: pin.id, x0: e.clientX, t0: pin.time, time: pin.time, moved: false })
            }}
            onPointerMove={(e) => {
              if (!drag || drag.id !== pin.id) return
              const dx = e.clientX - drag.x0
              if (!drag.moved && Math.abs(dx) < 3) return
              let t = Math.max(0, drag.t0 + dx / pxPerSec)
              if (p.snap) t = Math.round(t * p.fps) / p.fps
              setDrag({ ...drag, time: t, moved: true })
            }}
            onPointerUp={() => {
              if (!drag || drag.id !== pin.id) return
              if (drag.moved) moveStoryboardPin(pin.id, drag.time)
              else setPlayhead(Math.round(pin.time * p.fps))
              setDrag(null)
            }}
            onContextMenu={(e) => p.onPinMenu(pin, e)}
          >
            <div className="tl-pin-line" />
            {a && <img src={fileUrl(joinPath(p.dir, a.thumb))} alt="" draggable={false} loading="lazy" />}
            <span>{pin.note || (a ? fileStem(a.file) : '?')}</span>
          </div>
        )
      })}
    </div>
  )
})

export const AudioLaneBody = memo(function AudioLaneBody(p: {
  lane: AudioLane
  clips: AudioClip[]
  fps: number
  ppf: number
  width: number
  height: number
  tint: string
}): ReactNode {
  const pxPerSec = p.fps * p.ppf
  return (
    <div className={cx('tl-rowbody tl-alane', p.lane.muted && 'muted')} style={{ width: p.width, height: p.height }}>
      {p.clips.map((c) => (
        <div
          key={c.id}
          className="tl-clip"
          style={{ left: c.start * pxPerSec, width: Math.max(4, c.duration * pxPerSec), ['--clip' as string]: p.tint }}
          title={`${fileStem(c.file)} · ${c.start.toFixed(2)}s – ${(c.start + c.duration).toFixed(2)}s`}
        >
          <span>{fileStem(c.file)}</span>
        </div>
      ))}
    </div>
  )
})
