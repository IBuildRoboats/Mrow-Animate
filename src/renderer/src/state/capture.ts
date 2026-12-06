/** Capture flow: camera → files on disk → FrameAsset → placed on the active track. */
import { PROP } from '@shared/camera'
import type { FrameAsset } from '@shared/project'
import { newId } from '@shared/factory'
import { cameraActions } from '@/camera/manager'
import { buildCapturePaths, findProp, frameBaseName, optionLabel, toRelative } from '@/camera/propUtils'
import { useCameraStore } from './cameraStore'
import { getProject, mutate, mutateSession, useProjectStore } from './projectStore'
import { activeShot, activeTrack } from './selectors'
import { placeCapturedAsset } from './actions'
import { toast } from './uiStore'
import { activePresetSnapshot } from './presets'

let busy = false
/** Highest counter used per project dir this session (undo rolls project.captureCounter back). */
const usedCounters = new Map<string, number>()
const ORIGINAL_EXTS = ['.jpg', '.jpeg', '.png', '.cr3', '.cr2', '.nef', '.arw', '.raf', '.dng']

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * Makes sure the camera shoots the project's single capture format. A new project adopts the
 * camera's current format.
 */
async function ensureCaptureFormat(): Promise<void> {
  const q = findProp(useCameraStore.getState().properties, PROP.quality)
  if (!q) return
  const fmt = getProject().captureFormat
  if (fmt == null) {
    mutate('Set capture format', (d) => {
      d.captureFormat = q.value
    })
    toast(`Project capture format: ${optionLabel(q)}`)
    return
  }
  if (q.value === fmt) return
  if (q.options.length && !q.options.some((o) => o.value === fmt)) {
    throw new Error(`This camera can't shoot the project format "${fmt}" — pick a Quality in the Camera panel`)
  }
  await cameraActions.setProperty(PROP.quality, fmt)
}

/** Next unused file counter (never reuses a name, even after undo). */
async function nextCounter(projectDir: string, dir: string): Promise<number> {
  const project = getProject()
  let n = Math.max(project.captureCounter, usedCounters.get(projectDir) ?? 0) + 1
  for (let tries = 0; tries < 50; tries++) {
    // Unused frames are renamed F… → U… (see unusedNames.ts): either name means the counter is taken.
    const stem = frameBaseName(n)
    const bases = [`${dir}/${stem}`, `${dir}/U${stem.slice(1)}`]
    const hits = await Promise.all(
      bases.flatMap((base) => ORIGINAL_EXTS.map((e) => window.mrow.fs.exists(base + e).catch(() => false)))
    )
    if (!hits.some(Boolean)) break
    n++
  }
  return n
}

export async function captureFrame(): Promise<void> {
  const { project, dir: projectDir } = useProjectStore.getState()
  if (!project || !projectDir) return
  const cam = useCameraStore.getState()
  if (!cam.connected) {
    toast('No camera connected', 'error')
    return
  }
  if (busy || cam.capturing) return
  const driver = cameraActions.driver()
  if (!driver || !cam.connected.caps.capture) {
    toast('This camera cannot capture', 'error')
    return
  }
  busy = true
  useCameraStore.getState().set({ capturing: true })
  try {
    await ensureCaptureFormat()
    const p = getProject()
    const shot = activeShot(p)
    const track = activeTrack(p)
    const trackIndex = shot.tracks.indexOf(track)
    const assetId = newId()
    const folder = buildCapturePaths({ projectDir, shotName: shot.name, trackName: track.name, counter: 0, assetId }).dir
    const counter = await nextCounter(projectDir, folder)
    const paths = buildCapturePaths({ projectDir, shotName: shot.name, trackName: track.name, counter, assetId })
    await window.mrow.fs.ensureDir(paths.dir)
    await window.mrow.fs.ensureDir(`${projectDir.replace(/[\\/]+$/, '')}/.mrow/previews`)
    await window.mrow.fs.ensureDir(`${projectDir.replace(/[\\/]+$/, '')}/.mrow/thumbs`)

    const preset = activePresetSnapshot()
    const res = await driver.capture({
      dir: paths.dir,
      baseName: paths.baseName,
      previewPath: paths.previewPath,
      thumbPath: paths.thumbPath
    })
    usedCounters.set(projectDir, Math.max(counter, usedCounters.get(projectDir) ?? 0))

    // The project may have been closed while the camera was busy.
    if (useProjectStore.getState().dir !== projectDir) return
    const asset: FrameAsset = {
      id: assetId,
      file: toRelative(projectDir, res.file),
      preview: toRelative(projectDir, res.previewPath || paths.previewPath),
      thumb: toRelative(projectDir, res.thumbPath || paths.thumbPath),
      width: res.width,
      height: res.height,
      capturedAt: new Date().toISOString(),
      originShotId: shot.id,
      originTrackIndex: trackIndex >= 0 ? trackIndex : null,
      preset,
      settings: res.settings ?? {},
      kind: 'capture'
    }
    placeCapturedAsset(asset)
    if (getProject().captureCounter < counter) {
      mutateSession((d) => {
        d.captureCounter = counter
      })
    }
  } catch (e) {
    const msg = `Capture failed: ${errMsg(e)}`
    useCameraStore.getState().set({ lastError: msg })
    toast(msg, 'error')
  } finally {
    busy = false
    useCameraStore.getState().set({ capturing: false })
  }
}

/**
 * Test shot: captures into `.mrow/tests/` without adding anything to the project (exposure check).
 * Returns the absolute preview path, or null on failure.
 */
export async function testShot(): Promise<string | null> {
  const { project, dir: projectDir } = useProjectStore.getState()
  const cam = useCameraStore.getState()
  const driver = cameraActions.driver()
  if (!project || !projectDir || !cam.connected || !driver) {
    toast('No camera connected', 'error')
    return null
  }
  if (busy || cam.capturing) return null
  busy = true
  useCameraStore.getState().set({ capturing: true })
  try {
    const root = `${projectDir.replace(/[\\/]+$/, '')}/.mrow/tests`
    await window.mrow.fs.ensureDir(root)
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 19)
    const res = await driver.capture({
      dir: root,
      baseName: `TEST_${stamp}`,
      previewPath: `${root}/TEST_${stamp}_preview.jpg`,
      thumbPath: `${root}/TEST_${stamp}_thumb.jpg`
    })
    toast(`Test shot saved: ${toRelative(projectDir, res.file)}`)
    return res.previewPath
  } catch (e) {
    toast(`Test shot failed: ${errMsg(e)}`, 'error')
    return null
  } finally {
    busy = false
    useCameraStore.getState().set({ capturing: false })
  }
}
