/** Drag-and-drop plumbing for audio: Library > Audio items and files from Explorer. */
import type { Id } from '@shared/project'

/** Drag MIME for audio assets from the library (JSON array of asset ids). */
export const MIME_AUDIO = 'application/x-mrow-audio'

/**
 * What is being dragged out of the library right now. dataTransfer contents can't be read during dragover,
 * so the lane reads lengths from here to draw the drop preview.
 */
export const audioDrag: { items: { id: Id; duration: number }[] } = { items: [] }

export function isAudioDrag(dt: DataTransfer): boolean {
  return dt.types.includes(MIME_AUDIO)
}

export function isFileDrag(dt: DataTransfer): boolean {
  return dt.types.includes('Files')
}

export function draggedAudioIds(dt: DataTransfer): Id[] {
  try {
    const v = JSON.parse(dt.getData(MIME_AUDIO)) as unknown
    return Array.isArray(v) ? v.filter((x): x is Id => typeof x === 'string') : []
  } catch {
    return []
  }
}

// A file dropped anywhere that doesn't take it must not make Electron navigate to it (that would replace the app).
window.addEventListener('dragover', (e) => {
  if (e.dataTransfer && isFileDrag(e.dataTransfer) && !e.defaultPrevented) {
    e.preventDefault()
    e.dataTransfer.dropEffect = 'none'
  }
})
window.addEventListener('drop', (e) => {
  if (e.dataTransfer && isFileDrag(e.dataTransfer)) e.preventDefault()
})
