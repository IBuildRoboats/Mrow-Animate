import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** In-memory project folder: absolute forward-slash paths of the files that exist. */
const disk = new Set<string>()
const renameCalls: string[] = []
let renameHook: (() => Promise<void>) | null = null

vi.hoisted(() => {
  const g = globalThis as unknown as { window: unknown }
  g.window = {
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    confirm: () => true,
    mrow: {}
  }
})

import type { FrameAsset, Id, Project } from '@shared/project'
import { newProject } from '@shared/factory'
import { joinPath } from '@shared/ipc'
import { mutate, redo, undo, useProjectStore } from './projectStore'
import { useUiStore } from './uiStore'
import { initUnusedNames, setUnusedNamesDebounce, unusedNamesIdle } from './unusedNames'

const DIR = 'D:/proj'
const abs = (rel: string): string => joinPath(DIR, rel)

Object.assign((globalThis as unknown as { window: { mrow: unknown } }).window, {
  mrow: {
    project: { save: () => Promise.resolve() },
    fs: {
      exists: (p: string) => Promise.resolve(disk.has(p.replace(/\\/g, '/'))),
      rename: async (dir: string, from: string, to: string) => {
        renameCalls.push(`${from} -> ${to}`)
        if (renameHook) await renameHook()
        const a = joinPath(dir, from)
        const b = joinPath(dir, to)
        if (disk.has(b)) return 'exists'
        if (!disk.has(a)) return 'missing'
        disk.delete(a)
        disk.add(b)
        return 'ok'
      }
    }
  }
})

function asset(id: Id, file: string): FrameAsset {
  return {
    id,
    file,
    preview: `.mrow/previews/${id}.jpg`,
    thumb: `.mrow/thumbs/${id}.jpg`,
    width: 10,
    height: 10,
    capturedAt: new Date(0).toISOString(),
    originShotId: null,
    originTrackIndex: 0,
    preset: null,
    settings: {},
    kind: 'capture'
  }
}

/** Three captures F00001..F00003, all placed on track 1. */
function load(dir = DIR): Project {
  const p = newProject('T')
  for (const n of [1, 2, 3]) {
    const id = `a${n}`
    p.assets[id] = asset(id, `Shot 1/Track 1/F0000${n}.JPG`)
    p.shots[0].tracks[0].frames.push({ id: `f${n}`, assetId: id, hold: 1 })
    disk.add(joinPath(dir, p.assets[id].file))
  }
  useProjectStore.getState().load(dir, p)
  return p
}

async function settle(): Promise<void> {
  await new Promise((r) => setTimeout(r, 40))
  await unusedNamesIdle()
}

const files = (): string[] => Object.values(useProjectStore.getState().project!.assets).map((a) => a.file).sort()
const removeFrame = (frameId: Id): void =>
  mutate('Delete frame', (d) => {
    for (const s of d.shots) for (const t of s.tracks) t.frames = t.frames.filter((f) => f.id !== frameId)
  })

setUnusedNamesDebounce(20)
const stop = initUnusedNames()
afterAll(() => stop())

beforeEach(async () => {
  useProjectStore.getState().close()
  await settle()
  disk.clear()
  renameCalls.length = 0
  renameHook = null
  useUiStore.setState({ toast: null })
})

