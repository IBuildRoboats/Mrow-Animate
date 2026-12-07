/**
 * Dev-only scripted driver for end-to-end checks. Enabled when Electron is started with
 * MROW_DEV_SCRIPT='[{"create":"D:/tmp","name":"Demo"},{"connect":"sim:0"},{"capture":3},{"screenshot":"D:/tmp/a.png"},{"quit":true}]'
 * Never active in normal use.
 */
import { useProjectStore } from '@/state/projectStore'
import { cameraActions, initCameras, useLensStore } from '@/camera/manager'
import { useCameraStore } from '@/state/cameraStore'
import { captureFrame } from '@/state/capture'
import { addTrack, setActiveTrack, setPlayhead, updateDeflicker, updateOnion, togglePinnedOnion } from '@/state/actions'
import { frameLumaIdle, gainsOf } from '@/lib/frameLuma'
import { useUiStore } from '@/state/uiStore'
import { stepFrame } from '@/state/playback'
import { showPlayhead } from '@/state/viewFollow'
import { getProject, mutate, redo, saveNow, undo } from '@/state/projectStore'
import { deleteFrames, fileStem } from '@/state/editOps'
import { frameStarts, shotStarts } from '@shared/project'
import { unusedNamesIdle } from '@/state/unusedNames'
import { activeShot, captureSlot } from '@/state/selectors'
import { editSplit, splitContext } from '@/state/splitContext'
import { newId } from '@shared/factory'
import { usePrefsStore, type Prefs } from '@/state/prefsStore'
import { useLiveViewIdleStore } from '@/camera/liveViewIdle'

