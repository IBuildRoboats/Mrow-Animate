/**
 * Dev-only scripted driver for end-to-end checks. Enabled when Electron is started with
 * MROW_DEV_SCRIPT='[{"create":"D:/tmp","name":"Demo"},{"connect":"sim:0"},{"capture":3},{"screenshot":"D:/tmp/a.png"},{"quit":true}]'
 * Never active in normal use.
 */
import { useProjectStore } from '@/state/projectStore'
import { cameraActions, initCameras } from '@/camera/manager'
import { useCameraStore } from '@/state/cameraStore'
import { captureFrame } from '@/state/capture'
import { addTrack, setActiveTrack, setPlayhead, updateOnion, togglePinnedOnion } from '@/state/actions'
import { useUiStore } from '@/state/uiStore'
import { stepFrame } from '@/state/playback'
import { showPlayhead } from '@/state/viewFollow'
import { getProject, mutate, redo, saveNow, undo } from '@/state/projectStore'
import { deleteFrames } from '@/state/editOps'
import { unusedNamesIdle } from '@/state/unusedNames'
import { activeShot } from '@/state/selectors'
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
  | { key: string }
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
  /** Timeline: delete the selected frames (see `select`). */
  | { deleteSelected: true }
  | { undo: true }
  | { redo: true }
  /** Save and close the project (back to the start screen). */
  | { close: true }
  /** Wait for the F/U file renamer to settle, then log every asset's file (current project + undo/redo history). */
  | { logAssets: true }
  /** Audio steps (import / place / drag / play / log): see devAudio.ts. */
  | { audio: import('./devAudio').AudioDevStep }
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
          (pr) => (last = pr.label),
          new AbortController().signal
        )
        log(`EXPORT done in ${Math.round(performance.now() - t0)} ms (${last}): ${outs.join(' | ')}`)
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
      } else if ('screenshot' in s) {
        await sleep(400)
        await window.mrow.dev!.screenshot(s.screenshot)
      } else if ('deleteSelected' in s) deleteFrames(useUiStore.getState().selection)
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
        window.dispatchEvent(new KeyboardEvent('keydown', { code: s.key, key: s.key, bubbles: true }))
        await sleep(50)
      } else if ('quit' in s) window.mrow.dev!.quit()
    }
  } catch (e) {
    log('ERROR ' + (e instanceof Error ? e.stack : String(e)))
    window.mrow.dev?.quit()
  }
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
