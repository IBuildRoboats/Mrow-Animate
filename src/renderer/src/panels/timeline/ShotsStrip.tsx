/**
 * Row of shot blocks (proportional to shot length). Click = activate, double-click = rename,
 * + at the right end = capture onto the end of that shot.
 */
import { memo, type ReactNode } from 'react'
import type { Id, Shot } from '@shared/project'
import { shotLength } from '@shared/project'
import { cx } from '@/ui/primitives'
import { goToShotEnd, setActiveShot } from '@/state/actions'
import { renameShot } from '@/state/editOps'

export const ShotsStrip = memo(function ShotsStrip(p: {
  shots: Shot[]
  starts: number[]
  ppf: number
  width: number
  activeShotId: Id | null
  /** Shot whose end is where the next capture goes (its + is lit). */
  endShotId: Id | null
  onMenu(shot: Shot, e: React.MouseEvent): void
  /** Shot whose name is being edited inline. */
  renaming: Id | null
  setRenaming(id: Id | null): void
}): ReactNode {
  const editing = p.renaming
  const setEditing = p.setRenaming
  return (
    <div className="tl-rowbody tl-shots" style={{ width: p.width }}>
      {p.shots.map((s, i) => {
        const len = shotLength(s)
        return (
          <div
            key={s.id}
            className={cx('tl-shot', s.id === p.activeShotId && 'active')}
            style={{ left: p.starts[i] * p.ppf, width: len * p.ppf - 1 }}
            onClick={() => s.id !== p.activeShotId && setActiveShot(s.id)}
            onDoubleClick={() => setEditing(s.id)}
            onContextMenu={(e) => p.onMenu(s, e)}
            title={`${s.name} · ${len} fr · ${s.tracks.length} track${s.tracks.length === 1 ? '' : 's'}`}
          >
            {editing === s.id ? (
              <input
                className="tl-rename"
                autoFocus
                defaultValue={s.name}
                onClick={(e) => e.stopPropagation()}
                onFocus={(e) => e.currentTarget.select()}
                onBlur={(e) => {
                  renameShot(s.id, e.currentTarget.value)
                  setEditing(null)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur()
                  if (e.key === 'Escape') {
                    e.currentTarget.value = s.name
                    e.currentTarget.blur()
                  }
                }}
              />
            ) : (
              <>
                <span className="tl-shot-name">{s.name}</span>
                <span className="tl-shot-len">{len} fr</span>
              </>
            )}
            <button
              className={cx('tl-shot-end', s.id === p.endShotId && 'on')}
              title={`Capture onto the end of ${s.name}${i < p.shots.length - 1 ? ' (the shots after it move right)' : ''}`}
              onClick={(e) => {
                e.stopPropagation()
                goToShotEnd(s.id)
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              +
            </button>
          </div>
        )
      })}
    </div>
  )
})
