/** Camera panel (right column): preset row, big-four tiles, quality / drive, "More settings". */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { PROP, type CameraProperty, type PropertyGroup } from '@shared/camera'
import { PRESET_COLORS, type CameraPreset } from '@shared/project'
import { NumberStepper, Panel, Row, Select, cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { LIVE_VIEW_SHUTOFF_MAX, usePrefsStore } from '@/state/prefsStore'
import { useProject } from '@/state/selectors'
import { mutate } from '@/state/projectStore'
import { cameraActions } from '@/camera/manager'
import { findProp, isKelvinWb, optionLabel, parseBattery, singleFormatOptions, stepOption } from '@/camera/propUtils'
import {
  applyPreset,
  createPreset,
  deletePreset,
  recolorPreset,
  renamePreset,
  updatePreset,
  useActivePresetModified
} from '@/state/presets'
import { InlineName, OptionList, Popover } from './Popover'
import { useCaptureHotkeys } from './CaptureButton'
import './camera.css'

const FRONT_IDS = new Set<string>([
  PROP.iso,
  PROP.aperture,
  PROP.shutter,
  PROP.whiteBalance,
  PROP.colorTemp,
  PROP.quality,
  PROP.driveMode,
  PROP.batteryLevel // shown in the panel header, not under "More settings"
])
const GROUPS: { id: PropertyGroup; label: string }[] = [
  { id: 'exposure', label: 'Exposure' },
  { id: 'image', label: 'Image' },
  { id: 'focus', label: 'Focus' },
  { id: 'drive', label: 'Drive' },
  { id: 'other', label: 'Other' }
]

function setProp(id: string, value: string): void {
  void cameraActions.setProperty(id, value).catch(() => {})
}

export function CameraPanel(): ReactNode {
  const connected = useCameraStore((s) => s.connected)
  const props = useCameraStore((s) => s.properties)
  const [more, setMore] = useState(false)
  useCaptureHotkeys()

  const p = (id: string): CameraProperty | undefined => findProp(props, id)
  const wb = p(PROP.whiteBalance)
  const ct = p(PROP.colorTemp)
  const kelvin = !!ct && isKelvinWb(wb)

  return (
    <Panel
      title="Camera"
      collapsible
      right={
        connected ? (
          <>
            <span className="cam-model" title={`${connected.name} · ${connected.port}`}>{connected.name}</span>
            <BatteryBadge prop={p(PROP.batteryLevel)} />
          </>
        ) : (
          <span className="dim">—</span>
        )
      }
    >
      <PresetRow />
      {!connected ? (
        <div className="cam-empty">No camera — connect from the status pill</div>
      ) : (
        <>
          <div className="cam-tiles">
            <Tile label="ISO" prop={p(PROP.iso)} />
            <Tile label="Aperture" prop={p(PROP.aperture)} format={fmtAperture} />
            <Tile label="Shutter" prop={p(PROP.shutter)} format={fmtShutter} />
            {kelvin ? (
              <Tile label="White bal." prop={ct} format={fmtKelvin} sub={wb ? optionLabel(wb) : undefined} onSub={wb ? () => cycleWb(wb) : undefined} />
            ) : (
              <Tile label="White bal." prop={wb} />
            )}
          </div>
          <div className="cam-qrow">
            <QualityControl />
            <DriveControl prop={p(PROP.driveMode)} />
            <button className={cx('cam-more-toggle', more && 'open')} onClick={() => setMore(!more)}>
              More settings <span className="cam-caret">▾</span>
            </button>
          </div>
          {more && <MoreSettings props={props} />}
        </>
      )}
    </Panel>
  )
}

function cycleWb(wb: CameraProperty): void {
  const v = stepOption(wb, 1) ?? wb.options[0]?.value
  if (v) setProp(wb.id, v)
}

/** Battery level next to the camera name: icon filled to the level, amber at <= 25 %, red at <= 10 %, "AC" on mains. */
function BatteryBadge(props: { prop?: CameraProperty }): ReactNode {
  const b = parseBattery(props.prop?.value)
  if (!b) return null
  const fill = b.ac ? 0 : Math.max(b.level ?? 0, 4) / 100
  const title = b.ac
    ? 'Camera battery: on AC power'
    : `Camera battery: ${b.text}${b.status === 'critical' ? ' — charge or swap it soon' : b.status === 'low' ? ' — getting low' : ''}`
  return (
    <span className={cx('cam-batt', b.status !== 'ok' && b.status)} title={title}>
      <span className="cam-batt-sep">·</span>
      <svg className="cam-batt-icon" width="17" height="9" viewBox="0 0 17 9" aria-hidden="true">
        <rect x="0.5" y="0.5" width="14" height="8" rx="1.5" fill="none" stroke="currentColor" />
        <rect x="15" y="2.5" width="1.5" height="4" rx="0.5" fill="currentColor" />
        {b.ac ? (
          <path d="M8.2 1.6 5 4.9h2.3L6.6 7.4l3.3-3.4H7.7z" fill="currentColor" />
        ) : (
          <rect x="2" y="2" width={11 * fill} height="5" rx="0.5" fill="currentColor" />
        )}
      </svg>
      <span className="cam-batt-text">{b.text}</span>
    </span>
  )
}

// ---------------------------------------------------------------------------------------------
// Value formatting: returns [main, unit]

type Fmt = (label: string) => [string, string?]
const fmtAperture: Fmt = (l) => (/^\d+(\.\d+)?$/.test(l) ? [`f/${l}`] : [l])
const fmtShutter: Fmt = (l) => (/^[\d/.]+$/.test(l) ? [l, 's'] : [l])
const fmtKelvin: Fmt = (l) => {
  const m = /^(\d+)\s*K?$/i.exec(l)
  return m ? [m[1], 'K'] : [l]
}

function Tile(props: { label: string; prop?: CameraProperty; format?: Fmt; sub?: string; onSub?: () => void }): ReactNode {
  const { prop } = props
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const tileRef = useRef<HTMLDivElement>(null)
  const propRef = useRef(prop)
  propRef.current = prop
  const editable = !!prop && !prop.readonly && prop.options.length > 0

  const step = (dir: number): void => {
    const p = propRef.current
    if (!p) return
    const v = stepOption(p, dir)
    if (v != null) setProp(p.id, v)
  }

  // Non-passive wheel so the panel doesn't scroll while stepping.
  useEffect(() => {
    const el = tileRef.current
    if (!el) return
    let acc = 0
    const onWheel = (e: WheelEvent): void => {
      const p = propRef.current
      if (!p || p.readonly || !p.options.length) return
      e.preventDefault()
      acc += e.deltaY
      if (Math.abs(acc) < 40 && Math.abs(e.deltaY) < 40) return
      step(acc < 0 ? 1 : -1)
      acc = 0
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const label = prop ? optionLabel(prop) : '—'
  const [main, unit] = prop ? (props.format ?? ((l: string) => [l] as [string]))(label) : ['—']
  const idx = prop ? prop.options.findIndex((o) => o.value === prop.value) : -1

  return (
    <div ref={tileRef} className={cx('cam-tile', !prop && 'na')} title={prop ? `${prop.label} — wheel or ▲▼ to step, click to pick` : 'Not available on this camera'}>
      <div className="cam-tile-label">
        {props.label}
        {props.sub &&
          (props.onSub ? (
            <button className="cam-tile-sub" title="White balance mode (click to change)" onClick={props.onSub}>
              {props.sub}
            </button>
          ) : (
            <span className="cam-tile-sub">{props.sub}</span>
          ))}
      </div>
      <button ref={anchor} className="cam-tile-value" disabled={!editable} onClick={() => setOpen(!open)} title={`${main}${unit ? ` ${unit}` : ''}`}>
        <span className="cam-tile-main">{main}</span>
        {unit && <span className="cam-tile-unit">{unit}</span>}
      </button>
      <div className="cam-steppers">
        <button disabled={!editable || idx === prop!.options.length - 1} onClick={() => step(1)} title="Next value">
          ▲
        </button>
        <button disabled={!editable || idx === 0} onClick={() => step(-1)} title="Previous value">
          ▼
        </button>
      </div>
      {open && prop && (
        <Popover anchor={anchor} onClose={() => setOpen(false)} minWidth={120}>
          <OptionList
            value={prop.value}
            options={prop.options}
            onPick={(v) => {
              setOpen(false)
              setProp(prop.id, v)
            }}
          />
        </Popover>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------

function QualityControl(): ReactNode {
  const project = useProject()
  const q = useCameraStore((s) => findProp(s.properties, PROP.quality))
  if (!q) return null
  const options = singleFormatOptions(q)
  const value = project.captureFormat ?? q.value
  const captures = Object.values(project.assets).filter((a) => a.kind === 'capture').length

  const choose = (v: string): void => {
    if (v === project.captureFormat) {
      if (q.value !== v) setProp(q.id, v)
      return
    }
    if (project.captureFormat != null && captures > 0) {
      const ok = window.confirm(
        `This project captures in ${optionLabel(q, project.captureFormat)} and already has ${captures} capture(s).\n\n` +
          `Switch the project capture format to ${optionLabel(q, v)}? New frames will use the new format.`
      )
      if (!ok) return
    }
    mutate('Capture format', (d) => {
      d.captureFormat = v
    })
    setProp(q.id, v)
  }

  const mismatch = project.captureFormat != null && q.value !== project.captureFormat
  const list = options.some((o) => o.value === value) ? options : [{ value, label: optionLabel(q, value) }, ...options]
  return (
    <div className="cam-q" title={mismatch ? `Camera is set to ${optionLabel(q)} — the project format is applied before each capture` : 'Project capture format (one format per project)'}>
      <span className="cam-q-label">Quality</span>
      {list.length <= 3 ? (
        <div className="cam-chips">
          {list.map((o) => (
            <button key={o.value} className={cx('cam-chip', o.value === value && 'active')} disabled={q.readonly} onClick={() => choose(o.value)}>
              {shortQuality(o.label)}
            </button>
          ))}
        </div>
      ) : (
        <Select className="cam-q-select" value={value} options={list.map((o) => ({ value: o.value, label: o.label }))} onChange={choose} disabled={q.readonly} />
      )}
      {mismatch && <span className="cam-warn-dot" />}
    </div>
  )
}

function shortQuality(label: string): string {
  return label.replace(/\s*\(.*\)\s*$/, '')
}

function DriveControl(props: { prop?: CameraProperty }): ReactNode {
  const { prop } = props
  if (!prop) return null
  return (
    <div className="cam-q">
      <span className="cam-q-label">Drive</span>
      {prop.readonly || !prop.options.length ? (
        <span className="cam-q-text">{optionLabel(prop)}</span>
      ) : (
        <Select className="cam-q-select" value={prop.value} options={withCurrent(prop)} onChange={(v) => setProp(prop.id, v)} />
      )}
    </div>
  )
}

function withCurrent(prop: CameraProperty): { value: string; label: string }[] {
  return prop.options.some((o) => o.value === prop.value) ? prop.options : [{ value: prop.value, label: prop.value || '—' }, ...prop.options]
}

function MoreSettings(props: { props: CameraProperty[] }): ReactNode {
  const groups = useMemo(() => {
    const rest = props.props.filter((p) => !FRONT_IDS.has(p.id))
    return GROUPS.map((g) => ({ ...g, items: rest.filter((p) => (GROUPS.some((x) => x.id === p.group) ? p.group : 'other') === g.id) })).filter(
      (g) => g.items.length
    )
  }, [props.props])
  return (
    <div className="cam-more">
      {!groups.length && <div className="cam-empty">No other camera settings</div>}
      {groups.map((g) => (
        <div key={g.id} className="cam-more-group">
          <div className="cam-more-title">{g.label}</div>
          {g.items.map((p) => (
            <Row key={p.id} label={<span title={p.label}>{p.label}</span>} className="cam-more-row">
              {p.readonly || !p.options.length ? (
                <span className="cam-q-text" title={p.readonly ? 'Read-only' : undefined}>
                  {optionLabel(p) || '—'}
                </span>
              ) : (
                <Select className="cam-more-select" value={p.value} options={withCurrent(p)} onChange={(v) => setProp(p.id, v)} />
              )}
            </Row>
          ))}
        </div>
      ))}
      <AppCameraPrefs />
    </div>
  )
}

/** App-side camera preferences (saved for this computer, not in the project or on the camera). */
function AppCameraPrefs(): ReactNode {
  const shutoff = usePrefsStore((s) => s.liveViewShutoffSec)
  return (
    <div className="cam-more-group">
      <div className="cam-more-title">Live view</div>
      <Row label={<span title="Live view shutoff">Live view shutoff</span>} className="cam-more-row">
        <NumberStepper
          className="cam-shutoff"
          value={shutoff}
          min={0}
          max={LIVE_VIEW_SHUTOFF_MAX}
          step={10}
          suffix={shutoff === 0 ? 's · never' : 's'}
          title="Turn live view off after this many seconds without using the app, to save the camera's battery and sensor. It comes back when you move the mouse or press a key. 0 = never."
          onChange={(v) => usePrefsStore.getState().set({ liveViewShutoffSec: v })}
        />
      </Row>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Presets

type PresetMode = null | 'new' | 'rename' | 'menu' | 'pick'

function PresetRow(): ReactNode {
  const project = useProject()
  const connected = useCameraStore((s) => s.connected)
  const modified = useActivePresetModified()
  const [mode, setMode] = useState<PresetMode>(null)
  const pickRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLButtonElement>(null)
  const active = project.presets.find((p) => p.id === project.session.activePresetId) ?? null

  if (mode === 'new' || (mode === 'rename' && active)) {
    return (
      <Row label="Preset" className="cam-preset-row">
        <InlineName
          initial={mode === 'rename' ? active!.name : ''}
          placeholder={mode === 'new' ? 'New preset name' : 'Preset name'}
          submitLabel={mode === 'new' ? 'Save' : 'Rename'}
          onCancel={() => setMode(null)}
          onSubmit={(name) => {
            if (mode === 'new') createPreset(name)
            else renamePreset(active!.id, name)
            setMode(null)
          }}
        />
      </Row>
    )
  }

  return (
    <Row label="Preset" className="cam-preset-row">
      <button
        ref={pickRef}
        className="cam-preset-pick"
        onClick={() => setMode(mode === 'pick' ? null : 'pick')}
        title={modified ? 'Camera settings differ from this preset' : 'Choose preset (applies its settings to the camera)'}
      >
        <PresetDot preset={active} />
        <span className="cam-preset-name">{active?.name ?? 'No preset'}</span>
        {modified && <span className="cam-modified">*</span>}
        <span className="cam-caret">▾</span>
      </button>
      <button className="ui-btn s-sm cam-sq" title={connected ? 'Save current camera settings as a new preset' : 'New preset'} onClick={() => setMode('new')}>
        +
      </button>
      <button ref={menuRef} className="ui-btn s-sm cam-sq" title="Preset options" disabled={!active} onClick={() => setMode(mode === 'menu' ? null : 'menu')}>
        ⋯
      </button>
      {mode === 'pick' && (
        <Popover anchor={pickRef} onClose={() => setMode(null)}>
          <OptionList
            value={active?.id ?? null}
            options={project.presets.map((p) => ({
              value: p.id,
              label: (
                <span className="cam-preset-opt">
                  <PresetDot preset={p} />
                  {p.name}
                  <span className="dim">{Object.keys(p.settings).length ? '' : ' (empty)'}</span>
                </span>
              )
            }))}
            onPick={(id) => {
              setMode(null)
              void applyPreset(id)
            }}
          />
        </Popover>
      )}
      {mode === 'menu' && active && (
        <Popover anchor={menuRef} align="right" onClose={() => setMode(null)} minWidth={170}>
          <div className="cam-menu">
            <button
              disabled={!connected}
              onClick={() => {
                updatePreset(active.id)
                setMode(null)
              }}
            >
              Update from camera
            </button>
            <button
              disabled={!connected || !modified}
              onClick={() => {
                void applyPreset(active.id)
                setMode(null)
              }}
            >
              Revert camera to preset
            </button>
            <button onClick={() => setMode('rename')}>Rename…</button>
            <div className="cam-menu-colors">
              {PRESET_COLORS.map((c) => (
                <button
                  key={c}
                  className={cx('cam-swatch', c === active.color && 'active')}
                  style={{ background: c }}
                  title="Preset color"
                  onClick={() => recolorPreset(active.id, c)}
                />
              ))}
            </div>
            <button
              className="danger"
              disabled={project.presets.length <= 1}
              title={project.presets.length <= 1 ? 'A project keeps at least one preset' : undefined}
              onClick={() => {
                if (window.confirm(`Delete preset "${active.name}"? Frames keep their preset label.`)) deletePreset(active.id)
                setMode(null)
              }}
            >
              Delete
            </button>
          </div>
        </Popover>
      )}
    </Row>
  )
}

function PresetDot(props: { preset: CameraPreset | null }): ReactNode {
  return <span className="cam-dot" style={{ background: props.preset?.color ?? 'var(--text-3)' }} />
}
