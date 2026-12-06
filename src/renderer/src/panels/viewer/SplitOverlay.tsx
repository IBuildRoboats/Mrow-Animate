/**
 * Split lines of the active shot: region tints + labels, dashed polylines (end segments extend to the
 * image edges), and the editing UI:
 *  - click a line to select it (accent color + point handles); click empty image to deselect and pick
 *    the track a region shows;
 *  - drag a point handle to move that point (Shift = 15° snap against its neighbor);
 *  - drag a line anywhere else to move the whole line;
 *  - right-click a line to insert a point there, right-click a point to remove it (lines keep 2+);
 *  - Delete / Backspace or "Delete line" removes the SELECTED line; Esc deselects.
 * All project edits go through `editSplit` (undoable, written to every targeted frame); drags edit a
 * local draft and commit once on release, so each drag is one undo step.
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { Id, Shot, SplitLine } from '@shared/project'
import { regionKey } from '@shared/project'
import { MAX_LINE_POINTS, MAX_SPLIT_POINTS, polylineIsSimple, type RegionPoly } from '@shared/splitGeometry'
import { newId } from '@shared/factory'
import { editSplit, splitScopeLabel, type SplitContext } from '@/state/splitContext'
import { useUiStore } from '@/state/uiStore'
import { Button } from '@/ui/primitives'
import { useHotkey } from '@/app/hotkeys'
import {
  UNIT_RECT,
  clampUnit,
  lineAngleDeg,
  regionsAfterAddLine,
  regionsAfterRemoveLine,
  snapEndpoint,
  type Pt,
  type Rect
} from '@/gl/math'
import { regionTrack, shotRegions, trackShortName } from './scene'
import { useViewerStore } from './viewerStore'
import { linePx, offsetPx, pathD, regionD } from './splitDraw'

interface Drag {
  /** 'pt' = one point, 'line' = the whole line, 'bg' = empty image (click = region menu). */
  kind: 'pt' | 'line' | 'bg'
  id: Id | null
  /** Point index for 'pt'. */
  index: number
  start: Pt
  client: Pt
  orig: Pt[]
  moved: boolean
}

/** Default offsets for successive new lines so they don't stack on top of each other. */
const NEW_LINE_X = [0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.1]
const MAX_FEATHER = 0.1
/** Shortest allowed segment, in image heights (pixel space). */
const MIN_SEGMENT = 0.015

export function addSplitLine(ctx: SplitContext): Id {
  const id = newId()
  const x = NEW_LINE_X[ctx.split.lines.length % NEW_LINE_X.length]
  editSplit(ctx, 'Add split line', (s) => {
    const first = s.lines.length === 0
    s.lines.push({ id, points: [{ x: x + 0.05, y: 0 }, { x: x - 0.05, y: 1 }], feather: 0 })
    if (first && Object.keys(s.regions).length === 0 && ctx.shot.tracks.length > 1) {
      // Left of a top->bottom line is '+': Track 1 left, Track 2 right (like the mockup).
      s.regions = { '+': ctx.shot.tracks[0].id, '-': ctx.shot.tracks[1].id }
    } else {
      s.regions = regionsAfterAddLine(s.regions)
    }
  })
  return id
}

export function deleteSplitLine(ctx: SplitContext, lineId: Id): void {
  const index = ctx.split.lines.findIndex((l) => l.id === lineId)
  if (index < 0) return
  editSplit(ctx, 'Delete split line', (s) => {
    s.lines.splice(index, 1)
    s.regions = s.lines.length ? regionsAfterRemoveLine(s.regions, index) : {}
  })
}

/** Replaces one line's points (one undo step). Region keys are per-line sides, so the region map stays. */
function setLinePoints(ctx: SplitContext, label: string, lineId: Id, points: Pt[]): void {
  editSplit(ctx, label, (s) => {
    const l = s.lines.find((x) => x.id === lineId)
    if (l) l.points = points.map((p) => ({ x: p.x, y: p.y }))
  })
}

/** Points an editor change may produce: no tiny segments, no self-crossing (sides stay well defined). */
export function validLinePoints(points: Pt[], aspect: number): boolean {
  for (let i = 0; i + 1 < points.length; i++) {
    if (Math.hypot((points[i + 1].x - points[i].x) * aspect, points[i + 1].y - points[i].y) < MIN_SEGMENT) return false
  }
  return polylineIsSimple(points)
}

/**
 * Where a right-click on piece `ins` of a line inserts a point: the click projected onto that piece
 * (piece 0 = start ray, piece i = segment P(i-1)→P(i), piece n = end ray), so the shape doesn't change.
 */
