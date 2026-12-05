/**
 * A fixed-size TEXTURE_2D_ARRAY used as a GPU cache of asset previews (one asset per layer/"slot").
 *
 * - `configure(w, h, needed)` (re)allocates when the layer size changes or more slots are needed.
 * - `ensure(assets)` returns the slot of each asset, uploading decoded bitmaps from the assetImages
 *   cache synchronously and starting async decodes for the rest (slot -1 until ready; `onReady` fires
 *   when a decode lands so the owner can re-render).
 * Slots are reused LRU, so flipping between the same frames never re-uploads.
 */
import type { FrameAsset } from '@shared/project'
import { assetImageFailed, loadAssetImage, peekAssetImage } from '@/lib/assetImages'

/** Upload budget per ensure() call; the rest is deferred to the next frame to avoid hitches. */
const UPLOADS_PER_CALL = 6

export class LayerArray {
  tex: WebGLTexture | null = null
  w = 0
  h = 0
  capacity = 0
  private slotOf = new Map<string, number>()
  private owner: (string | null)[] = []
  private lastUse: number[] = []
  private tick = 0
  private disposed = false
  private scratch: OffscreenCanvas | null = null

  constructor(
    private gl: WebGL2RenderingContext,
    private maxLayers: number,
    private onReady: () => void
  ) {}

  /** Drops GL resources (context lost/restored, or dispose). */
  reset(gl?: WebGL2RenderingContext): void {
    if (gl) this.gl = gl
    else if (this.tex) this.gl.deleteTexture(this.tex)
    this.tex = null
    this.w = 0
    this.h = 0
    this.capacity = 0
    this.slotOf.clear()
    this.owner = []
    this.lastUse = []
  }

  dispose(): void {
    this.disposed = true
    if (this.tex && !this.gl.isContextLost()) this.gl.deleteTexture(this.tex)
    this.tex = null
  }

  configure(w: number, h: number, needed: number): void {
    needed = Math.max(1, Math.min(needed, this.maxLayers))
    if (this.tex && w === this.w && h === this.h && needed <= this.capacity) return
    const gl = this.gl
    const cap = Math.min(this.maxLayers, Math.max(4, needed + Math.ceil(needed / 2)))
    if (this.tex) gl.deleteTexture(this.tex)
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, w, h, cap)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.tex = tex
    this.w = w
    this.h = h
    this.capacity = cap
    this.slotOf.clear()
    this.owner = new Array(cap).fill(null)
    this.lastUse = new Array(cap).fill(0)
  }

  /** Slot per asset (-1 = not uploaded yet). Also reports whether anything is still loading. */
  ensure(assets: FrameAsset[]): { slots: number[]; pending: boolean } {
    const slots: number[] = []
    let pending = false
    let uploads = 0
    const tick = ++this.tick
    const used = new Set<number>()
    // First pass: mark already-resident slots as in use so they are never evicted below.
    for (const a of assets) {
      const s = this.slotOf.get(a.id)
      if (s !== undefined) {
        used.add(s)
        this.lastUse[s] = tick
      }
    }
    for (const a of assets) {
      const resident = this.slotOf.get(a.id)
      if (resident !== undefined) {
        slots.push(resident)
        continue
      }
      if (!this.tex) {
        slots.push(-1)
        continue
      }
      const opts = { width: this.w, height: this.h }
      const bmp = peekAssetImage(a, opts)
      if (!bmp) {
        if (!assetImageFailed(a, opts)) {
          pending = true
          loadAssetImage(a, opts).then(
            () => !this.disposed && this.onReady(),
            () => {}
          )
        }
        slots.push(-1)
        continue
      }
      if (uploads >= UPLOADS_PER_CALL || used.size >= this.capacity) {
        pending = true
        slots.push(-1)
        continue
      }
      const slot = this.allocSlot(used)
      if (!this.upload(slot, bmp)) {
        slots.push(-1)
        continue
      }
      uploads++
      used.add(slot)
      this.slotOf.set(a.id, slot)
      this.owner[slot] = a.id
      this.lastUse[slot] = tick
      slots.push(slot)
    }
    if (pending && uploads >= UPLOADS_PER_CALL) queueMicrotask(() => !this.disposed && this.onReady())
    return { slots, pending }
  }

  private allocSlot(used: Set<number>): number {
    let best = -1
    let bestUse = Infinity
    for (let i = 0; i < this.capacity; i++) {
      if (used.has(i)) continue
      if (this.owner[i] === null) return this.claim(i)
      if (this.lastUse[i] < bestUse) {
        bestUse = this.lastUse[i]
        best = i
      }
    }
    return this.claim(best)
  }

  private claim(i: number): number {
    const prev = this.owner[i]
    if (prev !== null) this.slotOf.delete(prev)
    this.owner[i] = null
    return i
  }

  private upload(slot: number, bmp: ImageBitmap): boolean {
    const gl = this.gl
    if (bmp.width === 0 || bmp.height === 0) return false
    let src: TexImageSource = bmp
    if (bmp.width !== this.w || bmp.height !== this.h) {
      // Should not happen (bitmaps are requested at exact size) but stay robust.
      this.scratch ??= new OffscreenCanvas(this.w, this.h)
      if (this.scratch.width !== this.w || this.scratch.height !== this.h) {
        this.scratch.width = this.w
        this.scratch.height = this.h
      }
      this.scratch.getContext('2d')!.drawImage(bmp, 0, 0, this.w, this.h)
      src = this.scratch
    }
    try {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex)
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, slot, this.w, this.h, 1, gl.RGBA, gl.UNSIGNED_BYTE, src)
      return true
    } catch (e) {
      console.warn('[viewer] layer upload failed', e)
      return false
    }
  }
}
