/**
 * Main viewer: WebGL2 canvas (live view / frames / onion compositing, see gl/compositor.ts) plus
 * DOM/SVG overlays aligned to the letterboxed image (guides, split lines, zoom tools, HUD, histogram).
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { shotLength, TRACK_COLORS } from '@shared/project'
import { useProjectStore, getProject } from '@/state/projectStore'
import { activeShot, onionLayers, pinnedOnionLayers, shotAt, useProject } from '@/state/selectors'
import { updateGuides, updateOnion } from '@/state/actions'
import { useUiStore } from '@/state/uiStore'
import { useCameraStore } from '@/state/cameraStore'
import { liveFrames } from '@/camera/liveFrames'
import { useHotkey } from '@/app/hotkeys'
import { letterbox, zoomRectFor, type Rect } from '@/gl/math'
import { ViewerEngine } from './engine'
import { useViewerStore } from './viewerStore'
import { exposureSummary, frameSceneAt, liveSlotInfo, onionSummary } from './scene'
import { GuidesOverlay } from './GuidesOverlay'
import { SplitOverlay } from './SplitOverlay'
import { ZoomMiniMap, ZoomPick } from './ZoomOverlay'
import { HistogramOverlay } from './HistogramOverlay'
import { TrackDropOverlay } from './TrackDropOverlay'
import { useSplitContext } from '@/state/splitContext'
import { currentTrackDrag, dropLines, dropTrackOnRegion, isTrackDrag, trackDragLabel, type TrackDragPayload } from './trackDrop'
import { toast } from '@/state/uiStore'
import { cameraActions } from '@/camera/manager'
import { useLiveViewIdleStore } from '@/camera/liveViewIdle'
import { formatShutoff } from '@/camera/idleShutoff'
import { IconCamera, IconFrame } from './icons'
import './viewer.css'

const FLIP_CODES = new Set(['NumpadDecimal', 'KeyF'])

function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return Math.abs(a.x - b.x) < 1e-4 && Math.abs(a.y - b.y) < 1e-4 && Math.abs(a.w - b.w) < 1e-4 && Math.abs(a.h - b.h) < 1e-4
}

/** Zoom rect of the latest live frame (only re-renders when it changes, not per frame). */
function useLiveZoomRect(): Rect | null {
  const [zr, setZr] = useState<Rect | null>(null)
  useEffect(() => {
    let cur: Rect | null = null
    const check = (): void => {
      const f = liveFrames.latest()
      const r = f && f.header.zoom > 1 && f.header.zoomRect ? f.header.zoomRect : null
      if (!sameRect(cur, r)) {
        cur = r
        setZr(r)
      }
    }
    check()
    return liveFrames.subscribe(check)
  }, [])
  return zr
}

/** Flash the viewer white briefly whenever a new asset lands in the project (capture feedback). */
function useCaptureFlash(): number {
  const [flash, setFlash] = useState(0)
  useEffect(() => {
    let count = Object.keys(useProjectStore.getState().project?.assets ?? {}).length
    let dir = useProjectStore.getState().dir
    return useProjectStore.subscribe((s, prev) => {
      if (s.project?.assets === prev.project?.assets && s.dir === dir) return
      const n = Object.keys(s.project?.assets ?? {}).length
      if (s.dir === dir && n > count) setFlash((k) => k + 1)
      count = n
      dir = s.dir
    })
  }, [])
  return flash
}

/**
 * Right Shift on its own (press + release, nothing else in between) toggles onion skin, to check focus on a
 * clean live view. Toggles on release so Shift+click (autofocus) and Shift+key shortcuts never trigger it.
 */