export function insertPointOnLine(points: Pt[], ins: number, p: Pt): Pt[] | null {
  const n = points.length
  const [a, b] = ins === 0 ? [points[0], points[1]] : ins >= n ? [points[n - 2], points[n - 1]] : [points[ins - 1], points[ins]]
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-12) return null
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
  if (ins === 0) t = Math.min(t, 0)
  else if (ins >= n) t = Math.max(t, 1)
  else t = Math.min(1, Math.max(0, t))
  const q = clampUnit({ x: a.x + t * dx, y: a.y + t * dy })
  const at = Math.min(ins, n)
  return [...points.slice(0, at), q, ...points.slice(at)]
}

/** Topmost y of a convex polygon along the vertical x = cx (for placing region labels). */
function topAt(poly: Pt[], cx: number): number {
  let best = Infinity
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i]
    const q = poly[(i + 1) % poly.length]
    if ((p.x - cx) * (q.x - cx) > 0) continue
    const y = Math.abs(q.x - p.x) < 1e-9 ? Math.min(p.y, q.y) : p.y + ((cx - p.x) / (q.x - p.x)) * (q.y - p.y)
    best = Math.min(best, y)
  }
  return Number.isFinite(best) ? best : 0
}

/** Piece of a region that holds its label anchor (labels are kept below that piece's top edge). */
function anchorPiece(r: RegionPoly): Pt[] {
  const inside = (poly: Pt[]): boolean => {
    let pos = false
    let neg = false
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]
      const b = poly[(i + 1) % poly.length]
      const c = (b.x - a.x) * (r.anchor.y - a.y) - (b.y - a.y) * (r.anchor.x - a.x)
      if (c > 1e-12) pos = true
      if (c < -1e-12) neg = true
    }
    return !(pos && neg)
  }
  return r.polys.find(inside) ?? r.polys[0]
}

