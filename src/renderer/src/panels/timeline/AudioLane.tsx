/**
 * Audio lane body: clips (with waveforms), drops from Library > Audio or Explorer, clip menu / Delete.
 * Clips keep their file's full length; a drop starts at the frame boundary under the cursor. If that spot
 * is taken on this lane the clip goes to the next free lane below, else onto a new lane at the bottom.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AudioClip, AudioLane, Id } from '@shared/project'
import { chooseLane, formatDuration } from '@shared/audio'
import { cx } from '@/ui/primitives'
import { absPath, getProject } from '@/state/projectStore'
import { useUiStore } from '@/state/uiStore'
import { audioDrag, draggedAudioIds, isAudioDrag, isFileDrag } from '@/audio/audioDrag'
import { clipAsset, placeAudioClips, removeAudioClips, type ClipPlacement } from '@/audio/audioOps'
import { droppedPaths, importAudioFiles } from '@/audio/importAudio'
import { useAudioUi, withImporting } from '@/audio/audioUi'
import { drawPeaks, usePeaks } from '@/audio/waveform'
import { useContextMenu } from './ContextMenu'
import './audioLane.css'

interface DropPreview {
  frame: number
  /** Known lengths (library drags); empty for files from Explorer. */
  durations: number[]
  /** Where the first clip would go if this lane is taken there. */
  note: string | null
}

/** Frame-aligned starts for clips dropped one after another. */
function sequentialStarts(startSec: number, durations: number[], fps: number): number[] {
  const out: number[] = []
  let t = startSec
  for (const d of durations) {
    out.push(t)
    t = Math.ceil((t + d) * fps - 1e-6) / fps
  }
  return out
}

const clipName = (c: AudioClip): string => {
  const a = clipAsset(getProject(), c)
  return a?.name ?? c.file.split('/').pop() ?? c.file
}

export const AudioLaneBody = memo(function AudioLaneBody(p: {
  lane: AudioLane
  clips: AudioClip[]
  fps: number
  ppf: number
  width: number
  height: number
  tint: string
}): ReactNode {
  const [drop, setDrop] = useState<DropPreview | null>(null)
  const { open: openMenu, element: menuElement } = useContextMenu()
  const pxPerSec = p.fps * p.ppf

  const frameAt = (e: React.DragEvent<HTMLDivElement>): number => {
    const r = e.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.floor((e.clientX - r.left) / p.ppf))
  }

  const onDragOver = (e: React.DragEvent<HTMLDivElement>): void => {
    const lib = isAudioDrag(e.dataTransfer)
    if (!lib && !isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    const frame = frameAt(e)
    if (drop && drop.frame === frame) return
    const durations = lib ? audioDrag.items.map((i) => i.duration) : []
    let note: string | null = null
    if (durations.length) {
      const pr = getProject()
      const lane = chooseLane(pr.audioLanes, pr.audioClips, p.lane.id, frame / p.fps, durations[0])
      if (lane !== p.lane.id) note = lane ? `→ ${pr.audioLanes.find((l) => l.id === lane)?.name ?? 'next lane'}` : '→ new lane'
    }
    setDrop({ frame, durations, note })
  }

  const onDrop = (e: React.DragEvent<HTMLDivElement>): void => {
    const lib = isAudioDrag(e.dataTransfer)
    if (!lib && !isFileDrag(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    setDrop(null)
    const start = frameAt(e) / p.fps
    const laneId = p.lane.id
    const fps = p.fps
    const place = (items: { id: Id; duration: number }[]): void => {
      const starts = sequentialStarts(start, items.map((i) => i.duration), fps)
      const placements: ClipPlacement[] = items.map((it, i) => ({ assetId: it.id, start: starts[i] }))
      placeAudioClips(placements, laneId)
    }
    if (lib) {
      const pr = getProject()
      place(draggedAudioIds(e.dataTransfer).flatMap((id) => (pr.audioAssets[id] ? [{ id, duration: pr.audioAssets[id].duration }] : [])))
      return
    }
    const paths = droppedPaths(e.dataTransfer)
    if (!paths.length) return
    void withImporting(() => importAudioFiles(paths)).then((assets) => {
      if (assets.length) place(assets.map((a) => ({ id: a.id, duration: a.duration })))
    })
  }

  const onClipMenu = useCallback(
    (c: AudioClip, e: React.MouseEvent) => {
      const a = clipAsset(getProject(), c)
      openMenu(e, [
        { heading: clipName(c) },
        { label: 'Remove clip', hint: 'Del', danger: true, onSelect: () => removeAudioClips([c.id]) },
        { separator: true },
        {
          label: 'Show in library',
          disabled: !a,
          onSelect: () => {
            useUiStore.getState().set({ libraryTab: 'audio' })
            if (a) useAudioUi.getState().set({ selection: [a.id] })
          }
        },
        { label: 'Reveal in Explorer', onSelect: () => void window.mrow.fs.reveal(absPath(c.file)) }
      ])
    },
    [openMenu]
  )

  return (
    <div
      className={cx('tl-rowbody tl-alane', p.lane.muted && 'muted', drop && 'tl-alane-drop')}
      style={{ width: p.width, height: p.height }}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
      }}
      onDrop={onDrop}
    >
      {p.clips.map((c) => (
        <Clip key={c.id} clip={c} pxPerSec={pxPerSec} height={p.height} tint={p.tint} muted={p.lane.muted} onMenu={onClipMenu} />
      ))}
      {drop && <DropGhost drop={drop} fps={p.fps} ppf={p.ppf} />}
      {menuElement}
    </div>
  )
})

