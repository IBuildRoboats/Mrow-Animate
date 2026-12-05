/** Small RGB + luma histogram (data computed by the compositor from a downsampled readback, <= 4 Hz). */
import { useEffect, useRef, type ReactNode } from 'react'
import { useViewerStore } from './viewerStore'

const CW = 192
const CH = 72

export function HistogramOverlay(): ReactNode {
  const hist = useViewerStore((s) => s.histogram)
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const c = ref.current
    if (!c) return
    const dpr = window.devicePixelRatio || 1
    if (c.width !== CW * dpr) {
      c.width = CW * dpr
      c.height = CH * dpr
    }
    const ctx = c.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, CW, CH)
    if (!hist) return
    const bins = hist.l.length
    // Scale by the max of the inner bins so clipped extremes don't flatten the graph.
    let max = 1
    for (const ch of [hist.r, hist.g, hist.b, hist.l]) for (let i = 1; i < bins - 1; i++) max = Math.max(max, ch[i])
    const bw = CW / bins
    const path = (ch: Uint32Array): Path2D => {
      const p = new Path2D()
      p.moveTo(0, CH)
      for (let i = 0; i < bins; i++) p.lineTo(i * bw + bw / 2, CH - Math.min(1, ch[i] / max) * (CH - 2))
      p.lineTo(CW, CH)
      p.closePath()
      return p
    }
    ctx.globalCompositeOperation = 'lighter'
    const colors: [Uint32Array, string][] = [
      [hist.r, 'rgba(230,70,70,0.55)'],
      [hist.g, 'rgba(70,200,90,0.55)'],
      [hist.b, 'rgba(80,120,240,0.6)']
    ]
    for (const [ch, col] of colors) {
      ctx.fillStyle = col
      ctx.fill(path(ch))
    }
    ctx.globalCompositeOperation = 'source-over'
    ctx.strokeStyle = 'rgba(235,235,240,0.85)'
    ctx.lineWidth = 1
    ctx.stroke(path(hist.l))
    // Clipping warnings: >0.5% of pixels at either end.
    const lim = hist.total * 0.005
    ctx.fillStyle = '#e5484d'
    if (hist.l[0] > lim) ctx.fillRect(0, 0, 3, CH)
    if (hist.l[bins - 1] > lim) ctx.fillRect(CW - 3, 0, 3, CH)
  }, [hist])

  return (
    <div className="lv-hist">
      <canvas ref={ref} />
    </div>
  )
}
