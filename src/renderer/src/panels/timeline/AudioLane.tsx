/**
 * Audio lane body: clips (with waveforms), drops from Library > Audio or Explorer, clip menu / Delete.
 * Editing (each one undo step): Select tool drags a clip (left / right in whole frames, up / down to another
 * audio lane; refused if it would overlap a clip there) or trims it by its edges; Razor (C) cuts the clip at
 * the frame boundary under the pointer; Slip (Y) shifts the audio inside a trimmed clip.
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
import { clipAsset, moveAudioClip, placeAudioClips, removeAudioClips, setAudioClipTiming, splitAudioClip, type ClipPlacement } from '@/audio/audioOps'
import { laneFree, neighbourLimits, slipClip, trimClip } from '@shared/audioEdit'
import { toast } from '@/state/uiStore'
import { boundaryAtX } from './timelineMath'
import { useTimelineTool } from './tools'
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
  const tool = useTimelineTool((s) => s.tool)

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
      className={cx('tl-rowbody tl-alane', `tool-${tool}`, p.lane.muted && 'muted', drop && 'tl-alane-drop')}
      data-alane={p.lane.id}
      style={{ width: p.width, height: p.height }}
      onDragOver={onDragOver}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null)
      }}
      onDrop={onDrop}
    >
      {p.clips.map((c) => (
        <Clip key={c.id} clip={c} fps={p.fps} ppf={p.ppf} height={p.height} tint={p.tint} muted={p.lane.muted} onMenu={onClipMenu} />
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

/** Pointer travel (px) before a drag starts moving (a plain click only selects). */
const MOVE_PX = 3
/** Width (px) of the trim handles at each end of a clip (Select tool). */
const EDGE_PX = 6

type DragMode = 'move' | 'start' | 'end' | 'slip'

interface ClipDrag {
  mode: DragMode
  x0: number
  moved: boolean
  /** Source audio length (slip / extending an edge); null = unknown. */
  source: number | null
}

/** What a drag would do if released now. */
interface ClipPreview {
  start: number
  offset: number
  duration: number
  laneId: Id
  /** Vertical shift (px) to the lane under the pointer (move). */
  dy: number
  ok: boolean
  text: string
}

const LABELS: Record<DragMode, string> = { move: 'Move audio clip', start: 'Trim audio clip', end: 'Trim audio clip', slip: 'Slip audio clip' }

const signed = (frames: number): string => `${frames > 0 ? '+' : frames < 0 ? '−' : '±'}${Math.abs(frames)} ${Math.abs(frames) === 1 ? 'frame' : 'frames'}`

