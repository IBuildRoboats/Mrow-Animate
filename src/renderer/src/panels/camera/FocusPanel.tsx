/** Focus panel: live-view zoom, peaking, focus drive nudges, AF, lens homing, saved focus points. */
import { useState, type ReactNode } from 'react'
import { PROP } from '@shared/camera'
import { Button, Panel, Row, Segmented, Toggle, cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { useUiStore } from '@/state/uiStore'
import { useProject } from '@/state/selectors'
import { cameraActions, cancelLensSequence, homeLens, useLensStore } from '@/camera/manager'
import { findProp, formatLensSteps, lensUnits, optionLabel } from '@/camera/propUtils'
import { toast } from '@/state/uiStore'
import {
  deleteFocusPoint,
  isApproximateFocusPoint,
  recallFocusPoint,
  saveFocusPoint,
  updateFocusPointLens
} from '@/state/focusPoints'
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

const HOME_TIP =
  'Drive the focus all the way to the near end stop (closest focus), so the app knows exactly where the lens is. ' +
  'Takes a few seconds and loses the current focus: refocus with the nudge buttons afterwards. ' +
  'Needed before saving a focus point after autofocus; recalling a point homes by itself.'

/** Homes from the panel, then tells the user what to do next. */
async function homeFromPanel(): Promise<void> {
  if (await homeLens()) toast('Lens homed at the near stop. Focus with the nudge buttons (not AF), then save the point')
}

export function FocusPanel(): ReactNode {
  const project = useProject()
  const connected = useCameraStore((s) => s.connected)
  const lvZoom = useCameraStore((s) => s.lvZoom)
  const center = useCameraStore((s) => s.lvZoomCenter)
  const afMode = useCameraStore((s) => findProp(s.properties, PROP.afMode))
  const peaking = useUiStore((s) => s.peaking)
  const lensPos = useLensStore((s) => s.pos)
  const lensBusy = useLensStore((s) => s.busy)
  const seq = useLensStore((s) => s.seq)
  const [naming, setNaming] = useState(false)
  const [askHome, setAskHome] = useState(false)

  const caps = connected?.caps
  const canDrive = !!caps?.focusDrive
  // Connected camera without focus drive (webcam, non-Canon gphoto2 body): no nudge / home controls at all.
  const noDrive = !!connected && !canDrive
  const drive = (step: number): void => {
    if (canDrive && !seq) void cameraActions.driveFocus(step)
  }
  const startSave = (): void => {
    // Without a known lens position the point could only remember its zoom: offer to home first.
    if (canDrive && !lensPos) setAskHome(true)
    else setNaming(true)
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
          disabled={!connected || !!seq}
          onClick={() => void cameraActions.autoFocus()}
          title="Run autofocus once (lens must be set to AF). The lens position becomes unknown until you home it again."
        >
          AF
        </Button>
      </div>
      {noDrive ? (
        <div className="cam-empty sm">This camera can't drive the focus from the app</div>
      ) : (
        <>
          <div className={cx('cam-nudge', lensBusy > 0 && 'busy')}>
            {NUDGES.map((n) => (
              <button
                key={n.step}
                className="ui-btn s-sm"
                disabled={!canDrive || !!seq}
                title={`Focus ${n.step < 0 ? 'nearer' : 'farther'} — ${SIZE[Math.abs(n.step)]} step  [${n.key}]`}
                onClick={() => drive(n.step)}
              >
                {n.label}
              </button>
            ))}
          </div>
          {seq ? (
            <div className="cam-lens">
              <span className="cam-lens-progress" title="Other focus moves wait until this finishes">
                <span className="cam-lens-bar">
                  <span style={{ width: `${Math.round((100 * seq.done) / Math.max(1, seq.total))}%` }} />
                </span>
                <span className="dim">
                  {seq.label === 'Homing' ? 'Homing lens' : 'Recalling focus'}… {seq.done}/{seq.total}
                </span>
              </span>
              <Button size="sm" variant="ghost" onClick={cancelLensSequence} title="Stop after the current step">
                Stop
              </Button>
            </div>
          ) : (
            <div className="cam-lens">
              <span
                className="dim"
                title={
                  lensPos
                    ? `Focus-drive steps out from the near end stop, per step size (L/M/S), about ${lensUnits(lensPos)} small steps. ` +
                      'Every nudge is counted; autofocus makes it unknown.'
                    : 'Unknown: the lens hasn\'t been homed since connecting, or autofocus moved it. Click Home lens.'
                }
              >
                {lensPos ? `lens: ${formatLensSteps(lensPos)}` : canDrive ? 'lens position unknown' : 'lens position —'}
              </span>
              <Button size="sm" variant="ghost" disabled={!canDrive} onClick={() => void homeFromPanel()} title={HOME_TIP}>
                Home lens
              </Button>
            </div>
          )}
        </>
      )}

      <div className="cam-sub-head">
        <span className="muted">Saved focus points</span>
        {!naming && (
          <button
            className="cam-link"
            disabled={!connected || !!seq}
            onClick={startSave}
            title="Save the current zoom point and lens position"
          >
            + Save current
          </button>
        )}
      </div>
      {askHome && !naming && (
        <div className="cam-fp-prompt">
          <div>
            The lens position is unknown (not homed yet, or autofocus moved it), so the point can't remember focus. Home the
            lens, focus with the nudge buttons, then save.
          </div>
          <div className="cam-fp-prompt-row">
            <Button
              size="sm"
              onClick={() => {
                setAskHome(false)
                void homeFromPanel()
              }}
              title={HOME_TIP}
            >
              Home lens
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setAskHome(false)
                setNaming(true)
              }}
              title="Save only where to zoom; recalling won't touch the focus"
            >
              Save zoom only
            </Button>
            <span className="cam-spacer" />
            <Button size="sm" variant="ghost" onClick={() => setAskHome(false)}>
              Cancel
            </Button>
          </div>
        </div>
      )}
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
          const approx = isApproximateFocusPoint(fp)
          return (
            <div
              key={fp.id}
              className={cx('cam-fp', here && 'active', !connected && 'disabled')}
              onClick={() => connected && !seq && void recallFocusPoint(fp.id)}
              title={
                fp.lens
                  ? 'Recall: zoom to this point, home the lens and drive it out to the saved position'
                  : approx
                    ? 'Saved before lens homing: recall only zooms to this point. Recall it, focus by hand, then ↻ to save an exact lens position'
                    : 'Recall: zoom to this point (no lens position saved)'
              }
            >
              <span className="cam-fp-icon">◎</span>
              <span className="cam-fp-name">{fp.name}</span>
              {approx && <span className="cam-fp-approx">approximate</span>}
              {/* The panel is narrow: with a lens position or badge, the x/y go to the tooltip so the name stays readable. */}
              <span className="cam-fp-coords mono" title={`x ${fmtCoord(fp.center.x)} · y ${fmtCoord(fp.center.y)}`}>
                {fp.lens || approx
                  ? [fp.zoom > 1 ? `${fp.zoom}×` : '', fp.lens ? formatLensSteps(fp.lens) : ''].filter(Boolean).join(' · ')
                  : `x ${fmtCoord(fp.center.x)} · y ${fmtCoord(fp.center.y)}${fp.zoom > 1 ? ` · ${fp.zoom}×` : ''}`}
              </span>
              {canDrive && (
                <button
                  className={cx('cam-x', 'cam-fp-upd', approx && 'show')}
                  disabled={!!seq}
                  title={
                    lensPos
                      ? 'Store the current lens position in this point (keeps its name and zoom point)'
                      : 'Store the current lens position in this point — home the lens and refocus first'
                  }
                  onClick={(e) => {
                    e.stopPropagation()
                    if (lensPos) updateFocusPointLens(fp.id)
                    else setAskHome(true)
                  }}
                >
                  ↻
                </button>
              )}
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