describe('unused file renamer', () => {
  it('renames on delete, back on undo, and keeps history in step with disk', async () => {
    load()
    await settle()
    expect(renameCalls).toEqual([])

    removeFrame('f2')
    await settle()
    expect(files()).toEqual(['Shot 1/Track 1/F00001.JPG', 'Shot 1/Track 1/F00003.JPG', 'Shot 1/Track 1/U00002.JPG'])
    expect(disk.has(abs('Shot 1/Track 1/U00002.JPG'))).toBe(true)
    expect(disk.has(abs('Shot 1/Track 1/F00002.JPG'))).toBe(false)
    const s = useProjectStore.getState()
    expect(s.dirty).toBe(true)
    expect(s.past).toHaveLength(1) // the rename added no undo entry
    expect(s.past[0].project.assets.a2.file).toBe('Shot 1/Track 1/U00002.JPG')

    undo()
    expect(useProjectStore.getState().project!.assets.a2.file).toBe('Shot 1/Track 1/U00002.JPG') // exists on disk
    await settle()
    expect(useProjectStore.getState().project!.assets.a2.file).toBe('Shot 1/Track 1/F00002.JPG')
    expect(disk.has(abs('Shot 1/Track 1/F00002.JPG'))).toBe(true)
    expect(useProjectStore.getState().future[0].project.assets.a2.file).toBe('Shot 1/Track 1/F00002.JPG')

    redo()
    await settle()
    expect(useProjectStore.getState().project!.assets.a2.file).toBe('Shot 1/Track 1/U00002.JPG')
    expect(disk.has(abs('Shot 1/Track 1/U00002.JPG'))).toBe(true)
  })

  it('settles on the final state after rapid toggling', async () => {
    load()
    await settle()
    for (let i = 0; i < 5; i++) {
      removeFrame('f1')
      undo()
    }
    removeFrame('f1')
    await settle()
    expect(files()).toContain('Shot 1/Track 1/U00001.JPG')
    expect(renameCalls).toEqual(['Shot 1/Track 1/F00001.JPG -> Shot 1/Track 1/U00001.JPG'])
  })

  it('skips a missing file once instead of looping', async () => {
    load()
    disk.delete(abs('Shot 1/Track 1/F00002.JPG'))
    await settle()
    removeFrame('f2')
    await settle()
    mutate('Unrelated', (d) => {
      d.fps = 12
    })
    await settle()
    expect(renameCalls).toEqual(['Shot 1/Track 1/F00002.JPG -> Shot 1/Track 1/U00002.JPG'])
    expect(files()).toContain('Shot 1/Track 1/F00002.JPG')
  })

  it('never overwrites: an existing target is skipped and reported once', async () => {
    load()
    disk.add(abs('Shot 1/Track 1/U00003.JPG'))
    const toasts: string[] = []
    const unsub = useUiStore.subscribe((s, prev) => {
      if (s.toast && s.toast !== prev.toast) toasts.push(s.toast.text)
    })
    await settle()
    removeFrame('f3')
    await settle()
    mutate('Unrelated', (d) => {
      d.fps = 12
    })
    await settle()
    expect(renameCalls).toHaveLength(1)
    expect(files()).toContain('Shot 1/Track 1/F00003.JPG')
    expect(disk.has(abs('Shot 1/Track 1/F00003.JPG'))).toBe(true)
    unsub()
    expect(toasts.filter((t) => /already exists/.test(t))).toHaveLength(1)
  })

  it('adopts a rename that already happened (e.g. project closed mid-pass)', async () => {
    const p = newProject('T')
    p.assets.a1 = asset('a1', 'Shot 1/Track 1/F00001.JPG') // recorded as F, unused, but already U on disk
    disk.add(abs('Shot 1/Track 1/U00001.JPG'))
    useProjectStore.getState().load(DIR, p)
    await settle()
    expect(files()).toEqual(['Shot 1/Track 1/U00001.JPG'])
    expect(renameCalls).toEqual([]) // fixed by the on-open check, no rename needed
  })

  it('drops the result when the project is switched mid-rename', async () => {
    load()
    await settle()
    renameHook = async () => {
      renameHook = null
      load('D:/other')
    }
    removeFrame('f1')
    await settle()
    const s = useProjectStore.getState()
    expect(s.dir).toBe('D:/other')
    expect(files()).toEqual(['Shot 1/Track 1/F00001.JPG', 'Shot 1/Track 1/F00002.JPG', 'Shot 1/Track 1/F00003.JPG'])
    expect(disk.has('D:/other/Shot 1/Track 1/F00001.JPG')).toBe(true)
  })
})
