import { contextBridge, ipcRenderer } from 'electron'
import type { BridgeStatus, MrowApi } from '@shared/ipc'

const api: MrowApi = {
  project: {
    create: (name) => ipcRenderer.invoke('project:create', name),
    openDialog: () => ipcRenderer.invoke('project:openDialog'),
    open: (dir) => ipcRenderer.invoke('project:open', dir),
    save: (dir, project) => ipcRenderer.invoke('project:save', dir, project),
    recent: () => ipcRenderer.invoke('project:recent')
  },
  fs: {
    writeFile: (absPath, data) => ipcRenderer.invoke('fs:writeFile', absPath, data),
    ensureDir: (absPath) => ipcRenderer.invoke('fs:ensureDir', absPath),
    importFile: (projectDir, srcAbs, subdir) => ipcRenderer.invoke('fs:importFile', projectDir, srcAbs, subdir),
    exists: (absPath) => ipcRenderer.invoke('fs:exists', absPath),
    reveal: (absPath) => ipcRenderer.invoke('fs:reveal', absPath)
  },
  dialog: {
    pickFiles: (opts) => ipcRenderer.invoke('dialog:pickFiles', opts)
  },
  bridge: {
    status: () => ipcRenderer.invoke('bridge:status'),
    restart: () => ipcRenderer.invoke('bridge:restart'),
    onStatus: (cb) => {
      const h = (_e: unknown, s: BridgeStatus): void => cb(s)
      ipcRenderer.on('bridge:status', h)
      return () => ipcRenderer.removeListener('bridge:status', h)
    }
  },
  window: {
    setTitle: (title) => ipcRenderer.send('window:setTitle', title)
  }
}

contextBridge.exposeInMainWorld('mrow', api)
