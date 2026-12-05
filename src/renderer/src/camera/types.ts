import type {
  CameraInfo,
  CameraProperty,
  CaptureRequest,
  CaptureResult,
  LiveViewFrameHeader
} from '@shared/camera'

/**
 * A source of cameras. Two implementations:
 *  - BridgeDriver (camera/bridgeClient.ts): talks to the .NET bridge (Canon EDSDK, simulated, later Nikon/Sony/gphoto2)
 *  - WebcamDriver (camera/webcamDriver.ts): getUserMedia webcams / HDMI capture cards, in-renderer
 * Both feed live frames into `liveFrames` (camera/liveFrames.ts).
 */
export interface CameraDriver {
  readonly name: string
  /** True when the driver can currently be used (bridge connected, mediaDevices available…). */
  available(): boolean
  listCameras(): Promise<CameraInfo[]>
  connect(cameraId: string): Promise<CameraInfo>
  disconnect(): Promise<void>
  getProperties(): Promise<CameraProperty[]>
  setProperty(id: string, value: string): Promise<CameraProperty>
  startLiveView(): Promise<void>
  stopLiveView(): Promise<void>
  setLiveViewZoom(zoom: number, center: { x: number; y: number }): Promise<void>
  driveFocus(step: number): Promise<void>
  /** Runs AF once; `point` (normalized, full frame) first moves the AF frame there when the camera can. */
  autoFocus(point?: { x: number; y: number }): Promise<void>
  capture(req: CaptureRequest): Promise<CaptureResult>
  /** Subscribe to driver events (property changes, disconnects, camera list changes). */
  on(handler: (e: CameraDriverEvent) => void): () => void
}

export type CameraDriverEvent =
  | { type: 'cameraListChanged'; cameras: CameraInfo[] }
  | { type: 'disconnected'; cameraId: string; reason: string }
  | { type: 'propertyChanged'; property: CameraProperty }
  | { type: 'error'; message: string }

/** A decoded live view frame. `image` is owned by the bus; consumers must not close it. */
export interface LiveFrame {
  image: ImageBitmap | HTMLVideoElement
  header: LiveViewFrameHeader
  /** performance.now() when received. */
  t: number
  seq: number
}
