/**
 * Camera manager: owns the drivers, the connected camera and all camera commands.
 * UI code calls `cameraActions.*` and reads `useCameraStore`. Never call drivers directly from panels.
 *
 * Call `initCameras()` once at startup (idempotent; CameraStatus also calls it on mount).
 */
import { create } from 'zustand'
import type { CameraInfo, CameraProperty } from '@shared/camera'
import type { LensSteps } from '@shared/project'
import type { BridgeStatus } from '@shared/ipc'
import type { CameraDriver, CameraDriverEvent } from './types'
import { bridgeDriver } from './bridgeClient'
import { webcamDriver } from './webcamDriver'
import { liveFrames } from './liveFrames'
import { useCameraStore } from '@/state/cameraStore'
import { toast } from '@/state/uiStore'
import { addLensStep, clampCenter, focusSettleMs, homeStepCount, planHomeAndReplay, ZERO_LENS } from './propUtils'

const drivers: CameraDriver[] = [bridgeDriver, webcamDriver]
const LAST_CAMERA_KEY = 'mrow.lastCameraId'
/** "driver|name" of the last camera: finds it again when its id changed (gphoto2 ids hold the USB port). */
const LAST_CAMERA_NAME_KEY = 'mrow.lastCameraName'

/**
 * Lens position tracking for focus drive. Camera SDKs have no absolute focus position, so the lens is homed
 * (driven into the near end stop) and every drive step after that is counted per step size.
 */
interface LensState {
  /** Net drive steps per size since homing (+ = toward far). null = unknown: not homed since connect, or AF used. */
  pos: LensSteps | null
  /** Number of focus commands queued / running (a home / recall sequence counts as one for its whole run). */
  busy: number
  /** Home / recall in progress: other focus drives and AF are refused until it ends. */
  seq: { label: 'Homing' | 'Recalling'; done: number; total: number } | null
  set(patch: Partial<Omit<LensState, 'set'>>): void
}
export const useLensStore = create<LensState>((set) => ({ pos: null, busy: 0, seq: null, set: (p) => set(p) }))

// ---------------------------------------------------------------------------------------------

let current: CameraDriver | null = null
const lists = new Map<CameraDriver, CameraInfo[]>()
const driverOf = new Map<string, CameraDriver>()
let initialized = false
/** Bumped on every connect/disconnect so stale async results are dropped. */
let generation = 0
/** User pressed Disconnect: don't auto-connect again this session (until a manual connect). */
let autoConnectSuppressed = false
let bridgeListedOnce = false
/** Camera id -> time of a failed auto-connect (retried after AUTO_RETRY_MS, e.g. camera was asleep). */
const autoFailed = new Map<string, number>()
const AUTO_RETRY_MS = 10_000

const store = (): ReturnType<typeof useCameraStore.getState> => useCameraStore.getState()

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function fail(context: string, e: unknown): void {
  const msg = `${context}: ${errMsg(e)}`
  console.error('[camera]', msg, e)
  store().set({ lastError: msg })
  toast(msg, 'error')
}

/** Autofocus failures, phrased for animators (the raw camera error goes to the console / lastError). */
function afFailed(e: unknown): void {
  const msg = errMsg(e)
  console.error('[camera] Autofocus:', msg, e)
  store().set({ lastError: `Autofocus: ${msg}` })
  const unsupported = /unknown method|not supported|no autofocus|can't autofocus|can't move its AF point/i.test(msg)
  toast(
    unsupported
      ? /AF point/i.test(msg)
        ? "This camera can't aim autofocus at a point from the app — use Autofocus without a point, or focus by hand"
        : "This camera can't autofocus from the app — set the lens to AF, or focus by hand"
      : `Autofocus didn't lock — check the lens is set to AF and there's enough light and detail there (${msg})`,
    'error'
  )
}

function readLastId(): string | null {
  try {
    return localStorage.getItem(LAST_CAMERA_KEY)
  } catch {
    return null
  }
}

function writeLastId(id: string, info?: CameraInfo): void {
  try {
    localStorage.setItem(LAST_CAMERA_KEY, id)
    if (info) localStorage.setItem(LAST_CAMERA_NAME_KEY, `${info.driver}|${info.name}`)
  } catch {
    /* ignore */
  }
}

