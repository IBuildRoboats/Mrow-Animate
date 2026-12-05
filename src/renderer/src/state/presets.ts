/** Camera preset operations. Presets live in project.presets (undoable via mutate). */
import { PRESET_COLORS, type CameraPreset, type Id } from '@shared/project'
import { newId } from '@shared/factory'
import { cameraActions } from '@/camera/manager'
import { isPresetModified as isModified, presetChanges, presetSettingsFromProps } from '@/camera/propUtils'
import { useCameraStore } from './cameraStore'
import { getProject, mutate, mutateSession, useProjectStore } from './projectStore'
import { toast } from './uiStore'

function currentValues(): Record<string, string> {
  return presetSettingsFromProps(useCameraStore.getState().properties)
}

function findPreset(id: Id): CameraPreset | undefined {
  return useProjectStore.getState().project?.presets.find((p) => p.id === id)
}

/** Saves the current camera values as a new preset and makes it active. */
export function createPreset(name: string): Id | null {
  const project = useProjectStore.getState().project
  if (!project) return null
  const settings = useCameraStore.getState().connected ? currentValues() : {}
  const id = newId()
  mutate('New preset', (d) => {
    d.presets.push({
      id,
      name: name.trim() || `Preset ${d.presets.length + 1}`,
      color: PRESET_COLORS[d.presets.length % PRESET_COLORS.length],
      settings
    })
  })
  mutateSession((d) => {
    d.session.activePresetId = id
  })
  return id
}

/** Overwrites a preset with the camera's current values. */
export function updatePreset(id: Id): void {
  if (!useCameraStore.getState().connected) {
    toast('Connect a camera to update the preset', 'error')
    return
  }
  const settings = currentValues()
  mutate('Update preset', (d) => {
    const p = d.presets.find((x) => x.id === id)
    if (p) p.settings = settings
  })
}

export function renamePreset(id: Id, name: string): void {
  const n = name.trim()
  if (!n) return
  mutate('Rename preset', (d) => {
    const p = d.presets.find((x) => x.id === id)
    if (p) p.name = n
  })
}

export function recolorPreset(id: Id, color: string): void {
  mutate('Preset color', (d) => {
    const p = d.presets.find((x) => x.id === id)
    if (p) p.color = color
  })
}

export function deletePreset(id: Id): void {
  mutate('Delete preset', (d) => {
    d.presets = d.presets.filter((x) => x.id !== id)
    if (d.session.activePresetId === id) d.session.activePresetId = d.presets[0]?.id ?? null
  })
}

/** Makes the preset active and sends its values to the camera (one property at a time). */
export async function applyPreset(id: Id): Promise<void> {
  const preset = findPreset(id)
  if (!preset) return
  mutateSession((d) => {
    d.session.activePresetId = id
  })
  if (!useCameraStore.getState().connected) return
  const changes = presetChanges(preset, useCameraStore.getState().properties)
  let failed = 0
  for (const c of changes) {
    try {
      await cameraActions.setProperty(c.id, c.value)
    } catch {
      failed++
    }
  }
  if (failed) toast(`Preset "${preset.name}": ${failed} setting(s) could not be applied`, 'error')
}

/** True when the camera differs from the preset (defaults to the active preset). */
export function isPresetModified(id?: Id | null): boolean {
  const project = useProjectStore.getState().project
  if (!project) return false
  const pid = id === undefined ? project.session.activePresetId : id
  const preset = project.presets.find((p) => p.id === pid)
  const { connected, properties } = useCameraStore.getState()
  if (!preset || !connected) return false
  return isModified(preset, properties)
}

/** Hook: is the active preset modified on the camera? */
export function useActivePresetModified(): boolean {
  const preset = useProjectStore((s) => s.project?.presets.find((p) => p.id === s.project?.session.activePresetId))
  const connected = useCameraStore((s) => s.connected)
  const props = useCameraStore((s) => s.properties)
  return !!connected && isModified(preset, props)
}

/** Snapshot stored on captured assets: {id, name (+ " *" when modified), color}. */
export function activePresetSnapshot(): { id: Id | null; name: string; color: string } | null {
  const project = getProject()
  const preset = project.presets.find((p) => p.id === project.session.activePresetId)
  if (!preset) return null
  const modified = isModified(preset, useCameraStore.getState().properties)
  return { id: preset.id, name: modified ? `${preset.name} *` : preset.name, color: preset.color }
}
