/**
 * Windows: cameras on Windows' own camera driver can't be controlled by gphoto2. This section offers a
 * one-time "Set up" (switches that camera to Microsoft's WinUSB driver, one admin prompt) and a way back
 * ("Restore Windows driver") so Photos / EOS Utility can see the camera again.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import type { UsbCameraInfo } from '@shared/camera'
import { Button } from '@/ui/primitives'
import { bridgeClient } from '@/camera/bridgeClient'
import { cameraActions } from '@/camera/manager'
import { useCameraStore } from '@/state/cameraStore'
import { toast } from '@/state/uiStore'

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** After a driver change the camera re-enumerates; gphoto2 notices within a few seconds. */
async function refreshUntil(found: () => boolean, ms = 12000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    await sleep(1500)
    await cameraActions.refresh().catch(() => undefined)
    if (found()) return
  }
}

/** USB cameras seen by Windows (polled every 3 s while the bridge runs; empty off Windows). */
export function useUsbCameras(): { cams: UsbCameraInfo[]; reload: () => Promise<void> } {
  const bridgeReady = useCameraStore((s) => s.bridge.state === 'ready')
  const [cams, setCams] = useState<UsbCameraInfo[]>([])
  const load = useCallback(async () => {
    try {
      setCams(await bridgeClient.usbCameras())
    } catch {
      setCams([])
    }
  }, [])

  useEffect(() => {
    if (!bridgeReady) return
    void load()
    const t = setInterval(() => void load(), 3000)
    return () => clearInterval(t)
  }, [bridgeReady, load])
  return { cams: bridgeReady ? cams : [], reload: load }
}

export function UsbSetup(props: { cams: UsbCameraInfo[]; reload: () => Promise<void> }): ReactNode {
  const { cams, reload: load } = props
  const [busy, setBusy] = useState<string | null>(null)

  const run = async (cam: UsbCameraInfo, action: 'switch' | 'restore'): Promise<void> => {
    setBusy(cam.instanceId)
    try {
      if (action === 'restore' && useCameraStore.getState().connected?.driver === 'gphoto2') await cameraActions.disconnect()
      await bridgeClient.usbSetup(action, cam.instanceId)
      toast(action === 'switch' ? `${cam.name} is set up — connecting…` : `${cam.name} is back on Windows' camera driver`)
      if (action === 'switch') {
        const gp = (): boolean => useCameraStore.getState().cameras.some((c) => c.driver === 'gphoto2')
        await refreshUntil(gp)
        const first = useCameraStore.getState().cameras.find((c) => c.driver === 'gphoto2')
        if (first && !useCameraStore.getState().connected) await cameraActions.connect(first.id)
        else if (!first) toast('Set up done. If the camera doesn’t appear, switch it off and on again.')
      } else {
        await refreshUntil(() => false, 4000)
      }
    } catch (e) {
      toast(e instanceof Error ? e.message.replace(/^Camera bridge: /, '') : String(e), 'error')
    } finally {
      setBusy(null)
      void load()
    }
  }

  if (!cams.length) return null
  const needs = cams.filter((c) => !c.usbAccessible)
  const ready = cams.filter((c) => c.usbAccessible)

  return (
    <div className="cam-usb">
      {needs.map((c) => (
        <div key={c.instanceId} className="cam-usb-card">
          <div>
            <b>{c.name}</b> is plugged in but uses Windows’ own camera driver, so Mrow can’t control it yet.
          </div>
          <div className="dim">
            One-time setup: Windows will ask for permission. Windows Photos and Canon EOS Utility won’t see the camera until you restore its
            driver (here, anytime).
          </div>
          <Button size="sm" variant="primary" disabled={busy !== null} onClick={() => void run(c, 'switch')}>
            {busy === c.instanceId ? 'Setting up… (approve the Windows prompt)' : 'Set up camera'}
          </Button>
        </div>
      ))}
      {ready.map((c) => (
        <div key={c.instanceId} className="cam-usb-row">
          <span className="dim" title={`${c.instanceId} · driver: ${c.service}`}>
            {c.name}: set up for Mrow
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy !== null}
            title="Put Windows' own camera driver back (for Photos, Explorer, EOS Utility). You can set it up again later."
            onClick={() => {
              if (confirm(`Restore Windows' camera driver for ${c.name}?\nMrow won't be able to control it until you set it up again.`)) void run(c, 'restore')
            }}
          >
            {busy === c.instanceId ? 'Restoring…' : 'Restore Windows driver'}
          </Button>
        </div>
      ))}
    </div>
  )
}
