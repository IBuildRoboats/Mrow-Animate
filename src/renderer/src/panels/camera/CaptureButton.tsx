/**
 * Capture button for the transport bar: "◉ CAPTURE [ENTER]" (+ "Test shot").
 * Variants: RETAKE F012 (uiStore.retakeTarget), INSERT @ 5 (session.insertIndex), Saving… while capturing.
 */
import type { ReactNode } from 'react'
import { useHotkey } from '@/app/hotkeys'
import { Button, cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { useUiStore } from '@/state/uiStore'
import { useProjectStore } from '@/state/projectStore'
import { locateFrame } from '@/state/selectors'
import { captureFrame, testShot } from '@/state/capture'
import './camera.css'

/** Enter / NumpadEnter = capture (no key repeat). Safe to call from several mounted components. */
export function useCaptureHotkeys(): void {
  useHotkey('Enter', 'Capture frame', () => void captureFrame())
  useHotkey('NumpadEnter', 'Capture frame', () => void captureFrame())
}

export function CaptureButton(props: { showTestShot?: boolean }): ReactNode {
  useCaptureHotkeys()
  const connected = useCameraStore((s) => s.connected)
  const capturing = useCameraStore((s) => s.capturing)
  const retakeTarget = useUiStore((s) => s.retakeTarget)
  const project = useProjectStore((s) => s.project)
  const insertIndex = project?.session.insertIndex ?? null

  const retake = retakeTarget && project ? locateFrame(project, retakeTarget) : null
  const canCapture = !!connected && !!connected.caps.capture && !!project

  let label: ReactNode = 'CAPTURE'
  let tone = ''
  if (capturing) label = 'SAVING…'
  else if (retake) {
    label = `RETAKE F${String(retake.frameIndex + 1).padStart(3, '0')}`
    tone = 'retake'
  } else if (insertIndex != null) {
    label = `INSERT @ ${insertIndex + 1}`
    tone = 'insert'
  }

  const title = !connected
    ? 'No camera connected'
    : retake
      ? `Retake: replaces frame ${retake.frameIndex + 1} of ${retake.track.name} (old image stays in the library)`
      : insertIndex != null
        ? `Insert the new frame before position ${insertIndex + 1}`
        : 'Capture a frame (Enter / Numpad Enter)'

  return (
    <div className="cam-capture-wrap">
      {props.showTestShot !== false && (
        <Button variant="default" disabled={!canCapture || capturing} onClick={() => void testShot()} title="Shoot a test frame into .mrow/tests (not added to the project)">
          Test shot
        </Button>
      )}
      <button
        className={cx('cam-capture', tone, capturing && 'busy')}
        disabled={!canCapture || capturing}
        onClick={() => void captureFrame()}
        title={title}
      >
        {capturing ? <span className="cam-spinner" /> : <span className="cam-capture-dot" />}
        <span className="cam-capture-label">{label}</span>
        <kbd>ENTER</kbd>
      </button>
    </div>
  )
}