type Step =
  | { create: string; name: string }
  | { open: string }
  | { connect: string }
  | { wait: number }
  | { capture: number }
  | { addTrack: true }
  | { track: number }
  | { split: { a?: { x: number; y: number }; b?: { x: number; y: number }; points?: { x: number; y: number }[]; feather?: number } }
  /** Viewer split overlay (edit mode): pointer drag / right-click / click at normalized image coords. */
  | { viewerDrag: { from: { x: number; y: number }; to: { x: number; y: number }; shift?: boolean; midShot?: string } }
  | { viewerRightClick: { x: number; y: number } }
  | { viewerClick: { x: number; y: number } }
  | { key: string; shift?: boolean; alt?: boolean; ctrl?: boolean }
  | { camProp: { id: string; value: string } }
  | { onion: Record<string, unknown> }
  | { pinFirst: number }
  | { ui: Record<string, unknown> }
  | { zoom: number; x?: number; y?: number }
  | { focus: number }
  | { dragTrack: { lane?: number; newTrack?: boolean; x: number; y: number; drop?: boolean } }
  | { step: number }
  | { playhead: number }
  | { select: number[] }
  | { shiftClick: { x: number; y: number } }
  | { logState: true }
  /** Log the app's lens tracking (homed position / sequence) and the simulated lens position, if reported. */
  | { logLens: true }
  | { setHold: { index: number; hold: number } }
  | { exportRun: Record<string, unknown> }
  | { clickText: string }
  | { clickSel: string }
  | { type: { sel: string; text: string } }
  | { windowSize: { w: number; h: number } }
  | { prefs: Partial<Prefs> }
  | { activity: 'pointermove' | 'keydown' }
  | { screenshot: string }
  /** Timeline: scroll to a px offset, or 'end' (the end of the current scrollable area). */
  | { timelineScroll: number | 'end' }
  /** Timeline: Ctrl+wheel zoom (`times` notches; deltaY > 0 zooms out). */
  | { timelineWheel: { deltaY: number; times?: number } }
  /** Timeline: drag the n-th marker flag to a project frame (0-based), optionally screenshotting mid-drag. */
  | { dragMarker: { index: number; toFrame: number; midShot?: string } }
  | { logMarkers: true }
  /** Dispatch a mouse event (e.g. dblclick, contextmenu) at the centre of the first element matching `sel`. */
  | { dispatch: { sel: string; type: string } }
  /** Timeline: delete the selected frames (see `select`); `ripple` = Shift+Delete. */
  | { deleteSelected: true; ripple?: boolean }
  /** Log every track's frames as id@start (shot frames) plus the capture slot. */
  | { logFrames: true }
  /**
   * Timeline: synthetic HTML5 drag of the selected frames (or frame `index` of the working track) onto video lane
   * `lane` at project frame `toFrame` (fractional = position inside the frame); `alt` copies.
   */
  | { dragFrames: { index?: number; lane: number; toFrame: number; alt?: boolean } }
  | { undo: true }
  | { redo: true }
  /** Save and close the project (back to the start screen). */
  | { close: true }
  /** Wait for the F/U file renamer to settle, then log every asset's file (current project + undo/redo history). */
  | { logAssets: true }
  /** Audio steps (import / place / drag / play / log): see devAudio.ts. */
  | { audio: import('./devAudio').AudioDevStep }
  /** Deflicker settings (viewer). */
  | { deflicker: { enabled?: boolean; radius?: number } }
  /** Wait for the brightness analysis to finish, then log each active-track frame's stats + gains. */
  | { lumaIdle: true }
  /**
   * Viewer per-frame render timing in frame view: steps the playhead over the active shot `frames` times (after
   * one warm-up lap) and logs mean / median / p95 of the engine render (with gl.finish() when `finish`).
   */
  | { viewerTiming: { frames: number; finish?: boolean; label?: string } }
  /** Real mouse drag in window coords (CSS px). */
  | { mouseDrag: { from: { x: number; y: number }; to: { x: number; y: number }; steps?: number } }
  /** Real mouse drag from the centre of the first element matching `sel` by (dx, dy) CSS px. */
  | { mouseDragSel: { sel: string; dx: number; dy: number; steps?: number } }
  /** Log the left edge (px) of the first element matching `sel`, `times` times, every `ms`. */
  | { sampleLeft: { sel: string; times: number; ms: number } }
  /** Log the editor's panel sizes (prefs + rendered). */
  | { logPanels: true }
  /** Log the In / Out play range, playhead, loop and playback mode (timeline tools). */
  | { logRange: true }
  /** Log the playhead + playback mode `times` times, every `ms` (to see where playback stops / loops). */
  | { samplePlayhead: { times: number; ms: number } }
  /** Log each shot's name, start and length (razor checks). */
  | { logShots: true }
  /** Log the bounding rect (CSS px) of every element matching `sel`. */
  | { logRect: string }
  /** Synthetic pointer event at window coords (CSS px) on the element there (hover previews, mid-drag shots). */
  | { pointer: { type: string; x: number; y: number; button?: number } }
  /** Fake pointer capture for synthetic pointers (see dragMarker) on / off. */
  | { fakeCapture: boolean }
  | { quit: true }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function until(fn: () => boolean, ms = 15000): Promise<void> {
  const t0 = Date.now()
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('dev script: timeout')
    await sleep(100)
  }
}

