/**
 * Split lines of the active shot: region tints + labels, infinite dashed lines, and the editing UI
 * (drag endpoints / body, Shift = 15° snap, angle readout, region -> track assignment menu,
 * add / delete / feather). All project edits go through `mutate` (undoable); drags edit a local
 * draft and commit once on release.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { Id, Shot, SplitLine } from '@shared/project'
import { regionKey } from '@shared/project'
import { newId } from '@shared/factory'
import { editSplit, splitScopeLabel, type SplitContext } from '@/state/splitContext'
import { useUiStore } from '@/state/uiStore'
import { Button } from '@/ui/primitives'
import { useHotkey } from '@/app/hotkeys'
import {
  UNIT_RECT,
  clampUnit,
  clipInfiniteLine,
  lineAngleDeg,
  regionsAfterAddLine,
  regionsAfterRemoveLine,
  snapEndpoint,
  type Pt,
  type Rect
} from '@/gl/math'
import { regionTrack, shotRegions, trackShortName } from './scene'
import { useViewerStore } from './viewerStore'

type DragKind = 'a' | 'b' | 'body' | 'bg'
interface Drag {
  kind: DragKind
  id: Id | null
  start: Pt
  client: Pt
  orig: SplitLine | null
  moved: boolean
}

/** Default offsets for successive new lines so they don't stack on top of each other. */
const NEW_LINE_X = [0.5, 0.3, 0.7, 0.2, 0.8, 0.4, 0.6, 0.1]
const MAX_FEATHER = 0.1

