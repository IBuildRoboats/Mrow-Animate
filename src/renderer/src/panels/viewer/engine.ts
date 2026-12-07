/**
 * Viewer render engine: glue between the stores / live-frame bus and the GL compositor.
 * Renders on requestAnimationFrame only when something changed (new live frame, store change,
 * async decode landing, toggle/flip timer).
 */
import type { FrameAsset } from '@shared/project'
import { Compositor, FRAME_EDGE, type OnionBlendMode, type RenderInput } from '@/gl/compositor'
import { fitLongEdge, letterbox, type Rect } from '@/gl/math'
import { liveFrames } from '@/camera/liveFrames'
import { useProjectStore } from '@/state/projectStore'
import { useUiStore } from '@/state/uiStore'
import { useCameraStore } from '@/state/cameraStore'
import { onionLayers, pinnedOnionLayers } from '@/state/selectors'
import { prefetchAssetImages } from '@/lib/assetImages'
import { useViewerStore } from './viewerStore'
import { frameSceneAt, upcomingAssets } from './scene'

/** Classic stop-motion toggle: live <-> last frame at ~2 Hz. */
const TOGGLE_MS = 500
/** Flip through onion layers at ~8 fps while the flip key is held. */
const FLIP_MS = 125
const HISTOGRAM_MS = 250

/**
 * Dev timing probe (dev automation `viewerTiming`): when `on`, each render's duration (JS + GPU when `finish`,
 * which waits for the GPU with gl.finish()) is pushed to `samples`. Off in normal use.
 */
export const viewerTiming = { on: false, finish: false, samples: [] as number[] }

export class ViewerEngine {
  private comp: Compositor
  private raf = 0
  private timer: ReturnType<typeof setTimeout> | null = null
  private unsubs: (() => void)[] = []
  private cssW = 0
  private cssH = 0
  private dpr = 1
  private flipStart = 0
  private toggleStart = performance.now()
  private lastHist = 0
  private lastAspect = 16 / 9
  private disposed = false

  constructor(canvas: HTMLCanvasElement) {
    this.comp = new Compositor(canvas, () => this.invalidate())
    const inv = (): void => this.invalidate()
    this.unsubs.push(
      liveFrames.subscribe(inv),
      useProjectStore.subscribe((s, prev) => s.project !== prev.project && inv()),
      useUiStore.subscribe(inv),
      // Connect / disconnect / live view stop (liveFrames.clear() doesn't notify subscribers).
      useCameraStore.subscribe((s, prev) => (s.connected !== prev.connected || s.liveView !== prev.liveView) && inv()),
      useViewerStore.subscribe((s, prev) => {
        if (s.flipHeld === prev.flipHeld) return
        if (s.flipHeld) this.flipStart = performance.now()
        inv()
      })
    )
    let lastMode = useUiStore.getState().viewMode
    this.unsubs.push(
      useUiStore.subscribe((s) => {
        if (s.viewMode !== lastMode && s.viewMode === 'toggle') this.toggleStart = performance.now()
        lastMode = s.viewMode
      })
    )
    this.invalidate()
  }

  setSize(cssW: number, cssH: number, dpr: number): void {
    if (cssW === this.cssW && cssH === this.cssH && dpr === this.dpr) return
    this.cssW = cssW
    this.cssH = cssH
    this.dpr = dpr
    this.invalidate()
  }

  invalidate = (): void => {
    if (this.disposed || this.raf) return
    this.raf = requestAnimationFrame(this.frame)
  }

