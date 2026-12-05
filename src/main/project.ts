import { app, dialog, ipcMain, shell } from 'electron'
import { promises as fs } from 'node:fs'
import { basename, dirname, extname, join, relative } from 'node:path'
import { PROJECT_FILE, type Project } from '@shared/project'
import type { OpenedProject } from '@shared/ipc'
import { newProject, migrateProject } from '@shared/factory'

const recentFile = (): string => join(app.getPath('userData'), 'recent.json')

async function readRecent(): Promise<string[]> {
  try {
    return JSON.parse(await fs.readFile(recentFile(), 'utf8')) as string[]
  } catch {
    return []
  }
}

async function pushRecent(dir: string): Promise<void> {
  const list = (await readRecent()).filter((d) => d !== dir)
  list.unshift(dir)
  await fs.mkdir(dirname(recentFile()), { recursive: true })
  await fs.writeFile(recentFile(), JSON.stringify(list.slice(0, 12), null, 2))
}

async function openProject(dir: string): Promise<OpenedProject> {
  const raw = JSON.parse(await fs.readFile(join(dir, PROJECT_FILE), 'utf8'))
  const project = migrateProject(raw)
  await pushRecent(dir)
  return { dir: dir.replace(/\\/g, '/'), project }
}

/** Atomic save: write temp file, keep one backup, rename into place. */
async function saveProject(dir: string, project: Project): Promise<void> {
  const target = join(dir, PROJECT_FILE)
  const tmp = target + '.tmp'
  await fs.writeFile(tmp, JSON.stringify(project, null, 2))
  try {
    await fs.copyFile(target, target + '.bak')
  } catch {
    /* first save */
  }
  await fs.rename(tmp, target)
}

function safeName(name: string): string {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'Untitled'
}

/** Creates a project folder without a dialog (used by dev automation). */
export async function createProjectAt(parentDir: string, name: string): Promise<OpenedProject> {
  let dir = join(parentDir, safeName(name))
  for (let i = 2; await exists(dir); i++) dir = join(parentDir, `${safeName(name)} ${i}`)
  await fs.mkdir(dir, { recursive: true })
  const project = newProject(name)
  await saveProject(dir, project)
  return { dir: dir.replace(/\\/g, '/'), project }
}

export function registerProjectIpc(): void {
  ipcMain.handle('project:create', async (_e, name: string) => {
    const r = await dialog.showOpenDialog({
      title: 'Choose where to create the project folder',
      properties: ['openDirectory', 'createDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    let dir = join(r.filePaths[0], safeName(name))
    for (let i = 2; await exists(dir); i++) dir = join(r.filePaths[0], `${safeName(name)} ${i}`)
    await fs.mkdir(dir, { recursive: true })
    const project = newProject(name)
    await saveProject(dir, project)
    await pushRecent(dir)
    return { dir: dir.replace(/\\/g, '/'), project } satisfies OpenedProject
  })

  ipcMain.handle('project:openDialog', async () => {
    const r = await dialog.showOpenDialog({
      title: 'Open Mrow project folder',
      properties: ['openDirectory']
    })
    if (r.canceled || !r.filePaths[0]) return null
    return openProject(r.filePaths[0])
  })

  ipcMain.handle('project:open', (_e, dir: string) => openProject(dir))
  ipcMain.handle('project:save', (_e, dir: string, project: Project) => saveProject(dir, project))
  ipcMain.handle('project:recent', async () => {
    const list = await readRecent()
    const ok: string[] = []
    for (const d of list) if (await exists(join(d, PROJECT_FILE))) ok.push(d)
    return ok
  })

  ipcMain.handle('fs:writeFile', async (_e, absPath: string, data: ArrayBuffer) => {
    await fs.mkdir(dirname(absPath), { recursive: true })
    await fs.writeFile(absPath, Buffer.from(data))
  })
  ipcMain.handle('fs:ensureDir', (_e, absPath: string) => fs.mkdir(absPath, { recursive: true }))
  ipcMain.handle('fs:exists', (_e, absPath: string) => exists(absPath))
  ipcMain.handle('fs:reveal', (_e, absPath: string) => shell.showItemInFolder(absPath))
  ipcMain.handle('fs:importFile', async (_e, projectDir: string, srcAbs: string, subdir: string) => {
    const destDir = join(projectDir, subdir)
    await fs.mkdir(destDir, { recursive: true })
    const ext = extname(srcAbs)
    const stem = basename(srcAbs, ext)
    let dest = join(destDir, stem + ext)
    for (let i = 2; await exists(dest); i++) dest = join(destDir, `${stem}_${i}${ext}`)
    await fs.copyFile(srcAbs, dest)
    return relative(projectDir, dest).replace(/\\/g, '/')
  })
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}
