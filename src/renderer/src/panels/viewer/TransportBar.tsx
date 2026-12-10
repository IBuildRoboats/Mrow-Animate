/**
 * Row under the viewer. Left: transport, loop, audio scrub, full-screen viewer, short play. Centre (under the video): timecode.
 * Right: default hold, test shot, capture.
 */
import { type ReactNode } from 'react'
import { Button, cx } from '@/ui/primitives'
import { CaptureButton } from '@/panels/camera/CaptureButton'
import { useProjectStore } from '@/state/projectStore'
import { formatTimecode } from '@/state/selectors'
import { setDefaultHold } from '@/state/actions'
import { useUiStore } from '@/state/uiStore'
import { usePrefsStore } from '@/state/prefsStore'
import { goEnd, goStart, shortPlay, stepFrame, toggle, usePlaybackHotkeys, usePlaybackStore } from '@/state/playback'
import { useHotkey } from '@/app/hotkeys'
import { toggleViewerFullscreen, useViewerFullscreen } from './viewerFullscreen'
import { IconLoop, IconPause, IconPlay, IconStepBack, IconStepFwd, IconToEnd, IconToStart } from '@/panels/timeline/icons'
import './transport.css'

export function TransportBar(): ReactNode {
  usePlaybackHotkeys()
  const mode = usePlaybackStore((s) => s.mode)
  const loop = usePlaybackStore((s) => s.loop)
  const setLoop = usePlaybackStore((s) => s.setLoop)
  const audioScrub = usePrefsStore((s) => s.audioScrub)
  const shortPlayFrames = useUiStore((s) => s.shortPlayFrames)
  const defaultHold = useProjectStore((s) => s.project?.defaultHold ?? 1)
  const playing = mode === 'play'
  const fullscreen = useViewerFullscreen((s) => s.on)
  useHotkey('Shift+KeyF', 'Full-screen viewer on / off (Esc leaves)', () => toggleViewerFullscreen())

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
            title={loop ? 'Loop on: playback loops the play range (Alt+I / Alt+O), or the current shot when none is set; short play repeats' : 'Loop off'}
            onClick={() => setLoop(!loop)}
          >
            <IconLoop />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={cx('tb-scrub', audioScrub && 'on')}
            active={audioScrub}
            title={
              audioScrub
                ? 'Audio scrubbing on: moving the playhead plays the sound under the frame'
                : 'Audio scrubbing off: sound only while playing'
            }
            onClick={() => usePrefsStore.getState().set({ audioScrub: !audioScrub })}
          >
            <IconScrubAudio on={audioScrub} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="tb-full"
            active={fullscreen}
            title={fullscreen ? 'Leave full screen (Esc / Shift+F)' : 'Full-screen viewer (Shift+F)'}
            onClick={() => toggleViewerFullscreen()}
          >
            <IconFullscreen on={fullscreen} />
          </Button>
        </div>
        <div className="tb-group tb-short">
          <Button
            size="sm"
            active={mode === 'short'}
            title="Short play: N frames from the playhead; on the live slot, the last N frames then live (Numpad 0 / 0)"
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

/** Speaker with sound waves (on) or a cross (off), drawn like the timeline icons (16 grid, currentColor). */
function IconScrubAudio({ on }: { on: boolean }): ReactNode {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}>
      <path d="M2 6h2.5L8 3v10L4.5 10H2z" fill="currentColor" stroke="none" />
      {on ? <path d="M10.5 5.5a3.5 3.5 0 010 5M12.5 3.5a6.3 6.3 0 010 9" /> : <path d="M10.5 6l4 4M14.5 6l-4 4" />}
    </svg>
  )
}

/** Four corner brackets pointing out (enter full screen) or in (leave). */
function IconFullscreen({ on }: { on: boolean }): ReactNode {
  return (
    <svg width={14} height={14} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5}>
      {on ? (
        <path d="M6 2v4H2M10 2v4h4M6 14v-4H2M10 14v-4h4" />
      ) : (
        <path d="M2 6V2h4M14 6V2h-4M2 10v4h4M14 10v4h-4" />
      )}
    </svg>
  )
}

function Timecode(): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const fps = useProjectStore((s) => s.project?.fps ?? 24)
  return <span className="tb-tc mono">{formatTimecode(ph, fps)}</span>
}