export async function runDevScript(): Promise<void> {
  const raw = window.mrow.dev?.script
  if (!raw) return
  const steps = JSON.parse(raw) as Step[]
  const log = (m: string): void => window.mrow.dev?.log(m)
  try {
    for (const s of steps) {
      log(JSON.stringify(s))
      if ('create' in s) {
        const r = await window.mrow.dev!.createProject(s.create, s.name)
        useProjectStore.getState().load(r.dir, r.project)
      } else if ('open' in s) {
        const r = await window.mrow.project.open(s.open)
        useProjectStore.getState().load(r.dir, r.project)
      } else if ('connect' in s) {
        // "gphoto2:*" = first camera whose id starts with "gphoto2:".
        const want = s.connect
        const match = (id: string): boolean => (want.endsWith('*') ? id.startsWith(want.slice(0, -1)) : id === want)
        initCameras()
        await until(() => useCameraStore.getState().cameras.some((c) => match(c.id)), 30000)
        const id = useCameraStore.getState().cameras.find((c) => match(c.id))!.id
        await cameraActions.connect(id)
        await until(() => useCameraStore.getState().connected?.id === id, 30000)
      } else if ('wait' in s) await sleep(s.wait)
      else if ('capture' in s) {
        for (let i = 0; i < s.capture; i++) {
          await captureFrame()
          await until(() => !useCameraStore.getState().capturing, 60000)
        }
        const err = useCameraStore.getState().lastError
        if (err) log(`CAPTURE lastError: ${err}`)
      } else if ('addTrack' in s) addTrack()
      else if ('track' in s) setActiveTrack(activeShot(getProject()).tracks[s.track].id)
      else if ('split' in s) {
        const p = getProject()
        const ctx = splitContext(p, useUiStore.getState())
        editSplit(ctx, 'Add split line', (sp) => {
          sp.lines.push({ id: newId(), points: s.split.points ?? [s.split.a!, s.split.b!], feather: s.split.feather ?? 0.02 })
          if (ctx.shot.tracks.length > 1) sp.regions = { '+': ctx.shot.tracks[0].id, '-': ctx.shot.tracks[1].id }
        })
      } else if ('onion' in s) updateOnion(s.onion)
      else if ('pinFirst' in s) {
        const shot = activeShot(getProject())
        const f = shot.tracks[s.pinFirst]?.frames[0]
        if (f) togglePinnedOnion(f.assetId)
      } else if ('zoom' in s) await cameraActions.setZoom(s.zoom, { x: s.x ?? 0.5, y: s.y ?? 0.5 })
      else if ('focus' in s) await cameraActions.driveFocus(s.focus)
      else if ('dragTrack' in s) dragTrack(s.dragTrack)
      else if ('ui' in s) useUiStore.getState().set(s.ui)
      else if ('step' in s) stepFrame(s.step)
      else if ('playhead' in s) {
        setPlayhead(s.playhead)
        showPlayhead()
      } else if ('select' in s) {
        const t = activeShot(getProject()).tracks.find((x) => x.id === getProject().session.activeTrackId)
        useUiStore.getState().set({ selection: s.select.map((i) => t?.frames[i]?.id).filter((x): x is string => !!x) })
      } else if ('shiftClick' in s) {
        const stage = document.querySelector('.lv-stage')!.getBoundingClientRect()
        document.querySelector('.lv')!.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true, button: 0, clientX: stage.left + s.shiftClick.x * stage.width, clientY: stage.top + s.shiftClick.y * stage.height })
        )
      } else if ('clickText' in s) {
        const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent?.trim().startsWith(s.clickText))
        if (!b) throw new Error('clickText: not found ' + s.clickText)
        b.click()
      } else if ('clickSel' in s) {
        ;(document.querySelector(s.clickSel) as HTMLElement | null)?.click()
      } else if ('type' in s) {
        const el = document.querySelector(s.type.sel) as HTMLInputElement
        el.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, s.type.text)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      } else if ('prefs' in s) {
        usePrefsStore.getState().set(s.prefs)
      } else if ('activity' in s) {
        // Synthetic user activity (live view inactivity shutoff).
        window.dispatchEvent(s.activity === 'keydown' ? new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }) : new PointerEvent('pointermove', { bubbles: true }))
      } else if ('windowSize' in s) {
        window.resizeTo(s.windowSize.w, s.windowSize.h)
      } else if ('setHold' in s) {
        mutate('hold', (d) => {
          const sh = d.shots.find((x) => x.id === d.session.activeShotId)!
          const t = sh.tracks.find((x) => x.id === d.session.activeTrackId)!
          t.frames[s.setHold.index].hold = s.setHold.hold
        })
      } else if ('exportRun' in s) {
        const { runExport } = await import('@/export/runExport')
        const t0 = performance.now()
        let last = ''
        const outs = await runExport(
          getProject(),
          { mode: 'video', videoFormat: 'mp4', imageFormat: 'png', size: 1920, quality: 'high', range: {}, out: '', name: 'Test', ...s.exportRun } as never,
          (pr) => {
            if (pr.stage === 'develop' && pr.done === pr.total) log(`EXPORT ${pr.label} after ${Math.round(performance.now() - t0)} ms`)
            last = pr.label
          },
          new AbortController().signal,
          (msg) => log(`EXPORT notice: ${msg}`)
        )
        log(`EXPORT done in ${Math.round(performance.now() - t0)} ms (${last}): ${outs.join(' | ')}`)
      } else if ('logLens' in s) {
        const l = useLensStore.getState()
        const sim = useCameraStore.getState().properties.find((p) => p.id === 'simLensPosition')?.value ?? '-'
        log(`LENS pos=${JSON.stringify(l.pos)} seq=${JSON.stringify(l.seq)} busy=${l.busy} sim=${sim} ui="${document.querySelector('.cam-lens')?.textContent ?? ''}" points=${JSON.stringify(getProject().focusPoints.map((f) => [f.name, f.lens ?? null, f.steps]))}`)
      } else if ('logState' in s) {
        const p = getProject()
        const ui = useUiStore.getState()
        const cam = useCameraStore.getState()
        log(`STATE liveView=${cam.liveView} idle=${useLiveViewIdleStore.getState().phase} shutoff=${usePrefsStore.getState().liveViewShutoffSec}s`)
        log(`STATE fps=${p.fps} view=${ui.viewMode} playhead=${p.session.playhead} track=${p.session.activeTrackId} splits=${JSON.stringify(activeShot(p).splits.map((k) => ({ f: k.frame, n: k.lines.length, pts: k.lines.map((l) => l.points.map((q) => [+q.x.toFixed(3), +q.y.toFixed(3)])), r: k.regions })))}`)
      }
      else if ('timelineScroll' in s) {
        const el = document.querySelector<HTMLElement>('.tl-scroll')!
        el.scrollLeft = s.timelineScroll === 'end' ? el.scrollWidth : s.timelineScroll
        await sleep(150)
        log(`TIMELINE scrollLeft=${el.scrollLeft} scrollWidth=${el.scrollWidth} clientWidth=${el.clientWidth}`)
      } else if ('timelineWheel' in s) {
        const el = document.querySelector<HTMLElement>('.tl-scroll')!
        const r = el.getBoundingClientRect()
        for (let i = 0; i < (s.timelineWheel.times ?? 1); i++) {
          el.dispatchEvent(new WheelEvent('wheel', { deltaY: s.timelineWheel.deltaY, ctrlKey: true, bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + 40 }))
          await sleep(30)
        }
        await sleep(150)
        log(`TIMELINE ppf=${document.querySelector<HTMLElement>('.tl-ruler')?.style.getPropertyValue('--ppf')} scrollWidth=${el.scrollWidth}`)
      } else if ('dragMarker' in s) {
        await dragMarker(s.dragMarker)
      } else if ('dispatch' in s) {
        const el = document.querySelector<HTMLElement>(s.dispatch.sel)
        if (!el) throw new Error('dispatch: not found ' + s.dispatch.sel)
        const r = el.getBoundingClientRect()
        el.dispatchEvent(new MouseEvent(s.dispatch.type, { bubbles: true, cancelable: true, button: s.dispatch.type === 'contextmenu' ? 2 : 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }))
      } else if ('logMarkers' in s) {
        const p = getProject()
        log(`MARKERS ${JSON.stringify(p.markers.map((m) => ({ label: m.label, frame: Math.round(m.time * p.fps), time: m.time })))} undo=${JSON.stringify(useProjectStore.getState().past.slice(-4).map((x) => x.label))}`)
      } else if ('mouseDrag' in s) {
        await window.mrow.dev!.mouseDrag(s.mouseDrag.from, s.mouseDrag.to, s.mouseDrag.steps)
      } else if ('mouseDragSel' in s) {
        const b = document.querySelector(s.mouseDragSel.sel)?.getBoundingClientRect()
        if (!b) throw new Error('mouseDragSel: not found ' + s.mouseDragSel.sel)
        const from = { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2) }
        await window.mrow.dev!.mouseDrag(from, { x: from.x + s.mouseDragSel.dx, y: from.y + s.mouseDragSel.dy }, s.mouseDragSel.steps)
      } else if ('sampleLeft' in s) {
        const xs: string[] = []
        for (let i = 0; i < s.sampleLeft.times; i++) {
          const b = document.querySelector(s.sampleLeft.sel)?.getBoundingClientRect()
          xs.push(b ? b.left.toFixed(1) : '-')
          await sleep(s.sampleLeft.ms)
        }
        log(`LEFT ${s.sampleLeft.sel}: ${xs.join(' ')}`)
      } else if ('logRange' in s) {
        const p = getProject()
        const { usePlaybackStore } = await import('@/state/playback')
        log(`RANGE ${JSON.stringify(p.session.playRange)} playhead=${p.session.playhead} loop=${usePlaybackStore.getState().loop} mode=${usePlaybackStore.getState().mode}`)
      } else if ('samplePlayhead' in s) {
        const { usePlaybackStore } = await import('@/state/playback')
        const xs: string[] = []
        for (let i = 0; i < s.samplePlayhead.times; i++) {
          xs.push(`${getProject().session.playhead}${usePlaybackStore.getState().mode === 'idle' ? '.' : ''}`)
          await sleep(s.samplePlayhead.ms)
        }
        log(`PLAYHEAD (. = stopped) ${xs.join(' ')}`)
      } else if ('logRect' in s) {
        const rs = Array.from(document.querySelectorAll(s.logRect)).map((el) => {
          const b = el.getBoundingClientRect()
          return `[${Math.round(b.left)},${Math.round(b.top)} ${Math.round(b.width)}x${Math.round(b.height)}]`
        })
        log(`RECT ${s.logRect}: ${rs.join(' ')}`)
      } else if ('pointer' in s) {
        const { type, x, y, button = 0 } = s.pointer
        const el = document.elementFromPoint(x, y)
        if (!el) throw new Error(`pointer: nothing at ${x},${y}`)
        const Ev = type.startsWith('pointer') ? PointerEvent : MouseEvent
        el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, pointerId: 11, button, buttons: type.endsWith('up') ? 0 : type.endsWith('down') ? 1 : 0, clientX: x, clientY: y }))
        await sleep(60)
      } else if ('fakeCapture' in s) {
        const proto = Element.prototype as Element & { __cap?: { set: typeof proto.setPointerCapture; has: typeof proto.hasPointerCapture; rel: typeof proto.releasePointerCapture }; __captured?: Element | null }
        if (s.fakeCapture && !proto.__cap) {
          proto.__cap = { set: proto.setPointerCapture, has: proto.hasPointerCapture, rel: proto.releasePointerCapture }
          proto.setPointerCapture = function (this: Element) {
            proto.__captured = this
          }
          proto.hasPointerCapture = function (this: Element) {
            return proto.__captured === this
          }
          proto.releasePointerCapture = function () {
            proto.__captured = null
          }
        } else if (!s.fakeCapture && proto.__cap) {
          proto.setPointerCapture = proto.__cap.set
          proto.hasPointerCapture = proto.__cap.has
          proto.releasePointerCapture = proto.__cap.rel
          delete proto.__cap
        }
      } else if ('logShots' in s) {
        const p = getProject()
        const st = shotStarts(p)
        log(`SHOTS ${p.shots.map((sh, i) => `${sh.name}@${st[i]}+${Math.max(1, ...sh.tracks.map((t) => t.frames.reduce((a, f) => a + (f.gapBefore ?? 0) + f.hold, 0)))} tracks=[${sh.tracks.map((t) => `${t.name}${t.visible ? '' : '(hidden)'}`).join(',')}] splits=${JSON.stringify(sh.splits.map((k) => k.frame))}`).join(' | ')} active=${p.shots.find((x) => x.id === p.session.activeShotId)?.name} undo=${JSON.stringify(useProjectStore.getState().past.slice(-3).map((x) => x.label))}`)
      } else if ('logPanels' in s) {
        const pr = usePrefsStore.getState()
        const r = (sel: string): string => {
          const b = document.querySelector(sel)?.getBoundingClientRect()
          return b ? `${Math.round(b.width)}x${Math.round(b.height)}` : '-'
        }
        log(
          `PANELS prefs L=${pr.panelLeft} R=${pr.panelRight} B=${pr.panelBottom} | left=${r('.editor-left')} center=${r('.editor-center')} right=${r('.editor-right')} bottom=${r('.editor-bottom')} viewer=${r('.editor-viewer')}`
        )
      } else if ('screenshot' in s) {
        await sleep(400)
        await window.mrow.dev!.screenshot(s.screenshot)
      } else if ('deleteSelected' in s) deleteFrames(useUiStore.getState().selection, !!s.ripple)
      else if ('logFrames' in s) {
        const p = getProject()
        const st = shotStarts(p)
        p.shots.forEach((sh, si) =>
          sh.tracks.forEach((t, ti) => {
            const fs = frameStarts(t)
            log(`FRAMES S${si + 1}T${ti + 1} ${t.frames.map((f, i) => `${p.assets[f.assetId] ? fileStem(p.assets[f.assetId].file) : f.id}@${st[si] + fs[i]}x${f.hold}`).join(' ')}`)
          })
        )
        const cs = captureSlot(p)
        log(`FRAMES slot=${cs.mode}@${cs.shotStart + cs.start} index=${cs.index} insertIndex=${p.session.insertIndex} playhead=${p.session.playhead} view=${useUiStore.getState().viewMode}`)
      } else if ('dragFrames' in s) await dragFrames(s.dragFrames)
      else if ('undo' in s) undo()
      else if ('redo' in s) redo()
      else if ('close' in s) {
        await saveNow()
        useProjectStore.getState().close()
      } else if ('logAssets' in s) {
        await sleep(50)
        await unusedNamesIdle()
        await saveNow()
        const st = useProjectStore.getState()
        const files = (p: { assets: Record<string, { file: string }> }): string => Object.values(p.assets).map((a) => a.file).sort().join(', ')
        const missing: string[] = []
        for (const a of Object.values(st.project?.assets ?? {})) if (!(await window.mrow.fs.exists(`${st.dir}/${a.file}`))) missing.push(a.file)
        log(`ASSETS ${st.project ? files(st.project) : '(no project)'} dirty=${st.dirty} missingOnDisk=[${missing.join(', ')}]`)
        st.past.forEach((h, i) => log(`ASSETS past[${i}] ${h.label}: ${files(h.project)}`))
        st.future.forEach((h, i) => log(`ASSETS future[${i}] ${h.label}: ${files(h.project)}`))
      } else if ('audio' in s) await (await import('./devAudio')).runAudioStep(s.audio, log)
      else if ('viewerDrag' in s) await viewerDrag(s.viewerDrag)
      else if ('viewerRightClick' in s) {
        viewerPointer('contextmenu', s.viewerRightClick)
        await sleep(100)
      } else if ('camProp' in s) await cameraActions.setProperty(s.camProp.id, s.camProp.value)
      else if ('viewerClick' in s) await viewerDrag({ from: s.viewerClick, to: s.viewerClick })
      else if ('key' in s) {
        // From the focused element, like a real key press (window capture listeners such as open menus see it first).
        ;(document.activeElement ?? document.body).dispatchEvent(
          new KeyboardEvent('keydown', { code: s.key, key: s.key, shiftKey: !!s.shift, altKey: !!s.alt, ctrlKey: !!s.ctrl, bubbles: true })
        )
        await sleep(50)
      } else if ('deflicker' in s) updateDeflicker(s.deflicker)
      else if ('lumaIdle' in s) {
        const t0 = performance.now()
        await sleep(400)
        await frameLumaIdle()
        const p = getProject()
        const t = activeShot(p).tracks.find((x) => x.id === p.session.activeTrackId) ?? activeShot(p).tracks[0]
        const r = p.session.deflicker.radius
        const gains = gainsOf(p, t, r)
        const measured = Object.values(p.assets).filter((a) => a.luma).length
        log(`LUMA ${measured}/${Object.keys(p.assets).length} assets measured (waited ${Math.round(performance.now() - t0)} ms), radius ${r}`)
        t.frames.forEach((f, i) => {
          const l = p.assets[f.assetId]?.luma
          const y = l ? l.grid.reduce((acc, v, k) => acc + v * [0.2126, 0.7152, 0.0722][k % 3], 0) / 16 : NaN
          log(`LUMA f${i} meanY=${y.toFixed(2)} gain=${gains[i].map((g) => g.toFixed(4)).join(',')} corrected=${(y * (0.2126 * gains[i][0] + 0.7152 * gains[i][1] + 0.0722 * gains[i][2])).toFixed(2)}`)
        })
      } else if ('viewerTiming' in s) {
        const { viewerTiming } = await import('@/panels/viewer/engine')
        const p = getProject()
        const shot = activeShot(p)
        const len = Math.max(1, ...shot.tracks.map((t) => t.frames.reduce((a, f) => a + f.hold, 0)))
        const raf = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()))
        useUiStore.getState().set({ viewMode: 'frame', previewAssetId: null })
        const lap = async (n: number): Promise<void> => {
          for (let i = 0; i < n; i++) {
            setPlayhead(i % len)
            await raf()
            await raf()
          }
        }
        await lap(len) // warm-up: decode + upload every frame
        await sleep(500)
        await lap(len)
        viewerTiming.samples = []
        viewerTiming.finish = !!s.viewerTiming.finish
        viewerTiming.on = true
        await lap(s.viewerTiming.frames)
        viewerTiming.on = false
        const v = viewerTiming.samples.slice().sort((a, b) => a - b)
        const mean = v.reduce((a, b) => a + b, 0) / Math.max(1, v.length)
        const q = (f: number): number => v[Math.min(v.length - 1, Math.floor(f * v.length))] ?? NaN
        log(`TIMING ${s.viewerTiming.label ?? ''} n=${v.length} finish=${viewerTiming.finish} mean=${mean.toFixed(3)}ms median=${q(0.5).toFixed(3)}ms p95=${q(0.95).toFixed(3)}ms max=${(v[v.length - 1] ?? NaN).toFixed(3)}ms`)
      } else if ('quit' in s) window.mrow.dev!.quit()
    }
  } catch (e) {
    log('ERROR ' + (e instanceof Error ? e.stack : String(e)))
    window.mrow.dev?.quit()
  }
}

