/**
 * CameraDriver for UVC webcams and HDMI capture cards (getUserMedia, in the renderer).
 *
 * - Live view: requestVideoFrameCallback loop publishing to `liveFrames`. At zoom 1 the <video> element
 *   itself is published; when zoomed, an ImageBitmap of the (digital) crop with header.zoomRect.
 * - Properties: image quality (JPEG q95/q85), resolution (read-only) + whatever MediaTrackCapabilities
 *   the device exposes (exposure, white balance, focus, zoom…), applied best-effort via applyConstraints.
 * - Capture: grabs the current full-res frame → JPEG original + preview + thumb via window.mrow.fs.
 */
import { PROP, type CameraCaps, type CameraInfo, type CameraProperty, type CaptureRequest, type CaptureResult } from '@shared/camera'
import type { CameraDriver, CameraDriverEvent } from './types'
import { liveFrames } from './liveFrames'
import { clampCenter, nearestOption, rangeOptions, zoomCrop } from './propUtils'

const ID_PREFIX = 'webcam:'
const QUALITY: Record<string, { label: string; q: number }> = {
  JPEG_HIGH: { label: 'JPEG High (q95)', q: 0.95 },
  JPEG_MEDIUM: { label: 'JPEG Medium (q85)', q: 0.85 }
}

const BASE_CAPS: CameraCaps = { liveView: true, liveViewZoom: [1, 5, 10], focusDrive: false, capture: true, settings: true }

// Media Capture / Image Capture extensions are not in lib.dom — use loose records.
type Caps = Record<string, unknown>
type Range = { min: number; max: number; step?: number }

function isRange(v: unknown): v is Range {
  return !!v && typeof v === 'object' && typeof (v as Range).min === 'number' && typeof (v as Range).max === 'number'
}

const SHUTTER_SERIES = [
  8000, 4000, 2000, 1000, 500, 250, 125, 60, 30, 15, 8, 4, 2, 1
] // denominators: 1/8000 … 1 s
const ISO_SERIES = [50, 100, 200, 400, 800, 1600, 3200, 6400, 12800]

/** Description of a track-capability-backed property. */
interface MappedProp {
  id: string
  label: string
  group: CameraProperty['group']
  /** Constraint name in MediaTrackConstraints. */
  key: string
  options: { value: string; label: string }[]
  numeric: boolean
  /** Constraints that must be applied together (e.g. exposureMode manual before exposureTime). */
  companion?: Record<string, string>
}

function modeLabel(m: string): string {
  return m === 'continuous' ? 'Auto' : m === 'single-shot' ? 'Single-shot' : m === 'manual' ? 'Manual' : m === 'none' ? 'Off' : m
}

