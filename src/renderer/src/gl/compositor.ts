/**
 * WebGL2 live-view compositor.
 *
 * Passes:
 *  1. Onion composite (only when layers/settings change): onion texture-array layers -> one RGBA8
 *     image at proxy resolution (plain or smart average, optional tints). See ONION_FRAG.
 *  2. Final (each rendered frame): live / single onion layer / stitched frames, onion blend,
 *     difference, focus peaking, drawn into the letterboxed viewport.
 *  3. Optional histogram readback: base image (no onion/peaking) into a tiny FBO + readPixels (<= 4 Hz,
 *     throttled by the caller).
 *
 * Live frames are uploaded with texSubImage2D while their size is unchanged. Context loss is handled:
 * all GL objects are dropped and rebuilt on `webglcontextrestored` (bitmaps stay in the assetImages
 * cache, so re-uploading is quick).
 */
import type { FrameAsset } from '@shared/project'
import { fitLongEdge, type Rect } from './math'
import { FINAL_FRAG, MAX_LAYERS, MAX_LINES, MAX_REGIONS, ONION_FRAG, VERT, uploadRegionGains, uploadSplitLines } from './shaders'
import { LayerArray } from './layerArray'

export const ONION_PROXY_EDGE = 1280
export const FRAME_EDGE = 1920
const HIST_W = 160

export type OnionBlendMode = 'none' | 'blend' | 'tint' | 'difference'

export interface LiveInput {
  image: ImageBitmap | HTMLVideoElement
  seq: number
}

export interface OnionInput {
  assets: FrameAsset[]
  /** Hex colors per asset (tint mode). */
  colors: string[]
  smart: boolean
  mode: OnionBlendMode
  strength: number
}

export interface FramesInput {
  /** Unique assets needed. */
  assets: FrameAsset[]
  /** Aspect of the frame images (w/h). */
  aspect: number
  /** Split polylines (see shared/splitGeometry.ts). */
  lines: { points: { x: number; y: number }[]; feather: number }[]
  /**
   * Regions to stitch: side mask (bit i = '+' of line i), index into `assets`, and the deflicker gain of that
   * region's track image (R, G, B; missing = 1).
   */
  regions: { mask: number; asset: number; gain?: readonly number[] }[]
}

export interface RenderInput {
  /** Canvas size in device pixels. */
  canvasW: number
  canvasH: number
  /** Image rect inside the canvas in device pixels (top-left origin). */
  viewport: Rect
  source: 'live' | 'onionLayer' | 'frames' | 'none'
  live?: LiveInput | null
  onion?: OnionInput | null
  /** Index into onion.assets shown for source 'onionLayer'. */
  onionLayer?: number
  /** Onion crop (camera zoomRect) in normalized full-frame coords. */
  crop?: Rect | null
  frames?: FramesInput | null
  peaking?: boolean
  /** When true, also returns a histogram of the base image. */
  histogram?: boolean
}

export interface Histogram {
  r: Uint32Array
  g: Uint32Array
  b: Uint32Array
  l: Uint32Array
  total: number
}

export interface RenderResult {
  /** Whether the canvas was redrawn (false = keep previous image, e.g. frames still loading). */
  drawn: boolean
  /** Something is still decoding; `onAsyncReady` will fire when it lands. */
  pending: boolean
  histogram?: Histogram
  /** Size of the drawn source image (for aspect), when known. */
  sourceSize?: { w: number; h: number }
}

interface Program {
  prog: WebGLProgram
  loc: Map<string, WebGLUniformLocation | null>
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex)
  if (!m) return [0.6, 0.6, 0.6]
  return [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255]
}

export class Compositor {
  readonly gl: WebGL2RenderingContext
  private lost = false
  private finalProg: Program | null = null
  private onionProg: Program | null = null
  private vao: WebGLVertexArrayObject | null = null
  private liveTex: WebGLTexture | null = null
  private liveW = 0
  private liveH = 0
  private liveSeq = -1
  private liveMips = false
  private onionArr: LayerArray
  private frameArr: LayerArray
  private onionFbo: WebGLFramebuffer | null = null
  private onionTex: WebGLTexture | null = null
  private onionW = 0
  private onionH = 0
  private onionKey = ''
  private histFbo: WebGLFramebuffer | null = null
  private histTex: WebGLTexture | null = null
  private histW = 0
  private histH = 0
  private histBuf: Uint8Array | null = null
  private dummy2D: WebGLTexture | null = null
  private dummyArr: WebGLTexture | null = null
  private maxTex = 4096
  private maxLayers = 64

