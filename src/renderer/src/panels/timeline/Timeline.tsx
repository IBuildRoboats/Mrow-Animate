/**
 * Timeline (bottom panel): header controls, shots strip, ruler, video lanes (one per track index across
 * all shots), storyboard lane, audio lanes, markers and playhead.
 *
 * Performance: the playhead lives in its own components (PlayheadLayer / PlayheadFlag / Counter), lanes are
 * memoized and horizontally virtualized (only cells in the visible window ± margin are rendered).
 */
import { beginTrackDrag, endTrackDrag } from '@/panels/viewer/trackDrop'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { AudioLane as AudioLaneModel, Id, Marker, Project, Shot, StoryboardPin } from '@shared/project'
import { MARKER_COLORS, shotLength, shotStarts } from '@shared/project'
import { Button, Slider, Toggle, cx } from '@/ui/primitives'
import { useHotkey } from '@/app/hotkeys'
import { absPath, getProject, useProjectStore } from '@/state/projectStore'
import { captureSlot, formatTimecode, locateFrame, onionLayers, shotAt } from '@/state/selectors'
import { dropStart } from '@shared/trackGaps'
import { addShot, addTrack, setActiveTrack, setInsertIndex, setPlayhead, togglePinnedOnion } from '@/state/actions'
import { toast, useUiStore, type LibraryTab } from '@/state/uiStore'
import { showPlayhead } from '@/state/viewFollow'
import {
  addMarker,
  addStoryboardPin,
  changeHold,
  deleteFrames,
  deleteMarker,
  deleteShot,
  deleteTrack,
  duplicateFrames,
  fileStem,
  frameName,
  moveFrames,
  moveStoryboardPin,
  placeAssets,
  removeStoryboardPin,
  renameTrack,
  setAudioLaneMuted,
  setHold,
  setTrackFlags,
  splitShotAt,
  cutTarget,
  updateMarker
} from '@/state/editOps'
import { clearPlayRange, isPlaying, sessionRange, setPlayIn, setPlayOut, stop } from '@/state/playback'
import { useContextMenu, usePrompt, type MenuItem } from './ContextMenu'
import { IconEye, IconEyeOff, IconLock, IconPointer, IconRazor, IconSlip, IconUnlock } from './icons'
import { VideoLane, type LaneHandlers, type LiveSlot, type OnionKind } from './VideoLane'
import { Ruler, type MarkerDrag } from './Ruler'
import { ShotsStrip } from './ShotsStrip'
import { VolumeDial } from './VolumeDial'
import { addAudioLane, deleteAudioLane, renameAudioLane, setAudioLaneGain } from '@/audio/audioOps'
import { StoryboardLane, AudioLaneBody } from './StoryboardLane'
import { DropMarker, MarkerLines, PlayheadLayer, PlayRangeLines } from './Overlays'
import { ToolOverlay, type SlipPreview } from './ToolOverlay'
import { setTimelineTool, useTimelineTool } from './tools'
import {
  AUDIO_LANE_H,
  HEADER_W,
  MIME_ASSETS,
  MIME_FRAMES,
  PPF_DEFAULT,
  PPF_MAX,
  PPF_MIN,
  SB_LANE_H,
  VIDEO_LANE_H,
  boundaryAtX,
  buildLanes,
  clampPpf,
  frameAtX,
  frameInShot,
  frameReadout,
  frameToTime,
  reachAfter,
  scrollExtent,
  shotIndexAt,
  timeToFrame,
  visibleWindow
} from './timelineMath'
import { AlternateLiveMark } from '@/panels/camera/AlternateLiveMark'
import './timeline.css'

const EMPTY: never[] = []
const AUDIO_TINTS = ['#4f9a6a', '#8a6ac0', '#c0806a', '#5b8ee6']

/** Null-safe project selector (the store briefly has no project while closing). */
function useP<T>(sel: (p: Project) => T, fallback: T): T {
  return useProjectStore((s) => (s.project ? sel(s.project) : fallback))
}

/** Move the playhead (anywhere, also past the last frame) and show what's there. */
function goToFrame(frame: number): void {
  if (isPlaying()) stop()
  setPlayhead(frame)
  showPlayhead()
}

interface DropState {
  x: number
  top: number
  height: number
  copy: boolean
}