function mapCapabilities(c: Caps): MappedProp[] {
  const out: MappedProp[] = []
  const modes = (key: string, id: string, label: string, group: MappedProp['group'], wbKelvin = false): void => {
    const v = c[key]
    if (!Array.isArray(v) || v.length < 2) return
    out.push({
      id,
      label,
      group,
      key,
      numeric: false,
      options: v.map((m: string) => ({ value: m, label: wbKelvin && m === 'manual' ? 'Kelvin' : modeLabel(m) }))
    })
  }
  const range = (
    key: string,
    id: string,
    label: string,
    group: MappedProp['group'],
    companion?: Record<string, string>,
    fmt?: (v: number) => string,
    maxCount = 60
  ): void => {
    const r = c[key]
    if (!isRange(r) || r.max <= r.min) return
    out.push({ id, label, group, key, numeric: true, companion, options: rangeOptions(r.min, r.max, r.step ?? 0, maxCount, fmt) })
  }

  modes('exposureMode', 'exposureMode', 'Exposure mode', 'exposure')
  // exposureTime is in units of 100 µs.
  const et = c.exposureTime
  if (isRange(et) && et.max > et.min) {
    const opts = SHUTTER_SERIES.map((d) => ({ v: 10000 / d, label: d === 1 ? '1"' : `1/${d}` }))
      .filter((o) => o.v >= et.min && o.v <= et.max)
      .map((o) => ({ value: String(Math.round(o.v * 100) / 100), label: o.label }))
    out.push({
      id: PROP.shutter,
      label: 'Shutter',
      group: 'exposure',
      key: 'exposureTime',
      numeric: true,
      companion: { exposureMode: 'manual' },
      options: opts.length >= 2 ? opts : rangeOptions(et.min, et.max, et.step ?? 0, 40, (v) => `${(v / 10).toFixed(1)} ms`)
    })
  }
  const iso = c.iso
  if (isRange(iso) && iso.max > iso.min) {
    const opts = ISO_SERIES.filter((v) => v >= iso.min && v <= iso.max).map((v) => ({ value: String(v), label: String(v) }))
    out.push({
      id: PROP.iso,
      label: 'ISO',
      group: 'exposure',
      key: 'iso',
      numeric: true,
      companion: { exposureMode: 'manual' },
      options: opts.length >= 2 ? opts : rangeOptions(iso.min, iso.max, iso.step ?? 0, 20)
    })
  }
  range('exposureCompensation', PROP.exposureComp, 'Exposure comp.', 'exposure', undefined, (v) => (v > 0 ? `+${v}` : String(v)), 25)
  modes('whiteBalanceMode', PROP.whiteBalance, 'White balance', 'exposure', true)
  const ct = c.colorTemperature
  if (isRange(ct) && ct.max > ct.min) {
    out.push({
      id: PROP.colorTemp,
      label: 'Color temp.',
      group: 'exposure',
      key: 'colorTemperature',
      numeric: true,
      companion: { whiteBalanceMode: 'manual' },
      options: rangeOptions(ct.min, ct.max, Math.max(ct.step ?? 0, 100), 80, (v) => `${v}K`)
    })
  }
  modes('focusMode', PROP.afMode, 'Focus mode', 'focus')
  range('focusDistance', 'focusDistance', 'Focus distance', 'focus', { focusMode: 'manual' })
  range('zoom', 'zoom', 'Zoom', 'other')
  range('brightness', 'brightness', 'Brightness', 'image')
  range('contrast', 'contrast', 'Contrast', 'image')
  range('saturation', 'saturation', 'Saturation', 'image')
  range('sharpness', 'sharpness', 'Sharpness', 'image')
  return out
}

class WebcamDriver implements CameraDriver {
  readonly name = 'Webcams & capture cards'
  private handlers = new Set<(e: CameraDriverEvent) => void>()
  private stream: MediaStream | null = null
  private track: MediaStreamTrack | null = null
  private video: HTMLVideoElement | null = null
  private info: CameraInfo | null = null
  private mapped: MappedProp[] = []
  private quality = 'JPEG_HIGH'
  private zoom = 1
  private center = { x: 0.5, y: 0.5 }
  private lvRunning = false
  private lvHandle: number | null = null
  private cropPending = false
  private lastCameras: string = ''
  private deviceListener: (() => void) | null = null

  available(): boolean {
    return typeof navigator !== 'undefined' && !!navigator.mediaDevices?.enumerateDevices
  }

  private emit(e: CameraDriverEvent): void {
    for (const h of this.handlers) h(e)
  }

  on(handler: (e: CameraDriverEvent) => void): () => void {
    this.handlers.add(handler)
    if (!this.deviceListener && this.available()) {
      this.deviceListener = () => {
        void this.listCameras().then((cams) => {
          const key = JSON.stringify(cams.map((c) => [c.id, c.name]))
          if (key === this.lastCameras) return
          this.emit({ type: 'cameraListChanged', cameras: cams })
        })
      }
      navigator.mediaDevices.addEventListener('devicechange', this.deviceListener)
    }
    return () => this.handlers.delete(handler)
  }

