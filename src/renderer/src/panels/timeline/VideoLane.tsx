/** One video lane body (track index N across all shots), horizontally virtualized. */
import { memo, type ReactNode } from 'react'
import type { FrameAsset, Id } from '@shared/project'
import { fileUrl, joinPath } from '@shared/ipc'
import { cx } from '@/ui/primitives'
import { IconEye } from './icons'
import { sliceVisible, type CellModel, type LaneModel, type RunModel } from './timelineMath'

export type OnionKind = 'auto' | 'pinned'

export interface LaneHandlers {
  frameClick(id: Id, e: React.MouseEvent): void
  frameMenu(id: Id, e: React.MouseEvent): void
  /** Right-click on empty lane space (a gap, or past the end). */
  laneMenu(laneIndex: number, e: React.MouseEvent<HTMLDivElement>): void
  frameDragStart(id: Id, e: React.DragEvent): void
  eyeClick(assetId: Id): void
  laneClick(laneIndex: number, e: React.MouseEvent<HTMLDivElement>): void
  laneDragOver(laneIndex: number, e: React.DragEvent<HTMLDivElement>): void
  laneDrop(laneIndex: number, e: React.DragEvent<HTMLDivElement>): void
  dragLeave(e: React.DragEvent<HTMLDivElement>): void
}

export interface LiveSlot {
  /** Project frame of the slot. */
  frame: number
  /** Width in frames (default hold). */
  hold: number
  /** True when inserting mid-track (drawn as an insert bar instead of a full cell). */
  mid: boolean
}

interface Props {
  lane: LaneModel
  ppf: number
  from: number
  to: number
  width: number
  height: number
  dir: string
  assets: Record<Id, FrameAsset>
  selected: ReadonlySet<Id>
  onion: ReadonlyMap<Id, OnionKind>
  retakeId: Id | null
  active: boolean
  live: LiveSlot | null
  /** Slip tool drag in progress on this lane: that shot's frames are drawn `offset` frames off. */
  slip: { shotIndex: number; offset: number } | null
  handlers: LaneHandlers
}

const cellEnd = (c: CellModel): number => c.start + c.hold
const slipOf = (slip: Props['slip'], shotIndex: number): number => (slip && slip.shotIndex === shotIndex ? slip.offset : 0)
const runEnd = (r: RunModel): number => r.end

export const VideoLane = memo(function VideoLane(p: Props): ReactNode {
  const { lane, ppf, from, to, handlers: h } = p
  const cells = sliceVisible(lane.cells, cellEnd, from, to)
  const runs = sliceVisible(lane.runs, runEnd, from, to)

  return (
    <div
      className={cx('tl-rowbody tl-vlane', p.active && 'active')}
      style={{ width: p.width, height: p.height }}
      onClick={(e) => {
        const t = e.target as HTMLElement
        const eye = t.closest<HTMLElement>('[data-eye]')
        if (eye) {
          e.stopPropagation()
          h.eyeClick(eye.dataset.eye!)
          return
        }
        const cell = t.closest<HTMLElement>('[data-fid]')
        if (cell) h.frameClick(cell.dataset.fid!, e)
        else h.laneClick(lane.index, e)
      }}
      onContextMenu={(e) => {
        const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-fid]')
        if (cell) h.frameMenu(cell.dataset.fid!, e)
        else h.laneMenu(lane.index, e)
      }}
      onDragStart={(e) => {
        const cell = (e.target as HTMLElement).closest<HTMLElement>('[data-fid]')
        if (cell) h.frameDragStart(cell.dataset.fid!, e)
      }}
      onDragOver={(e) => h.laneDragOver(lane.index, e)}
      onDrop={(e) => h.laneDrop(lane.index, e)}
      onDragLeave={h.dragLeave}
    >
      {lane.segments.map((s) =>
        s.trackId === null ? (
          <div key={s.shotIndex} className="tl-noseg" style={{ left: s.shotStart * ppf, width: s.shotLen * ppf }} />
        ) : (
          <div
            key={s.shotIndex}
            className={cx('tl-seg', !s.visible && 'hidden', s.locked && 'locked')}
            style={{ left: s.shotStart * ppf, width: s.shotLen * ppf }}
          />
        )
      )}
      {runs.map((r) => (
        <div
          key={`${r.start}-${r.key}`}
          className="tl-run"
          style={{ left: (r.start + slipOf(p.slip, r.shotIndex)) * ppf, width: (r.end - r.start) * ppf - 1, background: r.color }}
          title={r.name}
        >
          {(r.end - r.start) * ppf > 24 && <span>{r.name}</span>}
        </div>
      ))}
      {cells.map((c) => {
        const a = p.assets[c.assetId]
        const off = slipOf(p.slip, c.shotIndex)
        return (
          <FrameCell
            key={c.id}
            id={c.id}
            assetId={c.assetId}
            left={(c.start + off) * ppf}
            slipping={p.slip?.shotIndex === c.shotIndex}
            width={c.hold * ppf - 1}
            thumb={a ? fileUrl(joinPath(p.dir, a.thumb)) : null}
            number={c.frameIndex + 1}
            hold={c.hold}
            selected={p.selected.has(c.id)}
            onion={p.onion.get(c.assetId) ?? null}
            retake={p.retakeId === c.id}
            locked={c.locked}
          />
        )
      })}
      {p.live &&
        (p.live.mid ? (
          <div className="tl-insert" style={{ left: p.live.frame * ppf - 2 }}>
            <span>LIVE</span>
          </div>
        ) : (
          // Same box as a frame cell (left / width), so it sits exactly where the next frame will go.
          <div className="tl-live" style={{ left: p.live.frame * ppf, width: Math.max(2, p.live.hold * ppf - 1) }}>
            {p.live.hold * ppf >= 34 ? 'LIVE' : ''}
          </div>
        ))}
    </div>
  )
})

interface CellProps {
  id: Id
  assetId: Id
  left: number
  width: number
  thumb: string | null
  number: number
  hold: number
  selected: boolean
  onion: OnionKind | null
  retake: boolean
  locked: boolean
  slipping?: boolean
}

const FrameCell = memo(function FrameCell(p: CellProps): ReactNode {
  const tiny = p.width < 22
  return (
    <div
      className={cx('tl-cell', p.selected && 'selected', p.retake && 'retake', p.onion && `onion-${p.onion}`, tiny && 'tiny', p.slipping && 'slipping')}
      data-fid={p.id}
      draggable={!p.locked}
      style={{ left: p.left, width: p.width }}
    >
      {p.thumb ? <img src={p.thumb} alt="" draggable={false} loading="lazy" decoding="async" /> : <div className="tl-missing" />}
      {!tiny && p.hold > 1 && <span className="tl-hold">×{p.hold}</span>}
      {!tiny && <span className="tl-num">{p.number}</span>}
      {!tiny && (
        <button
          className="tl-eye"
          data-eye={p.assetId}
          title={p.onion === 'pinned' ? 'Unpin onion skin' : p.onion === 'auto' ? 'Auto onion (last N) – click to pin' : 'Pin as onion skin'}
        >
          <IconEye size={11} />
        </button>
      )}
      {p.retake && <span className="tl-retake">RETAKE</span>}
    </div>
  )
})