  constructor(
    private canvas: HTMLCanvasElement,
    /** Called when an async decode finishes or the context is restored: caller should re-render. */
    private onAsyncReady: () => void
  ) {
    const gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance'
    })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    this.onionArr = new LayerArray(gl, MAX_LAYERS * 2, onAsyncReady)
    this.frameArr = new LayerArray(gl, 24, onAsyncReady)
    canvas.addEventListener('webglcontextlost', this.handleLost)
    canvas.addEventListener('webglcontextrestored', this.handleRestored)
    this.init()
  }

  get isLost(): boolean {
    return this.lost
  }

  private handleLost = (e: Event): void => {
    e.preventDefault() // allows restoration
    this.lost = true
    console.warn('[viewer] WebGL context lost')
  }

  private handleRestored = (): void => {
    console.warn('[viewer] WebGL context restored')
    this.lost = false
    this.init()
    this.onAsyncReady()
  }

  /** (Re)creates every GL object. Safe after context restore (old handles are invalid). */
  private init(): void {
    const gl = this.gl
    this.maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number
    this.maxLayers = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number
    this.finalProg = this.makeProgram(VERT, FINAL_FRAG)
    this.onionProg = this.makeProgram(VERT, ONION_FRAG)
    this.vao = gl.createVertexArray()
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.pixelStorei(gl.PACK_ALIGNMENT, 1)
    this.liveTex = this.makeTex2D()
    this.liveW = this.liveH = 0
    this.liveSeq = -1
    this.liveMips = false
    this.onionArr.reset(gl)
    this.frameArr.reset(gl)
    this.onionFbo = this.onionTex = null
    this.onionW = this.onionH = 0
    this.onionKey = ''
    this.histFbo = this.histTex = null
    this.histW = this.histH = 0
    // 1x1 placeholders so every sampler always has a valid texture bound.
    this.dummy2D = this.makeTex2D()
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]))
    this.dummyArr = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.dummyArr)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]))
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
  }

  dispose(): void {
    this.canvas.removeEventListener('webglcontextlost', this.handleLost)
    this.canvas.removeEventListener('webglcontextrestored', this.handleRestored)
    this.onionArr.dispose()
    this.frameArr.dispose()
    const gl = this.gl
    if (!gl.isContextLost()) {
      for (const t of [this.liveTex, this.onionTex, this.histTex, this.dummy2D, this.dummyArr]) if (t) gl.deleteTexture(t)
      for (const f of [this.onionFbo, this.histFbo]) if (f) gl.deleteFramebuffer(f)
      for (const p of [this.finalProg, this.onionProg]) if (p) gl.deleteProgram(p.prog)
      if (this.vao) gl.deleteVertexArray(this.vao)
    }
    // Note: no WEBGL_lose_context here — React StrictMode remounts on the same canvas and
    // getContext() would hand back the lost context.
  }

  // ---------------------------------------------------------------- helpers

  private makeProgram(vs: string, fs: string): Program {
    const gl = this.gl
    const compile = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`Shader compile failed: ${gl.getShaderInfoLog(s)}`)
      return s
    }
    const prog = gl.createProgram()!
    const v = compile(gl.VERTEX_SHADER, vs)
    const f = compile(gl.FRAGMENT_SHADER, fs)
    gl.attachShader(prog, v)
    gl.attachShader(prog, f)
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`Program link failed: ${gl.getProgramInfoLog(prog)}`)
    gl.deleteShader(v)
    gl.deleteShader(f)
    return { prog, loc: new Map() }
  }

  private u(p: Program, name: string): WebGLUniformLocation | null {
    let l = p.loc.get(name)
    if (l === undefined) {
      l = this.gl.getUniformLocation(p.prog, name)
      p.loc.set(name, l)
    }
    return l
  }

  private makeTex2D(): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }

  private makeTarget(w: number, h: number): { tex: WebGLTexture; fbo: WebGLFramebuffer } {
    const gl = this.gl
    const tex = this.makeTex2D()
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h)
    const fbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { tex, fbo }
  }

  /** Uploads a live frame if it's new. Returns its size, or null if unusable. */
  private uploadLive(live: LiveInput, displayW: number): { w: number; h: number } | null {
    const gl = this.gl
    const src = live.image
    const w = 'videoWidth' in src ? src.videoWidth : src.width
    const h = 'videoHeight' in src ? src.videoHeight : src.height
    if (!w || !h) return null
    if (live.seq === this.liveSeq && w === this.liveW && h === this.liveH) return { w, h }
    // Large sources (4K webcams) shown small alias badly with plain LINEAR: use mipmaps then.
    const wantMips = w > displayW * 1.6
    gl.bindTexture(gl.TEXTURE_2D, this.liveTex)
    try {
      if (w !== this.liveW || h !== this.liveH) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src)
        this.liveW = w
        this.liveH = h
      } else {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, src)
      }
    } catch (e) {
      // e.g. the bitmap was closed between publish and render; keep the previous frame.
      console.warn('[viewer] live upload failed', e)
      return this.liveW ? { w: this.liveW, h: this.liveH } : null
    }
    if (wantMips) gl.generateMipmap(gl.TEXTURE_2D)
    if (wantMips !== this.liveMips) {
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, wantMips ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR)
      this.liveMips = wantMips
    }
    this.liveSeq = live.seq
    return { w, h }
  }

  /** Runs the onion composite pass if inputs changed. Returns false if no layer is ready yet. */
  private updateOnion(onion: OnionInput): { ready: boolean; pending: boolean } {
    const gl = this.gl
    const assets = onion.assets.slice(0, MAX_LAYERS)
    const first = assets[0]
    const aspect = first && first.width > 0 && first.height > 0 ? first.width / first.height : 16 / 9
    const { w, h } = fitLongEdge(aspect, Math.min(ONION_PROXY_EDGE, this.maxTex))
    this.onionArr.configure(w, h, Math.min(this.maxLayers, assets.length))
    const { slots, pending } = this.onionArr.ensure(assets)
    const ready: { slot: number; color: string; id: string }[] = []
    slots.forEach((s, i) => s >= 0 && ready.push({ slot: s, color: onion.colors[i] ?? '#9aa0a6', id: assets[i].id }))
    if (!ready.length) return { ready: false, pending }

    if (!this.onionFbo || this.onionW !== w || this.onionH !== h) {
      if (this.onionTex) gl.deleteTexture(this.onionTex)
      if (this.onionFbo) gl.deleteFramebuffer(this.onionFbo)
      const t = this.makeTarget(w, h)
      this.onionTex = t.tex
      this.onionFbo = t.fbo
      this.onionW = w
      this.onionH = h
      this.onionKey = ''
    }
    const tint = onion.mode === 'tint'
    // Asset ids are part of the key: a slot can be recycled for a different asset.
    const key = `${w}x${h}|${onion.smart}|${tint}|${ready.map((r) => `${r.id}@${r.slot}:${tint ? r.color : ''}`).join(',')}`
    if (key === this.onionKey) return { ready: true, pending }
    this.onionKey = key

    const p = this.onionProg!
    gl.useProgram(p.prog)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.onionFbo)
    gl.viewport(0, 0, w, h)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.onionArr.tex)
    gl.uniform1i(this.u(p, 'u_layers'), 0)
    gl.uniform1i(this.u(p, 'u_fbo'), 1)
    gl.uniform1i(this.u(p, 'u_count'), ready.length)
    gl.uniform1fv(this.u(p, 'u_slot'), new Float32Array(ready.map((r) => r.slot)))
    gl.uniform3fv(this.u(p, 'u_color'), new Float32Array(ready.flatMap((r) => hexToRgb(r.color))))
    gl.uniform1i(this.u(p, 'u_smart'), onion.smart ? 1 : 0)
    gl.uniform1i(this.u(p, 'u_tint'), tint ? 1 : 0)
    gl.bindVertexArray(this.vao)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { ready: true, pending }
  }

  // ---------------------------------------------------------------- render

  render(input: RenderInput): RenderResult {
    const gl = this.gl
    if (this.lost || gl.isContextLost()) return { drawn: false, pending: false }
    if (this.canvas.width !== input.canvasW || this.canvas.height !== input.canvasH) {
      this.canvas.width = input.canvasW
      this.canvas.height = input.canvasH
    }
    const vp = input.viewport
    let pending = false
    let sourceSize: { w: number; h: number } | undefined
    let source = input.source
    let onionMode: OnionBlendMode = 'none'
    let layerSlot = 0
    const frameSlots: number[] = []

    // ---- resolve the base source
    if (source === 'live') {
      const size = input.live ? this.uploadLive(input.live, vp.w) : null
      if (!size) source = 'none'
      else sourceSize = size
      if (size && input.onion && input.onion.mode !== 'none' && input.onion.assets.length) {
        const r = this.updateOnion(input.onion)
        pending ||= r.pending
        if (r.ready) onionMode = input.onion.mode
      }
    } else if (source === 'onionLayer') {
      const onion = input.onion
      const asset = onion?.assets[input.onionLayer ?? 0]
      if (!onion || !asset) source = 'none'
      else {
        // Make sure the array is configured exactly like the onion pass would (shared slots).
        const assets = onion.assets.slice(0, MAX_LAYERS)
        const first = assets[0]
        const aspect = first.width > 0 && first.height > 0 ? first.width / first.height : 16 / 9
        const { w, h } = fitLongEdge(aspect, Math.min(ONION_PROXY_EDGE, this.maxTex))
        this.onionArr.configure(w, h, Math.min(this.maxLayers, assets.length))
        const { slots, pending: p } = this.onionArr.ensure([asset])
        pending ||= p
        if (slots[0] < 0) return { drawn: false, pending: true }
        layerSlot = slots[0]
        sourceSize = { w: asset.width, h: asset.height }
      }
    } else if (source === 'frames') {
      const fr = input.frames
      if (!fr || !fr.assets.length) source = 'none'
      else {
        const { w, h } = fitLongEdge(fr.aspect, Math.min(FRAME_EDGE, this.maxTex))
        this.frameArr.configure(w, h, fr.assets.length + 2)
        const { slots, pending: p } = this.frameArr.ensure(fr.assets)
        pending ||= p
        // Don't show partial stitches: keep the previous image until every needed frame is resident.
        if (slots.some((s) => s < 0)) return { drawn: false, pending: true }
        frameSlots.push(...slots)
        sourceSize = { w: fr.assets[0].width, h: fr.assets[0].height }
        // Pinned onion frames over a captured frame (same blend as over live view).
        if (input.onion && input.onion.mode !== 'none' && input.onion.assets.length) {
          const r = this.updateOnion(input.onion)
          pending ||= r.pending
          if (r.ready) onionMode = input.onion.mode
        }
      }
    }

    // ---- final pass
    const p = this.finalProg!
    gl.useProgram(p.prog)
    gl.bindVertexArray(this.vao)
    this.bindFinalTextures(p)
    gl.uniform1i(this.u(p, 'u_fbo'), 0)
    const srcId = source === 'live' ? 0 : source === 'onionLayer' ? 1 : source === 'frames' ? 2 : 3
    gl.uniform1i(this.u(p, 'u_source'), srcId)
    const modeId = { none: 0, blend: 1, tint: 2, difference: 3 }[onionMode]
    gl.uniform1i(this.u(p, 'u_onionMode'), modeId)
    gl.uniform1f(this.u(p, 'u_strength'), input.onion?.strength ?? 0)
    const crop = input.crop ?? { x: 0, y: 0, w: 1, h: 1 }
    gl.uniform4f(this.u(p, 'u_crop'), crop.x, crop.y, crop.w, crop.h)
    gl.uniform1f(this.u(p, 'u_layer'), layerSlot)
    gl.uniform1i(this.u(p, 'u_peaking'), input.peaking && srcId === 0 ? 1 : 0)
    gl.uniform2f(this.u(p, 'u_liveTexel'), 1 / Math.max(1, this.liveW), 1 / Math.max(1, this.liveH))
    gl.uniform3f(this.u(p, 'u_peakColor'), 1.0, 0.16, 0.22)
    gl.uniform1f(this.u(p, 'u_peakThreshold'), 0.11)
    if (srcId === 2) this.setStitchUniforms(p, input.frames!, frameSlots)
    else {
      gl.uniform1i(this.u(p, 'u_lineCount'), 0)
      gl.uniform1i(this.u(p, 'u_regionCount'), 0)
      uploadRegionGains(gl, (name) => this.u(p, name), [])
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, input.canvasW, input.canvasH)
    gl.disable(gl.SCISSOR_TEST)
    gl.clearColor(0, 0, 0, 1)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (vp.w >= 1 && vp.h >= 1) {
      // GL viewport origin is bottom-left.
      gl.viewport(Math.round(vp.x), Math.round(input.canvasH - vp.y - vp.h), Math.round(vp.w), Math.round(vp.h))
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }

    let histogram: Histogram | undefined
    if (input.histogram && srcId !== 3 && vp.w >= 1) histogram = this.readHistogram(p, vp.w / vp.h)
    return { drawn: true, pending, histogram, sourceSize }
  }

  private bindFinalTextures(p: Program): void {
    const gl = this.gl
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.liveW ? this.liveTex : this.dummy2D)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.onionTex ?? this.dummy2D)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.onionArr.tex ?? this.dummyArr)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.frameArr.tex ?? this.dummyArr)
    gl.uniform1i(this.u(p, 'u_live'), 0)
    gl.uniform1i(this.u(p, 'u_onionComp'), 1)
    gl.uniform1i(this.u(p, 'u_onionArr'), 2)
    gl.uniform1i(this.u(p, 'u_frames'), 3)
  }

  private setStitchUniforms(p: Program, fr: FramesInput, slots: number[]): void {
    const gl = this.gl
    const lines = fr.lines.slice(0, MAX_LINES)
    const regions = lines.length ? fr.regions.slice(0, MAX_REGIONS) : fr.regions.slice(0, 1)
    gl.uniform1f(this.u(p, 'u_aspect'), fr.aspect)
    uploadSplitLines(gl, (name) => this.u(p, name), lines)
    gl.uniform1i(this.u(p, 'u_regionCount'), Math.max(1, regions.length))
    gl.uniform1iv(this.u(p, 'u_regionMask'), new Int32Array(regions.length ? regions.map((r) => r.mask) : [0]))
    gl.uniform1fv(
      this.u(p, 'u_regionSlot'),
      new Float32Array(regions.length ? regions.map((r) => slots[r.asset] ?? slots[0]) : [slots[0]])
    )
    uploadRegionGains(gl, (name) => this.u(p, name), regions.map((r) => r.gain))
  }

  /** Renders the base image (no onion, no peaking) into a small FBO and bins it. */
  private readHistogram(p: Program, aspect: number): Histogram {
    const gl = this.gl
    const w = HIST_W
    const h = Math.max(1, Math.round(HIST_W / Math.max(0.1, aspect)))
    if (!this.histFbo || this.histW !== w || this.histH !== h) {
      if (this.histTex) gl.deleteTexture(this.histTex)
      if (this.histFbo) gl.deleteFramebuffer(this.histFbo)
      const t = this.makeTarget(w, h)
      this.histTex = t.tex
      this.histFbo = t.fbo
      this.histW = w
      this.histH = h
      this.histBuf = new Uint8Array(w * h * 4)
    }
    gl.uniform1i(this.u(p, 'u_onionMode'), 0)
    gl.uniform1i(this.u(p, 'u_peaking'), 0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.histFbo)
    gl.viewport(0, 0, w, h)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    const buf = this.histBuf!
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, buf)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    const BINS = 64
    const r = new Uint32Array(BINS)
    const g = new Uint32Array(BINS)
    const b = new Uint32Array(BINS)
    const l = new Uint32Array(BINS)
    for (let i = 0; i < buf.length; i += 4) {
      const R = buf[i]
      const G = buf[i + 1]
      const B = buf[i + 2]
      r[R >> 2]++
      g[G >> 2]++
      b[B >> 2]++
      l[(R * 54 + G * 183 + B * 19) >> 10]++
    }
    return { r, g, b, l, total: w * h }
  }
}