/** Synthetic HTML5 drag of timeline frames onto a video lane (see the `dragFrames` step). */
async function dragFrames(o: { index?: number; lane: number; toFrame: number; alt?: boolean }): Promise<void> {
  const p = getProject()
  let id = useUiStore.getState().selection[0]
  if (o.index !== undefined) {
    const t = activeShot(p).tracks.find((x) => x.id === p.session.activeTrackId)
    id = t?.frames[o.index]?.id ?? id
  }
  const cell = document.querySelector<HTMLElement>(`[data-fid="${id}"]`)
  const lane = document.querySelectorAll<HTMLElement>('.tl-vlane')[o.lane]
  const ruler = document.querySelector<HTMLElement>('.tl-ruler')
  if (!cell || !lane || !ruler) throw new Error(`dragFrames: not found: cell ${id}=${!!cell} lane=${!!lane} ruler=${!!ruler}`)
  const ppf = parseFloat(ruler.style.getPropertyValue('--ppf'))
  const r = lane.getBoundingClientRect()
  const at = { clientX: r.left + o.toFrame * ppf, clientY: r.top + r.height / 2, altKey: !!o.alt }
  const dt = new DataTransfer()
  cell.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
  lane.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
  await sleep(150)
  lane.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
  cell.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
  await sleep(100)
}

