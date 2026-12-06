/**
 * Import sound files into the project: main copies (or converts to WAV) into Audio/, the renderer decodes
 * the copy once to check it plays and to get its exact length, then an AudioAsset is added.
 */
import type { AudioAsset } from '@shared/project'
import { AUDIO_EXTENSIONS, isAudioPath } from '@shared/audio'
import { newId } from '@shared/factory'
import { getProjectDir } from '@/state/projectStore'
import { toast } from '@/state/uiStore'
import { decodeAudio, forgetAudio } from './audioBuffers'
import { addAudioAssets } from './audioOps'

const baseName = (p: string): string => p.split(/[\\/]/).pop() ?? p

/** Imports one file; returns the asset, or an error message for the user. */
async function importOne(dir: string, src: string): Promise<AudioAsset | string> {
  let r = await window.mrow.audio.import(dir, src)
  if (!r.ok) return r.error
  let buf: AudioBuffer
  try {
    buf = await decodeAudio(r.file, dir)
  } catch (err) {
    if (r.transcoded) throw err
    // Copied as-is but Chromium can't decode it after all (odd codec in a common container): convert.
    console.warn('audio decode failed, converting to WAV', r.file, err)
    forgetAudio(r.file)
    r = await window.mrow.audio.transcode(dir, r.file)
    if (!r.ok) return r.error
    buf = await decodeAudio(r.file, dir)
  }
  return {
    id: newId(),
    name: baseName(src),
    file: r.file,
    duration: buf.duration,
    channels: buf.numberOfChannels,
    importedAt: new Date().toISOString()
  }
}

/** Imports files (absolute paths); non-audio files are skipped. Returns the new assets, in order. */
export async function importAudioFiles(paths: string[]): Promise<AudioAsset[]> {
  const dir = getProjectDir()
  const skipped = paths.filter((p) => !isAudioPath(p))
  const errors = skipped.length ? [`Not a sound or video file: ${skipped.map(baseName).join(', ')}`] : []
  const out: AudioAsset[] = []
  for (const src of paths.filter(isAudioPath)) {
    try {
      const a = await importOne(dir, src)
      if (typeof a === 'string') errors.push(a)
      else out.push(a)
    } catch (err) {
      console.error('audio import failed', src, err)
      errors.push(`Couldn't import ${baseName(src)}: ${(err as Error).message}`)
    }
  }
  addAudioAssets(out)
  const done = out.length ? (out.length === 1 ? `Imported ${out[0].name}` : `Imported ${out.length} audio files`) : ''
  // One toast, so an error isn't replaced by the success message a moment later.
  if (errors.length) toast([done, ...errors].filter(Boolean).join(' · '), 'error')
  else if (done) toast(done)
  return out
}

export async function pickAndImportAudio(): Promise<AudioAsset[]> {
  const files = await window.mrow.dialog.pickFiles({
    title: 'Import audio',
    filters: [
      { name: 'Audio and video', extensions: AUDIO_EXTENSIONS },
      { name: 'All files', extensions: ['*'] }
    ],
    multi: true
  })
  return files.length ? importAudioFiles(files) : []
}

/** Absolute paths of files dragged in from Explorer. */
export function droppedPaths(dt: DataTransfer): string[] {
  return Array.from(dt.files)
    .map((f) => window.mrow.fs.pathForFile(f))
    .filter(Boolean)
}
