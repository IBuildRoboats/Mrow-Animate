/**
 * Dev-only scripted driver for end-to-end checks. Enabled when Electron is started with
 * MROW_DEV_SCRIPT='[{"create":"D:/tmp","name":"Demo"},{"connect":"sim:0"},{"capture":3},{"screenshot":"D:/tmp/a.png"},{"quit":true}]'
 * Never active in normal use.
 */
import { useProjectStore } from '@/state/projectStore'
import { cameraActions, initCameras } from '@/camera/manager'
import { useCameraStore } from '@/state/cameraStore'
import { captureFrame } from '@/state/capture'
import { addTrack, setActiveTrack, updateOnion, togglePinnedOnion } from '@/state/actions'
import { useUiStore } from '@/state/uiStore'
import { getProject, mutate } from '@/state/projectStore'
import { activeShot } from '@/state/selectors'
import { newId } from '@shared/factory'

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
        initCameras()
        await until(() => useCameraStore.getState().cameras.some((c) => c.id === s.connect))
        await cameraActions.connect(s.connect)
        await until(() => useCameraStore.getState().connected?.id === s.connect)
      } else if ('wait' in s) await sleep(s.wait)
      else if ('capture' in s) {
        for (let i = 0; i < s.capture; i++) {
          await captureFrame()
          await until(() => !useCameraStore.getState().capturing, 60000)
        }
      } else if ('addTrack' in s) addTrack()
      else if ('track' in s) setActiveTrack(activeShot(getProject()).tracks[s.track].id)
      else if ('split' in s) {
        const shot = activeShot(getProject())
        mutate('Add split line', (d) => {
          const sh = d.shots.find((x) => x.id === shot.id)!
          sh.splitLines.push({ id: newId(), a: s.split.a, b: s.split.b, feather: s.split.feather ?? 0.02 })
          if (sh.tracks.length > 1) {
            sh.regions['+'] = sh.tracks[0].id
            sh.regions['-'] = sh.tracks[1].id
          }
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