/** Synthetic HTML5 drag of a timeline track header (or "+ Track") onto the viewer at normalized (x, y). */
function dragTrack(o: { lane?: number; newTrack?: boolean; x: number; y: number; drop?: boolean }): void {
  const src = o.newTrack
    ? Array.from(document.querySelectorAll('button')).find((b) => b.title.startsWith('Add a track'))
    : document.querySelectorAll('.tl-vhead')[o.lane ?? 0]
  const stage = document.querySelector('.lv-stage')
  const lv = document.querySelector('.lv')
  if (!src || !stage || !lv) throw new Error('dragTrack: elements not found')
  const dt = new DataTransfer()
  src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }))
  const r = stage.getBoundingClientRect()
  const at = { clientX: r.left + o.x * r.width, clientY: r.top + o.y * r.height }
  lv.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
  if (o.drop) {
    lv.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, ...at }))
    src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }))
  }
}

/**
 * Synthetic pointer drag of a timeline marker flag to `toFrame`. Synthetic pointers can't really be captured,
 * so pointer capture is faked on the flag for the duration of the drag.
 */
async function dragMarker(o: { index: number; toFrame: number; midShot?: string }): Promise<void> {
  const flag = document.querySelectorAll<HTMLElement>('.tl-mflag')[o.index]
  const ruler = document.querySelector<HTMLElement>('.tl-ruler')
  if (!flag || !ruler) throw new Error('dragMarker: marker / ruler not found')
  const ppf = parseFloat(ruler.style.getPropertyValue('--ppf'))
  const proto = Element.prototype
  const orig = { set: proto.setPointerCapture, has: proto.hasPointerCapture, rel: proto.releasePointerCapture }
  let captured: Element | null = null
  proto.setPointerCapture = function (this: Element) {
    captured = this
  }
  proto.hasPointerCapture = function (this: Element) {
    return captured === this
  }
  proto.releasePointerCapture = function () {
    captured = null
  }
  try {
    const y = flag.getBoundingClientRect().top + 6
    const x0 = flag.getBoundingClientRect().left + 3
    const x1 = ruler.getBoundingClientRect().left + o.toFrame * ppf + 3
    const ev = (type: string, x: number): void => {
      flag.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }))
    }
    ev('pointerdown', x0)
    const n = 12
    for (let i = 1; i <= n; i++) {
      ev('pointermove', x0 + ((x1 - x0) * i) / n)
      await sleep(25)
    }
    await sleep(150)
    if (o.midShot) await window.mrow.dev!.screenshot(o.midShot)
    ev('pointerup', x1)
    captured = null
    await sleep(100)
  } finally {
    proto.setPointerCapture = orig.set
    proto.hasPointerCapture = orig.has
    proto.releasePointerCapture = orig.rel
  }
}

