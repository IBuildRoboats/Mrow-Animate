/**
 * Camera abstraction shared by the renderer and the camera bridge protocol.
 * See SPEC.md "Camera bridge protocol" for the wire format.
 */

export type CameraDriverKind = 'canon-edsdk' | 'simulated' | 'webcam' | 'gphoto2' | 'nikon' | 'sony'

export interface CameraInfo {
  /** Stable id unique within the bridge session (e.g. "canon:0", "sim:0", or a webcam deviceId). */
  id: string
  driver: CameraDriverKind
  name: string
  port: string
  /** What this camera can do. Drives which UI controls are enabled. */
  caps: CameraCaps
}

export interface CameraCaps {
  liveView: boolean
  /** Camera-side live view zoom (sensor crop), e.g. [1, 5, 10]. */
  liveViewZoom: number[]
  focusDrive: boolean
  /** Can write captures directly to disk (vs. grabbing a frame). */
  capture: boolean
  settings: boolean
  /** autoFocus accepts a point: the camera moves its live view AF frame there first. */
  focusPoint?: boolean
}

export type PropertyGroup = 'exposure' | 'image' | 'focus' | 'drive' | 'other'

/** Well-known property ids so the UI can place the important ones up front. */
export const PROP = {
  iso: 'iso',
  aperture: 'aperture',
  shutter: 'shutter',
  whiteBalance: 'whiteBalance',
  colorTemp: 'colorTemp',
  quality: 'imageQuality',
  pictureStyle: 'pictureStyle',
  exposureComp: 'exposureComp',
  driveMode: 'driveMode',
  afMode: 'afMode',
  meteringMode: 'meteringMode',
  /**
   * Read-only battery level, shown in the Camera panel header (not in the settings list). Value: "75%", "AC",
   * or a camera word such as "Low" / "Half" (gphoto2 on some bodies). Bridges re-read it about once a minute and
   * after captures and push `propertyChanged` when it changes. Absent = camera doesn't report a battery.
   */
  batteryLevel: 'batteryLevel'
} as const

export interface CameraProperty {
  id: string
  label: string
  group: PropertyGroup
  /** Current value (opaque string understood by the driver). */
  value: string
  /** Allowed values; empty = read-only or free value. */
  options: { value: string; label: string }[]
  readonly: boolean
}

export interface LiveViewFrameHeader {
  w: number
  h: number
  zoom: number
  /** Visible area of the full sensor, normalized, when zoomed. */
  zoomRect?: { x: number; y: number; w: number; h: number }
}

export interface CaptureRequest {
  /** Absolute directory to save the original into. */
  dir: string
  /** File name without extension; driver appends the right extension (.CR3, .JPG, ...). */
  baseName: string
  /** Absolute path where the bridge must write the ~1920px JPEG preview. */
  previewPath: string
  /** Absolute path where the bridge must write the ~320px JPEG thumbnail. */
  thumbPath: string
}

export interface CaptureResult {
  /** Absolute path of the original file written. */
  file: string
  previewPath: string
  thumbPath: string
  width: number
  height: number
  /** Property values at capture time. */
  settings: Record<string, string>
}

/** JSON-RPC methods implemented by the bridge. params -> result. */
export interface BridgeMethods {
  listCameras: { params: {}; result: CameraInfo[] }
  connect: { params: { cameraId: string }; result: CameraInfo }
  disconnect: { params: {}; result: null }
  getProperties: { params: {}; result: CameraProperty[] }
  setProperty: { params: { id: string; value: string }; result: CameraProperty }
  startLiveView: { params: {}; result: null }
  stopLiveView: { params: {}; result: null }
  /** zoom = 1 | 5 | 10; center = normalized point on the full frame. */
  setLiveViewZoom: { params: { zoom: number; center: { x: number; y: number } }; result: null }
  /** step: -3..-1 near (large..small), 1..3 far (small..large). */
  driveFocus: { params: { step: number }; result: null }
  /**
   * Run camera autofocus once (if supported). `point` = normalized point on the FULL frame to aim the live view
   * AF frame at first (caps.focusPoint); without it the camera uses its current AF frame.
   */
  autoFocus: { params: { point?: { x: number; y: number } }; result: null }
  capture: { params: CaptureRequest; result: CaptureResult }
  /** Windows: USB cameras (PTP) and whether libgphoto2 can reach them (see UsbCameraInfo). */
  usbCameras: { params: {}; result: UsbCameraInfo[] }
  /**
   * Windows: switch a camera to Microsoft's WinUSB driver so gphoto2 can control it, or restore Windows'
   * own camera driver. Shows one UAC prompt; resolves when done.
   */
  usbSetup: { params: { action: 'switch' | 'restore'; instanceId: string }; result: { message: string } }
}

/** A USB camera seen by Windows. `usbAccessible` false = on Windows' own driver: needs a one-time switch. */
export interface UsbCameraInfo {
  instanceId: string
  name: string
  /** Windows driver service, e.g. "WUDFWpdMtp" (Windows camera driver) or "WinUSB". */
  service: string
  usbAccessible: boolean
}

export type BridgeMethod = keyof BridgeMethods

/** Events pushed by the bridge. */
export interface BridgeEvents {
  cameraListChanged: CameraInfo[]
  disconnected: { cameraId: string; reason: string }
  propertyChanged: CameraProperty
  error: { message: string }
}

export const LIVE_VIEW_MSG_TYPE = 1
