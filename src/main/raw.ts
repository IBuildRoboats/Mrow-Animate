/**
 * Full-resolution RAW development for export. The camera bridge exe does the work in a CLI mode
 * (`MrowBridge.exe --develop-raw <in> <out>`: LibRaw, falling back to the RAW's embedded JPEG), one process per
 * file, so a LibRaw crash on a bad file can't take down the camera connection or the app.
 * Results are cached next to the project (the renderer picks the path) and reused while the original is unchanged.
 */
import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { ipcMain } from 'electron'
import type { RawDevelopResult } from '@shared/ipc'
import { bridgeExePath } from './bridge'
import { DEVELOP_VERSION, cacheFresh, metaPath, parseBridgeReply, parseMeta, type RawCacheMeta } from './rawCache'

/** A 24 MP CR2 takes about 2 s; leave plenty of room for big files on slow machines. */
const TIMEOUT_MS = 180_000

const inflight = new Map<string, Promise<RawDevelopResult>>()

export function registerRawIpc(): void {
  ipcMain.handle('raw:develop', (_e, inAbs: string, outAbs: string) => {
    // Two lanes (or a re-export) asking for the same frame share one run.
    let p = inflight.get(outAbs)
    if (!p) {
      p = developRaw(inAbs, outAbs).finally(() => inflight.delete(outAbs))
      inflight.set(outAbs, p)
    }
    return p
  })
}

export async function developRaw(inAbs: string, outAbs: string): Promise<RawDevelopResult> {
  let original: { size: number; mtimeMs: number }
  try {
    const st = await fs.stat(inAbs)
    original = { size: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { ok: false, error: `Original not found: ${inAbs}` }
  }

  const meta = parseMeta(await fs.readFile(metaPath(outAbs), 'utf8').catch(() => ''))
  const outExists = await fs.stat(outAbs).then((s) => s.size > 0, () => false)
  if (meta && cacheFresh(meta, original, outExists)) {
    return { ok: true, source: meta.source, width: meta.width, height: meta.height, cached: true }
  }

  const exe = bridgeExePath()
  if (!exe) return { ok: false, error: 'The camera bridge is not built (npm run bridge:build)' }
  await fs.mkdir(dirname(outAbs), { recursive: true })
  // Drop the old sidecar first so a half-finished run is never mistaken for a fresh cache.
  await fs.rm(metaPath(outAbs), { force: true })

  const reply = await runBridge(exe, ['--develop-raw', inAbs, outAbs, '--quality', '95'])
  if (!reply.ok) return reply
  const fresh: RawCacheMeta = {
    version: DEVELOP_VERSION,
    size: original.size,
    mtimeMs: original.mtimeMs,
    source: reply.source,
    width: reply.width,
    height: reply.height,
    note: reply.rawError
  }
  await fs.writeFile(metaPath(outAbs), JSON.stringify(fresh)).catch(() => undefined)
  return { ok: true, source: reply.source, width: reply.width, height: reply.height, cached: false, note: reply.rawError }
}

function runBridge(exe: string, args: string[]): Promise<ReturnType<typeof parseBridgeReply>> {
  return new Promise((resolve) => {
    const proc = spawn(exe, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    let err = ''
    proc.stdout.setEncoding('utf8').on('data', (d: string) => (out += d))
    proc.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)))
    const timer = setTimeout(() => proc.kill(), TIMEOUT_MS)
    proc.on('error', (e) => {
      clearTimeout(timer)
      resolve({ ok: false, error: `Couldn't start the camera bridge: ${e.message}` })
    })
    proc.on('close', (code) => {
      clearTimeout(timer)
      const r = parseBridgeReply(out)
      if (!r.ok && err.trim()) console.error('[raw]', err.trimEnd())
      // A native crash prints nothing on stdout: say how it ended.
      resolve(r.ok || out.trim() ? r : { ok: false, error: `the camera bridge stopped (code ${code})` })
    })
  })
}
