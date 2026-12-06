/**
 * CameraDriver implementation that talks to the .NET camera bridge (bridge/MrowBridge) over WebSocket.
 *
 * Wire protocol (SPEC.md "Camera bridge protocol", src/shared/camera.ts):
 *  - text: requests {id, method, params} → {id, result} | {id, error:{message}}; events {event, data}
 *  - binary: live view frames [u8 type=1][u32 LE headerLen][header JSON][JPEG bytes]
 *
 * Connection info comes from the main process (window.mrow.bridge). When the bridge restarts it gets a new
 * port/token; we reconnect automatically. Socket loss while a camera is connected is reported as a
 * 'disconnected' event (the bridge closes the camera session when its client goes away).
 */
import {
  LIVE_VIEW_MSG_TYPE,
  type BridgeEvents,
  type BridgeMethod,
  type BridgeMethods,
  type CameraInfo,
  type LiveViewFrameHeader,
  type UsbCameraInfo
} from '@shared/camera'
import type { BridgeConnection, BridgeStatus } from '@shared/ipc'
import { liveFrames } from './liveFrames'
import type { CameraDriver, CameraDriverEvent } from './types'

const CALL_TIMEOUT_MS = 10_000
const CAPTURE_TIMEOUT_MS = 60_000
/** usbSetup waits on a UAC prompt and a driver install. */
const USB_SETUP_TIMEOUT_MS = 180_000
const RECONNECT_MIN_MS = 500
const RECONNECT_MAX_MS = 5_000

interface Pending {
  resolve: (v: unknown) => void
  reject: (e: Error) => void
  timer: ReturnType<typeof setTimeout>
  method: string
}

type Handler = (e: CameraDriverEvent) => void

class BridgeClient implements CameraDriver {
  readonly name = 'Camera bridge'

  private ws: WebSocket | null = null
  private conn: BridgeConnection | null = null
  private nextId = 1
  private pending = new Map<number, Pending>()
  private handlers = new Set<Handler>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private reconnectDelay = RECONNECT_MIN_MS
  private started = false
  private connectedCameraId: string | null = null
  private openWaiters: Array<() => void> = []

  // Live view decode: one decode in flight, newest frame waiting (older ones dropped).
  private decoding = false
  private queuedFrame: { header: LiveViewFrameHeader; jpeg: Uint8Array<ArrayBuffer> } | null = null
  /** Bumped on stopLiveView/disconnect so in-flight decodes don't publish stale frames. */
  private lvGeneration = 0

  /** Lazily hooks into the main-process bridge status. Safe to call many times. */
  private start(): void {
    if (this.started) return
    this.started = true
    const api = typeof window !== 'undefined' ? window.mrow?.bridge : undefined
    if (!api) return
    api.onStatus((s) => this.onStatus(s))
    void api.status().then(
      (s) => this.onStatus(s),
      () => {}
    )
  }

  private onStatus(s: BridgeStatus): void {
    const next = s.state === 'ready' && s.connection ? s.connection : null
    const same = next && this.conn && next.port === this.conn.port && next.token === this.conn.token
    if (same) return
    this.conn = next
    this.reconnectDelay = RECONNECT_MIN_MS
    this.closeSocket('Camera bridge restarted')
    if (next) this.open()
  }

