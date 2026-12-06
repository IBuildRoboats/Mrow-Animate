/**
 * Audio import (main process). Files are copied into the project's Audio/ folder; anything Chromium can't
 * decode — and every video container (MP4, MOV, MKV, WebM, AVI) — is converted to 16-bit WAV with ffmpeg,
 * using the file's first audio track. WAV keeps timing sample-exact for lip sync and is what export mixes from.
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { basename, extname, join, relative } from 'node:path'
import { ipcMain } from 'electron'
import { needsTranscode, parseProbe, type ProbeInfo } from '@shared/audio'
import type { AudioImportResult } from '@shared/ipc'
import { ffmpegPath } from './exporter'

const AUDIO_DIR = 'Audio'

function run(args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    let stderr = ''
    proc.stderr.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(-20000)
    })
    proc.on('error', reject)
    proc.on('exit', (code) => resolve({ code, stderr }))
  })
}

/** `ffmpeg -i file` without an output prints the streams and exits with an error; that's all we need. */
async function probe(file: string): Promise<ProbeInfo> {
  const { stderr } = await run(['-hide_banner', '-nostdin', '-i', file])
  return parseProbe(stderr)
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

async function uniquePath(dir: string, stem: string, ext: string): Promise<string> {
  let dest = join(dir, stem + ext)
  for (let i = 2; await exists(dest); i++) dest = join(dir, `${stem}_${i}${ext}`)
  return dest
}

async function toWav(src: string, dest: string): Promise<void> {
  const { code, stderr } = await run(['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-i', src, '-map', '0:a:0', '-vn', '-sn', '-dn', '-c:a', 'pcm_s16le', dest])
  if (code !== 0) {
    await fs.rm(dest, { force: true })
    throw new Error(stderr.trim().split(/\r?\n/).slice(-2).join(' · ') || `ffmpeg failed (${code})`)
  }
}

const rel = (projectDir: string, abs: string): string => relative(projectDir, abs).replace(/\\/g, '/')
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export async function importAudio(projectDir: string, src: string): Promise<AudioImportResult> {
  const name = basename(src)
  try {
    const info = await probe(src)
    if (info.unreadable) return { ok: false, error: `${name} isn't a sound or video file ffmpeg can read` }
    if (!info.audioCodec) return { ok: false, error: `${name} has no audio track` }
    const dir = join(projectDir, AUDIO_DIR)
    await fs.mkdir(dir, { recursive: true })
    const ext = extname(src)
    const stem = basename(src, ext)
    if (needsTranscode(src, info)) {
      const dest = await uniquePath(dir, stem, '.wav')
      await toWav(src, dest)
      return { ok: true, file: rel(projectDir, dest), duration: (await probe(dest)).duration ?? info.duration ?? 0, transcoded: true }
    }
    const dest = await uniquePath(dir, stem, ext)
    await fs.copyFile(src, dest)
    return { ok: true, file: rel(projectDir, dest), duration: info.duration ?? 0, transcoded: false }
  } catch (e) {
    return { ok: false, error: `Couldn't import ${name}: ${message(e)}` }
  }
}

/** Converts an already-imported file the renderer couldn't decode to WAV (and removes the original copy). */
export async function transcodeImported(projectDir: string, file: string): Promise<AudioImportResult> {
  const src = join(projectDir, file)
  try {
    const ext = extname(src)
    const dest = await uniquePath(join(projectDir, AUDIO_DIR), basename(src, ext), '.wav')
    await toWav(src, dest)
    await fs.rm(src, { force: true })
    return { ok: true, file: rel(projectDir, dest), duration: (await probe(dest)).duration ?? 0, transcoded: true }
  } catch (e) {
    return { ok: false, error: `Couldn't convert ${basename(src)}: ${message(e)}` }
  }
}

export function registerAudioIpc(): void {
  ipcMain.handle('audio:import', (_e, projectDir: string, src: string) => importAudio(projectDir, src))
  ipcMain.handle('audio:transcode', (_e, projectDir: string, file: string) => transcodeImported(projectDir, file))
}