function useRightShiftOnionToggle(): void {
  useEffect(() => {
    let armed = false
    const typing = (t: EventTarget | null): boolean => {
      const el = t as HTMLElement | null
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)
    }
    const down = (e: KeyboardEvent): void => {
      if (e.code === 'ShiftRight') {
        if (!e.repeat) armed = !typing(e.target)
      } else armed = false
    }
    const up = (e: KeyboardEvent): void => {
      if (e.code !== 'ShiftRight' || !armed) return
      armed = false
      updateOnion({ enabled: !getProject().session.onion.enabled })
    }
    const cancel = (): void => {
      armed = false
    }
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('pointerdown', cancel, true)
    window.addEventListener('wheel', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
      window.removeEventListener('pointerdown', cancel, true)
      window.removeEventListener('wheel', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [])
}

function useViewerHotkeys(): void {
  const ui = useUiStore.getState
  const setViewer = useViewerStore((s) => s.set)
  useHotkey('O', 'Toggle onion skin', () => updateOnion({ enabled: !getProject().session.onion.enabled }))
  useRightShiftOnionToggle()
  useHotkey('G', 'Toggle rule-of-thirds guide', () => updateGuides({ thirds: !getProject().session.guides.thirds }))
  useHotkey('NumpadDecimal', 'Flip through onion frames (hold)', () => setViewer({ flipHeld: true }))
  useHotkey('F', 'Flip through onion frames (hold)', () => setViewer({ flipHeld: true }))
  useHotkey('T', 'Toggle view: live / toggle', () =>
    ui().set({ viewMode: ui().viewMode === 'toggle' ? 'live' : 'toggle', previewAssetId: null })
  )
  useHotkey('Shift+L', 'Edit split lines', () => ui().set({ editingSplitLines: !ui().editingSplitLines }))
  useHotkey('P', 'Focus peaking', () => ui().set({ peaking: !ui().peaking }))
  // Flip is hold-to-show: release (or losing focus) returns to live.
  useEffect(() => {
    const up = (e: KeyboardEvent): void => {
      if (FLIP_CODES.has(e.code) && useViewerStore.getState().flipHeld) setViewer({ flipHeld: false })
    }
    const blur = (): void => {
      if (useViewerStore.getState().flipHeld) setViewer({ flipHeld: false })
    }
    window.addEventListener('keyup', up)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('keyup', up)
      window.removeEventListener('blur', blur)
    }
  }, [setViewer])
}

export function LiveView(): ReactNode {
  /** Track being dragged over the viewer from the timeline (normalized full-frame cursor). */
  const [trackDrop, setTrackDrop] = useState<{ x: number; y: number } | null>(null)
  /** Where the last Shift+click autofocus was aimed (stage-normalized), shown briefly as a focus box. */
  const [afMark, setAfMark] = useState<{ u: number; v: number; key: number } | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<ViewerEngine | null>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [glError, setGlError] = useState<string | null>(null)

  const project = useProject()
  const viewMode = useUiStore((s) => s.viewMode)
  const editing = useUiStore((s) => s.editingSplitLines)
  const showHistogram = useUiStore((s) => s.histogram)
  const previewAssetId = useUiStore((s) => s.previewAssetId)
  const connected = useCameraStore((s) => s.connected)
  const liveViewOn = useCameraStore((s) => s.liveView)
  const idlePhase = useLiveViewIdleStore((s) => s.phase)
  const pausedAfter = useLiveViewIdleStore((s) => s.pausedAfterSec)
  const idlePaused = connected && !liveViewOn && pausedAfter != null && idlePhase !== 'active'
  const properties = useCameraStore((s) => s.properties)
  const lvZoom = useCameraStore((s) => s.lvZoom)
  const lvZoomCenter = useCameraStore((s) => s.lvZoomCenter)
  const aspect = useViewerStore((s) => s.aspect)
  const showing = useViewerStore((s) => s.showing)
  const showingLayer = useViewerStore((s) => s.showingLayer)
  const zoomPick = useViewerStore((s) => s.zoomPick)
  const liveZr = useLiveZoomRect()
  const flash = useCaptureFlash()
  useViewerHotkeys()

  // ---- engine lifecycle
  useEffect(() => {
    const canvas = canvasRef.current!
    try {
      engineRef.current = new ViewerEngine(canvas)
    } catch (e) {
      setGlError(e instanceof Error ? e.message : String(e))
    }
    return () => {
      engineRef.current?.dispose()
      engineRef.current = null
    }
  }, [])

  useEffect(() => {
    const el = containerRef.current!
    const apply = (): void => {
      const r = el.getBoundingClientRect()
      setSize((s) => (s.w === r.width && s.h === r.height ? s : { w: r.width, h: r.height }))
      engineRef.current?.setSize(r.width, r.height, window.devicePixelRatio || 1)
    }
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    window.addEventListener('resize', apply) // devicePixelRatio changes (moving between monitors)
    apply()
    return () => {
      ro.disconnect()
      window.removeEventListener('resize', apply)
    }
  }, [])

  // ---- derived display data
  const mode = viewMode
  const imgAspect = aspect ?? project.aspect.w / project.aspect.h
  const rect = letterbox(size.w, size.h, imgAspect)
  const shot = activeShot(project)
  const splitCtx = useSplitContext()
  const guides = project.session.guides
  const layers = useMemo(() => onionLayers(project), [project])
  const frameScene = useMemo(
    () => (mode === 'frame' ? frameSceneAt(project, project.session.playhead, previewAssetId) : null),
    [mode, project, previewAssetId]
  )

  // Last full-frame aspect (for the zoom mini-map while the image itself is a crop).
  const fullAspect = useRef(imgAspect)
  if (!liveZr && lvZoom <= 1 && showing === 'live') fullAspect.current = imgAspect
  const zoomed = lvZoom > 1 || !!liveZr
  const miniRect = liveZr ?? (lvZoom > 1 ? zoomRectFor(lvZoomCenter, lvZoom) : null)
  const liveish = mode !== 'frame'
  const overlayZr = liveish ? liveZr : null

  // ---- drag a timeline track onto a split region
  const dropPoint = (e: { clientX: number; clientY: number }): { x: number; y: number } | null => {
    const b = containerRef.current?.getBoundingClientRect()
    if (!b || rect.w < 2) return null
    const u = (e.clientX - b.left - rect.x) / rect.w
    const v = (e.clientY - b.top - rect.y) / rect.h
    if (u < 0 || u > 1 || v < 0 || v > 1) return null
    const z = overlayZr ?? { x: 0, y: 0, w: 1, h: 1 }
    return { x: z.x + u * z.w, y: z.y + v * z.h }
  }
  const dragInfo = trackDrop ? currentTrackDrag() : null
  const dragPayload: TrackDragPayload | null = dragInfo?.payload ?? null
  const dragIndex = dragPayload ? ('newTrack' in dragPayload ? shot.tracks.length : dragPayload.laneIndex) : 0
  const dragColor = shot.tracks[dragIndex]?.color ?? TRACK_COLORS[dragIndex % TRACK_COLORS.length]

  return (
    <div
      ref={containerRef}
      className="lv"
      onClick={(e) => {
        // Shift+click on the live picture: autofocus on that point (plain clicks never refocus).
        if (!e.shiftKey || e.button !== 0 || !liveish || !connected || editing || zoomPick) return
        if (showing !== 'live' && showing !== 'onion') return
        const p = dropPoint(e)
        if (!p) return
        e.preventDefault()
        const b = containerRef.current!.getBoundingClientRect()
        setAfMark({ u: (e.clientX - b.left - rect.x) / rect.w, v: (e.clientY - b.top - rect.y) / rect.h, key: Date.now() })
        if (!connected.caps.focusPoint) {
          // Can't aim: plain AF at the camera's own AF point (sending the point would only be refused).
          toast(`${connected.name} can't aim autofocus from here; focusing at its own AF point`)
          void cameraActions.autoFocus()
          return
        }
        void cameraActions.autoFocus(p)
      }}
      onDragOver={(e) => {
        if (!isTrackDrag(e)) return
        const p = dropPoint(e)
        if (!p) {
          setTrackDrop(null)
          return
        }
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        setTrackDrop((prev) => (prev && Math.abs(prev.x - p.x) < 1e-3 && Math.abs(prev.y - p.y) < 1e-3 ? prev : p))
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTrackDrop(null)
      }}
      onDrop={(e) => {
        if (!isTrackDrag(e)) return
        e.preventDefault()
        setTrackDrop(null)
        const p = dropPoint(e)
        const raw = e.dataTransfer.getData('application/x-mrow-track')
        if (!p || !raw) return
        const name = dropTrackOnRegion(splitCtx, JSON.parse(raw) as TrackDragPayload, p)
        if (name) toast(`${name} placed in that region`)
      }}
    >
      <canvas ref={canvasRef} className="lv-canvas" />
      {glError && <EmptyState title="Viewer unavailable" hint={`WebGL2 could not start: ${glError}`} kind="frame" />}
      {!glError && showing === 'empty' && (
        <EmptyState
          kind={liveish ? 'camera' : 'frame'}
          title={
            !liveish
              ? 'No frame at the playhead'
              : !connected
                ? 'No camera connected'
                : liveViewOn
                  ? 'Waiting for live view…'
                  : idlePaused
                    ? idlePhase === 'resuming'
                      ? 'Resuming live view…'
                      : 'Live view paused'
                    : 'Live view is off'
          }
          hint={
            !liveish
              ? 'Capture a frame, or move the playhead onto a shot that has frames.'
              : !connected
                ? 'Use Camera status in the title bar to connect. Webcams and HDMI capture devices work too.'
                : liveViewOn
                  ? `Connected to ${connected.name}.`
                  : idlePaused
                    ? `Turned off after ${formatShutoff(pausedAfter)} without activity to save the camera's battery. Move the mouse or press a key to resume.`
                    : 'Start live view from the Camera panel.'
          }
        />
      )}
      {rect.w > 1 && (
        <div className="lv-stage" style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}>
          {!(liveish && zoomed) && <GuidesOverlay W={rect.w} H={rect.h} guides={guides} />}
          {(guides.splitLines || editing) && (frameScene ? frameScene.shotIndex === project.shots.indexOf(shot) : true) && (
            <SplitOverlay
              ctx={splitCtx}
              activeTrackId={project.session.activeTrackId}
              W={rect.w}
              H={rect.h}
              zr={overlayZr}
              editing={editing}
            />
          )}
          {liveish && zoomPick && !zoomed && showing === 'live' && !editing && (
            <ZoomPick zoom={zoomPick} W={rect.w} H={rect.h} />
          )}
          {liveish && zoomed && miniRect && showing !== 'empty' && (
            <ZoomMiniMap zoom={Math.max(lvZoom, 2)} rect={miniRect} fullAspect={fullAspect.current} />
          )}
          {afMark && liveish && (
            <div
              key={afMark.key}
              className="lv-afmark"
              style={{ left: afMark.u * rect.w, top: afMark.v * rect.h }}
              onAnimationEnd={() => setAfMark(null)}
            />
          )}
          {trackDrop && dragPayload && (
            <TrackDropOverlay
              W={rect.w}
              H={rect.h}
              zr={overlayZr}
              lines={dropLines(splitCtx.split.lines)}
              preview={splitCtx.split.lines.length === 0}
              point={trackDrop}
              label={trackDragLabel(project, shot.id, dragPayload)}
              color={dragColor}
            />
          )}
          {showHistogram && showing !== 'empty' && <HistogramOverlay />}
          {showing !== 'empty' && (
            <Hud
              mode={mode}
              showing={showing}
              showingLayer={showingLayer}
              layerCount={layers.length}
              cameraName={connected?.name ?? null}
              exposure={liveish ? exposureSummary(properties) : []}
              frameScene={frameScene}
            />
          )}
          {flash > 0 && <div key={flash} className="lv-flash" />}
        </div>
      )}
    </div>
  )
}

