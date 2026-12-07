import { app, BrowserWindow, ipcMain, net, protocol, shell, dialog } from 'electron'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FILE_PROTOCOL } from '@shared/ipc'
import { registerProjectIpc } from './project'
import { BridgeManager } from './bridge'
import { registerDevIpc } from './dev'
import { killExports, registerExportIpc } from './exporter'
import { registerAudioIpc } from './audio'
import { registerRawIpc } from './raw'

protocol.registerSchemesAsPrivileged([
  {
    scheme: FILE_PROTOCOL,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true }
  }
])

let mainWindow: BrowserWindow | null = null
const bridge = new BridgeManager()

/**
 * Show the window in front of everything. Windows won't let an app launched in the background take the
 * foreground (it opened behind the terminal / editor it was started from), so pin it on top for a moment.
 */
function bringToFront(win: BrowserWindow): void {
  win.show()
  win.setAlwaysOnTop(true)
  win.focus()
  win.setAlwaysOnTop(false)
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    minWidth: 1100,
    minHeight: 700,
    show: false,
    backgroundColor: '#121314',
    title: 'Mrow Animate',
    // Packaged builds take the icon from the exe (electron-builder, resources/icon.png); dev runs need it here.
    ...(app.isPackaged ? {} : { icon: join(__dirname, '../../resources/icon.png') }),
    // No auto-hide: that shows the menu bar whenever Alt is pressed, and Alt+I / Alt+O / Alt+X are play-range keys.
    autoHideMenuBar: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      contextIsolation: true
    }
  })

  // Hidden for good (its shortcuts, e.g. dev tools, still work).
  mainWindow.setMenuBarVisibility(false)
  mainWindow.on('ready-to-show', () => mainWindow && bringToFront(mainWindow))
  // Never stay invisible: if the page hasn't painted after a few seconds (dev server slow or stuck, load error),
  // show the window anyway so the problem is visible, and say why in the terminal.
  const win = mainWindow
  const showAnyway = setTimeout(() => {
    if (win.isDestroyed() || win.isVisible()) return
    console.warn(`[main] page not ready after 8 s (${win.webContents.getURL() || 'nothing loaded'}): showing the window anyway`)
    bringToFront(win)
  }, 8000)
  win.on('show', () => clearTimeout(showAnyway))
  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[main] page failed to load: ${desc} (${code}) ${url}`)
    if (!win.isVisible()) bringToFront(win)
  })
  win.webContents.on('render-process-gone', (_e, d) => console.error(`[main] page process ended: ${d.reason} (exit ${d.exitCode})`))
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Webcam / capture-card access for the webcam driver.
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(permission === 'media')
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    void mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    void mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

// One copy at a time: two would fight over the USB camera and the same settings / cache folder. Launching again
// brings the open window to the front instead. Dev-automation runs (MROW_DEV_SCRIPT) may run alongside.
const firstInstance = !!process.env['MROW_DEV_SCRIPT'] || app.requestSingleInstanceLock()
if (!firstInstance) {
  console.log('Mrow Animate is already running: focusing that window instead.')
  app.quit()
}
app.on('second-instance', () => {
  if (!mainWindow) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  bringToFront(mainWindow)
})

app.whenReady().then(() => {
  if (!firstInstance) return
  // mrow-file:///D:/path/file.jpg -> local file
  protocol.handle(FILE_PROTOCOL, async (req) => {
    const url = new URL(req.url)
    let p = decodeURIComponent(url.pathname)
    if (/^\/[A-Za-z]:\//.test(p)) p = p.slice(1)
    // Standard schemes put the drive letter in the host on some paths: mrow-file://d/...
    if (url.host && /^[A-Za-z]$/.test(url.host)) p = `${url.host}:${p}`
    const res = await net.fetch(pathToFileURL(p).toString())
    // The renderer (http://localhost in dev, file:// in prod) reads these into canvases/WebGL, so allow CORS.
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Cache-Control', 'no-cache')
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  })

  registerProjectIpc()
  registerExportIpc()
  registerAudioIpc()
  registerRawIpc()

  ipcMain.handle('dialog:pickFiles', async (_e, opts: { title: string; filters: Electron.FileFilter[]; multi: boolean }) => {
    const r = await dialog.showOpenDialog({
      title: opts.title,
      filters: opts.filters,
      properties: opts.multi ? ['openFile', 'multiSelections'] : ['openFile']
    })
    return r.canceled ? [] : r.filePaths
  })
  ipcMain.on('window:setTitle', (_e, title: string) => mainWindow?.setTitle(title))
  if (process.env['MROW_DEV_SCRIPT']) registerDevIpc(() => mainWindow)

  bridge.registerIpc(() => mainWindow)
  void bridge.start()

  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  bridge.stop()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  bridge.stop()
  killExports()
})
