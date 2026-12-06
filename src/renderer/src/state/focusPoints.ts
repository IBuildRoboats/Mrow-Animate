/**
 * Saved focus points (project.focusPoints): zoom center + lens position measured from the near end stop.
 * Recall homes the lens into the stop and replays the saved per-size step counts, so it works after autofocus
 * and doesn't drift (camera SDKs have no absolute focus position to read back).
 */
import type { FocusPoint, Id } from '@shared/project'
import { newId } from '@shared/factory'
import { cameraActions, homeLens, useLensStore } from '@/camera/manager'
import { useCameraStore } from './cameraStore'
import { mutate, useProjectStore } from './projectStore'
import { toast } from './uiStore'

/** Saved before lens homing existed: only a relative step count against a forgotten reference. */
export function isApproximateFocusPoint(fp: FocusPoint): boolean {
  return fp.lens == null && fp.steps != null
}

/** True when saving now would store a lens position (camera can drive focus and the lens has been homed). */
export function canSaveLensPosition(): boolean {
  return !!useCameraStore.getState().connected?.caps.focusDrive && useLensStore.getState().pos != null
}

/** Saves the current zoom point, plus the lens position when it is known (see canSaveLensPosition). */
export function saveFocusPoint(name: string): Id | null {
  const project = useProjectStore.getState().project
  if (!project) return null
  const { lvZoom, lvZoomCenter, connected } = useCameraStore.getState()
  const pos = useLensStore.getState().pos
  const lens = connected?.caps.focusDrive && pos ? { ...pos } : null
  const id = newId()
  mutate('Save focus point', (d) => {
    d.focusPoints.push({
      id,
      name: name.trim() || `Point ${d.focusPoints.length + 1}`,
      center: { ...lvZoomCenter },
      zoom: lvZoom,
      steps: null,
      lens
    })
  })
  return id
}

/** Stores the current (homed) lens position in an existing point, keeping its name and zoom point. */
export function updateFocusPointLens(id: Id): boolean {
  const pos = useLensStore.getState().pos
  if (!pos || !useCameraStore.getState().connected?.caps.focusDrive) {
    toast('Lens position unknown — click "Home lens", focus with the nudge buttons, then update the point', 'error')
    return false
  }
  mutate('Update focus point', (d) => {
    const fp = d.focusPoints.find((f) => f.id === id)
    if (!fp) return
    fp.lens = { ...pos }
    fp.steps = null
  })
  toast('Focus point updated with the current lens position')
  return true
}

export function renameFocusPoint(id: Id, name: string): void {
  const n = name.trim()
  if (!n) return
  mutate('Rename focus point', (d) => {
    const fp = d.focusPoints.find((f) => f.id === id)
    if (fp) fp.name = n
  })
}

export function deleteFocusPoint(id: Id): void {
  mutate('Delete focus point', (d) => {
    d.focusPoints = d.focusPoints.filter((f) => f.id !== id)
  })
}

/**
 * Zooms live view to the point and, when it has a lens position, homes the lens and drives it back out to that
 * position. Homing every time (rather than driving the difference from the current position) means recall works
 * after autofocus and step errors never accumulate.
 */
export async function recallFocusPoint(id: Id): Promise<void> {
  const fp = useProjectStore.getState().project?.focusPoints.find((f) => f.id === id)
  const cam = useCameraStore.getState().connected
  if (!fp || !cam) return
  if (useLensStore.getState().seq) return
  await cameraActions.setZoom(fp.zoom, fp.center)
  if (!cam.caps.focusDrive) return
  if (fp.lens) {
    await homeLens(fp.lens)
    return
  }
  if (isApproximateFocusPoint(fp)) {
    toast(`"${fp.name}" was saved before lens homing, so only its zoom point is recalled. Focus by hand, then click ↻ to update it`)
  }
}
