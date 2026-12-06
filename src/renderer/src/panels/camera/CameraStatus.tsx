/** Title-bar camera pill ("● Canon EOS · USB · Live") with the camera connect popover. */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { CameraInfo } from '@shared/camera'
import { Button, Pill, cx } from '@/ui/primitives'
import { useCameraStore } from '@/state/cameraStore'
import { cameraActions, driverLabel, initCameras } from '@/camera/manager'
import { useLiveViewIdleStore } from '@/camera/liveViewIdle'
import { Popover } from './Popover'
import { UsbSetup, useUsbCameras } from './UsbSetup'
import './camera.css'

const BRIDGE_TEXT: Record<string, string> = {
  starting: 'starting…',
  ready: 'running',
  stopped: 'stopped',
  error: 'error',
  missing: 'not built'
}

export function CameraStatus(): ReactNode {
  const s = useCameraStore()
  const [open, setOpen] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const anchor = useRef<HTMLButtonElement>(null)
  const usb = useUsbCameras()
  const idlePaused = useLiveViewIdleStore((st) => st.phase === 'paused' || st.phase === 'resuming')

  useEffect(() => {
    initCameras()
  }, [])

  let tone: 'ok' | 'warn' | 'danger' | 'muted' = 'muted'
  let text = 'No camera'
  if (s.connected) {
    const paused = !s.liveView && idlePaused
    tone = s.liveView || !s.connected.caps.liveView ? 'ok' : paused ? 'muted' : 'warn'
    text = [s.connected.name, s.connected.port, s.liveView ? 'Live' : paused ? 'Live view paused' : s.connected.caps.liveView ? 'No live view' : null]
      .filter(Boolean)
      .join(' · ')
  } else if (s.connecting) {
    tone = 'warn'
    text = 'Connecting…'
  } else if (s.bridge.state === 'starting') {
    tone = 'warn'
    text = 'Starting camera bridge…'
  } else if (usb.cams.some((c) => !c.usbAccessible) && !s.cameras.some((c) => c.driver !== 'simulated')) {
    tone = 'warn'
    text = 'Camera needs setup · click here'
  } else if (s.cameras.length) {
    text = `No camera · ${s.cameras.length} found`
  }

  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    try {
      await cameraActions.refresh({ askPermission: true })
    } finally {
      setRefreshing(false)
    }
  }

  // Group by driver kind, in driver order of appearance.
  const groups: { label: string; cams: CameraInfo[] }[] = []
  for (const c of s.cameras) {
    const label = driverLabel(c.driver)
    let g = groups.find((x) => x.label === label)
    if (!g) groups.push((g = { label, cams: [] }))
    g.cams.push(c)
  }

  return (
    <>
      <button ref={anchor} className={cx('cam-status', open && 'open')} onClick={() => setOpen(!open)} title="Cameras">
        <Pill tone={tone}>{text}</Pill>
      </button>
      {open && (
        <Popover anchor={anchor} align="right" onClose={() => setOpen(false)} minWidth={320} className="cam-status-pop">
          <div className="cam-status-head">
            <b>Cameras</b>
            <Button size="sm" variant="ghost" onClick={() => void refresh()} disabled={refreshing}>
              {refreshing ? 'Refreshing…' : '⟳ Refresh'}
            </Button>
          </div>
          {groups.length === 0 && <div className="cam-empty sm">No cameras found. Plug in a camera (USB, camera on) and Refresh.</div>}
          {groups.map((g) => (
            <div key={g.label} className="cam-status-group">
              <div className="cam-more-title">{g.label}</div>
              {g.cams.map((c) => {
                const isConn = s.connected?.id === c.id
                return (
                  <div key={c.id} className={cx('cam-status-row', isConn && 'active')}>
                    <span className="cam-status-name" title={c.id}>
                      {isConn && <span className="cam-live-dot" />}
                      {c.name}
                    </span>
                    <span className="dim">{c.port}</span>
                    {isConn ? (
                      <Button size="sm" onClick={() => void cameraActions.disconnect()}>
                        Disconnect
                      </Button>
                    ) : (
                      <Button size="sm" variant="primary" disabled={s.connecting} onClick={() => void cameraActions.connect(c.id)}>
                        Connect
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          <UsbSetup cams={usb.cams} reload={usb.reload} />
          {s.lastError && <div className="cam-status-err">{s.lastError}</div>}
          <div className="cam-status-foot">
            <div className="cam-status-bridge">
              <span className={cx('cam-bdot', `b-${s.bridge.state}`)} />
              <span>
                Camera bridge: {BRIDGE_TEXT[s.bridge.state] ?? s.bridge.state}
                {s.bridge.state === 'missing' ? (
                  <div className="dim">
                    Camera bridge not built — run <code>npm run bridge:build</code>. Webcams still work.
                  </div>
                ) : (
                  s.bridge.message && <div className="dim">{s.bridge.message}</div>
                )}
              </span>
            </div>
            <Button
              size="sm"
              variant="ghost"
              disabled={s.bridge.state === 'starting'}
              onClick={() => {
                // New states arrive through bridge.onStatus (handled by the camera manager).
                void window.mrow.bridge.restart().catch(() => {})
              }}
              title="Restart the camera bridge process (disconnects bridge cameras)"
            >
              Restart bridge
            </Button>
          </div>
        </Popover>
      )}
    </>
  )
}