const Clip = memo(function Clip(p: {
  clip: AudioClip
  fps: number
  ppf: number
  height: number
  tint: string
  muted: boolean
  onMenu(c: AudioClip, e: React.MouseEvent): void
}): ReactNode {
  const c = p.clip
  const tool = useTimelineTool((s) => s.tool)
  const pxPerSec = p.fps * p.ppf
  const drag = useRef<ClipDrag | null>(null)
  const [preview, setPreviewState] = useState<ClipPreview | null>(null)
  const previewRef = useRef<ClipPreview | null>(null)
  const setPreview = (v: ClipPreview | null): void => {
    previewRef.current = v
    setPreviewState(v)
  }
  const [cutAt, setCutAt] = useState<number | null>(null)
  const name = clipName(c)

  const v = preview ?? c
  const width = Math.max(4, v.duration * pxPerSec)

  /** Lane-relative x (px) of a pointer event. */
  const laneX = (e: React.PointerEvent | React.MouseEvent): number => {
    const lane = (e.currentTarget as HTMLElement).closest('[data-alane]')
    return e.clientX - (lane?.getBoundingClientRect().left ?? 0)
  }
  /** Razor position: the frame boundary nearest the pointer, as seconds; null if not inside the clip. */
  const razorAt = (e: React.PointerEvent | React.MouseEvent): number | null => {
    const at = boundaryAtX(laneX(e), p.ppf) / p.fps
    return at > c.start + 1e-6 && at < c.start + c.duration - 1e-6 ? at : null
  }

  const compute = (d: ClipDrag, e: React.PointerEvent): ClipPreview => {
    const pr = getProject()
    const frames = Math.round((e.clientX - d.x0) / p.ppf)
    const base = { start: c.start, offset: c.offset, duration: c.duration, laneId: c.laneId, dy: 0, ok: true }
    if (d.mode === 'move') {
      const start = Math.max(0, Math.round(c.start * p.fps) + frames) / p.fps
      // Lane under the pointer (any audio lane), else stay on this one.
      const own = (e.currentTarget as HTMLElement).closest('[data-alane]') as HTMLElement | null
      const hit = document.elementsFromPoint(e.clientX, e.clientY).find((el) => el instanceof HTMLElement && el.dataset.alane) as HTMLElement | undefined
      const target = hit ?? own
      const laneId = target?.dataset.alane ?? c.laneId
      const dy = target && own ? target.getBoundingClientRect().top - own.getBoundingClientRect().top : 0
      const ok = laneFree(pr.audioClips, laneId, start, c.duration, c.id)
      const lane = pr.audioLanes.find((l) => l.id === laneId)
      const where = laneId !== c.laneId ? ` → ${lane?.name ?? 'lane'}` : ''
      return { ...base, start, laneId, dy, ok, text: ok ? `${formatDuration(start)}${where}` : `taken${where}` }
    }
    if (d.mode === 'slip') {
      const offset = slipClip(c, frames / p.fps, d.source ?? c.offset + c.duration)
      return { ...base, offset, text: `slip ${signed(Math.round((c.offset - offset) * p.fps))}` }
    }
    const lim = { ...neighbourLimits(pr.audioClips, c), sourceDuration: d.source, minDuration: 1 / p.fps }
    const edge = d.mode === 'start' ? c.start : c.start + c.duration
    const t = trimClip(c, d.mode, Math.max(0, Math.round(edge * p.fps) + frames) / p.fps, lim)
    return { ...base, ...t, text: formatDuration(t.duration) }
  }

  const finish = (apply: boolean): void => {
    const d = drag.current
    const pv = previewRef.current
    drag.current = null
    setPreview(null)
    if (!apply || !d?.moved || !pv) return
    if (d.mode === 'move') {
      if (!moveAudioClip(c.id, pv.laneId, pv.start)) toast('That spot is taken by another clip')
    } else setAudioClipTiming(c.id, { start: pv.start, offset: pv.offset, duration: pv.duration }, LABELS[d.mode])
  }

  return (
    <div
      className={cx('tl-clip tl-aclip', preview && 'dragging', preview && !preview.ok && 'bad')}
      tabIndex={0}
      style={{
        left: v.start * pxPerSec,
        width,
        transform: preview?.dy ? `translateY(${preview.dy}px)` : undefined,
        ['--clip' as string]: p.tint
      }}
      title={`${name} · ${c.start.toFixed(2)}s – ${(c.start + c.duration).toFixed(2)}s (${formatDuration(c.duration)}) — ${
        tool === 'razor' ? 'click to cut here' : tool === 'slip' ? 'drag to slip the audio inside the clip' : 'drag to move, drag an edge to trim'
      }; right-click for options, Del removes`}
      onPointerDown={(e) => {
        e.stopPropagation()
        if (e.button !== 0 || tool === 'razor') return
        const target = e.target as HTMLElement
        const mode: DragMode = tool === 'slip' ? 'slip' : target.dataset.edge === 'start' ? 'start' : target.dataset.edge === 'end' ? 'end' : 'move'
        const source = clipAsset(getProject(), c)?.duration ?? null
        if (mode === 'slip' && (source == null || source <= c.duration + 1e-6)) {
          toast(source == null ? 'Unknown audio length: can’t slip this clip' : 'Nothing to slip: the clip plays the whole file (trim it first)')
          return
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = { mode, x0: e.clientX, moved: false, source }
      }}
      onPointerMove={(e) => {
        if (tool === 'razor') {
          const at = razorAt(e)
          if (at !== cutAt) setCutAt(at)
          return
        }
        const d = drag.current
        if (!d || !e.currentTarget.hasPointerCapture(e.pointerId)) return
        if (!d.moved && Math.abs(e.clientX - d.x0) < MOVE_PX && d.mode !== 'move') return
        if (!d.moved && d.mode === 'move' && Math.abs(e.clientX - d.x0) < MOVE_PX) {
          // Moving to another lane counts as moving too.
          const lane = (e.currentTarget as HTMLElement).closest('[data-alane]')?.getBoundingClientRect()
          if (!lane || (e.clientY >= lane.top && e.clientY < lane.bottom)) return
        }
        d.moved = true
        setPreview(compute(d, e))
      }}
      onPointerLeave={() => cutAt !== null && setCutAt(null)}
      onPointerUp={(e) => {
        if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId)) finish(true)
      }}
      onPointerCancel={() => drag.current && finish(false)}
      onLostPointerCapture={() => drag.current && finish(false)}
      onClick={(e) => {
        if (tool !== 'razor') return
        const at = razorAt(e)
        if (at !== null && splitAudioClip(c.id, at)) setCutAt(null)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault()
          e.stopPropagation()
          removeAudioClips([c.id])
        } else if (e.key === 'Escape' && drag.current) finish(false)
      }}
      onContextMenu={(e) => {
        e.currentTarget.focus()
        p.onMenu(c, e)
      }}
    >
      <ClipWave file={c.file} offset={v.offset} width={width} height={p.height - 8} pxPerSec={pxPerSec} color={p.tint} muted={p.muted} />
      <span>{preview ? preview.text : name}</span>
      {tool === 'select' && width > EDGE_PX * 3 && (
        <>
          <i className="tl-aclip-edge start" data-edge="start" style={{ width: EDGE_PX }} />
          <i className="tl-aclip-edge end" data-edge="end" style={{ width: EDGE_PX }} />
        </>
      )}
      {tool === 'razor' && cutAt !== null && <div className="tl-aclip-cut" style={{ left: (cutAt - c.start) * pxPerSec }} />}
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
