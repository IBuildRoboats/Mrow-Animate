/**
 * Renderer-side image derivatives (preview + thumbnail JPEGs) via canvas.
 * Used for imported images (storyboard), where the camera bridge doesn't make previews for us.
 */

export interface ImageDerivatives {
  width: number
  height: number
  /** JPEG bytes, longest side <= previewMax. */
  preview: ArrayBuffer
  /** JPEG bytes, longest side <= thumbMax. */
  thumb: ArrayBuffer
}

export interface DerivativeOptions {
  previewMax?: number
  thumbMax?: number
  quality?: number
}

/** Size that fits inside `max` x `max` keeping aspect (never upscales). */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number } {
  if (w <= 0 || h <= 0) return { w: 1, h: 1 }
  const s = Math.min(1, max / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) }
}

interface Loaded {
  source: CanvasImageSource
  width: number
  height: number
  close(): void
}

/** Loads an image URL (mrow-file:// or blob:) into something drawable. */
export async function loadImage(url: string): Promise<Loaded> {
  // fetch + createImageBitmap avoids tainting the canvas when the protocol sends CORS headers.
  try {
    const res = await fetch(url)
    if (res.ok) {
      const bmp = await createImageBitmap(await res.blob())
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() }
    }
  } catch {
    // fall through to <img>
  }
  const img = new Image()
  img.crossOrigin = 'anonymous'
  img.decoding = 'async'
  img.src = url
  await img.decode()
  return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => undefined }
}

async function encodeJpeg(src: CanvasImageSource, w: number, h: number, quality: number): Promise<ArrayBuffer> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const c = new OffscreenCanvas(w, h)
    const ctx = c.getContext('2d')
    if (!ctx) throw new Error('2D canvas unavailable')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(src, 0, 0, w, h)
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality })
    return blob.arrayBuffer()
  }
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const ctx = c.getContext('2d')
  if (!ctx) throw new Error('2D canvas unavailable')
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, w, h)
  const blob = await new Promise<Blob>((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('JPEG encode failed'))), 'image/jpeg', quality)
  )
  return blob.arrayBuffer()
}

/** Makes preview + thumbnail JPEGs from an image URL. Throws if the image can't be decoded/encoded. */
export async function makeDerivatives(url: string, opts: DerivativeOptions = {}): Promise<ImageDerivatives> {
  const { previewMax = 1920, thumbMax = 320, quality = 0.86 } = opts
  const img = await loadImage(url)
  try {
    const p = fitWithin(img.width, img.height, previewMax)
    const t = fitWithin(img.width, img.height, thumbMax)
    const [preview, thumb] = await Promise.all([
      encodeJpeg(img.source, p.w, p.h, quality),
      encodeJpeg(img.source, t.w, t.h, Math.min(quality, 0.8))
    ])
    return { width: img.width, height: img.height, preview, thumb }
  } finally {
    img.close()
  }
}
