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
  ipcMain.on('dev:log', (_e, msg: string) => console.log('[dev]', msg))
  ipcMain.on('dev:quit', () => app.quit())
}
