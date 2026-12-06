/**
 * The open project + undo/redo history + autosave.
 *
 * Mutate ONLY through `mutate(label, recipe)` (undoable) or `mutateSession(recipe)` (not undoable:
 * playhead, onion settings, active track…). Recipes are immer drafts.
 */
import { create } from 'zustand'
import { produce, type Draft } from 'immer'
import type { Project } from '@shared/project'
import { shotStarts } from '@shared/project'
import { joinPath } from '@shared/ipc'

const HISTORY_LIMIT = 200

interface HistoryEntry {
  label: string
  project: Project
}

interface ProjectState {
  dir: string | null
  project: Project | null
  past: HistoryEntry[]
  future: HistoryEntry[]
  dirty: boolean
  saving: boolean
  lastSavedAt: number | null
  load(dir: string, project: Project): void
  close(): void
}

export const useProjectStore = create<ProjectState>((set) => ({
  dir: null,
  project: null,
  past: [],
  future: [],
  dirty: false,
  saving: false,
  lastSavedAt: null,
  load: (dir, project) => set({ dir, project, past: [], future: [], dirty: false, lastSavedAt: Date.now() }),
  close: () => set({ dir: null, project: null, past: [], future: [], dirty: false })
}))

/** Current project (throws if none open — only call from inside the editor). */
export function getProject(): Project {
  const p = useProjectStore.getState().project
  if (!p) throw new Error('No project open')
  return p
}

export function getProjectDir(): string {
  const d = useProjectStore.getState().dir
  if (!d) throw new Error('No project open')
  return d
}

/** Absolute path of a project-relative path. */
export function absPath(rel: string): string {
  return joinPath(getProjectDir(), rel)
}

/** Undoable change. */
export function mutate(label: string, recipe: (draft: Draft<Project>) => void): void {
  const s = useProjectStore.getState()
  if (!s.project) return
  const next = produce(s.project, recipe)
  if (next === s.project) return
  const past = [...s.past, { label, project: s.project }]
  if (past.length > HISTORY_LIMIT) past.shift()
  useProjectStore.setState({ project: next, past, future: [], dirty: true })
  scheduleSave()
}

/** Non-undoable change (session/UI state persisted in the project file). */
export function mutateSession(recipe: (draft: Draft<Project>) => void): void {
  const s = useProjectStore.getState()
  if (!s.project) return
  const next = produce(s.project, recipe)
  if (next === s.project) return
  useProjectStore.setState({ project: next, dirty: true })
  scheduleSave()
}

/** Session state is restored from the *current* project so undo never moves the playhead etc. */
function withCurrentSession(target: Project, current: Project): Project {
  const session = current.session
  // The active shot / track may not exist in the restored state (e.g. undoing a razor cut or "+ Shot"):
  // pick the shot under the playhead and the same lane there, instead of silently falling back to shot 1.
  if (target.shots.some((s) => s.id === session.activeShotId)) return { ...target, session }
  const starts = shotStarts(target)
  let si = 0
  while (si + 1 < starts.length && starts[si + 1] <= session.playhead) si++
  const curShot = current.shots.find((s) => s.id === session.activeShotId)
  const lane = Math.max(0, curShot?.tracks.findIndex((t) => t.id === session.activeTrackId) ?? 0)
  const shot = target.shots[si]
  const track = shot?.tracks[lane] ?? shot?.tracks[0]
  return { ...target, session: { ...session, activeShotId: shot?.id ?? null, activeTrackId: track?.id ?? null, insertIndex: null } }
}

export function undo(): void {
  const s = useProjectStore.getState()
  const prev = s.past[s.past.length - 1]
  if (!prev || !s.project) return
  useProjectStore.setState({
    project: withCurrentSession(prev.project, s.project),
    past: s.past.slice(0, -1),
    future: [{ label: prev.label, project: s.project }, ...s.future],
    dirty: true
  })
  scheduleSave()
}

export function redo(): void {
  const s = useProjectStore.getState()
  const next = s.future[0]
  if (!next || !s.project) return
  useProjectStore.setState({
    project: withCurrentSession(next.project, s.project),
    past: [...s.past, { label: next.label, project: s.project }],
    future: s.future.slice(1),
    dirty: true
  })
  scheduleSave()
}

let saveTimer: ReturnType<typeof setTimeout> | null = null

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => void saveNow(), 800)
}

export async function saveNow(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  const { dir, project, dirty } = useProjectStore.getState()
  if (!dir || !project || !dirty) return
  useProjectStore.setState({ saving: true })
  try {
    await window.mrow.project.save(dir, project)
    // Only clear dirty if nothing changed while saving.
    if (useProjectStore.getState().project === project) useProjectStore.setState({ dirty: false })
    useProjectStore.setState({ lastSavedAt: Date.now() })
  } finally {
    useProjectStore.setState({ saving: false })
  }
}

window.addEventListener('beforeunload', () => {
  void saveNow()
})
