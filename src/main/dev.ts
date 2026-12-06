import { app, ipcMain, type BrowserWindow } from 'electron'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { createProjectAt } from './project'

/** IPC used only by dev automation (MROW_DEV_SCRIPT). */
export function registerDevIpc(getWindow: () => BrowserWindow | null): void {
  ipcMain.handle('dev:createProject', (_e, parentDir: string, name: string) => createProjectAt(parentDir, name))
  ipcMain.handle('dev:screenshot', async (_e, path: string) => {
    const img = await getWindow()!.webContents.capturePage()
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.writeFile(path, img.toPNG())
  })
  /** Real mouse drag (window coords, in steps) through Chromium's input pipeline: pointer capture etc. work. */
  ipcMain.handle('dev:mouseDrag', async (_e, from: { x: number; y: number }, to: { x: number; y: number }, steps = 8) => {
    const wc = getWindow()!.webContents
    const pause = (): Promise<void> => new Promise((r) => setTimeout(r, 16))
    wc.sendInputEvent({ type: 'mouseMove', x: from.x, y: from.y })
    await pause()
    wc.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 })
    for (let i = 1; i <= steps; i++) {
      await pause()
      const x = Math.round(from.x + ((to.x - from.x) * i) / steps)
      const y = Math.round(from.y + ((to.y - from.y) * i) / steps)
      wc.sendInputEvent({ type: 'mouseMove', x, y, button: 'left', modifiers: ['leftbuttondown'] })
    }
    await pause()
    wc.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 })
    await pause()
  })
  ipcMain.on('dev:log', (_e, msg: string) => console.log('[dev]', msg))
  ipcMain.on('dev:quit', () => app.quit())
}
