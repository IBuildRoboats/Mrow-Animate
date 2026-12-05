/**
 * Camera manager: owns the drivers, the connected camera and all camera commands.
 * UI code calls `cameraActions.*` and reads `useCameraStore`. Never call drivers directly from panels.
 *
 * STUB — implemented by the camera UI work. The exported API below is the contract other panels use.
 */
import type { CameraInfo } from '@shared/camera'
import type { CameraDriver } from './types'

export const cameraActions = {
  /** Re-enumerate cameras from all drivers. */
  async refresh(): Promise<CameraInfo[]> {
    return []
  },
  async connect(_cameraId: string): Promise<void> {},
  async disconnect(): Promise<void> {},
  async setProperty(_id: string, _value: string): Promise<void> {},
  /** zoom: 1 (fit) | 5 | 10. center: normalized point on the full frame. Updates cameraStore.lvZoom/lvZoomCenter. */
  async setZoom(_zoom: number, _center?: { x: number; y: number }): Promise<void> {},
  /** step: -3..-1 near (large..small), 1..3 far. */
  async driveFocus(_step: number): Promise<void> {},
  async autoFocus(): Promise<void> {},
  /** The driver of the connected camera (null when disconnected). */
  driver(): CameraDriver | null {
    return null
  }
}
