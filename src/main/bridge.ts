import { app, ipcMain, type BrowserWindow } from 'electron'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { BridgeStatus } from '@shared/ipc'

/** The bridge exe: resources/bridge in the packaged app, the dotnet build output in development. */
export function bridgeExePath(): string | null {
  // Development: run a bridge built elsewhere (e.g. `dotnet build -o` while bin/Debug is locked by a running copy).
  const override = app.isPackaged ? undefined : process.env['MROW_BRIDGE_EXE']
  if (override) return existsSync(override) ? override : null
  const exe = process.platform === 'win32' ? 'MrowBridge.exe' : 'MrowBridge'
  const candidates = app.isPackaged
    ? [join(process.resourcesPath, 'bridge', exe)]
    : [
        join(app.getAppPath(), 'bridge', 'MrowBridge', 'bin', 'Debug', 'net8.0', exe),
        join(app.getAppPath(), 'bridge', 'MrowBridge', 'bin', 'Release', 'net8.0', exe)
      ]
  return candidates.find((p) => existsSync(p)) ?? null
}

/**
 * Spawns and supervises the .NET camera bridge (bridge/MrowBridge).
 * The bridge prints `{"event":"ready","port":N}` on stdout once its WebSocket server is listening.
 */
export class BridgeManager {
  private proc: ChildProcess | null = null
  private status: BridgeStatus = { state: 'stopped' }
  private getWindow: () => BrowserWindow | null = () => null
  private stopping = false

  registerIpc(getWindow: () => BrowserWindow | null): void {
    this.getWindow = getWindow
    ipcMain.handle('bridge:status', () => this.status)
    ipcMain.handle('bridge:restart', async () => {
      this.stop()
      await this.start()
      return this.status
    })
  }

  private setStatus(s: BridgeStatus): void {
    this.status = s
    this.getWindow()?.webContents.send('bridge:status', s)
  }

  async start(): Promise<void> {
    const exe = bridgeExePath()
    if (!exe) {
      this.setStatus({
        state: 'missing',
        message: 'Camera bridge not built. Run "npm run bridge:build". Webcams still work.'
      })
      return
    }
    this.stopping = false
    const token = randomBytes(16).toString('hex')
    this.setStatus({ state: 'starting' })
    // MROW_BRIDGE_ARGS: extra flags for development, e.g. "--no-gphoto2 --no-canon" to keep off real cameras.
    const extra = (process.env['MROW_BRIDGE_ARGS'] ?? '').split(' ').filter(Boolean)
    const proc = spawn(exe, ['--port', '0', '--token', token, ...extra], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    this.proc = proc

    let buf = ''
    proc.stdout?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try {
          const msg = JSON.parse(line) as { event?: string; port?: number }
          if (msg.event === 'ready' && msg.port) {
            this.setStatus({ state: 'ready', connection: { port: msg.port, token } })
          }
        } catch {
          console.log('[bridge]', line)
        }
      }
    })
    proc.stderr?.setEncoding('utf8')
    proc.stderr?.on('data', (d: string) => console.error('[bridge]', d.trimEnd()))
    proc.on('exit', (code) => {
      if (this.proc === proc) this.proc = null
      if (this.stopping) return
      this.setStatus({ state: 'error', message: `Camera bridge exited (code ${code}). Restarting…` })
      setTimeout(() => {
        if (!this.stopping && !this.proc) void this.start()
      }, 1500)
    })
  }

  stop(): void {
    this.stopping = true
    if (this.proc) {
      try {
        this.proc.stdin?.end()
        this.proc.kill()
      } catch {
        /* ignore */
      }
      this.proc = null
    }
    this.status = { state: 'stopped' }
  }
}