  dispose(): void {
    this.disposed = true
    if (this.raf) cancelAnimationFrame(this.raf)
    if (this.timer) clearTimeout(this.timer)
    for (const u of this.unsubs) u()
    this.comp.dispose()
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      this.invalidate()
    }, Math.max(8, ms))
  }

  private frame = (): void => {
    this.raf = 0
    try {
      if (!viewerTiming.on) this.render()
      else {
        const t0 = performance.now()
        this.render()
        if (viewerTiming.finish) this.comp.gl.finish()
        viewerTiming.samples.push(performance.now() - t0)
      }
    } catch (e) {
      console.error('[viewer] render failed', e)
    }
  }

  private render(): void {
    const project = useProjectStore.getState().project
    if (!project || this.cssW < 2 || this.cssH < 2) return
    const ui = useUiStore.getState()
    const vs = useViewerStore.getState()
    const now = performance.now()
    // Playback drives viewMode itself ('frame', or 'live' for the live slot of loop-last-N + live).
    const mode = ui.viewMode
    // A stale last frame must not linger after disconnect.
    const live = useCameraStore.getState().connected ? liveFrames.latest() : null
    const liveW = live ? ('videoWidth' in live.image ? live.image.videoWidth : live.image.width) || live.header.w : 0
    const liveH = live ? ('videoHeight' in live.image ? live.image.videoHeight : live.image.height) || live.header.h : 0
    const zr = live && live.header.zoom > 1 && live.header.zoomRect ? live.header.zoomRect : null

    const o = project.session.onion
    const df = project.session.deflicker
    const scene = mode === 'frame' ? frameSceneAt(project, project.session.playhead, ui.previewAssetId, df?.enabled ? df.radius : 0) : null
    // Live view: auto + pinned onion. A captured frame (paused): pinned frames only, over that frame.
    const layers =
      mode !== 'frame' ? onionLayers(project) : scene && !ui.playing ? pinnedOnionLayers(project, scene.assets.map((a) => a.id)) : []
    const onionAssets: FrameAsset[] = []
    const colors: string[] = []
    for (const l of layers) {
      const a = project.assets[l.assetId]
      if (!a) continue
      onionAssets.push(a)
      colors.push(l.color)
    }

    let source: RenderInput['source'] = 'none'
    let showing: 'live' | 'frame' | 'onion' | 'empty' = 'empty'
    let showingLayer = 0
    let aspect = this.lastAspect
    let blend: OnionBlendMode = 'none'
    let frames: RenderInput['frames'] = null
    let nextTick: number | null = null

    if (mode === 'frame') {
      if (scene) {
        source = 'frames'
        frames = scene
        showing = 'frame'
        aspect = scene.aspect
        // Flip mode has no blend of its own: pinned frames show as a plain blend over a captured frame.
        if (onionAssets.length) blend = ({ blend: 'blend', tint: 'tint', difference: 'difference', flip: 'blend' } as const)[o.mode]
        if (ui.playing) {
          const size = fitLongEdge(scene.aspect, FRAME_EDGE)
          prefetchAssetImages(upcomingAssets(project, project.session.playhead, 12), { width: size.w, height: size.h })
        }
      } else {
        aspect = project.aspect.w / project.aspect.h
      }
    } else {
      if (live && liveW && liveH) aspect = liveW / liveH
      else if (onionAssets[0]) aspect = onionAssets[0].width / Math.max(1, onionAssets[0].height)
      else aspect = project.aspect.w / project.aspect.h

      const n = onionAssets.length
      if (vs.flipHeld && n > 0) {
        const t = now - this.flipStart
        showingLayer = n === 1 ? 0 : Math.floor(t / FLIP_MS) % n
        source = 'onionLayer'
        showing = 'onion'
        if (n > 1) nextTick = FLIP_MS - (t % FLIP_MS)
      } else if (mode === 'toggle' && n > 0 && live) {
        const t = now - this.toggleStart
        const phase = Math.floor(t / TOGGLE_MS) % 2
        nextTick = TOGGLE_MS - (t % TOGGLE_MS)
        if (phase === 1) {
          source = 'onionLayer'
          showing = 'onion'
        } else if (live) {
          source = 'live'
          showing = 'live'
        }
      } else if (live) {
        source = 'live'
        showing = 'live'
        blend = ({ blend: 'blend', tint: 'tint', difference: 'difference', flip: 'none' } as const)[o.mode]
      }
    }
    if (!(aspect > 0) || !Number.isFinite(aspect)) aspect = 16 / 9
    this.lastAspect = aspect

    const rect: Rect = letterbox(this.cssW, this.cssH, aspect)
    const dpr = this.dpr
    let histogram = false
    if (ui.histogram && showing !== 'empty') {
      const since = now - this.lastHist
      if (since >= HISTOGRAM_MS) histogram = true
      else nextTick = Math.min(nextTick ?? Infinity, HISTOGRAM_MS - since)
    }

    const res = this.comp.render({
      canvasW: Math.max(1, Math.round(this.cssW * dpr)),
      canvasH: Math.max(1, Math.round(this.cssH * dpr)),
      viewport: { x: rect.x * dpr, y: rect.y * dpr, w: rect.w * dpr, h: rect.h * dpr },
      source,
      live: live ? { image: live.image, seq: live.seq } : null,
      onion: onionAssets.length
        ? { assets: onionAssets, colors, smart: o.smartAverage, mode: blend, strength: o.strength }
        : null,
      onionLayer: showingLayer,
      crop: mode === 'frame' ? null : zr,
      frames,
      peaking: ui.peaking,
      histogram
    })
    if (res.histogram) this.lastHist = now

    if (nextTick !== null) this.schedule(nextTick)
    else if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }

    // Publish what is shown (only on change, to keep React quiet at 30 fps).
    const patch: Partial<ReturnType<typeof useViewerStore.getState>> = {}
    if (res.drawn) {
      if (vs.showing !== showing) patch.showing = showing
      if (vs.showingLayer !== showingLayer) patch.showingLayer = showingLayer
    } else if (source === 'none' && vs.showing !== 'empty') patch.showing = 'empty'
    if (vs.aspect === null || Math.abs(vs.aspect - aspect) > 1e-3) patch.aspect = aspect
    if (res.histogram) patch.histogram = res.histogram
    if (!ui.histogram && vs.histogram) patch.histogram = null
    if (Object.keys(patch).length) useViewerStore.getState().set(patch)
  }
}
