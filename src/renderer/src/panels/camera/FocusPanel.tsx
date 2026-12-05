/** Focus panel: live-view zoom, peaking, focus drive nudges, AF, saved focus points, lens step counter. */
import { useState, type ReactNode } from 'react'
import { PROP } from '@shared/camera'
import { Button, Panel, Row, Segmented, Toggle, cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { useUiStore } from '@/state/uiStore'
import { useProject } from '@/state/selectors'
import { cameraActions, setFocusReference, useLensStore } from '@/camera/manager'
import { findProp, optionLabel } from '@/camera/propUtils'
import { deleteFocusPoint, recallFocusPoint, saveFocusPoint } from '@/state/focusPoints'
import { useHotkey } from '@/app/hotkeys'
import { InlineName } from './Popover'
import './camera.css'

const NUDGES: { step: number; label: string; key: string }[] = [
  { step: -3, label: '<<<', key: 'Ctrl+,' },
  { step: -2, label: '<<', key: 'Shift+,' },
  { step: -1, label: '<', key: ',' },
  { step: 1, label: '>', key: '.' },
  { step: 2, label: '>>', key: 'Shift+.' },
  { step: 3, label: '>>>', key: 'Ctrl+.' }
]
const SIZE = ['', 'small', 'medium', 'large']

const fmtCoord = (v: number): string => v.toFixed(2).replace(/^0/, '')
const fmtSteps = (n: number): string => (n > 0 ? `+${n}` : String(n))

export function FocusPanel(): ReactNode {
  const project = useProject()
  const connected = useCameraStore((s) => s.connected)
  const lvZoom = useCameraStore((s) => s.lvZoom)
  const center = useCameraStore((s) => s.lvZoomCenter)
  const afMode = useCameraStore((s) => findProp(s.properties, PROP.afMode))
  const peaking = useUiStore((s) => s.peaking)
  const lensSteps = useLensStore((s) => s.steps)
  const lensBusy = useLensStore((s) => s.busy)
  const [naming, setNaming] = useState(false)

  const caps = connected?.caps
  const canDrive = !!caps?.focusDrive
  const drive = (step: number): void => {
    if (canDrive) void cameraActions.driveFocus(step)
  }

  useHotkey('Comma', 'Focus nearer (small)', () => drive(-1), true)
  useHotkey('Period', 'Focus farther (small)', () => drive(1), true)
  useHotkey('Shift+Comma', 'Focus nearer (medium)', () => drive(-2), true)
  useHotkey('Shift+Period', 'Focus farther (medium)', () => drive(2), true)
  useHotkey('Ctrl+Comma', 'Focus nearer (large)', () => drive(-3), true)
  useHotkey('Ctrl+Period', 'Focus farther (large)', () => drive(3), true)

  const zoomOptions = [1, 5, 10].map((z) => ({
    value: z,
    label: z === 1 ? 'Off' : `${z}×`,
    title:
      z === 1
        ? 'Full frame'
        : caps && !caps.liveViewZoom.includes(z)
          ? `${z}× not supported by this camera — viewer zoom only`
          : `Camera-side ${z}× magnification around the current point`
  }))

  const right = !connected
    ? '—'
    : [afMode ? optionLabel(afMode) : null, canDrive ? 'MF drive' : 'no focus drive'].filter(Boolean).join(' · ')

  return (
    <Panel title="Focus" collapsible right={<span>{right}</span>}>
      <Row label="Zoom">
        <Segmented
          size="sm"
          value={lvZoom}
          options={zoomOptions}
          disabled={!caps?.liveView}
          onChange={(z) => void cameraActions.setZoom(z)}
        />
        <span className="cam-spacer" />
        <span className="muted">Peaking</span>
        <Toggle checked={peaking} onChange={(v) => useUiStore.getState().set({ peaking: v })} title="Focus peaking overlay" />
      </Row>

      <div className="cam-sub-head">
        <span>
          Focus nudge <span className="dim">· near ← → far</span>
        </span>
        <Button
          size="sm"
          variant="ghost"
          disabled={!connected}
          onClick={() => void cameraActions.autoFocus()}
          title="Run autofocus once (lens must be set to AF). Makes the lens step counter unknown."
        >
          AF
        </Button>
      </div>
      <div className={cx('cam-nudge', lensBusy > 0 && 'busy')}>
        {NUDGES.map((n) => (
          <button
            key={n.step}
            className="ui-btn s-sm"
            disabled={!canDrive}
            title={`Focus ${n.step < 0 ? 'nearer' : 'farther'} — ${SIZE[Math.abs(n.step)]} step  [${n.key}]`}
            onClick={() => drive(n.step)}
          >
            {n.label}
          </button>
        ))}
      </div>
      <div className="cam-lens">
        <span
          className="dim"
          title="Approximate lens position in small-step units, counted from the reference (set on connect or with Set reference). Camera SDKs have no absolute focus position."
        >
          {lensSteps == null ? 'lens position unknown (AF used)' : `lens ${fmtSteps(lensSteps)} steps`}
        </span>
        <Button size="sm" variant="ghost" disabled={!canDrive} onClick={setFocusReference} title="Use the current lens position as step 0">
          Set reference
        </Button>
      </div>

      <div className="cam-sub-head">
        <span className="muted">Saved focus points</span>
        {!naming && (
          <button className="cam-link" disabled={!connected} onClick={() => setNaming(true)} title="Save the current zoom point and lens position">
            + Save current
          </button>
        )}
      </div>
      {naming && (
        <InlineName
          placeholder="Name (e.g. Face)"
          onCancel={() => setNaming(false)}
          onSubmit={(n) => {
            saveFocusPoint(n)
            setNaming(false)
          }}
        />
      )}
      <div className="cam-fp-list">
        {project.focusPoints.length === 0 && !naming && <div className="cam-empty sm">Zoom in on a point, then “Save current”.</div>}
        {project.focusPoints.map((fp) => {
          const here = lvZoom === fp.zoom && Math.abs(center.x - fp.center.x) < 0.005 && Math.abs(center.y - fp.center.y) < 0.005
          return (
            <div
              key={fp.id}
              className={cx('cam-fp', here && 'active', !connected && 'disabled')}
              onClick={() => connected && void recallFocusPoint(fp.id)}
              title={
                fp.steps == null
                  ? 'Recall: zoom to this point (no lens position saved)'
                  : 'Recall: zoom to this point and drive the lens by the saved step difference (approximate)'
              }
            >
              <span className="cam-fp-icon">◎</span>
              <span className="cam-fp-name">{fp.name}</span>
              <span className="cam-fp-coords mono">
                x {fmtCoord(fp.center.x)} · y {fmtCoord(fp.center.y)}
                {fp.zoom > 1 ? ` · ${fp.zoom}×` : ''}
                {fp.steps != null ? ` · ${fmtSteps(fp.steps)}` : ''}
              </span>
              <button
                className="cam-x"
                title="Delete focus point"
                onClick={(e) => {
                  e.stopPropagation()
                  deleteFocusPoint(fp.id)
                }}
              >
                ×
              </button>
            </div>
          )
        })}
      </div>
    </Panel>
  )
}