export function SplitOverlay(props: {
  ctx: SplitContext
  activeTrackId: Id | null
  W: number
  H: number
  /** Camera zoom rect (full-frame normalized) — lines are mapped through it; editing is disabled. */
  zr: Rect | null
  editing: boolean
}): ReactNode {
  const { ctx, W, H, zr } = props
  const shot = ctx.shot
  const split = ctx.split
  const selectedId = useViewerStore((s) => s.selectedLineId)
  const setViewer = useViewerStore((s) => s.set)
  const [draft, setDraft] = useState<SplitLine[] | null>(null)
  const [dragging, setDragging] = useState<{ id: Id; index: number } | null>(null)
  const [featherDraft, setFeatherDraft] = useState<number | null>(null)
  const [menu, setMenu] = useState<{ x: number; y: number; key: string } | null>(null)
  const drag = useRef<Drag | null>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const canEdit = props.editing && !zr
  const aspect = W / Math.max(1, H)

  // Drop a stale selection / draft when the shot changes.
  useEffect(() => {
    setDraft(null)
    setMenu(null)
  }, [shot.id])
  useEffect(() => {
    if (selectedId && !split.lines.some((l) => l.id === selectedId)) setViewer({ selectedLineId: null })
  }, [split.lines, selectedId, setViewer])
  useEffect(() => {
    if (!canEdit) setMenu(null)
  }, [canEdit])

  let lines = draft ?? split.lines
  if (featherDraft !== null && selectedId)
    lines = lines.map((l) => (l.id === selectedId ? { ...l, feather: featherDraft } : l))
  const selected = canEdit ? (lines.find((l) => l.id === selectedId) ?? null) : null
  const z = zr ?? UNIT_RECT
  const toPx = (p: Pt): Pt => ({ x: ((p.x - z.x) / z.w) * W, y: ((p.y - z.y) / z.h) * H })
  const regions = lines.length ? shotRegions(lines) : []
  const totalPoints = split.lines.reduce((a, l) => a + l.points.length, 0)

  const norm = (e: { clientX: number; clientY: number }): Pt => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  const lineById = (id: string | null): SplitLine | undefined => (id ? split.lines.find((l) => l.id === id) : undefined)

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!canEdit || e.button !== 0) return
    const t = e.target as Element
    const kind = t.getAttribute('data-kind')
    const id = t.getAttribute('data-id')
    const p = norm(e)
    svgRef.current!.setPointerCapture(e.pointerId)
    setMenu(null)
    const line = lineById(id)
    const base = { start: p, client: { x: e.clientX, y: e.clientY }, moved: false }
    if (line && (kind === 'pt' || kind === 'seg')) {
      setViewer({ selectedLineId: line.id })
      const index = kind === 'pt' ? Number(t.getAttribute('data-index')) : -1
      drag.current = { kind: kind === 'pt' ? 'pt' : 'line', id: line.id, index, orig: line.points, ...base }
    } else {
      drag.current = { kind: 'bg', id: null, index: -1, orig: [], ...base }
    }
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.client.x, e.clientY - d.client.y) < 3) return
    d.moved = true
    if (d.kind === 'bg' || !d.id) return
    const o = d.orig
    let points: Pt[]
    if (d.kind === 'pt') {
      const p = clampUnit(norm(e))
      const neighbor = o[d.index > 0 ? d.index - 1 : 1]
      const q = e.shiftKey ? snapEndpoint(neighbor, p, aspect) : p
      points = o.map((x, i) => (i === d.index ? q : x))
      setDragging({ id: d.id, index: d.index })
    } else {
      const raw = norm(e)
      const xs = o.map((p) => p.x)
      const ys = o.map((p) => p.y)
      const dx = Math.min(1 - Math.max(...xs), Math.max(-Math.min(...xs), raw.x - d.start.x))
      const dy = Math.min(1 - Math.max(...ys), Math.max(-Math.min(...ys), raw.y - d.start.y))
      points = o.map((p) => ({ x: p.x + dx, y: p.y + dy }))
    }
    if (d.kind === 'pt' && !validLinePoints(points, aspect)) return // keep the last valid shape
    setDraft(split.lines.map((l) => (l.id === d.id ? { ...l, points } : l)))
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    drag.current = null
    setDragging(null)
    if (!d) return
    if (d.kind === 'bg') {
      if (!d.moved) {
        setViewer({ selectedLineId: null })
        if (split.lines.length) {
          const p = norm(e)
          setMenu({ x: p.x * W, y: p.y * H, key: regionKey(split.lines, p) })
        }
      }
      return
    }
    if (d.moved && draft && d.id) {
      const moved = draft.find((l) => l.id === d.id)
      if (moved) setLinePoints(ctx, d.kind === 'pt' ? 'Move split point' : 'Move split line', d.id, moved.points)
    }
    setDraft(null)
  }

  /** Right-click: on a line inserts a point, on a point removes it. */
  const onContextMenu = (e: ReactMouseEvent<SVGSVGElement>): void => {
    e.preventDefault()
    if (!canEdit || drag.current) return
    const t = e.target as Element
    const kind = t.getAttribute('data-kind')
    const line = lineById(t.getAttribute('data-id'))
    if (!line) return
    setMenu(null)
    setViewer({ selectedLineId: line.id })
    if (kind === 'pt') {
      const index = Number(t.getAttribute('data-index'))
      if (line.points.length <= 2) return
      const points = line.points.filter((_, i) => i !== index)
      if (validLinePoints(points, aspect)) setLinePoints(ctx, 'Remove split point', line.id, points)
    } else if (kind === 'seg') {
      if (line.points.length >= MAX_LINE_POINTS || totalPoints >= MAX_SPLIT_POINTS) return
      const points = insertPointOnLine(line.points, Number(t.getAttribute('data-ins')), norm(e))
      if (points && validLinePoints(points, aspect)) setLinePoints(ctx, 'Add split point', line.id, points)
    }
  }

  const commitFeather = (): void => {
    if (featherDraft === null || !selectedId) return
    const v = featherDraft
    editSplit(ctx, 'Split feather', (s) => {
      const l = s.lines.find((x) => x.id === selectedId)
      if (l) l.feather = v
    })
    setFeatherDraft(null)
  }

  const assign = (key: string, trackId: Id): void => {
    editSplit(ctx, 'Assign split region', (s) => {
      s.regions[key] = trackId
    })
    setMenu(null)
  }

  if (W < 2 || H < 2) return null

  // ---- region tints + labels
  const regionEls: ReactNode[] = []
  const labels: ReactNode[] = []
  for (const r of regions) {
    const track = regionTrack(shot, split.regions, r.key)
    regionEls.push(<path key={`r${r.key}`} className="region" d={regionD(r.polys, toPx)} fill={track.color} fillOpacity={0.1} />)
    if (!zr && r.area > 0.01) {
      const top = topAt(anchorPiece(r), r.anchor.x)
      // Keep clear of the HUD pills along the top edge.
      const y = Math.min(r.anchor.y * H, top * H + 48)
      const rec = track.id === props.activeTrackId
      labels.push(
        <div key={`l${r.key}`} className="lv-region-label" style={{ left: r.anchor.x * W, top: y }}>
          <span className="lv-region-tag" style={{ background: track.color }} title={track.name}>
            {trackShortName(shot, track)}
          </span>
          <span className={`lv-region-sub${rec ? ' rec' : ''}`}>
            {rec ? 'REC' : track.name}
            {track.locked ? ' · locked' : ''}
          </span>
        </div>
      )
    }
  }

  // ---- lines (selected one last, so it and its handles sit on top)
  const ordered = selected ? [...lines.filter((l) => l !== selected), selected] : lines
  const lineEls: ReactNode[] = []
  let angleLabel: ReactNode = null
  for (const l of ordered) {
    const px = linePx(l, toPx, W, H)
    if (px.length < 2) continue
    const isSel = l === selected
    const color = isSel ? 'var(--accent)' : '#fff'
    const d = pathD(px)
    // Feather band (±feather/2 of image width, perpendicular to the line).
    let band: ReactNode = null
    if (l.feather > 0) {
      const off = (l.feather * W) / z.w / 2
      band = (
        <g opacity={0.45} fill="none" stroke={color} strokeWidth={1} strokeDasharray="2 4">
          <path d={pathD(offsetPx(px, off))} />
          <path d={pathD(offsetPx(px, -off))} />
        </g>
      )
    }
    lineEls.push(
      <g key={l.id}>
        {band}
        <path d={d} fill="none" stroke="rgba(0,0,0,0.6)" strokeWidth={isSel ? 4.5 : 3.5} strokeLinejoin="round" />
        <path d={d} fill="none" stroke={color} strokeWidth={isSel ? 2.2 : 1.6} strokeDasharray="7 5" strokeLinejoin="round" />
        {canEdit &&
          px.slice(0, -1).map((p, i) => (
            <line
              key={`s${i}`}
              className="hit"
              data-kind="seg"
              data-id={l.id}
              data-ins={i}
              x1={p.x}
              y1={p.y}
              x2={px[i + 1].x}
              y2={px[i + 1].y}
              stroke="transparent"
              strokeWidth={16}
            >
              <title>{isSel ? 'Drag to move the line · right-click to add a point' : 'Click to select this line'}</title>
            </line>
          ))}
        {isSel &&
          l.points.map((p, i) => {
            const h = toPx(p)
            const active = dragging?.id === l.id && dragging.index === i
            return (
              <g key={`p${i}`}>
                <circle className="handle" data-kind="pt" data-id={l.id} data-index={i} cx={h.x} cy={h.y} r={10} fill="transparent">
                  <title>{l.points.length > 2 ? 'Drag to move · right-click to remove' : 'Drag to move'}</title>
                </circle>
                <circle
                  className="handle-dot"
                  cx={h.x}
                  cy={h.y}
                  r={active ? 7.5 : 6}
                  fill={i === 0 || i === l.points.length - 1 ? 'var(--accent)' : '#fff'}
                  stroke="rgba(0,0,0,0.75)"
                  strokeWidth={1.5}
                  pointerEvents="none"
                />
              </g>
            )
          })}
      </g>
    )
    if (isSel) {
      // Angle readout: the segment being dragged (point and its snap neighbor), or a straight line's angle.
      const dragIdx = dragging?.id === l.id ? dragging.index : -1
      if (dragIdx >= 0 || l.points.length === 2) {
        const a = dragIdx >= 0 ? l.points[dragIdx > 0 ? dragIdx - 1 : 1] : l.points[0]
        const b = dragIdx >= 0 ? l.points[dragIdx] : l.points[1]
        const m = dragIdx >= 0 ? toPx(b) : toPx({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })
        angleLabel = (
          <div className="lv-angle" style={{ left: m.x + (dragIdx >= 0 ? 8 : 0), top: m.y }}>
            {Math.round(lineAngleDeg(a, b, aspect))}°
          </div>
        )
      }
    }
  }

  const feather = featherDraft ?? selected?.feather ?? 0
  return (
    <>
      <svg
        ref={svgRef}
        className={`lv-svg${canEdit ? ' interactive' : ''}`}
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onContextMenu={onContextMenu}
        onPointerCancel={() => {
          drag.current = null
          setDraft(null)
          setDragging(null)
        }}
      >
        {regionEls}
        {lineEls}
      </svg>
      {labels}
      {angleLabel}
      {canEdit && <SplitEditKeys ctx={ctx} closeMenu={menu ? () => setMenu(null) : null} />}
      {canEdit && (
        <div className="lv-editbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="lbl">Split lines · {split.lines.length}</span>
          <span className="lbl lv-split-scope" title="Edits apply only to these frames. Select frames in the timeline (Shift/Ctrl-click) to edit several at once.">
            Editing {splitScopeLabel(ctx)}
          </span>
          <Button size="sm" onClick={() => setViewer({ selectedLineId: addSplitLine(ctx) })} title="Add a split line">
            Add line
          </Button>
          {/* Wrapped: disabled buttons don't show their own tooltip. */}
          <span title={selected ? 'Delete the selected line (Del)' : 'Click a line to select it'}>
            <Button size="sm" variant="ghost" disabled={!selected} onClick={() => selected && deleteSplitLine(ctx, selected.id)}>
              Delete line
            </Button>
          </span>
          <span className="lbl">Feather</span>
          <div className="ui-slider" style={{ width: 170, flex: 'none' }}>
            <input
              type="range"
              min={0}
              max={MAX_FEATHER}
              step={0.001}
              value={feather}
              disabled={!selected}
              style={{ ['--pct' as string]: `${(feather / MAX_FEATHER) * 100}%` }}
              onChange={(e) => setFeatherDraft(Number(e.target.value))}
              onPointerUp={commitFeather}
              onKeyUp={commitFeather}
              onBlur={commitFeather}
              title={selected ? 'Seam softness (hard cut → soft blend)' : 'Click a line to select it'}
            />
            <span className="ui-slider-val mono">{(feather * 100).toFixed(1)}%</span>
          </div>
          <span
            className="lbl"
            title="Click a line to select it. Drag a point to move it, drag the line to move all of it. Right-click the line to add a point, right-click a point to remove it. Shift snaps to 15°."
          >
            Right-click: add / remove point · Shift: 15°
          </span>
          <Button size="sm" variant="primary" onClick={() => useUiStore.getState().set({ editingSplitLines: false })}>
            Done
          </Button>
        </div>
      )}
      {canEdit && menu && (
        <RegionMenu
          shot={shot}
          x={menu.x}
          y={menu.y}
          W={W}
          H={H}
          current={regionTrack(shot, split.regions, menu.key).id}
          onPick={(id) => assign(menu.key, id)}
          onClose={() => setMenu(null)}
        />
      )}
    </>
  )
}

