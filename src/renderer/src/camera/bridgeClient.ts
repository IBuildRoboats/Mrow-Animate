/**
 * CameraDriver implementation that talks to the .NET camera bridge over WebSocket.
 * STUB — replaced by the bridge work. Must keep exporting `bridgeDriver`.
 */
import type { CameraDriver } from './types'

const notReady = (): Promise<never> => Promise.reject(new Error('Camera bridge not available'))

export const bridgeDriver: CameraDriver = {
  name: 'Camera bridge',
  available: () => false,
  listCameras: async () => [],
  connect: notReady,
  disconnect: async () => {},
  getProperties: async () => [],
  setProperty: notReady,
  startLiveView: notReady,
  stopLiveView: async () => {},
  setLiveViewZoom: notReady,
  driveFocus: notReady,
  autoFocus: notReady,
  capture: notReady,
  on: () => () => {}
}