export function addSplitLine(ctx: SplitContext): Id {
  const id = newId()
  const x = NEW_LINE_X[ctx.split.lines.length % NEW_LINE_X.length]
  editSplit(ctx, 'Add split line', (s) => {
    const first = s.lines.length === 0
    s.lines.push({ id, a: { x: x + 0.05, y: 0 }, b: { x: x - 0.05, y: 1 }, feather: 0 })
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
  const selected = lines.find((l) => l.id === selectedId) ?? null
  const z = zr ?? UNIT_RECT
  const toPx = (p: Pt): Pt => ({ x: ((p.x - z.x) / z.w) * W, y: ((p.y - z.y) / z.h) * H })
  const regions = lines.length ? shotRegions(lines) : []

  const norm = (e: { clientX: number; clientY: number }): Pt => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }

  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>): void => {
    if (!canEdit || e.button !== 0) return
    const t = e.target as Element
    const kind = t.getAttribute('data-kind') as DragKind | null
    const id = t.getAttribute('data-id')
    const p = norm(e)
    svgRef.current!.setPointerCapture(e.pointerId)
    setMenu(null)
    if (kind && id) {
      setViewer({ selectedLineId: id })
      drag.current = { kind, id, start: p, client: { x: e.clientX, y: e.clientY }, orig: lines.find((l) => l.id === id) ?? null, moved: false }
    } else {
      drag.current = { kind: 'bg', id: null, start: p, client: { x: e.clientX, y: e.clientY }, orig: null, moved: false }
    }
  }

  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.client.x, e.clientY - d.client.y) < 3) return
    d.moved = true
    if (d.kind === 'bg' || !d.orig) return
    const o = d.orig
    const p = clampUnit(norm(e))
    let a = o.a
    let b = o.b
    if (d.kind === 'a') a = e.shiftKey ? snapEndpoint(o.b, p, aspect) : p
    else if (d.kind === 'b') b = e.shiftKey ? snapEndpoint(o.a, p, aspect) : p
    else {
      const raw = norm(e)
      const dx = Math.min(1 - Math.max(o.a.x, o.b.x), Math.max(-Math.min(o.a.x, o.b.x), raw.x - d.start.x))
      const dy = Math.min(1 - Math.max(o.a.y, o.b.y), Math.max(-Math.min(o.a.y, o.b.y), raw.y - d.start.y))
      a = { x: o.a.x + dx, y: o.a.y + dy }
      b = { x: o.b.x + dx, y: o.b.y + dy }
    }
    if (Math.hypot((a.x - b.x) * aspect, a.y - b.y) < 0.02) return // keep the line non-degenerate
    setDraft(split.lines.map((l) => (l.id === d.id ? { ...l, a, b } : l)))
  }

  const onPointerUp = (e: ReactPointerEvent<SVGSVGElement>): void => {
    const d = drag.current
    drag.current = null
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
      if (moved)
        editSplit(ctx, 'Move split line', (s) => {
          const l = s.lines.find((x) => x.id === d.id)
          if (l) {
            l.a = { ...moved.a }
            l.b = { ...moved.b }
          }
        })
    }
    setDraft(null)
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
  if (lines.length) {
    for (const r of regions) {
      const track = regionTrack(shot, split.regions, r.key)
      const pts = r.poly.map(toPx)
      regionEls.push(
        <polygon
          key={`r${r.key}`}
          className="region"
          points={pts.map((p) => `${p.x},${p.y}`).join(' ')}
          fill={track.color}
          fillOpacity={0.1}
        />
      )
      if (!zr && r.area > 0.01) {
        const top = topAt(r.poly, r.centroid.x)
        // Keep clear of the HUD pills along the top edge.
        const y = Math.min(r.centroid.y * H, top * H + 48)
        const rec = track.id === props.activeTrackId
        labels.push(
          <div key={`l${r.key}`} className="lv-region-label" style={{ left: r.centroid.x * W, top: y }}>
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
  }

  // ---- lines
  const lineEls: ReactNode[] = []
  let angleLabel: ReactNode = null
  for (const l of lines) {
    const seg = clipInfiniteLine(toPx(l.a), toPx(l.b), { x: 0, y: 0, w: W, h: H })
    if (!seg) continue
    const [p, q] = seg
    const isSel = canEdit && l.id === selectedId
    const color = isSel ? 'var(--accent)' : '#fff'
    // Feather band (±feather/2 of image width, perpendicular to the line).
    let band: ReactNode = null
    if (l.feather > 0) {
      const dx = q.x - p.x
      const dy = q.y - p.y
      const len = Math.hypot(dx, dy) || 1
      const off = (l.feather * W) / z.w / 2
      const nx = (-dy / len) * off
      const ny = (dx / len) * off
      band = (
        <g opacity={0.45}>
          <line x1={p.x + nx} y1={p.y + ny} x2={q.x + nx} y2={q.y + ny} stroke={color} strokeWidth={1} strokeDasharray="2 4" />
          <line x1={p.x - nx} y1={p.y - ny} x2={q.x - nx} y2={q.y - ny} stroke={color} strokeWidth={1} strokeDasharray="2 4" />
        </g>
      )
    }
    lineEls.push(
      <g key={l.id}>
        {band}
        <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="rgba(0,0,0,0.6)" strokeWidth={3.5} />
        <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={color} strokeWidth={1.6} strokeDasharray="7 5" />
        {canEdit && (
          <line className="hit" data-kind="body" data-id={l.id} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke="transparent" strokeWidth={14} />
        )}
        {canEdit &&
          (['a', 'b'] as const).map((k) => {
            const h = toPx(l[k])
            return (
              <circle
                key={k}
                className="handle"
                data-kind={k}
                data-id={l.id}
                cx={h.x}
                cy={h.y}
                r={isSel ? 6.5 : 5}
                fill={isSel ? 'var(--accent)' : '#fff'}
                stroke="rgba(0,0,0,0.7)"
                strokeWidth={1.5}
              />
            )
          })}
      </g>
    )
    if (isSel) {
      const m = toPx({ x: (l.a.x + l.b.x) / 2, y: (l.a.y + l.b.y) / 2 })
      angleLabel = (
        <div className="lv-angle" style={{ left: m.x, top: m.y }}>
          {Math.round(lineAngleDeg(l.a, l.b, aspect))}°
        </div>
      )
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
        onPointerCancel={() => {
          drag.current = null
          setDraft(null)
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
          <span className="lbl">
            Split lines · {split.lines.length}
          </span>
          <span className="lbl lv-split-scope" title="Edits apply only to these frames. Select frames in the timeline (Shift/Ctrl-click) to edit several at once.">
            Editing {splitScopeLabel(ctx)}
          </span>
          <Button size="sm" onClick={() => setViewer({ selectedLineId: addSplitLine(ctx) })} title="Add a split line">
            Add line
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!selected}
            onClick={() => selected && deleteSplitLine(ctx, selected.id)}
            title="Delete the selected line (Del)"
          >
            Delete
          </Button>
          <span className="lbl">Feather</span>
          <div className="ui-slider" style={{ width: 170, flex: "none" }}>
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
              title="Seam softness (hard cut → soft blend)"
            />
            <span className="ui-slider-val mono">{(feather * 100).toFixed(1)}%</span>
          </div>
          <span className="lbl">Shift: snap 15°</span>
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
  useHotkey('Delete', 'Delete selected split line', () => {
    const id = useViewerStore.getState().selectedLineId
    if (!id) return false
    deleteSplitLine(props.ctx, id)
  })
  useHotkey('Backspace', 'Delete selected split line', () => {
    const id = useViewerStore.getState().selectedLineId
    if (!id) return false
    deleteSplitLine(props.ctx, id)
  })
  useHotkey('Escape', 'Leave split-line editing', () => {
    if (props.closeMenu) props.closeMenu()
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
