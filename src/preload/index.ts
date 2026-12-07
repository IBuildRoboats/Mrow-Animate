import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { BridgeStatus, MrowApi, WindowState } from '@shared/ipc'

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
    reveal: (absPath) => ipcRenderer.invoke('fs:reveal', absPath),
    rename: (projectDir, fromRel, toRel) => ipcRenderer.invoke('fs:rename', projectDir, fromRel, toRel),
    removeScratch: (projectDir, rels) => ipcRenderer.invoke('fs:removeScratch', projectDir, rels),
    pathForFile: (file) => {
      try {
        return webUtils.getPathForFile(file)
      } catch {
        return ''
      }
    }
  },
  audio: {
    import: (projectDir, srcAbs) => ipcRenderer.invoke('audio:import', projectDir, srcAbs),
    transcode: (projectDir, file) => ipcRenderer.invoke('audio:transcode', projectDir, file)
  },
  dialog: {
    pickFiles: (opts) => ipcRenderer.invoke('dialog:pickFiles', opts)
  },
  export: {
    pickFile: (opts) => ipcRenderer.invoke('export:pickFile', opts),
    pickFolder: (opts) => ipcRenderer.invoke('export:pickFolder', opts),
    begin: (job) => ipcRenderer.invoke('export:begin', job),
    frame: (id, rgba, repeat) => ipcRenderer.invoke('export:frame', id, rgba, repeat),
    end: (id) => ipcRenderer.invoke('export:end', id),
    cancel: (id) => ipcRenderer.invoke('export:cancel', id)
  },
  raw: {
    develop: (inAbs, outAbs) => ipcRenderer.invoke('raw:develop', inAbs, outAbs)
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
    command: (cmd) => ipcRenderer.send('window:command', cmd),
    state: () => ipcRenderer.invoke('window:state'),
    onState: (cb) => {
      const h = (_e: unknown, s: WindowState): void => cb(s)
      ipcRenderer.on('window:state', h)
      return () => ipcRenderer.removeListener('window:state', h)
    }
  },
  dev: process.env['MROW_DEV_SCRIPT']
    ? {
        script: process.env['MROW_DEV_SCRIPT'],
        createProject: (parentDir, name) => ipcRenderer.invoke('dev:createProject', parentDir, name),
        screenshot: (path) => ipcRenderer.invoke('dev:screenshot', path),
        mouseDrag: (from, to, steps) => ipcRenderer.invoke('dev:mouseDrag', from, to, steps),
        log: (msg) => ipcRenderer.send('dev:log', msg),
        quit: () => ipcRenderer.send('dev:quit')
      }
    : undefined
}

contextBridge.exposeInMainWorld('mrow', api)
