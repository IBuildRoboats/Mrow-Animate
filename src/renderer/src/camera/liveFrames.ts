/**
 * Live view frame bus. Drivers publish; the viewer/compositor subscribes.
 * Kept outside React state on purpose (30+ fps).
 */
import type { LiveFrame } from './types'

type Listener = (f: LiveFrame) => void

let latest: LiveFrame | null = null
let seq = 0
const listeners = new Set<Listener>()

export const liveFrames = {
  publish(image: LiveFrame['image'], header: LiveFrame['header']): void {
    const prev = latest
    latest = { image, header, t: performance.now(), seq: ++seq }
    // Free the previous bitmap (video elements are long-lived and not closed).
    if (prev && prev.image !== image && 'close' in prev.image) prev.image.close()
    for (const l of listeners) l(latest)
  },
  latest(): LiveFrame | null {
    return latest
  },
  subscribe(l: Listener): () => void {
    listeners.add(l)
    return () => listeners.delete(l)
  },
  clear(): void {
    if (latest && 'close' in latest.image) latest.image.close()
    latest = null
  }
}