function SplitEditKeys(props: { ctx: SplitContext; closeMenu: (() => void) | null }): ReactNode {
  const del = (): void | false => {
    const id = useViewerStore.getState().selectedLineId
    if (!id || !props.ctx.split.lines.some((l) => l.id === id)) return false
    deleteSplitLine(props.ctx, id)
  }
  useHotkey('Delete', 'Delete selected split line', del)
  useHotkey('Backspace', 'Delete selected split line', del)
  useHotkey('Escape', 'Deselect split line / leave split-line editing', () => {
    if (props.closeMenu) props.closeMenu()
    else if (useViewerStore.getState().selectedLineId) useViewerStore.getState().set({ selectedLineId: null })
    else useUiStore.getState().set({ editingSplitLines: false })
  })
  return null
}

function RegionMenu(props: {
  shot: Shot
  x: number
  y: number
  W: number
  H: number
  current: Id
  onPick: (trackId: Id) => void
  onClose: () => void
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null)
  const onClose = useRef(props.onClose)
  onClose.current = props.onClose
  useEffect(() => {
    const down = (e: PointerEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose.current()
    }
    // Deferred so the click that opened the menu doesn't immediately close it.
    const t = setTimeout(() => window.addEventListener('pointerdown', down), 0)
    return () => {
      clearTimeout(t)
      window.removeEventListener('pointerdown', down)
    }
  }, [])
  const menuH = 30 + props.shot.tracks.length * 24
  const left = Math.min(props.x, props.W - 150)
  const top = Math.min(props.y, props.H - menuH - 4)
  return (
    <div ref={ref} className="lv-menu" style={{ left: Math.max(4, left), top: Math.max(4, top) }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="lv-menu-title">Region shows</div>
      {props.shot.tracks.map((t, i) => (
        <button key={t.id} className={t.id === props.current ? 'active' : undefined} onClick={() => props.onPick(t.id)}>
          <span className="lv-swatch" style={{ background: t.color }} />
          T{i + 1} · {t.name}
          {!t.visible && <span className="dim"> (hidden)</span>}
        </button>
      ))}
    </div>
  )
}
