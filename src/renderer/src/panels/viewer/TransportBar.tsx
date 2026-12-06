/**
 * Row under the viewer. Left: transport, loop, short play, deflicker. Centre (under the video): timecode.
 * Right: default hold, test shot, capture.
 */
import { useMemo, type ReactNode } from 'react'
import { DEFLICKER_STRENGTHS, defaultDeflicker } from '@shared/deflicker'
import { Button, Select, cx } from '@/ui/primitives'
import { CaptureButton } from '@/panels/camera/CaptureButton'
import { useProjectStore } from '@/state/projectStore'
import { formatTimecode } from '@/state/selectors'
import { setDefaultHold, updateDeflicker } from '@/state/actions'
import { pendingLumaCount } from '@/lib/frameLuma'
import { IconDeflicker } from './icons'
import { useUiStore } from '@/state/uiStore'
import { goEnd, goStart, shortPlay, stepFrame, toggle, usePlaybackHotkeys, usePlaybackStore } from '@/state/playback'
import { IconLoop, IconPause, IconPlay, IconStepBack, IconStepFwd, IconToEnd, IconToStart } from '@/panels/timeline/icons'
import './transport.css'

export function TransportBar(): ReactNode {
  usePlaybackHotkeys()
  const mode = usePlaybackStore((s) => s.mode)
  const loop = usePlaybackStore((s) => s.loop)
  const setLoop = usePlaybackStore((s) => s.setLoop)
  const shortPlayFrames = useUiStore((s) => s.shortPlayFrames)
  const defaultHold = useProjectStore((s) => s.project?.defaultHold ?? 1)
  const playing = mode === 'play'

  return (
    <div className="tb">
      <div className="tb-side tb-left">
        <div className="tb-group">
          <Button variant="ghost" size="sm" title="Go to start (Home)" onClick={() => goStart()}>
            <IconToStart />
          </Button>
          <Button variant="ghost" size="sm" title="Previous frame (←)" onClick={() => stepFrame(-1)}>
            <IconStepBack />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="tb-play"
            title="Play / pause (Space)"
            active={playing}
            onClick={() => toggle()}
          >
            {playing ? <IconPause /> : <IconPlay />}
          </Button>
          <Button variant="ghost" size="sm" title="Next frame (→)" onClick={() => stepFrame(1)}>
            <IconStepFwd />
          </Button>
          <Button variant="ghost" size="sm" title="Go to end (End)" onClick={() => goEnd()}>
            <IconToEnd />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={cx('tb-loop', loop && 'on')}
            active={loop}
            title={loop ? 'Loop on: playback loops the current shot; short play repeats' : 'Loop off'}
            onClick={() => setLoop(!loop)}
          >
            <IconLoop />
          </Button>
        </div>
        <div className="tb-group tb-short">
          <Button
            size="sm"
            active={mode === 'short'}
            title="Short play: last N frames before the live slot, then live (Numpad 0 / 0)"
            onClick={() => shortPlay()}
          >
            Short play
          </Button>
          <input
            className="tb-num mono"
            type="number"
            min={1}
            max={999}
            value={shortPlayFrames}
            title="Short play length (frames)"
            onChange={(e) => {
              const n = Math.round(Number(e.target.value))
              if (Number.isFinite(n) && n >= 1) useUiStore.getState().set({ shortPlayFrames: Math.min(999, n) })
            }}
          />
          <span className="dim">fr</span>
        </div>
        <DeflickerControl />
      </div>
      <Timecode />
      <div className="tb-side tb-right">
        <div className="tb-group" title="Default hold for new captures (1 = ones, 2 = twos)">
          <span className="muted">Hold</span>
          <span className="tb-x">×</span>
          <input
            className="tb-num mono"
            type="number"
            min={1}
            max={24}
            value={defaultHold}
            onChange={(e) => {
              const n = Math.round(Number(e.target.value))
              if (Number.isFinite(n) && n >= 1 && n !== defaultHold) setDefaultHold(Math.min(24, n))
            }}
          />
        </div>
        <CaptureButton />
      </div>
    </div>
  )
}

/** Deflicker on/off + strength for frame view / playback (stored in the project session). */
function DeflickerControl(): ReactNode {
  const df = useProjectStore((s) => s.project?.session.deflicker) ?? defaultDeflicker()
  const assets = useProjectStore((s) => s.project?.assets)
  const measuring = useMemo(() => (df.enabled && assets ? pendingLumaCount({ assets }) : 0), [df.enabled, assets])
  return (
    <div className="tb-group">
      <Button
        size="sm"
        active={df.enabled}
        onClick={() => updateDeflicker({ enabled: !df.enabled })}
        title={
          'Deflicker: evens out small frame-to-frame exposure changes in frame view and playback ' +
          '(live view stays as the camera sees it). Export has its own "Reduce flicker" option.' +
          (measuring
            ? `
Measuring ${measuring} frame${measuring === 1 ? '' : 's'}…`
            : '')
        }
      >
        <IconDeflicker /> Deflicker
        {measuring > 0 && <span className="tb-busy" />}
      </Button>
      {df.enabled && (
        <Select
          value={String(df.radius)}
          options={DEFLICKER_STRENGTHS.map((o) => ({
            value: String(o.value),
            label: o.label
          }))}
          onChange={(v) => updateDeflicker({ radius: Number(v) })}
        />
      )}
    </div>
  )
}

function Timecode(): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const fps = useProjectStore((s) => s.project?.fps ?? 24)
  return <span className="tb-tc mono">{formatTimecode(ph, fps)}</span>
}
