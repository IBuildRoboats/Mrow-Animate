/**
 * Small "live" dot on a timeline video-lane header when capture style is Alternate and that lane is one of the two
 * tracks being alternated (session.alternateLanes). Subscribes on its own so the timeline doesn't have to.
 */
import type { ReactNode } from 'react'
import type { Project } from '@shared/project'
import { alternatePair, alternateStep } from '@shared/captureStyle'
import { cx } from '@/ui/primitives'
import { useProjectStore } from '@/state/projectStore'
import { activeShot } from '@/state/selectors'
import './captureStyle.css'

/** 'next' = the next capture goes here, 'then' = the one after; null = not alternating on this lane. */
function laneRole(p: Project | null, lane: number): 'next' | 'then' | null {
  if (!p || p.session.captureStyle !== 'alternate') return null
  const shot = activeShot(p)
  const pair = alternatePair(shot.tracks.length, p.session.alternateLanes)
  if (!pair || !pair.includes(lane)) return null
  const step = alternateStep(pair, shot.tracks.findIndex((t) => t.id === p.session.activeTrackId))
  return step.from === lane ? 'next' : 'then'
}

export function AlternateLiveMark(props: { lane: number }): ReactNode {
  // Selector returns a string, so the header only re-renders when this lane's role changes.
  const role = useProjectStore((s) => laneRole(s.project, props.lane))
  if (!role) return null
  return (
    <span
      className={cx('tl-altlive', role)}
      title={
        role === 'next' ? 'Alternate capture (live): the next capture goes on this track' : 'Alternate capture (live): then this track'
      }
    />
  )
}
