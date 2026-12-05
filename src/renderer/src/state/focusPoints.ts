/** Saved focus points (project.focusPoints): zoom center + approximate lens position. */
import type { Id } from '@shared/project'
import { newId } from '@shared/factory'
import { cameraActions, driveFocusSequence, useLensStore } from '@/camera/manager'
import { planFocusSteps } from '@/camera/propUtils'
import { useCameraStore } from './cameraStore'
import { mutate, useProjectStore } from './projectStore'
import { toast } from './uiStore'

export function saveFocusPoint(name: string): Id | null {
  const project = useProjectStore.getState().project
  if (!project) return null
  const { lvZoom, lvZoomCenter } = useCameraStore.getState()
  const steps = useLensStore.getState().steps
  const id = newId()
  mutate('Save focus point', (d) => {
    d.focusPoints.push({
      id,
      name: name.trim() || `Point ${d.focusPoints.length + 1}`,
      center: { ...lvZoomCenter },
      zoom: lvZoom,
      steps
    })
  })
  return id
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
 * Zooms live view to the point and, if both the point and the current lens position are known,
 * replays the step difference (approximate — camera SDKs have no absolute focus position).
 */
export async function recallFocusPoint(id: Id): Promise<void> {
  const fp = useProjectStore.getState().project?.focusPoints.find((f) => f.id === id)
  const cam = useCameraStore.getState().connected
  if (!fp || !cam) return
  await cameraActions.setZoom(fp.zoom, fp.center)
  if (fp.steps == null || !cam.caps.focusDrive) return
  const now = useLensStore.getState().steps
  if (now == null) {
    toast('Lens position unknown after autofocus — use "Set reference" before recalling focus', 'error')
    return
  }
  await driveFocusSequence(planFocusSteps(fp.steps - now))
}