function readLastName(): string | null {
  try {
    return localStorage.getItem(LAST_CAMERA_NAME_KEY)
  } catch {
    return null
  }
}

function publishLists(): void {
  driverOf.clear()
  const all: CameraInfo[] = []
  for (const d of drivers) {
    for (const c of lists.get(d) ?? []) {
      if (driverOf.has(c.id)) continue
      driverOf.set(c.id, d)
      all.push(c)
    }
  }
  store().set({ cameras: all })
}

function bridgeSettled(): boolean {
  const s = store().bridge.state
  return s !== 'starting' || bridgeListedOnce
}

function maybeAutoConnect(): void {
  const s = store()
  if (s.connected || s.connecting || autoConnectSuppressed) return
  const ok = (id: string): boolean => Date.now() - (autoFailed.get(id) ?? 0) > AUTO_RETRY_MS
  const last = readLastId()
  if (last && ok(last) && s.cameras.some((c) => c.id === last)) {
    void cameraActions.connect(last, { auto: true })
    return
  }
  // Same camera on a new id (plugged back in: gphoto2 ids follow the USB port).
  const lastName = readLastName()
  const again = lastName ? s.cameras.filter((c) => `${c.driver}|${c.name}` === lastName) : []
  if (again.length === 1 && ok(again[0].id)) {
    void cameraActions.connect(again[0].id, { auto: true })
    return
  }
  // Wait until the bridge had its chance to list tethered cameras, otherwise a laptop webcam
  // would always win the race against the DSLR.
  if (!bridgeSettled()) return
  const real = s.cameras.filter((c) => c.driver !== 'simulated')
  if (real.length === 1 && ok(real[0].id)) void cameraActions.connect(real[0].id, { auto: true })
}

async function listFrom(d: CameraDriver): Promise<CameraInfo[]> {
  if (!d.available()) return []
  try {
    const cams = await d.listCameras()
    if (d === bridgeDriver) bridgeListedOnce = true
    return cams
  } catch (e) {
    console.warn(`[camera] ${d.name}: listCameras failed`, e)
    return lists.get(d) ?? []
  }
}

function clearConnection(): void {
  current = null
  store().set({
    connected: null,
    connecting: false,
    properties: [],
    liveView: false,
    lvZoom: 1,
    lvZoomCenter: { x: 0.5, y: 0.5 },
    capturing: false
  })
  useLensStore.getState().set({ pos: null })
  liveFrames.clear()
}

function upsertProperty(p: CameraProperty): void {
  const props = store().properties
  const i = props.findIndex((x) => x.id === p.id)
  store().set({ properties: i >= 0 ? props.map((x, j) => (j === i ? p : x)) : [...props, p] })
}

function onDriverEvent(d: CameraDriver, e: CameraDriverEvent): void {
  switch (e.type) {
    case 'cameraListChanged':
      if (d === bridgeDriver) bridgeListedOnce = true
      lists.set(d, e.cameras)
      publishLists()
      maybeAutoConnect()
      break
    case 'disconnected': {
      const conn = store().connected
      if (current === d && conn && conn.id === e.cameraId) {
        generation++
        toast(`Camera disconnected: ${conn.name}${e.reason ? ` — ${e.reason}` : ''}`, 'error')
        store().set({ lastError: e.reason || 'Camera disconnected' })
        clearConnection()
        void cameraActions.refresh()
      }
      break
    }
    case 'propertyChanged':
      if (current === d) upsertProperty(e.property)
      break
    case 'error':
      if (current === d || !current) fail(d.name, e.message)
      break
  }
}

function applyBridgeStatus(s: BridgeStatus): void {
  const prev = store().bridge
  store().set({ bridge: s })
  if (s.state === 'ready' && prev.state !== 'ready') void refreshWhenBridgeUp()
  if (s.state !== 'ready' && prev.state === 'ready') {
    bridgeListedOnce = false
    lists.set(bridgeDriver, [])
    publishLists()
    if (current === bridgeDriver) {
      generation++
      toast('Camera bridge stopped — camera disconnected', 'error')
      clearConnection()
    }
  }
  if (s.state === 'missing' || s.state === 'error' || s.state === 'stopped') maybeAutoConnect()
}

