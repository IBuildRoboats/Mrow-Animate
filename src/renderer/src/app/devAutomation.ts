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
import { getProject, mutate } from '@/state/projectStore'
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
  | { split: { a: { x: number; y: number }; b: { x: number; y: number }; feather?: number } }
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
          sp.lines.push({ id: newId(), a: s.split.a, b: s.split.b, feather: s.split.feather ?? 0.02 })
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
        log(`STATE fps=${p.fps} view=${ui.viewMode} playhead=${p.session.playhead} track=${p.session.activeTrackId} splits=${JSON.stringify(activeShot(p).splits.map((k) => ({ f: k.frame, n: k.lines.length, a: k.lines[0]?.a, r: k.regions })))}`)
      }
      else if ('screenshot' in s) {
        await sleep(400)
        await window.mrow.dev!.screenshot(s.screenshot)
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