function EmptyState(props: { title: string; hint: string; kind: 'camera' | 'frame' }): ReactNode {
  return (
    <div className="lv-empty">
      <div className="lv-empty-card">
        {props.kind === 'camera' ? <IconCamera /> : <IconFrame />}
        <div className="lv-empty-title">{props.title}</div>
        <div className="lv-empty-hint">{props.hint}</div>
      </div>
    </div>
  )
}

function Hud(props: {
  mode: 'live' | 'frame' | 'toggle'
  showing: 'live' | 'frame' | 'onion' | 'empty'
  showingLayer: number
  layerCount: number
  cameraName: string | null
  exposure: string[]
  frameScene: ReturnType<typeof frameSceneAt>
}): ReactNode {
  const project = useProject()
  const playing = useUiStore((s) => s.playing)
  const { mode, showing } = props
  const o = project.session.onion
  // Same rule as the viewer engine: pinned frames over a paused captured frame.
  const pinnedShown =
    mode === 'frame' && !playing && props.frameScene ? pinnedOnionLayers(project, props.frameScene.assets.map((a) => a.id)).length : 0

  // Top-left: source pill + camera + exposure
  let pill: ReactNode
  if (showing === 'onion')
    pill = (
      <>
        <span className="lv-dot onion" />
        <b>ONION</b> {props.layerCount > 1 ? `${props.showingLayer + 1}/${props.layerCount}` : ''}
      </>
    )
  else if (showing === 'frame')
    pill = (
      <>
        <span className="lv-dot frame" />
        <b>{playing ? 'PLAY' : 'FRAME'}</b>
      </>
    )
  else
    pill = (
      <>
        <span className="lv-dot live" />
        <b>LIVE</b>
      </>
    )
  const camText = mode !== 'frame' ? [props.cameraName, ...props.exposure].filter(Boolean).join(' · ') : ''

  // Bottom-left: preset chip (frame mode: the preset the shown frame was shot with)
  let preset: { name: string; color: string } | null = null
  if (mode === 'frame') preset = props.frameScene?.assets[0]?.preset ?? null
  else preset = project.presets.find((p) => p.id === project.session.activePresetId) ?? null

  // Bottom-right: position
  let status: string
  if (mode === 'frame' && props.frameScene) {
    const fs = props.frameScene
    const { shotIndex, inShot } = shotAt(project, project.session.playhead)
    const shot = project.shots[shotIndex]
    status = `Shot ${shotIndex + 1} · Frame ${inShot + 1} / ${shotLength(shot)} · ${fs.track.name}`
  } else {
    const ls = liveSlotInfo(project)
    status = `Shot ${ls.shotIndex + 1} · Frame ${ls.frame} / ${Math.max(ls.length, ls.frame)} · ${ls.track.name}`
  }

  return (
    <>
      <div className="lv-hud tl">
        <span className="lv-chip">
          {pill}
          {camText && <span>{camText}</span>}
        </span>
        {mode === 'toggle' && showing !== 'onion' && <span className="lv-chip">Toggle</span>}
      </div>
      {mode !== 'frame' && (
        <div className="lv-hud tr">
          <span className="lv-chip">{onionSummary(o, props.layerCount)}</span>
        </div>
      )}
      {mode === 'frame' && pinnedShown > 0 && (
        <div className="lv-hud tr">
          <span className="lv-chip" title="Pinned onion frames over the frame you're viewing (not during playback)">
            Onion: {pinnedShown} pinned · {Math.round(o.strength * 100)}%
          </span>
        </div>
      )}
      {preset && (
        <div className="lv-hud bl">
          <span className="lv-chip">
            <span className="lv-swatch" style={{ background: preset.color }} />
            {preset.name}
          </span>
        </div>
      )}
      <div className="lv-hud br">
        <span className="lv-chip mono">{status}</span>
      </div>
    </>
  )
}
