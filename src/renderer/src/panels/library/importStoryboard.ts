/** Import images as storyboard assets: copy into the project, make preview + thumb, add FrameAssets. */
import type { FrameAsset } from '@shared/project'
import { fileUrl, joinPath } from '@shared/ipc'
import { newId } from '@shared/factory'
import { getProjectDir } from '@/state/projectStore'
import { addAssets } from '@/state/editOps'
import { toast } from '@/state/uiStore'
import { makeDerivatives } from '@/lib/thumbnails'

export const IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'tif', 'tiff']

export async function importStoryboardImages(): Promise<FrameAsset[]> {
  const files = await window.mrow.dialog.pickFiles({
    title: 'Import storyboard images',
    filters: [{ name: 'Images', extensions: IMAGE_EXTENSIONS }],
    multi: true
  })
  if (!files.length) return []
  const dir = getProjectDir()
  const out: FrameAsset[] = []
  let fallbacks = 0
  for (const src of files) {
    try {
      const rel = await window.mrow.fs.importFile(dir, src, 'storyboard')
      const id = newId()
      let preview = rel
      let thumb = rel
      let width = 0
      let height = 0
      try {
        const d = await makeDerivatives(fileUrl(joinPath(dir, rel)))
        preview = `.mrow/previews/${id}.jpg`
        thumb = `.mrow/thumbs/${id}.jpg`
        await window.mrow.fs.writeFile(joinPath(dir, preview), d.preview)
        await window.mrow.fs.writeFile(joinPath(dir, thumb), d.thumb)
        width = d.width
        height = d.height
      } catch (err) {
        // Couldn't decode/encode in the renderer: fall back to using the original for display.
        console.warn('storyboard derivative failed', src, err)
        preview = rel
        thumb = rel
        fallbacks++
      }
      out.push({
        id,
        file: rel,
        preview,
        thumb,
        width,
        height,
        capturedAt: new Date().toISOString(),
        originShotId: null,
        originTrackIndex: null,
        preset: null,
        settings: {},
        kind: 'storyboard'
      })
    } catch (err) {
      console.error('storyboard import failed', src, err)
      toast(`Couldn't import ${src.split(/[\\/]/).pop()}`, 'error')
    }
  }
  addAssets(out, out.length === 1 ? 'Import storyboard image' : `Import ${out.length} storyboard images`)
  if (out.length) toast(`Imported ${out.length} storyboard image${out.length === 1 ? '' : 's'}${fallbacks ? ` (${fallbacks} without preview)` : ''}`)
  return out
}