  private open(): void {
    if (!this.conn || this.ws) return
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    const { port, token } = this.conn
    let ws: WebSocket
    try {
      ws = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`)
    } catch {
      this.scheduleReconnect()
      return
    }
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => {
      if (this.ws !== ws) return
      this.reconnectDelay = RECONNECT_MIN_MS
      const waiters = this.openWaiters
      this.openWaiters = []
      for (const w of waiters) w()
      // Cameras may have appeared while we were away.
      void this.call('listCameras', {}).then(
        (cameras) => this.emit({ type: 'cameraListChanged', cameras }),
        () => {}
      )
    }
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return
      if (typeof ev.data === 'string') this.onText(ev.data)
      else if (ev.data instanceof ArrayBuffer) this.onBinary(ev.data)
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.ws = null
      this.failAll('Camera bridge connection lost')
      this.dropCamera('Camera bridge connection lost')
      this.scheduleReconnect()
    }
    ws.onerror = () => {
      // onclose follows; nothing else to do.
    }
  }

  private scheduleReconnect(): void {
    if (!this.conn || this.reconnectTimer) return
    const delay = this.reconnectDelay
    this.reconnectDelay = Math.min(RECONNECT_MAX_MS, this.reconnectDelay * 2)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.open()
    }, delay)
  }

  private closeSocket(reason: string): void {
    const ws = this.ws
    this.ws = null
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null
      try {
        ws.close()
      } catch {
        /* ignore */
      }
    }
    this.failAll(reason)
    this.dropCamera(reason)
  }

  private failAll(reason: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer)
      p.reject(new Error(reason))
    }
    this.pending.clear()
  }

  private dropCamera(reason: string): void {
    this.lvGeneration++
    this.queuedFrame = null
    const id = this.connectedCameraId
    this.connectedCameraId = null
    if (id) this.emit({ type: 'disconnected', cameraId: id, reason })
  }

  private emit(e: CameraDriverEvent): void {
    for (const h of [...this.handlers]) {
      try {
        h(e)
      } catch (err) {
        console.error('[bridge] event handler failed', err)
      }
    }
  }

  // ------------------------------------------------------------------ messages

  private onText(text: string): void {
    let msg: { id?: number; result?: unknown; error?: { message?: string }; event?: string; data?: unknown }
    try {
      msg = JSON.parse(text)
    } catch {
      console.warn('[bridge] bad message', text.slice(0, 200))
      return
    }
    if (typeof msg.id === 'number') {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      clearTimeout(p.timer)
      if (msg.error) p.reject(new Error(msg.error.message || `${p.method} failed`))
      else p.resolve(msg.result ?? null)
      return
    }
    if (msg.event) this.onEvent(msg.event as keyof BridgeEvents, msg.data)
  }

  private onEvent(name: keyof BridgeEvents, data: unknown): void {
    switch (name) {
      case 'cameraListChanged':
        this.emit({ type: 'cameraListChanged', cameras: data as BridgeEvents['cameraListChanged'] })
        break
      case 'disconnected': {
        const d = data as BridgeEvents['disconnected']
        if (d.cameraId === this.connectedCameraId) {
          this.connectedCameraId = null
          this.lvGeneration++
          this.queuedFrame = null
        }
        this.emit({ type: 'disconnected', cameraId: d.cameraId, reason: d.reason })
        break
      }
      case 'propertyChanged':
        this.emit({ type: 'propertyChanged', property: data as BridgeEvents['propertyChanged'] })
        break
      case 'error':
        this.emit({ type: 'error', message: (data as BridgeEvents['error']).message })
        break
    }
  }

  private onBinary(buf: ArrayBuffer): void {
    if (buf.byteLength < 5) return
    const dv = new DataView(buf)
    if (dv.getUint8(0) !== LIVE_VIEW_MSG_TYPE) return
    const headerLen = dv.getUint32(1, true)
    if (5 + headerLen > buf.byteLength) return
    let header: LiveViewFrameHeader
    try {
      header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 5, headerLen)))
    } catch {
      return
    }
    const jpeg = new Uint8Array(buf, 5 + headerLen)
    if (this.decoding) {
      this.queuedFrame = { header, jpeg } // replaces any older waiting frame
      return
    }
    void this.decode(header, jpeg)
  }

  private async decode(header: LiveViewFrameHeader, jpeg: Uint8Array<ArrayBuffer>): Promise<void> {
    this.decoding = true
    const gen = this.lvGeneration
    try {
      const bitmap = await createImageBitmap(new Blob([jpeg], { type: 'image/jpeg' }))
      if (gen === this.lvGeneration) liveFrames.publish(bitmap, header)
      else bitmap.close()
    } catch (err) {
      console.warn('[bridge] live view frame decode failed', err)
    } finally {
      this.decoding = false
      const next = this.queuedFrame
      this.queuedFrame = null
      if (next) void this.decode(next.header, next.jpeg)
    }
  }

  // ------------------------------------------------------------------ RPC

  /** Waits briefly for the socket to open (e.g. right after app start or a bridge restart). */
  private waitOpen(timeoutMs: number): Promise<void> {
    this.start()
    if (this.ws?.readyState === WebSocket.OPEN) return Promise.resolve()
    if (!this.conn) return Promise.reject(new Error('Camera bridge not available'))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.openWaiters = this.openWaiters.filter((w) => w !== done)
        reject(new Error('Camera bridge not connected'))
      }, timeoutMs)
      const done = (): void => {
        clearTimeout(timer)
        resolve()
      }
      this.openWaiters.push(done)
    })
  }

  private async call<M extends BridgeMethod>(method: M, params: BridgeMethods[M]['params']): Promise<BridgeMethods[M]['result']> {
    await this.waitOpen(3000)
    const ws = this.ws
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error('Camera bridge not connected')
    const id = this.nextId++
    const timeoutMs = method === 'capture' ? CAPTURE_TIMEOUT_MS : method === 'usbSetup' ? USB_SETUP_TIMEOUT_MS : CALL_TIMEOUT_MS
    return new Promise<BridgeMethods[M]['result']>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`Camera bridge: ${method} timed out after ${timeoutMs / 1000}s`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer, method })
      try {
        ws.send(JSON.stringify({ id, method, params }))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  // ------------------------------------------------------------------ CameraDriver

  available(): boolean {
    this.start()
    return this.ws?.readyState === WebSocket.OPEN
  }

  async listCameras(): Promise<CameraInfo[]> {
    this.start()
    if (!this.conn) return []
    return this.call('listCameras', {})
  }

  async connect(cameraId: string): Promise<CameraInfo> {
    const info = await this.call('connect', { cameraId })
    this.connectedCameraId = info.id
    return info
  }

  async disconnect(): Promise<void> {
    this.lvGeneration++
    this.queuedFrame = null
    this.connectedCameraId = null
    if (!this.available()) return
    await this.call('disconnect', {})
  }

  getProperties(): ReturnType<CameraDriver['getProperties']> {
    return this.call('getProperties', {})
  }

  setProperty(id: string, value: string): ReturnType<CameraDriver['setProperty']> {
    return this.call('setProperty', { id, value })
  }

  async startLiveView(): Promise<void> {
    this.lvGeneration++
    await this.call('startLiveView', {})
  }

  async stopLiveView(): Promise<void> {
    this.lvGeneration++
    this.queuedFrame = null
    if (!this.available()) return
    await this.call('stopLiveView', {})
    // Frames that arrived before the camera stopped may still be decoding: drop those too.
    this.lvGeneration++
    this.queuedFrame = null
  }

  async setLiveViewZoom(zoom: number, center: { x: number; y: number }): Promise<void> {
    await this.call('setLiveViewZoom', { zoom, center })
  }

  async driveFocus(step: number): Promise<void> {
    await this.call('driveFocus', { step })
  }

  async autoFocus(point?: { x: number; y: number }): Promise<void> {
    await this.call('autoFocus', point ? { point: { x: point.x, y: point.y } } : {})
  }

  capture(req: Parameters<CameraDriver['capture']>[0]): ReturnType<CameraDriver['capture']> {
    return this.call('capture', req)
  }

  // ------------------------------------------------------------------ Windows USB driver setup

  async usbCameras(): Promise<UsbCameraInfo[]> {
    this.start()
    if (!this.conn) return []
    return this.call('usbCameras', {})
  }

  usbSetup(action: 'switch' | 'restore', instanceId: string): Promise<{ message: string }> {
    return this.call('usbSetup', { action, instanceId })
  }

  on(handler: Handler): () => void {
    this.start()
    this.handlers.add(handler)
    return () => {
      this.handlers.delete(handler)
    }
  }
}

export const bridgeClient = new BridgeClient()
export const bridgeDriver: CameraDriver = bridgeClient