/** The bridge client connects its WebSocket asynchronously after "ready"; wait for it briefly. */
async function refreshWhenBridgeUp(): Promise<void> {
  for (let i = 0; i < 20 && !bridgeDriver.available(); i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (store().bridge.state !== 'ready') return
  }
  await cameraActions.refresh()
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * One focus-drive step through the queue; resolves false if it was not executed or failed. `inSequence` = sent
 * by a home / recall run (everything else is refused while one runs, so the step count stays exact).
 */
function driveFocusStep(step: number, inSequence = false): Promise<boolean> {
  const d = current
  const conn = store().connected
  if (!d || !conn) return Promise.resolve(false)
  if (!conn.caps.focusDrive) {
    toast('This camera has no focus drive (lens in AF? live view on?)', 'error')
    return Promise.resolve(false)
  }
  if (!inSequence && useLensStore.getState().seq) return Promise.resolve(false)
  const gen = generation
  let ok = false
  return enqueueFocus(async () => {
    if (gen !== generation) return
    try {
      await d.driveFocus(step)
      ok = true
      const l = useLensStore.getState()
      if (l.pos) l.set({ pos: addLensStep(l.pos, step) })
      // Let the lens finish moving before the next command, so none is dropped (and silently miscounted).
      const settle = focusSettleMs(step, conn.driver)
      if (settle > 0) await sleep(settle)
    } catch (e) {
      fail('Focus drive', e)
    }
  }, inSequence ? 8 : 4).then(() => ok)
}

/** Serializes focus commands; drops new ones if the queue is already deep (key repeat). */
let focusChain: Promise<void> = Promise.resolve()
function enqueueFocus(fn: () => Promise<void>, maxQueue = 4): Promise<void> {
  const lens = useLensStore.getState()
  if (lens.busy >= maxQueue) return Promise.resolve()
  lens.set({ busy: lens.busy + 1 })
  const run = focusChain.then(fn).finally(() => {
    const l = useLensStore.getState()
    l.set({ busy: Math.max(0, l.busy - 1) })
  })
  focusChain = run.catch(() => {})
  return run
}

// ---------------------------------------------------------------------------------------------

/** Starts camera discovery: bridge status, device changes, driver events, auto-connect. Idempotent. */
export function initCameras(): void {
  if (initialized) return
  initialized = true
  for (const d of drivers) d.on((e) => onDriverEvent(d, e))
  try {
    window.mrow.bridge.onStatus(applyBridgeStatus)
    void window.mrow.bridge
      .status()
      .then(applyBridgeStatus)
      .catch(() => {})
  } catch (e) {
    console.warn('[camera] bridge status unavailable', e)
  }
  try {
    navigator.mediaDevices?.addEventListener('devicechange', () => void cameraActions.refresh())
  } catch {
    /* no mediaDevices */
  }
  void cameraActions.refresh()
}

export const cameraActions = {
  /**
   * Re-enumerate cameras from all drivers. `askPermission` (user gesture only) first unlocks webcam
   * device labels by opening the camera once.
   */
  async refresh(opts?: { askPermission?: boolean }): Promise<CameraInfo[]> {
    if (opts?.askPermission) await webcamDriver.requestPermission()
    const results = await Promise.all(drivers.map((d) => listFrom(d)))
    drivers.forEach((d, i) => lists.set(d, results[i]))
    publishLists()
    maybeAutoConnect()
    return store().cameras
  },

  async connect(cameraId: string, opts?: { auto?: boolean }): Promise<void> {
    const s = store()
    if (s.connected?.id === cameraId) return
    if (s.connecting) return
    const driver = driverOf.get(cameraId)
    if (!driver) {
      fail('Connect', new Error('Camera not found — try Refresh'))
      return
    }
    if (!opts?.auto) autoConnectSuppressed = false
    if (s.connected) await cameraActions.disconnect({ keepAuto: true })
    const gen = ++generation
    store().set({ connecting: true, lastError: null })
    try {
      const info = await driver.connect(cameraId)
      if (gen !== generation) {
        await driver.disconnect().catch(() => {})
        return
      }
      current = driver
      const props = info.caps.settings ? await driver.getProperties() : []
      if (gen !== generation) return
      store().set({ connected: info, properties: props, lvZoom: 1, lvZoomCenter: { x: 0.5, y: 0.5 } })
      useLensStore.getState().set({ pos: null })
      writeLastId(cameraId, info)
      if (info.caps.liveView) {
        try {
          await driver.startLiveView()
          if (gen === generation) store().set({ liveView: true })
        } catch (e) {
          fail('Live view', e)
        }
      }
    } catch (e) {
      if (gen === generation) {
        current = null
        store().set({ connected: null, properties: [] })
        await driver.disconnect().catch(() => {})
        // Auto-connect failures (camera asleep, busy) are not worth a red toast loop.
        if (opts?.auto) {
          autoFailed.set(cameraId, Date.now())
          store().set({ lastError: `Connect: ${errMsg(e)}` })
        } else fail('Connect', e)
      }
    } finally {
      if (gen === generation) store().set({ connecting: false })
    }
  },

  async disconnect(opts?: { keepAuto?: boolean }): Promise<void> {
    const d = current
    generation++
    if (!opts?.keepAuto) autoConnectSuppressed = true
    clearConnection()
    if (!d) return
    try {
      await d.stopLiveView()
    } catch {
      /* ignore */
    }
    try {
      await d.disconnect()
    } catch (e) {
      console.warn('[camera] disconnect failed', e)
    }
  },

  /** Stops live view, keeping the camera connected (inactivity shutoff). Resolves true if it was stopped. */
  async stopLiveView(): Promise<boolean> {
    const d = current
    if (!d || !store().liveView) return false
    const gen = generation
    try {
      await d.stopLiveView()
    } catch (e) {
      if (gen === generation) fail('Stop live view', e)
      return false
    }
    if (gen !== generation) return false
    liveFrames.clear()
    store().set({ liveView: false })
    return true
  },

  /** Starts live view on the connected camera. Resolves true if it is running. */
  async startLiveView(): Promise<boolean> {
    const d = current
    const s = store()
    if (!d || !s.connected?.caps.liveView) return false
    if (s.liveView) return true
    const gen = generation
    try {
      await d.startLiveView()
    } catch (e) {
      if (gen === generation) fail('Live view', e)
      return false
    }
    if (gen !== generation) return false
    store().set({ liveView: true })
    // Cameras drop their live view zoom when live view stops: put it back.
    const { lvZoom, lvZoomCenter, connected } = store()
    if (lvZoom > 1 && connected?.caps.liveViewZoom.includes(lvZoom)) d.setLiveViewZoom(lvZoom, lvZoomCenter).catch(() => {})
    return true
  },

  async setProperty(id: string, value: string): Promise<void> {
    const d = current
    if (!d) return
    const prev = store().properties.find((p) => p.id === id)
    if (!prev || prev.readonly || prev.value === value) return
    upsertProperty({ ...prev, value })
    const gen = generation
    try {
      const p = await d.setProperty(id, value)
      if (gen === generation && p) upsertProperty(p)
    } catch (e) {
      if (gen !== generation) return
      // Reconcile with what the camera actually has.
      try {
        const props = await d.getProperties()
        if (gen === generation) store().set({ properties: props })
      } catch {
        const cur = store().properties.find((p) => p.id === id)
        if (cur && cur.value === value) upsertProperty(prev)
      }
      fail(`Set ${prev.label}`, e)
      throw e
    }
  },

  /** zoom: 1 (fit) | 5 | 10. center: normalized point on the full frame. Updates cameraStore.lvZoom/lvZoomCenter. */
  async setZoom(zoom: number, center?: { x: number; y: number }): Promise<void> {
    const s = store()
    const z = Math.max(1, zoom)
    const c = clampCenter(center ?? s.lvZoomCenter, z)
    const prev = { lvZoom: s.lvZoom, lvZoomCenter: s.lvZoomCenter }
    store().set({ lvZoom: z, lvZoomCenter: c })
    const d = current
    const caps = s.connected?.caps
    if (!d || !caps?.liveView || !caps.liveViewZoom.includes(z)) return
    try {
      await d.setLiveViewZoom(z, c)
    } catch (e) {
      store().set(prev)
      fail('Live view zoom', e)
    }
  },

  /** step: -3..-1 near (large..small), 1..3 far. */
  async driveFocus(step: number): Promise<void> {
    await driveFocusStep(step)
  },

  /**
   * Runs autofocus once. `point` = normalized point on the FULL camera frame (e.g. Shift+click on live view):
   * cameras with caps.focusPoint move their AF frame there first; others autofocus where they normally would.
   */
  async autoFocus(point?: { x: number; y: number }): Promise<void> {
    const d = current
    if (!d) return
    if (useLensStore.getState().seq) {
      toast('Wait for the lens to finish homing', 'info')
      return
    }
    const p =
      point && Number.isFinite(point.x) && Number.isFinite(point.y)
        ? { x: Math.max(0, Math.min(1, point.x)), y: Math.max(0, Math.min(1, point.y)) }
        : undefined
    const gen = generation
    await enqueueFocus(async () => {
      if (gen !== generation) return
      try {
        await d.autoFocus(p)
        // AF moved the lens by an unknown amount: saving / counting needs a fresh home.
        useLensStore.getState().set({ pos: null })
        if (gen !== generation || !p) return
        // The camera's AF frame (= its live view zoom box on EOS) now sits on the point: zoom in there next.
        // Zoomed in, camera-side zoom has recentered on it; a webcam's digital crop has not moved.
        const s = store()
        if (s.connected?.caps.focusPoint && (s.lvZoom <= 1 || d !== webcamDriver)) {
          store().set({ lvZoomCenter: clampCenter(p, s.lvZoom) })
        }
      } catch (e) {
        if (gen !== generation) return
        afFailed(e)
      }
    })
  },

  /** The driver of the connected camera (null when disconnected). */
  driver(): CameraDriver | null {
    return current
  }
}

let seqCancelled = false

/**
 * Homes the lens (large steps into the near end stop, enough to cover the whole focus range from anywhere), then,
 * with `target`, drives back out to that saved position. Shows progress in useLensStore.seq and refuses other
 * focus drives meanwhile. Resolves true when it completed; on a failure / cancel during homing the position
 * stays unknown, during the drive out it stays exactly counted.
 */
export async function homeLens(target?: LensSteps | null): Promise<boolean> {
  const conn = store().connected
  if (!current || !conn?.caps.focusDrive || useLensStore.getState().seq) return false
  const gen = generation
  // Focus drive needs live view on Canon bodies (the idle shutoff may have stopped it).
  if (conn.caps.liveView && !store().liveView) await cameraActions.startLiveView()
  if (gen !== generation) return false
  const homeSteps = homeStepCount(conn.driver)
  const plan = planHomeAndReplay(target ?? null, homeSteps)
  seqCancelled = false
  const lens = useLensStore.getState()
  if (lens.seq) return false
  lens.set({ pos: null, seq: { label: target ? 'Recalling' : 'Homing', done: 0, total: plan.length }, busy: lens.busy + 1 })
  try {
    for (let i = 0; i < plan.length; i++) {
      if (seqCancelled || gen !== generation) return false
      if (!(await driveFocusStep(plan[i], true))) return false
      const l = useLensStore.getState()
      // Homed: the lens is on the stop. The replayed steps that follow are counted from here.
      if (i === homeSteps - 1) l.set({ pos: { ...ZERO_LENS } })
      if (l.seq) l.set({ seq: { ...l.seq, done: i + 1 } })
    }
    if (homeSteps === 0) useLensStore.getState().set({ pos: { ...ZERO_LENS } })
    return gen === generation
  } finally {
    const l = useLensStore.getState()
    l.set({ seq: null, busy: Math.max(0, l.busy - 1) })
  }
}

/** Stops a running home / recall after the current step. */
export function cancelLensSequence(): void {
  seqCancelled = true
}

/** Human label for a driver kind (camera list grouping). */
export function driverLabel(kind: CameraInfo['driver']): string {
  switch (kind) {
    case 'canon-edsdk':
      return 'Canon'
    case 'nikon':
      return 'Nikon'
    case 'sony':
      return 'Sony'
    case 'gphoto2':
      return 'gphoto2'
    case 'simulated':
      return 'Simulated'
    case 'webcam':
      return 'Webcam / capture card'
  }
}
