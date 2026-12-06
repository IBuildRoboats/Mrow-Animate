/**
 * Capture controls for the transport bar: a capture-style drop-down ("Straight through" / "Alternate T2 / T3" /
 * "Test shot", plus which two tracks to alternate) + the big "◉ CAPTURE [ENTER]" button, which does what it says.
 * Variants: RETAKE F012 (uiStore.retakeTarget), INSERT @ 5 (session.insertIndex), CAPTURE · T2→T3 (alternate),
 * TEST SHOT (test), Saving… while capturing.
 */
import { useRef, type ReactNode } from 'react'
import type { CaptureStyle } from '@shared/project'
import { useHotkey } from '@/app/hotkeys'
import { cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { useUiStore } from '@/state/uiStore'
import { useProjectStore } from '@/state/projectStore'
import { activeShot, activeTrack, locateFrame } from '@/state/selectors'
import { captureWithStyle } from '@/state/capture'
import { setAlternateLanes, setCaptureStyle } from '@/state/actions'
import { DEFAULT_ALTERNATE_LANES, allLanePairs, alternatePair, alternateStep } from '@shared/captureStyle'
import { useContextMenu, type MenuItem } from '@/panels/timeline/ContextMenu'
import './camera.css'
import './captureStyle.css'

/** Enter / NumpadEnter = capture in the selected style (no key repeat). Safe to call from several mounted components. */
export function useCaptureHotkeys(): void {
  useHotkey('Enter', 'Capture frame', () => void captureWithStyle())
  useHotkey('NumpadEnter', 'Capture frame', () => void captureWithStyle())
}

const pairName = (pair: readonly number[], sep = ' / '): string => pair.map((l) => `T${l + 1}`).join(sep)

function styleLabel(style: CaptureStyle, pair: readonly number[]): string {
  if (style === 'alternate') return `Alternate ${pairName(pair)}`
  return style === 'test' ? 'Test shot' : 'Straight through'
}

export function CaptureButton(): ReactNode {
  useCaptureHotkeys()
  const connected = useCameraStore((s) => s.connected)
  const capturing = useCameraStore((s) => s.capturing)
  const retakeTarget = useUiStore((s) => s.retakeTarget)
  const project = useProjectStore((s) => s.project)
  const insertIndex = project?.session.insertIndex ?? null
  const style: CaptureStyle = project?.session.captureStyle ?? 'normal'
  const { open: openMenu, element: menuElement } = useContextMenu()
  const pickRef = useRef<HTMLButtonElement>(null)

  const shot = project ? activeShot(project) : null
  const trackCount = shot?.tracks.length ?? 0
  const lanes = project?.session.alternateLanes ?? DEFAULT_ALTERNATE_LANES
  // Alternate only means something with 2+ tracks; with one it captures straight through (placeCapturedAsset).
  const pair = alternatePair(trackCount, lanes)
  const alternating = style === 'alternate' && !!pair
  const ti = project && shot ? shot.tracks.indexOf(activeTrack(project)) : 0
  const step = pair ? alternateStep(pair, ti) : null
  const altLabel = step ? `T${step.from + 1}→T${step.to + 1}` : ''

  const retake = retakeTarget && project ? locateFrame(project, retakeTarget) : null
  const canCapture = !!connected && !!connected.caps.capture && !!project

  let label: ReactNode = 'CAPTURE'
  let tone = ''
  let title = 'Capture a frame (Enter / Numpad Enter)'
  if (style === 'test') {
    // Test wins over a pending retake / insert point: those stay armed for the next real capture.
    label = 'TEST SHOT'
    tone = 'test'
    title = 'Test shot (Enter): saved in Library › Test, nothing added to the timeline'
  } else if (retake) {
    label = `RETAKE F${String(retake.frameIndex + 1).padStart(3, '0')}`
    tone = 'retake'
    title = `Retake: replaces frame ${retake.frameIndex + 1} of ${retake.track.name} (old image stays in the library)`
  } else if (insertIndex != null) {
    label = `INSERT @ ${insertIndex + 1}${alternating ? ` · ${altLabel}` : ''}`
    tone = 'insert'
    title = `Insert the new frame before position ${insertIndex + 1}`
  } else if (alternating) {
    label = `CAPTURE · ${altLabel}`
    title = `Capture on ${altLabel.replace('→', ', then switch to ')} at the same moment (Enter / Numpad Enter)`
  }
  if (capturing) label = 'SAVING…'
  if (!connected) title = 'No camera connected'

  const pickStyle = (): void => {
    const r = pickRef.current?.getBoundingClientRect()
    const p = useProjectStore.getState().project
    if (!r || !p) return
    // Read the tracks now, not from the last render: a track may have just been added.
    const tracks = activeShot(p).tracks.length
    const cur = alternatePair(tracks, p.session.alternateLanes) ?? p.session.alternateLanes
    const item = (s: CaptureStyle, hint?: string, disabled?: boolean): MenuItem => ({
      label: styleLabel(s, cur),
      checked: style === s,
      hint,
      disabled,
      onSelect: () => setCaptureStyle(s)
    })
    const items: MenuItem[] = [
      { heading: 'Capture button does' },
      item('normal', 'one track'),
      item('alternate', tracks > 1 ? 'two tracks, same moment' : 'needs 2+ tracks', tracks < 2 && style !== 'alternate'),
      item('test', 'not on the timeline')
    ]
    // With 3+ tracks, pick which two to alternate between (picking one also selects Alternate).
    if (tracks > 2) {
      items.push({ separator: true }, { heading: 'Alternate between' })
      for (const pr of allLanePairs(tracks))
        items.push({
          label: pairName(pr),
          checked: style === 'alternate' && pr[0] === Math.min(...cur) && pr[1] === Math.max(...cur),
          onSelect: () => setAlternateLanes(pr)
        })
    }
    openMenu({ clientX: r.left, clientY: r.bottom + 3 }, items)
  }

  const altWarn = style === 'alternate' && trackCount < 2

  return (
    <div className="cam-capture-wrap">
      <button
        ref={pickRef}
        className={cx('ui-btn v-default s-md cam-style-pick', style === 'test' && 'test', altWarn && 'warn')}
        onClick={pickStyle}
        title={
          altWarn
            ? 'Alternate needs 2+ tracks in the shot: captures go straight through until you add one'
            : alternating
              ? `Alternating between ${pairName(pair!, ' and ')} (marked LIVE on the timeline). Click to change`
              : 'Capture style: what the CAPTURE button and Enter do'
        }
      >
        <span className="cam-style-label">{styleLabel(style, pair ?? lanes)}</span>
        <svg className="cam-style-chev" width="9" height="9" viewBox="0 0 10 10" aria-hidden>
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        className={cx('cam-capture', tone, capturing && 'busy')}
        disabled={!canCapture || capturing}
        onClick={() => void captureWithStyle()}
        title={title}
      >
        {capturing ? <span className="cam-spinner" /> : <span className="cam-capture-dot" />}
        <span className="cam-capture-label">{label}</span>
        <kbd>ENTER</kbd>
      </button>
      {menuElement}
    </div>
  )
}
