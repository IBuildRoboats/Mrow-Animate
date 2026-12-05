/**
 * Camera connection state. The actual driver logic lives in camera/manager.ts.
 */
import { create } from 'zustand'
import type { CameraInfo, CameraProperty } from '@shared/camera'
import type { BridgeStatus } from '@shared/ipc'

export interface CameraState {
  bridge: BridgeStatus
  /** Cameras from all drivers. */
  cameras: CameraInfo[]
  connected: CameraInfo | null
  connecting: boolean
  properties: CameraProperty[]
  liveView: boolean
  /** Camera-side live view zoom currently applied (1 = full frame). */
  lvZoom: number
  lvZoomCenter: { x: number; y: number }
  capturing: boolean
  lastError: string | null
  set(patch: Partial<Omit<CameraState, 'set'>>): void
}

export const useCameraStore = create<CameraState>((set) => ({
  bridge: { state: 'starting' },
  cameras: [],
  connected: null,
  connecting: false,
  properties: [],
  liveView: false,
  lvZoom: 1,
  lvZoomCenter: { x: 0.5, y: 0.5 },
  capturing: false,
  lastError: null,
  set: (patch) => set(patch)
}))
