/**
 * Export encoder (main process): ffmpeg (ffmpeg-static) fed raw RGBA frames over stdin.
 * The renderer composites frames (export/exportRenderer.ts) and streams them here; held frames are
 * written `repeat` times so timing matches the timeline.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { promises as fs } from 'node:fs'
import { dirname, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain } from 'electron'
import ffmpegStatic from 'ffmpeg-static'
import type { EncodeJob } from '@shared/exporting'
import { ffmpegArgs, sequencePattern } from '@shared/exporting'

interface Running {
  proc: ChildProcessWithoutNullStreams
  job: EncodeJob
  stderr: string
  exited: Promise<number | null>
}

const jobs = new Map<number, Running>()
let nextId = 1

export function ffmpegPath(): string {
  const p = ffmpegStatic as unknown as string | null
  if (!p) throw new Error('ffmpeg is not available for this platform')
  // Packaged apps keep the binary outside the asar archive.
  return app.isPackaged ? p.replace('app.asar', 'app.asar.unpacked') : p
}

export function registerExportIpc(): void {
  ipcMain.handle('export:pickFile', async (e, opts: { title: string; defaultPath: string; ext: string; name: string }) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
    const r = await dialog.showSaveDialog(win!, {
      title: opts.title,
      defaultPath: opts.defaultPath,
      filters: [{ name: opts.name, extensions: [opts.ext] }]
    })
    return r.canceled || !r.filePath ? null : r.filePath
  })

  ipcMain.handle('export:pickFolder', async (e, opts: { title: string; defaultPath: string }) => {
    const win = BrowserWindow.fromWebContents(e.sender) ?? undefined
    const r = await dialog.showOpenDialog(win!, {
      title: opts.title,
      defaultPath: opts.defaultPath,
      properties: ['openDirectory', 'createDirectory']
    })
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
  })

  ipcMain.handle('export:begin', async (_e, job: EncodeJob) => {
    const outDir = job.kind === 'mp4' || job.kind === 'prores' || job.kind === 'wav' ? dirname(job.out) : job.out
    await fs.mkdir(outDir, { recursive: true })
    const proc = spawn(ffmpegPath(), ffmpegArgs(job), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    const r: Running = { proc, job, stderr: '', exited: once(proc, 'exit').then(([code]) => code as number | null) }
    proc.stderr.on('data', (d: Buffer) => {
      r.stderr = (r.stderr + d.toString()).slice(-4000)
    })
    proc.stdout.resume()
    proc.stdin.on('error', () => undefined) // reported via exit code
    const id = nextId++
    jobs.set(id, r)
    return id
  })

  ipcMain.handle('export:frame', async (_e, id: number, rgba: Uint8Array, repeat: number) => {
    const r = jobs.get(id)
    if (!r) throw new Error('export job not found')
    const buf = Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength)
    const expected = r.job.w * r.job.h * 4
    if (buf.byteLength !== expected) throw new Error(`frame is ${buf.byteLength} bytes, expected ${expected}`)
    for (let i = 0; i < Math.max(1, repeat); i++) {
      if (r.proc.exitCode !== null) throw new Error(`ffmpeg stopped: ${lastLines(r.stderr)}`)
      if (!r.proc.stdin.write(buf)) await Promise.race([once(r.proc.stdin, 'drain'), r.exited])
    }
  })

  ipcMain.handle('export:end', async (_e, id: number) => {
    const r = jobs.get(id)
    if (!r) throw new Error('export job not found')
    r.proc.stdin.end()
    const code = await r.exited
    jobs.delete(id)
    if (code !== 0) throw new Error(`ffmpeg failed (${code}): ${lastLines(r.stderr)}`)
  })

  ipcMain.handle('export:cancel', async (_e, id: number) => {
    const r = jobs.get(id)
    if (!r) return
    jobs.delete(id)
    r.proc.stdin.destroy()
    r.proc.kill()
    await r.exited
    await removeOutputs(r.job)
  })
}

/** Stops every running encode (app quitting). */
export function killExports(): void {
  for (const r of jobs.values()) r.proc.kill()
  jobs.clear()
}

function lastLines(s: string): string {
  return s.trim().split(/\r?\n/).slice(-3).join(' · ')
}

/** Deletes what a cancelled job wrote. */
async function removeOutputs(job: EncodeJob): Promise<void> {
  if (job.kind === 'mp4' || job.kind === 'prores' || job.kind === 'wav') {
    await fs.rm(job.out, { force: true })
    return
  }
  const { prefix, ext } = sequencePattern(job)
  const files = await fs.readdir(job.out).catch(() => [] as string[])
  await Promise.all(
    files
      .filter((f) => f.startsWith(prefix) && f.endsWith(ext) && /^\d+$/.test(f.slice(prefix.length, -ext.length)))
      .map((f) => fs.rm(join(job.out, f), { force: true }))
  )
}