/** Client coords of a normalized point on the viewer image (the split overlay SVG). */
function viewerAt(p: { x: number; y: number }): { clientX: number; clientY: number; target: Element } {
  const svg = document.querySelector('.lv-svg.interactive') ?? document.querySelector('.lv-stage')
  if (!svg) throw new Error('viewer: overlay not found')
  const r = svg.getBoundingClientRect()
  const clientX = r.left + p.x * r.width
  const clientY = r.top + p.y * r.height
  return { clientX, clientY, target: document.elementFromPoint(clientX, clientY) ?? svg }
}

function viewerPointer(type: 'contextmenu', p: { x: number; y: number }): void {
  const at = viewerAt(p)
  at.target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 2, clientX: at.clientX, clientY: at.clientY }))
}

/** Synthetic pointer drag on the split overlay (pointer capture is faked, like dragMarker). */
async function viewerDrag(o: { from: { x: number; y: number }; to: { x: number; y: number }; shift?: boolean; midShot?: string }): Promise<void> {
  const proto = Element.prototype
  const orig = { set: proto.setPointerCapture, rel: proto.releasePointerCapture }
  proto.setPointerCapture = function () {}
  proto.releasePointerCapture = function () {}
  try {
    const a = viewerAt(o.from)
    const svg = document.querySelector('.lv-svg.interactive') ?? a.target
    const ev = (target: Element, type: string, x: number, y: number): void => {
      target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 9, button: 0, buttons: type === 'pointerup' ? 0 : 1, shiftKey: !!o.shift, clientX: x, clientY: y }))
    }
    ev(a.target, 'pointerdown', a.clientX, a.clientY)
    const b = viewerAt(o.to)
    const n = 10
    for (let i = 1; i <= n; i++) {
      ev(svg, 'pointermove', a.clientX + ((b.clientX - a.clientX) * i) / n, a.clientY + ((b.clientY - a.clientY) * i) / n)
      await sleep(20)
    }
    await sleep(100)
    if (o.midShot) await window.mrow.dev!.screenshot(o.midShot)
    ev(svg, 'pointerup', b.clientX, b.clientY)
    await sleep(100)
  } finally {
    proto.setPointerCapture = orig.set
    proto.releasePointerCapture = orig.rel
  }
}