export function Timeline(): ReactNode {
  const dir = useProjectStore((s) => s.dir) ?? ''
  const shots = useP((p) => p.shots, EMPTY as Shot[])
  const assets = useP((p) => p.assets, {} as Project['assets'])
  const fps = useP((p) => p.fps, 24)
  const defaultHold = useP((p) => p.defaultHold, 1)
  const markers = useP((p) => p.markers, EMPTY as Marker[])
  const pins = useP((p) => p.storyboard, EMPTY as StoryboardPin[])
  const audioLanes = useP((p) => p.audioLanes, EMPTY as Project['audioLanes'])
  const audioClips = useP((p) => p.audioClips, EMPTY as Project['audioClips'])
  const activeShotId = useP((p) => p.session.activeShotId, null)
  const activeTrackId = useP((p) => p.session.activeTrackId, null)
  // Where the next capture lands (insert point / gap at the playhead / end): primitives so the playhead moving
  // over frames doesn't re-render the timeline.
  const insertIndex = useP((p) => captureSlot(p).index, null)
  const liveFrame = useP((p) => {
    const s = captureSlot(p)
    return s.shotStart + s.start
  }, 0)
  // A thin LIVE line instead of the box: inserting between frames, or at the end of a shot that has another
  // shot after it (the box would cover that shot's first frame; the next shot moves right on capture).
  const liveMid = useP((p) => {
    const s = captureSlot(p)
    if (s.mode === 'insert') return true
    const next = shotStarts(p)[s.shotIndex + 1]
    return next != null && s.shotStart + s.start >= next
  }, false)
  /** Shot whose + (end of shot) is where the next capture goes. */
  const endShotId = useP((p) => {
    const s = captureSlot(p)
    return s.mode === 'end' ? (p.shots[s.shotIndex]?.id ?? null) : null
  }, null)
  const onionSettings = useP((p) => p.session.onion, null)
  const selection = useUiStore((s) => s.selection)
  const retakeId = useUiStore((s) => s.retakeTarget)

  const [ppf, setPpf] = useState(PPF_DEFAULT)
  const [snap, setSnap] = useState(true)
  const [win, setWin] = useState({ from: 0, to: 400 })
  /** Furthest frame the view has shown: the scrollable area always extends past it (endless timeline). */
  const [reach, setReach] = useState(0)
  const [drop, setDrop] = useState<DropState | null>(null)
  const [markerDrag, setMarkerDrag] = useState<MarkerDrag | null>(null)
  const [renamingShot, setRenamingShot] = useState<Id | null>(null)
  const [renamingTrack, setRenamingTrack] = useState<Id | null>(null)
  const tool = useTimelineTool((s) => s.tool)
  const [slip, setSlip] = useState<SlipPreview | null>(null)

  const scrollRef = useRef<HTMLDivElement>(null)
  const ppfRef = useRef(ppf)
  ppfRef.current = ppf
  const snapRef = useRef(snap)
  snapRef.current = snap
  const pendingScroll = useRef<number | null>(null)
  const anchorRef = useRef<Id | null>(null)
  /** Frames being dragged on the timeline (dragover can't read the payload): they count as empty space. */
  const draggingRef = useRef<Set<Id> | null>(null)
  const { open: openMenu, element: menuElement } = useContextMenu()
  const { ask, element: promptElement } = usePrompt()

  // ------------------------------------------------------------ derived layout
  const starts = useMemo(() => shotStarts({ shots } as Project), [shots])
  const total = useMemo(() => shots.reduce((a, s) => a + shotLength(s), 0), [shots])
  const lanes = useMemo(() => buildLanes(shots, assets, starts), [shots, assets, starts])
  // Furthest thing on the timeline (frames, markers, pins, audio), in frames.
  const extentFrames = useMemo(() => {
    let far = total
    for (const m of markers) far = Math.max(far, Math.ceil(m.time * fps) + 1)
    for (const pin of pins) far = Math.max(far, Math.ceil(pin.time * fps) + 1)
    for (const c of audioClips) far = Math.max(far, Math.ceil((c.start + c.duration) * fps))
    return far
  }, [total, markers, pins, audioClips, fps])
  /** Width of every lane body: content or how far you've scrolled, plus empty timeline (keeps growing). */
  const contentW = scrollExtent(extentFrames, reach, ppf)
  const laneTops = useMemo(() => lanes.map((_, i) => i * VIDEO_LANE_H), [lanes])
  const sbTop = lanes.length * VIDEO_LANE_H
  const lanesH = sbTop + SB_LANE_H + audioLanes.length * AUDIO_LANE_H

  const activeShotIndex = Math.max(0, shots.findIndex((s) => s.id === activeShotId))
  const activeShot = shots[activeShotIndex]
  const activeTrackIndex = activeShot ? Math.max(0, activeShot.tracks.findIndex((t) => t.id === activeTrackId)) : 0
  const activeTrack = activeShot?.tracks[activeTrackIndex]

  const live: LiveSlot | null = useMemo(
    () => (activeTrack ? { frame: liveFrame, hold: defaultHold, mid: liveMid } : null),
    [activeTrack, liveFrame, liveMid, defaultHold]
  )

  const onion = useMemo(() => {
    const m = new Map<Id, OnionKind>()
    if (!onionSettings) return m
    const pseudo = { shots, assets, session: { onion: onionSettings, insertIndex, activeShotId, activeTrackId } } as unknown as Project
    for (const l of onionLayers(pseudo)) m.set(l.assetId, l.source)
    return m
  }, [shots, assets, onionSettings, insertIndex, activeShotId, activeTrackId])

  const selected = useMemo(() => new Set(selection), [selection])

  // ------------------------------------------------------------ scrolling / zoom
  const updateWindow = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    const next = visibleWindow(el.scrollLeft, el.clientWidth, ppfRef.current)
    setWin((prev) => (prev.from === next.from && prev.to === next.to ? prev : next))
    // Scrolling toward the end extends the timeline (the pad past `reach` is always scrollable).
    setReach((prev) => reachAfter(prev, next.to))
  }, [])

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && pendingScroll.current != null) {
      const target = Math.max(0, pendingScroll.current)
      if (target + el.clientWidth > el.scrollWidth) {
        // Not long enough yet at this zoom: grow first, this effect runs again with the new reach.
        setReach((prev) => reachAfter(prev, Math.ceil((target + el.clientWidth) / ppfRef.current)))
      } else {
        el.scrollLeft = target
        pendingScroll.current = null
      }
    }
    updateWindow()
  }, [ppf, reach, updateWindow])

  /** Scroll to `left`, first growing the timeline if it isn't that long yet (applied after the re-render). */
  const scrollToLeft = useCallback((left: number) => {
    const el = scrollRef.current
    if (!el) return
    const target = Math.max(0, left)
    if (target + el.clientWidth <= el.scrollWidth) {
      el.scrollLeft = target
      return
    }
    pendingScroll.current = target
    setReach((prev) => reachAfter(prev, Math.ceil((target + el.clientWidth) / ppfRef.current)))
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => updateWindow())
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateWindow])

  /** Zoom keeping the frame under `viewportX` (px from the scroll container's left) in place. */
  const zoomTo = useCallback((nextPpf: number, viewportX?: number) => {
    const el = scrollRef.current
    const cur = ppfRef.current
    const v = clampPpf(nextPpf)
    if (!el || v === cur) return
    let vx = viewportX
    if (vx === undefined) {
      const ph = useProjectStore.getState().project?.session.playhead ?? 0
      const phx = HEADER_W + ph * cur - el.scrollLeft
      vx = phx > HEADER_W && phx < el.clientWidth ? phx : (el.clientWidth + HEADER_W) / 2
    }
    const frame = (el.scrollLeft + vx - HEADER_W) / cur
    pendingScroll.current = frame * v + HEADER_W - vx
    setPpf(v)
  }, [])

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (e.ctrlKey) {
        e.preventDefault()
        const r = el.getBoundingClientRect()
        zoomTo(ppfRef.current * (e.deltaY < 0 ? 1.15 : 1 / 1.15), e.clientX - r.left)
      } else if (e.shiftKey) {
        e.preventDefault()
        el.scrollLeft += e.deltaY || e.deltaX
      }
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [zoomTo])

  // Start with the playhead in view.
  useLayoutEffect(() => {
    const el = scrollRef.current
    const ph = useProjectStore.getState().project?.session.playhead ?? 0
    if (el) scrollToLeft(ph * ppfRef.current - (el.clientWidth - HEADER_W) * 0.4)
    updateWindow()
  }, [updateWindow, scrollToLeft])

  // Keep the playhead visible (playback, capture, stepping).
  useEffect(
    () =>
      useProjectStore.subscribe((s, prev) => {
        const ph = s.project?.session.playhead
        if (ph == null || ph === prev.project?.session.playhead) return
        const el = scrollRef.current
        if (!el) return
        const x = HEADER_W + (ph + 0.5) * ppfRef.current
        const left = el.scrollLeft + HEADER_W + 8
        const right = el.scrollLeft + el.clientWidth - 24
        if (x < left || x > right) scrollToLeft(x - HEADER_W - (el.clientWidth - HEADER_W) * 0.15)
      }),
    [scrollToLeft]
  )

  // ------------------------------------------------------------ drop targets
  /**
   * Where a drop on a lane places frames (shot frame `start`): over a frame, next to it (whichever half); over
   * empty space, exactly there. Frames being moved (not copied) count as empty: they leave a gap behind.
   */
  const dropTarget = useCallback((laneIndex: number, e: React.DragEvent<HTMLDivElement>) => {
    const p = getProject()
    const r = e.currentTarget.getBoundingClientRect()
    const fx = Math.max(0, (e.clientX - r.left) / ppfRef.current)
    const st = shotStarts(p)
    const si = shotIndexAt(st, fx)
    const track = p.shots[si]?.tracks[laneIndex]
    if (!track || track.locked) return null
    const moving = e.altKey || !e.dataTransfer.types.includes(MIME_FRAMES) ? null : draggingRef.current
    const start = dropStart(track.frames, fx - st[si], moving ? (f) => moving.has(f.id) : undefined)
    return { trackId: track.id, start, frame: st[si] + start }
  }, [])

  const setDropIfChanged = useCallback((d: DropState | null) => {
    setDrop((prev) =>
      prev === d || (prev && d && prev.x === d.x && prev.top === d.top && prev.copy === d.copy && prev.height === d.height) ? prev : d
    )
  }, [])

  // ------------------------------------------------------------ frame interactions
  const showInLibrary = useCallback((assetId: Id) => {
    const a = getProject().assets[assetId]
    if (!a) return
    const tab: LibraryTab = a.kind === 'storyboard' ? 'storyboard' : a.originTrackIndex != null ? `track:${a.originTrackIndex}` : 'all'
    useUiStore.getState().set({ libraryTab: tab, librarySelection: [assetId] })
  }, [])

  const previewAsset = useCallback((assetId: Id) => {
    useUiStore.getState().set({ previewAssetId: assetId, viewMode: 'frame' })
  }, [])

  const askHold = useCallback(
    (ids: Id[], x: number, y: number, current: number) =>
      ask({
        x,
        y,
        label: `Hold for ${ids.length === 1 ? 'this frame' : `${ids.length} frames`} (project frames)`,
        value: String(current),
        type: 'number',
        min: 1,
        max: 999,
        onSubmit: (v) => {
          const n = Number(v)
          if (Number.isFinite(n) && n >= 1) setHold(ids, n)
        }
      }),
    [ask]
  )

  /** Frame boundary nearest the pointer on a video lane (razor cuts land on boundaries). */
  const boundaryAtLane = useCallback((e: React.MouseEvent): number => {
    const lane = (e.target as HTMLElement).closest('.tl-vlane') ?? e.currentTarget
    return boundaryAtX(e.clientX - lane.getBoundingClientRect().left, ppfRef.current)
  }, [])

  const splitShotItem = useCallback((boundary: number): MenuItem => {
    const t = cutTarget(getProject(), boundary)
    return {
      label: t ? `Split ${t.shot.name} here` : 'Split shot here',
      hint: t ? `new shot from frame ${t.inShot + 1}` : 'not at a shot start / end',
      disabled: !t,
      onSelect: () => void splitShotAt(boundary)
    }
  }, [])

  /** Right-click on empty video lane space (or anywhere with the Razor / Slip tool). */
  const laneMenuItems = useCallback(
    (boundary: number, laneIndex: number): MenuItem[] => {
      const p = getProject()
      const f = Math.max(0, boundary)
      const track = p.shots[shotAt(p, f).shotIndex]?.tracks[laneIndex]
      return [
        { heading: track ? `${p.shots[shotAt(p, f).shotIndex].name} · ${track.name}` : `Track ${laneIndex + 1}` },
        splitShotItem(boundary),
        { separator: true },
        { label: 'Set In here', hint: 'Alt+I', onSelect: () => setPlayIn(f) },
        { label: 'Set Out here', hint: 'Alt+O', onSelect: () => setPlayOut(Math.max(0, f - 1)) },
        { label: 'Clear play range', hint: 'Alt+X', disabled: !sessionRange(p), onSelect: () => clearPlayRange() }
      ]
    },
    [splitShotItem]
  )

  const handlers: LaneHandlers = useMemo(
    () => ({
      frameClick(id, e) {
        const p = getProject()
        const ui = useUiStore.getState()
        const loc = locateFrame(p, id)
        if (!loc) return
        if (p.session.activeTrackId !== loc.track.id) setActiveTrack(loc.track.id)
        if (e.shiftKey && anchorRef.current) {
          const a = locateFrame(p, anchorRef.current)
          if (a && a.track.id === loc.track.id) {
            const [lo, hi] = a.frameIndex < loc.frameIndex ? [a.frameIndex, loc.frameIndex] : [loc.frameIndex, a.frameIndex]
            const range = loc.track.frames.slice(lo, hi + 1).map((f) => f.id)
            ui.set({ selection: [a.frame.id, ...range.filter((x) => x !== a.frame.id)] })
            setPlayhead(loc.start)
            showPlayhead()
            return
          }
        }
        if (e.ctrlKey || e.metaKey) {
          ui.set({ selection: ui.selection.includes(id) ? ui.selection.filter((x) => x !== id) : [id, ...ui.selection] })
        } else {
          ui.set({ selection: [id] })
        }
        anchorRef.current = id
        setPlayhead(loc.start)
        showPlayhead()
      },

      frameMenu(id, e) {
        e.preventDefault()
        const p = getProject()
        const ui = useUiStore.getState()
        const loc = locateFrame(p, id)
        if (!loc) return
        let ids = ui.selection
        if (!ids.includes(id)) {
          ids = [id]
          ui.set({ selection: ids })
          anchorRef.current = id
        }
        const many = ids.length > 1
        const name = frameName(p, id)
        const asset = p.assets[loc.frame.assetId]
        const pinned = p.session.onion.pinned.includes(loc.frame.assetId)
        const holds = new Set(ids.map((x) => locateFrame(p, x)?.frame.hold))
        const sameHold = holds.size === 1 ? [...holds][0] : undefined
        const { clientX, clientY } = e
        const cutAt = boundaryAtLane(e)
        const items: MenuItem[] = [
          { heading: many ? `${ids.length} frames` : `${name} · ${loc.shot.name} · ${loc.track.name}` },
          {
            label: 'Retake',
            hint: 'next capture replaces it',
            disabled: many || loc.track.locked,
            onSelect: () => {
              ui.set({ retakeTarget: id })
              toast(`Next capture replaces ${name}`)
            }
          },
          {
            label: 'Insert capture before',
            hint: 'I',
            onSelect: () => {
              setActiveTrack(loc.track.id)
              setInsertIndex(loc.frameIndex)
              toast(`Next capture inserts before ${name}`)
            }
          },
          {
            label: 'Insert capture after',
            onSelect: () => {
              setActiveTrack(loc.track.id)
              const next = loc.track.frames[loc.frameIndex + 1]
              if (next && !next.gapBefore) setInsertIndex(loc.frameIndex + 1)
              else {
                // Empty space (a gap or the end) after it: the capture lands right after it, at the playhead.
                setInsertIndex(null)
                setPlayhead(loc.start + loc.frame.hold)
                showPlayhead()
              }
              toast(`Next capture inserts after ${name}`)
            }
          },
          { separator: true },
          ...[1, 2, 3, 4].map(
            (h): MenuItem => ({ label: `Hold ×${h}`, checked: sameHold === h, hint: h === 1 ? '+ / −' : undefined, onSelect: () => setHold(ids, h) })
          ),
          { label: 'Hold custom…', onSelect: () => askHold(ids, clientX, clientY, sameHold ?? loc.frame.hold) },
          { separator: true },
          { label: many ? `Duplicate ${ids.length} frames` : 'Duplicate', hint: 'Ctrl+D', onSelect: () => duplicateFrames(ids) },
          splitShotItem(cutAt),
          { label: many ? `Delete ${ids.length} frames` : 'Delete', hint: 'Del · leaves a gap', danger: true, onSelect: () => deleteFrames(ids) },
          {
            label: many ? `Ripple delete ${ids.length} frames` : 'Ripple delete',
            hint: 'Shift+Del · closes the gap',
            danger: true,
            onSelect: () => deleteFrames(ids, true)
          },
          { separator: true },
          { label: pinned ? 'Unpin onion skin' : 'Pin as onion skin', onSelect: () => togglePinnedOnion(loc.frame.assetId) },
          { label: 'Preview in viewer', onSelect: () => previewAsset(loc.frame.assetId) },
          { label: 'Show in library', onSelect: () => showInLibrary(loc.frame.assetId) },
          {
            label: 'Reveal in Explorer',
            disabled: !asset,
            onSelect: () => asset && void window.mrow.fs.reveal(absPath(asset.file))
          }
        ]
        openMenu(e, items)
      },

      frameDragStart(id, e) {
        const p = getProject()
        const ui = useUiStore.getState()
        const loc = locateFrame(p, id)
        if (!loc || loc.track.locked) {
          e.preventDefault()
          return
        }
        let ids = ui.selection
        if (!ids.includes(id)) {
          ids = [id]
          ui.set({ selection: ids })
          anchorRef.current = id
        }
        e.dataTransfer.setData(MIME_FRAMES, JSON.stringify(ids))
        e.dataTransfer.effectAllowed = 'copyMove'
        draggingRef.current = new Set(ids)
      },

      laneMenu(laneIndex, e) {
        e.preventDefault()
        openMenu(e, laneMenuItems(boundaryAtLane(e), laneIndex))
      },

      eyeClick(assetId) {
        togglePinnedOnion(assetId)
      },

      laneClick(laneIndex, e) {
        const r = e.currentTarget.getBoundingClientRect()
        const f = frameAtX(e.clientX - r.left, ppfRef.current)
        useUiStore.getState().set({ selection: [] })
        // Clicking a lane makes its track the working track (in the shot under the click).
        const p = getProject()
        const track = p.shots[shotAt(p, f).shotIndex]?.tracks[laneIndex]
        if (track && track.id !== p.session.activeTrackId) setActiveTrack(track.id)
        // Clicking empty lane (a gap, or past the end) means "shoot here": drop any insert point so the next
        // capture lands at the click.
        else if (p.session.insertIndex != null) setInsertIndex(null)
        setPlayhead(f)
        showPlayhead()
      },

      laneDragOver(laneIndex, e) {
        const types = e.dataTransfer.types
        const frames = types.includes(MIME_FRAMES)
        if (!frames && !types.includes(MIME_ASSETS)) return
        const t = dropTarget(laneIndex, e)
        if (!t) {
          e.dataTransfer.dropEffect = 'none'
          setDropIfChanged(null)
          return
        }
        e.preventDefault()
        const copy = !frames || e.altKey
        e.dataTransfer.dropEffect = copy ? 'copy' : 'move'
        setDropIfChanged({ x: t.frame * ppfRef.current, top: laneIndex * VIDEO_LANE_H, height: VIDEO_LANE_H, copy })
      },

      laneDrop(laneIndex, e) {
        e.preventDefault()
        setDropIfChanged(null)
        const t = dropTarget(laneIndex, e)
        if (!t) return
        const framesRaw = e.dataTransfer.getData(MIME_FRAMES)
        const assetsRaw = e.dataTransfer.getData(MIME_ASSETS)
        try {
          if (framesRaw) moveFrames(JSON.parse(framesRaw) as Id[], t.trackId, t.start, e.altKey)
          else if (assetsRaw) placeAssets(JSON.parse(assetsRaw) as Id[], t.trackId, t.start)
        } catch {
          // malformed drag payload: ignore
        }
      },

      dragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropIfChanged(null)
      }
    }),
    [dropTarget, setDropIfChanged, openMenu, askHold, previewAsset, showInLibrary, boundaryAtLane, splitShotItem, laneMenuItems]
  )

  // Storyboard lane drops (library items → pins).
  const onRulerMenu = useCallback(
    (frame: number, e: React.MouseEvent) => {
      const has = !!sessionRange(getProject())
      openMenu(e, [
        { heading: `Play range · frame ${frameReadout(starts, frame)}` },
        { label: 'Set In here', hint: 'Alt+I at the playhead', onSelect: () => setPlayIn(frame) },
        { label: 'Set Out here', hint: 'Alt+O at the playhead', onSelect: () => setPlayOut(frame) },
        { label: 'Clear play range', hint: 'Alt+X', disabled: !has, onSelect: () => clearPlayRange() }
      ])
    },
    [openMenu, starts]
  )

  const sbTimeAt = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      const r = e.currentTarget.getBoundingClientRect()
      const f = Math.max(0, (e.clientX - r.left) / ppfRef.current)
      return (snapRef.current ? Math.round(f) : f) / fps
    },
    [fps]
  )
  const sbDragOver = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      if (!e.dataTransfer.types.includes(MIME_ASSETS)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'copy'
      setDropIfChanged({ x: sbTimeAt(e) * fps * ppfRef.current, top: sbTop, height: SB_LANE_H, copy: true })
    },
    [sbTimeAt, fps, sbTop, setDropIfChanged]
  )
  const sbDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      setDropIfChanged(null)
      const raw = e.dataTransfer.getData(MIME_ASSETS)
      if (!raw) return
      const t = sbTimeAt(e)
      try {
        ;(JSON.parse(raw) as Id[]).forEach((assetId, i) => addStoryboardPin(assetId, t + i * 0.5))
      } catch {
        // ignore
      }
    },
    [sbTimeAt, setDropIfChanged]
  )

  // ------------------------------------------------------------ other menus
  const onAudioLaneMenu = useCallback(
    (lane: AudioLaneModel, e: React.MouseEvent) =>
      openMenu(e, [
        { heading: lane.name },
        { label: 'Add audio track', onSelect: () => addAudioLane() },
        {
          label: 'Rename…',
          onSelect: () =>
            ask({ x: e.clientX, y: e.clientY, label: 'Audio track name', value: lane.name, onSubmit: (v) => renameAudioLane(lane.id, v) })
        },
        { label: `Volume 100%`, disabled: lane.gain === 1, onSelect: () => setAudioLaneGain(lane.id, 1) },
        { separator: true },
        {
          label: 'Delete audio track…',
          danger: true,
          disabled: audioLanes.length <= 1,
          onSelect: () => deleteAudioLane(lane.id)
        }
      ]),
    [openMenu, ask, audioLanes.length]
  )

  const onShotMenu = useCallback(
    (shot: Shot, e: React.MouseEvent) =>
      openMenu(e, [
        { heading: shot.name },
        { label: 'Rename', onSelect: () => setRenamingShot(shot.id) },
        { label: 'Add track', onSelect: () => addTrack(shot.id) },
        { separator: true },
        { label: 'Delete shot…', danger: true, disabled: shots.length <= 1, onSelect: () => deleteShot(shot.id) }
      ]),
    [openMenu, shots.length]
  )

  /**
   * New marker (defaults to the playhead frame) or edit an existing one. The frame field is the 1-based
   * project frame, same as the ruler's numbering in a single-shot project (the hint names the shot otherwise).
   */
  const askMarker = useCallback(
    (x: number, y: number, m?: Marker) => {
      const p = getProject()
      const st = shotStarts(p)
      const frame0 = m ? timeToFrame(m.time, p.fps) : p.session.playhead
      ask({
        x,
        y,
        label: 'Label',
        value: m?.label ?? `M${p.markers.length + 1}`,
        colors: MARKER_COLORS,
        color: m?.color ?? MARKER_COLORS[p.markers.length % MARKER_COLORS.length],
        number: {
          label: m ? 'Frame' : 'New marker at frame',
          value: frame0 + 1,
          min: 1,
          max: 999999,
          focus: !m,
          describe: (n) => {
            const f = n - 1
            const { shotIndex, number } = frameInShot(st, f)
            const where = p.shots.length > 1 ? `${p.shots[shotIndex]?.name ?? `Shot ${shotIndex + 1}`} · frame ${number} · ` : ''
            return `${where}${formatTimecode(f, p.fps)}${f === p.session.playhead ? ' (playhead)' : ''}`
          }
        },
        onSubmit: (label, color, n) => {
          const fps = getProject().fps
          const time = frameToTime(Math.max(1, Math.round(n ?? frame0 + 1)) - 1, fps)
          if (m) updateMarker(m.id, { label, color, time })
          else addMarker(time, label, color)
        }
      })
    },
    [ask]
  )

  const onMarkerMenu = useCallback(
    (m: Marker, e: React.MouseEvent) => {
      const { clientX, clientY } = e
      openMenu(e, [
        { heading: `${m.label} · frame ${timeToFrame(m.time, getProject().fps) + 1}` },
        { label: 'Edit…', hint: 'double-click', onSelect: () => askMarker(clientX, clientY, m) },
        { label: 'Move to playhead', onSelect: () => updateMarker(m.id, { time: frameToTime(getProject().session.playhead, getProject().fps) }) },
        { label: 'Go to marker', onSelect: () => goToFrame(timeToFrame(m.time, getProject().fps)) },
        { separator: true },
        ...MARKER_COLORS.map((c): MenuItem => ({ label: 'Color', color: c, checked: c === m.color, onSelect: () => updateMarker(m.id, { color: c }) })),
        { separator: true },
        { label: 'Delete marker', danger: true, onSelect: () => deleteMarker(m.id) }
      ])
    },
    [openMenu, askMarker]
  )

  /** Live drag state while moving; one `updateMarker` (one undo step) on release. A click goes to the marker. */
  const onMarkerDrag = useCallback((d: MarkerDrag | null, commit: boolean) => {
    if (commit && d) {
      setMarkerDrag(null)
      if (d.moved) updateMarker(d.id, { time: frameToTime(d.frame, getProject().fps) })
      else goToFrame(d.frame)
    } else setMarkerDrag(d)
  }, [])

  const onMarkerEdit = useCallback((m: Marker, e: React.MouseEvent) => askMarker(e.clientX, e.clientY + 8, m), [askMarker])
  const markerReadout = useCallback((frame: number) => `frame ${frameReadout(starts, frame)}`, [starts])

  const onPinMenu = useCallback(
    (pin: StoryboardPin, e: React.MouseEvent) =>
      openMenu(e, [
        { heading: pin.note || fileStem(getProject().assets[pin.assetId]?.file ?? 'Storyboard') },
        { label: 'Go to pin', onSelect: () => setPlayhead(Math.round(pin.time * getProject().fps)) },
        { label: 'Move to playhead', onSelect: () => moveStoryboardPin(pin.id, getProject().session.playhead / getProject().fps) },
        { label: 'Preview in viewer', onSelect: () => previewAsset(pin.assetId) },
        { label: 'Show in library', onSelect: () => showInLibrary(pin.assetId) },
        { separator: true },
        { label: 'Remove pin', danger: true, onSelect: () => removeStoryboardPin(pin.id) }
      ]),
    [openMenu, previewAsset, showInLibrary]
  )

  const onScrub = useCallback((frame: number, first: boolean) => {
    if (first && isPlaying()) stop()
    setPlayhead(frame)
    showPlayhead()
  }, [])

  // ------------------------------------------------------------ hotkeys
  const sel = (): Id[] => useUiStore.getState().selection
  useHotkey('Delete', 'Delete selected frames (leaves a gap)', () => void deleteFrames(sel()))
  useHotkey('Backspace', 'Delete selected frames (leaves a gap)', () => void deleteFrames(sel()))
  useHotkey('Shift+Delete', 'Ripple delete selected frames (later frames slide left)', () => void deleteFrames(sel(), true))
  useHotkey('Shift+Backspace', 'Ripple delete selected frames (later frames slide left)', () => void deleteFrames(sel(), true))
  useHotkey('Ctrl+D', 'Duplicate selected frames', () => void duplicateFrames(sel()))
  useHotkey('Equal', 'Increase hold', () => changeHold(sel(), 1), true)
  useHotkey('Shift+Equal', 'Increase hold', () => changeHold(sel(), 1), true)
  useHotkey('NumpadAdd', 'Increase hold', () => changeHold(sel(), 1), true)
  useHotkey('Minus', 'Decrease hold', () => changeHold(sel(), -1), true)
  useHotkey('NumpadSubtract', 'Decrease hold', () => changeHold(sel(), -1), true)
  useHotkey('M', 'Add marker… (at the playhead, or type a frame)', () => {
    const el = scrollRef.current
    if (!el) return
    const r = el.getBoundingClientRect()
    const ph = getProject().session.playhead
    const x = r.left + HEADER_W + ph * ppfRef.current - el.scrollLeft
    askMarker(Math.max(r.left + HEADER_W, Math.min(x, r.right - 240)), r.top + 8)
  })
  useHotkey('KeyI', 'Insert next capture before selected frame', () => {
    const p = getProject()
    const loc = sel()[0] ? locateFrame(p, sel()[0]) : null
    if (!loc) {
      toast('Select a frame to insert before')
      return
    }
    setActiveTrack(loc.track.id)
    setInsertIndex(loc.frameIndex)
    toast(`Next capture inserts before ${frameName(p, loc.frame.id)}`)
  })
  useHotkey('KeyV', 'Timeline: Select tool', () => setTimelineTool('select'))
  useHotkey('KeyC', 'Timeline: Razor tool (split shots)', () => setTimelineTool('razor'))
  useHotkey('KeyY', 'Timeline: Slip tool (shift a track inside its shot)', () => setTimelineTool('slip'))
  useHotkey('Escape', 'Stop / back to Select / clear selection, insert point, retake', () => {
    if (isPlaying()) {
      stop()
      return
    }
    if (useTimelineTool.getState().tool !== 'select') {
      setTimelineTool('select')
      return
    }
    const ui = useUiStore.getState()
    if (ui.previewAssetId) {
      ui.set({ previewAssetId: null, viewMode: 'live' })
      return
    }
    const p = getProject()
    if (ui.selection.length || ui.retakeTarget || p.session.insertIndex != null) {
      ui.set({ selection: [], retakeTarget: null })
      setInsertIndex(null)
      return
    }
    if (ui.viewMode === 'frame') ui.set({ viewMode: 'live' })
  })

  // ------------------------------------------------------------ render
  return (
    <div className="tl">
      <div className="tl-head">
        <span className="tl-title">Timeline</span>
        <div className="tl-tools">
          <Button size="sm" variant="ghost" active={tool === 'select'} onClick={() => setTimelineTool('select')} title="Select / move (V)">
            <IconPointer />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            active={tool === 'slip'}
            onClick={() => setTimelineTool('slip')}
            title="Slip (Y): drag a track left / right inside its shot to shift its timing (Esc = Select)"
          >
            <IconSlip />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            active={tool === 'razor'}
            onClick={() => setTimelineTool('razor')}
            title="Razor (C): click a video lane to split the shot there, all tracks (Esc = Select)"
          >
            <IconRazor />
          </Button>
        </div>
        <label className="tl-snap">
          Snap <Toggle checked={snap} onChange={setSnap} title="Snap storyboard pins to frames (markers always sit on frames)" />
        </label>
        <div className="tl-spacer" />
        <Counter shots={shots} starts={starts} fps={fps} />
        <div className="tl-spacer" />
        <div className="tl-zoom">
          <span className="dim">Zoom</span>
          <Slider value={ppf} min={PPF_MIN} max={PPF_MAX} step={1} onChange={(v) => zoomTo(v)} />
        </div>
        <Button size="sm" onClick={() => addShot()} title="Add a new shot at the end">
          + Shot
        </Button>
        <Button
          size="sm"
          onClick={() => addTrack()}
          draggable
          onDragStart={(e) => beginTrackDrag(e, { newTrack: true }, 'new track')}
          onDragEnd={endTrackDrag}
          title="Add a track to the active shot (or drag onto a split region in the viewer)"
        >
          + Track
        </Button>
        <Button
          size="sm"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            askMarker(r.left - 120, r.bottom + 4)
          }}
          title="Add a marker (M): at the playhead, or type the frame"
        >
          + Marker
        </Button>
      </div>

      <div
        className="tl-scroll"
        ref={scrollRef}
        onScroll={updateWindow}
        onDragEnd={() => {
          draggingRef.current = null
          setDropIfChanged(null)
        }}
      >
        <div className="tl-content" style={{ width: HEADER_W + contentW }}>
          <div className="tl-sticky-top">
            <div className="tl-row">
              <div className="tl-rowhead tl-rowhead-mini">Shots</div>
              <ShotsStrip
                shots={shots}
                starts={starts}
                ppf={ppf}
                width={contentW}
                activeShotId={activeShotId}
                endShotId={endShotId}
                onMenu={onShotMenu}
                renaming={renamingShot}
                setRenaming={setRenamingShot}
              />
            </div>
            <div className="tl-row">
              <div className="tl-rowhead tl-rowhead-mini">frames</div>
              <Ruler
                shots={shots}
                starts={starts}
                ppf={ppf}
                from={win.from}
                to={win.to}
                width={contentW}
                markers={markers}
                fps={fps}
                markerDrag={markerDrag}
                onScrub={onScrub}
                onMarkerDrag={onMarkerDrag}
                onMarkerMenu={onMarkerMenu}
                onMarkerEdit={onMarkerEdit}
                onMenu={onRulerMenu}
              />
            </div>
          </div>

          <div className="tl-lanes" style={{ height: lanesH }}>
            {lanes.map((lane) => {
              const track = activeShot?.tracks[lane.index]
              const isActive = !!track && track.id === activeTrackId
              return (
                <div className="tl-row" key={lane.index} style={{ height: VIDEO_LANE_H }}>
                  <div
                    className={cx('tl-rowhead tl-vhead', isActive && 'active', !track && 'absent')}
                    draggable={renamingTrack !== track?.id}
                    onDragStart={(e) => beginTrackDrag(e, { laneIndex: lane.index }, track?.name ?? `Track ${lane.index + 1}`)}
                    onDragEnd={endTrackDrag}
                    onClick={() => track && setActiveTrack(track.id)}
                    onContextMenu={(e) =>
                      track &&
                      openMenu(e, [
                        { heading: `${activeShot.name} · ${track.name}` },
                        { label: 'Rename', onSelect: () => setRenamingTrack(track.id) },
                        { label: track.visible ? 'Hide track' : 'Show track', onSelect: () => setTrackFlags(track.id, { visible: !track.visible }) },
                        { label: track.locked ? 'Unlock track' : 'Lock track', onSelect: () => setTrackFlags(track.id, { locked: !track.locked }) },
                        { label: 'Add track', onSelect: () => addTrack() },
                        { separator: true },
                        { label: 'Delete track…', danger: true, disabled: activeShot.tracks.length <= 1, onSelect: () => deleteTrack(track.id) }
                      ])
                    }
                    title={
                      track
                        ? `${activeShot.name} · ${track.name} — click to make active, drag onto a split region in the viewer`
                        : `${activeShot?.name} has no track ${lane.index + 1} — drag onto a split region to create it there`
                    }
                  >
                    <span className="tl-badge" style={{ background: track?.color ?? 'var(--raised)' }}>
                      V{lane.index + 1}
                    </span>
                    <AlternateLiveMark lane={lane.index} />
                    {track && renamingTrack === track.id ? (
                      <input
                        className="tl-rename"
                        autoFocus
                        defaultValue={track.name}
                        onClick={(e) => e.stopPropagation()}
                        onFocus={(e) => e.currentTarget.select()}
                        onBlur={(e) => {
                          renameTrack(track.id, e.currentTarget.value)
                          setRenamingTrack(null)
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.currentTarget.blur()
                          if (e.key === 'Escape') {
                            e.currentTarget.value = track.name
                            e.currentTarget.blur()
                          }
                        }}
                      />
                    ) : (
                      <span className="tl-vname" onDoubleClick={() => track && setRenamingTrack(track.id)}>
                        {track?.name ?? `Track ${lane.index + 1}`}
                      </span>
                    )}
                    {track && (
                      <span className="tl-flags">
                        <button
                          className={cx('tl-flag', !track.visible && 'off')}
                          title={track.visible ? 'Hide track' : 'Show track'}
                          onClick={(e) => {
                            e.stopPropagation()
                            setTrackFlags(track.id, { visible: !track.visible })
                          }}
                        >
                          {track.visible ? <IconEye size={12} /> : <IconEyeOff size={12} />}
                        </button>
                        <button
                          className={cx('tl-flag', track.locked && 'on')}
                          title={track.locked ? 'Unlock track' : 'Lock track'}
                          onClick={(e) => {
                            e.stopPropagation()
                            setTrackFlags(track.id, { locked: !track.locked })
                          }}
                        >
                          {track.locked ? <IconLock size={12} /> : <IconUnlock size={12} />}
                        </button>
                      </span>
                    )}
                  </div>
                  <VideoLane
                    lane={lane}
                    ppf={ppf}
                    from={win.from}
                    to={win.to}
                    width={contentW}
                    height={VIDEO_LANE_H}
                    dir={dir}
                    assets={assets}
                    selected={selected}
                    onion={onion}
                    retakeId={retakeId}
                    active={isActive}
                    live={lane.index === activeTrackIndex ? live : null}
                    slip={slip?.lane === lane.index ? slip : null}
                    handlers={handlers}
                  />
                </div>
              )
            })}

            <div className="tl-row" style={{ height: SB_LANE_H }}>
              <div className="tl-rowhead tl-ahead">
                <span className="tl-badge sb">SB</span>
                <span className="tl-vname">Storyboard</span>
              </div>
              <StoryboardLane
                pins={pins}
                assets={assets}
                dir={dir}
                fps={fps}
                ppf={ppf}
                width={contentW}
                height={SB_LANE_H}
                snap={snap}
                onPinMenu={onPinMenu}
                onDragOver={sbDragOver}
                onDrop={sbDrop}
                onDragLeave={handlers.dragLeave}
              />
            </div>

            {audioLanes.map((al, i) => (
              <div className="tl-row" key={al.id} style={{ height: AUDIO_LANE_H }}>
                <div className="tl-rowhead tl-ahead" onContextMenu={(e) => onAudioLaneMenu(al, e)}>
                  <span className="tl-badge audio">A{i + 1}</span>
                  <span className="tl-vname" title={al.name}>
                    {al.name}
                  </span>
                  {/* Same 2-slot column as the video lanes' eye / lock: dial under the eye, M under the lock. */}
                  <span className="tl-flags">
                    <VolumeDial lane={al} />
                    <button
                      className={cx('tl-flag tl-mute', al.muted && 'on')}
                      title={al.muted ? 'Unmute' : 'Mute'}
                      onClick={() => setAudioLaneMuted(al.id, !al.muted)}
                    >
                      M
                    </button>
                  </span>
                </div>
                <AudioLaneBody
                  lane={al}
                  clips={audioClips.filter((c) => c.laneId === al.id)}
                  fps={fps}
                  ppf={ppf}
                  width={contentW}
                  height={AUDIO_LANE_H}
                  tint={AUDIO_TINTS[i % AUDIO_TINTS.length]}
                />
              </div>
            ))}

            <MarkerLines markers={markers} fps={fps} ppf={ppf} drag={markerDrag} readout={markerReadout} />
            <PlayRangeLines ppf={ppf} />
            {tool !== 'select' && (
              <ToolOverlay
                tool={tool}
                shots={shots}
                starts={starts}
                ppf={ppf}
                width={contentW}
                laneCount={lanes.length}
                laneH={VIDEO_LANE_H}
                onSlip={setSlip}
                onMenu={(b, li, e) => openMenu(e, laneMenuItems(b, li))}
              />
            )}
            <PlayheadLayer shots={shots} starts={starts} ppf={ppf} laneTops={laneTops} laneH={VIDEO_LANE_H} />
            {drop && <DropMarker {...drop} />}
          </div>
        </div>
      </div>
      {menuElement}
      {promptElement}
    </div>
  )
}

/** "Shot 3 · Frame 48 / 120   00:00:02:00 @ 24 fps" — subscribes to the playhead on its own. */
function Counter(p: { shots: Shot[]; starts: number[]; fps: number }): ReactNode {
  const ph = useProjectStore((s) => s.project?.session.playhead ?? 0)
  const { shotIndex, inShot } = shotAt({ shots: p.shots } as Project, ph)
  const shot = p.shots[shotIndex]
  if (!shot) return null
  const len = shotLength(shot)
  return (
    <div className="tl-counter">
      <span className="tl-counter-main">
        {shot.name} · {inShot >= len ? <b>Live</b> : <>Frame <b>{inShot + 1}</b></>} / {len}
      </span>
      <span className="tl-counter-tc mono">
        {formatTimecode(ph, p.fps)} @ {p.fps} fps
      </span>
    </div>
  )
}