function DropGhost(p: { drop: DropPreview; fps: number; ppf: number }): ReactNode {
  const { drop } = p
  const x = drop.frame * p.ppf
  if (!drop.durations.length)
    return (
      <div className="tl-adrop-line" style={{ left: x }}>
        <span>Import here</span>
      </div>
    )
  const starts = sequentialStarts(drop.frame / p.fps, drop.durations, p.fps)
  return (
    <>
      {drop.durations.map((d, i) => (
        <div key={i} className="tl-adrop" style={{ left: starts[i] * p.fps * p.ppf, width: Math.max(4, d * p.fps * p.ppf) }}>
          {i === 0 && <span>{drop.note ?? formatDuration(drop.durations.reduce((a, b) => a + b, 0))}</span>}
        </div>
      ))}
    </>
  )
}

const Clip = memo(function Clip(p: {
  clip: AudioClip
  pxPerSec: number
  height: number
  tint: string
  muted: boolean
  onMenu(c: AudioClip, e: React.MouseEvent): void
}): ReactNode {
  const c = p.clip
  const name = clipName(c)
  const width = Math.max(4, c.duration * p.pxPerSec)
  return (
    <div
      className="tl-clip tl-aclip"
      tabIndex={0}
      style={{ left: c.start * p.pxPerSec, width, ['--clip' as string]: p.tint }}
      title={`${name} · ${c.start.toFixed(2)}s – ${(c.start + c.duration).toFixed(2)}s (${formatDuration(c.duration)}) — right-click for options, Del removes`}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          e.stopPropagation()
          removeAudioClips([c.id])
        }
      }}
      onContextMenu={(e) => {
        e.currentTarget.focus()
        p.onMenu(c, e)
      }}
    >
      <ClipWave file={c.file} offset={c.offset} width={width} height={p.height - 8} pxPerSec={p.pxPerSec} color={p.tint} muted={p.muted} />
      <span>{name}</span>
    </div>
  )
})

/** Nearest ancestor that scrolls horizontally (the timeline viewport). */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement ?? null; n; n = n.parentElement) {
    const o = getComputedStyle(n).overflowX
    if (o === 'auto' || o === 'scroll') return n
  }
  return null
}

const CHUNK = 256

/**
 * Canvas covering only the visible part of the clip (plus a margin, in CHUNK steps), so long clips at high
 * zoom never make huge canvases. Redraws on scroll / zoom / resize.
 */
function ClipWave(p: { file: string; offset: number; width: number; height: number; pxPerSec: number; color: string; muted: boolean }): ReactNode {
  const ref = useRef<HTMLCanvasElement>(null)
  const peaks = usePeaks(p.file)
  const [vis, setVis] = useState<{ l: number; r: number } | null>(null)

  useLayoutEffect(() => {
    const canvas = ref.current
    const clip = canvas?.parentElement
    if (!canvas || !clip) return
    const scroller = scrollParent(clip)
    let frame = 0
    const measure = (): void => {
      frame = 0
      const cr = clip.getBoundingClientRect()
      const vr = scroller ? scroller.getBoundingClientRect() : { left: 0, right: window.innerWidth }
      const margin = 200
      const l = Math.max(0, Math.floor((vr.left - cr.left - margin) / CHUNK) * CHUNK)
      const r = Math.min(p.width, Math.ceil((vr.right - cr.left + margin) / CHUNK) * CHUNK)
      setVis((prev) => (r <= l ? null : prev && prev.l === l && prev.r === r ? prev : { l, r }))
    }
    const later = (): void => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    measure()
    scroller?.addEventListener('scroll', later, { passive: true })
    window.addEventListener('resize', later)
    const ro = scroller ? new ResizeObserver(later) : null
    if (scroller) ro?.observe(scroller)
    return () => {
      cancelAnimationFrame(frame)
      scroller?.removeEventListener('scroll', later)
      window.removeEventListener('resize', later)
      ro?.disconnect()
    }
  }, [p.width])

  useEffect(() => {
    const canvas = ref.current
    if (!canvas || !vis || !peaks) return
    const dpr = window.devicePixelRatio || 1
    const w = vis.r - vis.l
    canvas.width = Math.ceil(w * dpr)
    canvas.height = Math.ceil(p.height * dpr)
    const g = canvas.getContext('2d')
    if (!g) return
    drawPeaks(g, peaks, { offset: p.offset, pxPerSec: p.pxPerSec, fromPx: vis.l, width: w, height: p.height, color: p.color, alpha: p.muted ? 0.45 : 0.9, dpr })
  }, [vis, peaks, p.offset, p.pxPerSec, p.height, p.color, p.muted])

  return <canvas ref={ref} className="tl-clip-wave" style={vis && peaks ? { left: vis.l, width: vis.r - vis.l, height: p.height } : { display: 'none' }} />
}