  /**
   * Device labels (and sometimes ids) are hidden until the page has had camera access once.
   * Call on a user gesture (Refresh / Connect) — opens and immediately closes a stream.
   */
  async requestPermission(): Promise<void> {
    if (!this.available()) return
    const devs = await navigator.mediaDevices.enumerateDevices()
    const vids = devs.filter((d) => d.kind === 'videoinput')
    if (vids.length === 0 || vids.every((d) => d.label)) return
    if (this.stream) return // already have access through the open camera
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: true })
      s.getTracks().forEach((t) => t.stop())
    } catch {
      /* denied / no device — labels stay generic */
    }
  }

  async listCameras(): Promise<CameraInfo[]> {
    if (!this.available()) return []
    const devs = await navigator.mediaDevices.enumerateDevices()
    let n = 0
    const cams = devs
      .filter((d) => d.kind === 'videoinput')
      .map((d): CameraInfo => {
        n++
        return {
          id: ID_PREFIX + (d.deviceId || `default${n > 1 ? n : ''}`),
          driver: 'webcam',
          name: d.label ? d.label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') : `Webcam ${n}`,
          port: 'USB',
          caps: { ...BASE_CAPS }
        }
      })
    this.lastCameras = JSON.stringify(cams.map((c) => [c.id, c.name]))
    return cams
  }

  async connect(cameraId: string): Promise<CameraInfo> {
    if (!cameraId.startsWith(ID_PREFIX)) throw new Error(`Not a webcam: ${cameraId}`)
    await this.disconnect()
    const deviceId = cameraId.slice(ID_PREFIX.length)
    const video: MediaTrackConstraints = { width: { ideal: 3840 }, height: { ideal: 2160 } }
    if (deviceId && !deviceId.startsWith('default')) video.deviceId = { exact: deviceId }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
    } catch (e) {
      const err = e as DOMException
      if (err?.name === 'NotReadableError') throw new Error('Webcam is in use by another application')
      if (err?.name === 'NotAllowedError') throw new Error('Camera access was denied')
      if (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError') throw new Error('Webcam not found (unplugged?)')
      throw e
    }
    const track = stream.getVideoTracks()[0]
    if (!track) {
      stream.getTracks().forEach((t) => t.stop())
      throw new Error('Webcam delivered no video track')
    }
    const el = document.createElement('video')
    el.muted = true
    el.playsInline = true
    el.autoplay = true
    // Kept in the viewport (but invisible) so Chromium keeps decoding and firing frame callbacks.
    el.setAttribute('data-mrow-webcam', '')
    Object.assign(el.style, {
      position: 'fixed',
      left: '0',
      top: '0',
      width: '2px',
      height: '2px',
      opacity: '0.01',
      pointerEvents: 'none',
      zIndex: '-1'
    })
    document.body.appendChild(el)
    el.srcObject = stream
    try {
      await el.play()
      if (!el.videoWidth) {
        await new Promise<void>((res) => {
          const t = setTimeout(res, 3000)
          el.addEventListener('loadedmetadata', () => (clearTimeout(t), res()), { once: true })
        })
      }
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop())
      el.remove()
      throw e
    }

    this.stream = stream
    this.track = track
    this.video = el
    this.zoom = 1
    this.center = { x: 0.5, y: 0.5 }
    const caps = (typeof track.getCapabilities === 'function' ? track.getCapabilities() : {}) as Caps
    this.mapped = mapCapabilities(caps)
    track.addEventListener('ended', () => {
      if (this.track !== track) return
      void this.disconnect().then(() =>
        this.emit({ type: 'disconnected', cameraId, reason: 'Webcam stream ended (unplugged?)' })
      )
    })
    this.info = {
      id: cameraId,
      driver: 'webcam',
      name: track.label?.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '') || 'Webcam',
      port: 'USB',
      caps: {
        ...BASE_CAPS,
        focusDrive: this.mapped.some((m) => m.key === 'focusDistance'),
        focusPoint: autoFocusMode(caps) != null && supportsPointsOfInterest(track)
      }
    }
    return this.info
  }

  async disconnect(): Promise<void> {
    this.stopLoop()
    this.stream?.getTracks().forEach((t) => t.stop())
    if (this.video) {
      this.video.srcObject = null
      this.video.remove()
      if (liveFrames.latest()?.image === this.video) liveFrames.clear()
    }
    this.stream = null
    this.track = null
    this.video = null
    this.info = null
    this.mapped = []
  }

  private requireTrack(): MediaStreamTrack {
    if (!this.track || !this.video) throw new Error('Webcam not connected')
    return this.track
  }

  private trackSettings(): Record<string, unknown> {
    return (this.track?.getSettings() ?? {}) as Record<string, unknown>
  }

  private buildProp(m: MappedProp, settings: Record<string, unknown>): CameraProperty {
    const raw = settings[m.key]
    let value = raw == null ? '' : String(raw)
    if (m.numeric && typeof raw === 'number') value = nearestOption(m.options, raw) ?? String(raw)
    return { id: m.id, label: m.label, group: m.group, value, options: m.options, readonly: false }
  }

  async getProperties(): Promise<CameraProperty[]> {
    this.requireTrack()
    const s = this.trackSettings()
    const w = this.video?.videoWidth || Number(s.width) || 0
    const h = this.video?.videoHeight || Number(s.height) || 0
    const props: CameraProperty[] = [
      {
        id: PROP.quality,
        label: 'Image quality',
        group: 'image',
        value: this.quality,
        options: Object.entries(QUALITY).map(([value, q]) => ({ value, label: q.label })),
        readonly: false
      },
      { id: 'resolution', label: 'Resolution', group: 'image', value: `${w}×${h}`, options: [], readonly: true }
    ]
    for (const m of this.mapped) props.push(this.buildProp(m, s))
    return props
  }

  async setProperty(id: string, value: string): Promise<CameraProperty> {
    const track = this.requireTrack()
    if (id === PROP.quality) {
      if (!QUALITY[value]) throw new Error(`Unsupported quality: ${value}`)
      this.quality = value
      return (await this.getProperties()).find((p) => p.id === id)!
    }
    const m = this.mapped.find((x) => x.id === id)
    if (!m) throw new Error(`Unknown webcam setting: ${id}`)
    const c: Record<string, unknown> = { ...(m.companion ?? {}) }
    c[m.key] = m.numeric ? Number(value) : value
    await track.applyConstraints({ advanced: [c as MediaTrackConstraintSet] })
    const s = this.trackSettings()
    // Companion mode changes (e.g. exposureMode → manual) are visible to the UI as property changes.
    for (const other of this.mapped) {
      if (other !== m && m.companion && other.key in m.companion) this.emit({ type: 'propertyChanged', property: this.buildProp(other, s) })
    }
    return this.buildProp(m, s)
  }

  async startLiveView(): Promise<void> {
    const video = this.video
    if (!video) throw new Error('Webcam not connected')
    if (this.lvRunning) return
    this.lvRunning = true
    const hasRvfc = 'requestVideoFrameCallback' in HTMLVideoElement.prototype
    const tick = (): void => {
      if (!this.lvRunning || this.video !== video) return
      this.publishFrame(video)
      this.lvHandle = hasRvfc ? video.requestVideoFrameCallback(tick) : requestAnimationFrame(tick)
    }
    tick()
  }

  private stopLoop(): void {
    this.lvRunning = false
    if (this.lvHandle != null && this.video) {
      if ('cancelVideoFrameCallback' in this.video) this.video.cancelVideoFrameCallback(this.lvHandle)
      cancelAnimationFrame(this.lvHandle)
    }
    this.lvHandle = null
  }

  private publishFrame(video: HTMLVideoElement): void {
    const w = video.videoWidth
    const h = video.videoHeight
    if (!w || !h) return
    if (this.zoom <= 1) {
      liveFrames.publish(video, { w, h, zoom: 1 })
      return
    }
    if (this.cropPending) return
    const zoom = this.zoom
    const { sx, sy, sw, sh } = zoomCrop(w, h, zoom, this.center)
    this.cropPending = true
    createImageBitmap(video, sx, sy, sw, sh)
      .then((bmp) => {
        if (!this.lvRunning || this.video !== video || this.zoom !== zoom) {
          bmp.close()
          return
        }
        liveFrames.publish(bmp, { w: sw, h: sh, zoom, zoomRect: { x: sx / w, y: sy / h, w: sw / w, h: sh / h } })
      })
      .catch(() => {})
      .finally(() => {
        this.cropPending = false
      })
  }

  async stopLiveView(): Promise<void> {
    this.stopLoop()
  }

  async setLiveViewZoom(zoom: number, center: { x: number; y: number }): Promise<void> {
    this.zoom = Math.max(1, zoom)
    this.center = clampCenter(center, this.zoom)
  }

  async driveFocus(step: number): Promise<void> {
    const m = this.mapped.find((x) => x.key === 'focusDistance')
    if (!m) throw new Error('This webcam has no manual focus control')
    const track = this.requireTrack()
    const cur = Number(this.trackSettings().focusDistance)
    const i = Math.max(0, m.options.findIndex((o) => o.value === nearestOption(m.options, cur)))
    const size = Math.abs(step) === 3 ? 10 : Math.abs(step) === 2 ? 3 : 1
    // Negative steps = nearer = smaller focus distance.
    const next = m.options[Math.max(0, Math.min(m.options.length - 1, i + Math.sign(step) * size))]
    await track.applyConstraints({ advanced: [{ focusMode: 'manual', focusDistance: Number(next.value) } as MediaTrackConstraintSet] })
    this.emit({ type: 'propertyChanged', property: this.buildProp(m, this.trackSettings()) })
  }

  async autoFocus(point?: { x: number; y: number }): Promise<void> {
    const track = this.requireTrack()
    const mode = autoFocusMode((track.getCapabilities?.() ?? {}) as Caps)
    if (!mode) throw new Error('This webcam has no autofocus control')
    if (point && supportsPointsOfInterest(track)) {
      // Points of interest are normalized on the full (uncropped) frame, same as `point`.
      const poi = { x: clamp01(point.x), y: clamp01(point.y) }
      try {
        await track.applyConstraints({
          advanced: [{ pointsOfInterest: [poi], focusMode: mode } as unknown as MediaTrackConstraintSet]
        })
        return
      } catch (e) {
        console.warn('[webcam] pointsOfInterest refused; autofocusing without a point', e)
      }
    }
    // No point support: plain AF (the webcam picks its own area; caps.focusPoint is false for it).
    await track.applyConstraints({ advanced: [{ focusMode: mode } as MediaTrackConstraintSet] })
  }

  async capture(req: CaptureRequest): Promise<CaptureResult> {
    const video = this.video
    if (!video || !this.track) throw new Error('Webcam not connected')
    const w = video.videoWidth
    const h = video.videoHeight
    if (!w || !h) throw new Error('Webcam has no frame yet')
    const q = QUALITY[this.quality]?.q ?? 0.95

    const full = new OffscreenCanvas(w, h)
    full.getContext('2d')!.drawImage(video, 0, 0, w, h)
    const settings: Record<string, string> = {}
    for (const p of await this.getProperties()) settings[p.id] = p.value

    const file = `${req.dir.replace(/[\\/]+$/, '')}/${req.baseName}.jpg`
    const original = await full.convertToBlob({ type: 'image/jpeg', quality: q })
    await window.mrow.fs.writeFile(file, await original.arrayBuffer())
    await window.mrow.fs.writeFile(req.previewPath, await scaledJpeg(full, 1920, 0.85))
    await window.mrow.fs.writeFile(req.thumbPath, await scaledJpeg(full, 320, 0.8))
    return { file, previewPath: req.previewPath, thumbPath: req.thumbPath, width: w, height: h, settings }
  }
}

/** The AF mode to trigger a one-off autofocus with, if the webcam has one. */
function autoFocusMode(caps: Caps): 'single-shot' | 'continuous' | null {
  const modes = caps.focusMode
  if (!Array.isArray(modes)) return null
  return modes.includes('single-shot') ? 'single-shot' : modes.includes('continuous') ? 'continuous' : null
}

/** Chromium reports `pointsOfInterest` in the track settings / capabilities only when the device supports it. */
function supportsPointsOfInterest(track: MediaStreamTrack): boolean {
  try {
    const supported = navigator.mediaDevices.getSupportedConstraints() as Record<string, unknown>
    if (!supported.pointsOfInterest) return false
    const caps = (track.getCapabilities?.() ?? {}) as Caps
    const settings = track.getSettings() as Record<string, unknown>
    return 'pointsOfInterest' in caps || 'pointsOfInterest' in settings
  } catch {
    return false
  }
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.5
}

async function scaledJpeg(src: OffscreenCanvas, longEdge: number, quality: number): Promise<ArrayBuffer> {
  const s = Math.min(1, longEdge / Math.max(src.width, src.height))
  const w = Math.max(1, Math.round(src.width * s))
  const h = Math.max(1, Math.round(src.height * s))
  const c = new OffscreenCanvas(w, h)
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  const blob = await c.convertToBlob({ type: 'image/jpeg', quality })
  return blob.arrayBuffer()
}

export const webcamDriver = new WebcamDriver()
