/**
 * Keeps captured originals named by usage: `F00012.CR3` while the frame is used (on a track or pinned on the
 * storyboard), `U00012.CR3` while it's unused — so a backup of the frame folders shows which ones are unused.
 * Pure rules: unusedNamesPlan.ts.
 *
 * - Runs ~300 ms after the last change to shots / storyboard / assets (edits, undo/redo, project load), one pass
 *   at a time; a change during a pass queues one more pass. Each pass re-plans from the current project, so it is
 *   idempotent and rapid toggling settles on the final state.
 * - Renames go through main (`fs.rename`), which never overwrites and stays inside the project folder.
 * - `asset.file` is then updated in the current project WITHOUT an undo entry, and in every undo/redo snapshot,
 *   so undo never restores a path that no longer exists. The project is marked dirty so autosave writes it.
 * - A capture's asset only appears after its files are written (capture.ts), so a file being written is never
 *   in the plan.
 * - Self-healing: if a file is missing under its recorded name but exists under the other prefix (a rename that
 *   finished after the project was closed, a crash before autosave), the recorded name is corrected instead.
 */
import type { Id } from '@shared/project'
import { joinPath } from '@shared/ipc'
import { mutateSession, useProjectStore } from './projectStore'
import { alternateFile, isRenameable, renamePlan, rewriteHistory, type RenameOp } from './unusedNamesPlan'
import { toast } from './uiStore'

let debounceMs = 300
const VERIFY_BATCH = 24

let timer: ReturnType<typeof setTimeout> | null = null
let running = false
let again = false
/** Dir whose files were checked against the recorded names (reset on every open). */
let verifiedDir: string | null = null
/** Renames that failed (`assetId|from|to`): not retried until the wanted rename changes or the project reopens. */
const stuck = new Set<string>()

const opKey = (op: RenameOp): string => `${op.assetId}|${op.from}|${op.to}`
const baseName = (rel: string): string => rel.split(/[\\/]/).pop() ?? rel

function schedule(): void {
  if (timer) clearTimeout(timer)
  timer = setTimeout(() => {
    timer = null
    void run()
  }, debounceMs)
}

async function run(): Promise<void> {
  if (running) {
    again = true
    return
  }
  running = true
  try {
    do {
      again = false
      await reconcile()
    } while (again)
  } catch (e) {
    console.warn('[unusedNames] pass failed', e)
  } finally {
    running = false
  }
}

/** True while `dir` is still the open project. */
const stillOpen = (dir: string): boolean => useProjectStore.getState().dir === dir && !!useProjectStore.getState().project

/** Writes new `asset.file` values into the project (no undo entry) and into every history snapshot. */
function applyFiles(dir: string, files: Map<Id, string>): void {
  if (!files.size || !stillOpen(dir)) return
  mutateSession((d) => {
    for (const [id, file] of files) {
      const a = d.assets[id]
      if (a) a.file = file
    }
  })
  const s = useProjectStore.getState()
  const past = rewriteHistory(s.past, files)
  const future = rewriteHistory(s.future, files)
  if (past !== s.past || future !== s.future) useProjectStore.setState({ past, future })
}

/**
 * Once per open: renameable assets whose file is missing but exists under the other prefix get their recorded
 * name corrected. Cheap when everything is in place (one exists() per capture, in parallel batches).
 */
async function verify(dir: string): Promise<void> {
  const p = useProjectStore.getState().project
  if (!p) return
  const assets = Object.values(p.assets).filter(isRenameable)
  const fixes = new Map<Id, string>()
  for (let i = 0; i < assets.length; i += VERIFY_BATCH) {
    const batch = assets.slice(i, i + VERIFY_BATCH)
    await Promise.all(
      batch.map(async (a) => {
        if (await window.mrow.fs.exists(joinPath(dir, a.file)).catch(() => true)) return
        const alt = alternateFile(a)
        if (alt && (await window.mrow.fs.exists(joinPath(dir, alt)).catch(() => false))) fixes.set(a.id, alt)
      })
    )
    if (!stillOpen(dir)) return
  }
  if (fixes.size) console.info(`[unusedNames] corrected ${fixes.size} recorded file name(s) to match disk`)
  applyFiles(dir, fixes)
}

async function reconcile(): Promise<void> {
  const { dir, project } = useProjectStore.getState()
  if (!dir || !project) return
  if (verifiedDir !== dir) {
    verifiedDir = dir
    await verify(dir)
    if (!stillOpen(dir)) return
  }

  const current = useProjectStore.getState().project!
  const ops = renamePlan(current).filter((op) => !stuck.has(opKey(op)))
  if (!ops.length) return

  const done = new Map<Id, string>()
  for (const op of ops) {
    // Project closed or switched: drop the rest (anything already renamed is picked up by verify() on next open).
    if (!stillOpen(dir)) return
    const result = await renameOne(dir, op)
    if (result) done.set(op.assetId, result)
    else stuck.add(opKey(op))
  }
  if (!stillOpen(dir)) return
  applyFiles(dir, done)
  if (done.size) console.info(`[unusedNames] renamed ${done.size} file(s)`)
}

/** Renames one file; returns the asset's path on disk afterwards, or null if it couldn't be done. */
async function renameOne(dir: string, op: RenameOp): Promise<string | null> {
  const exists = (rel: string): Promise<boolean> => window.mrow.fs.exists(joinPath(dir, rel)).catch(() => false)
  try {
    const r = await window.mrow.fs.rename(dir, op.from, op.to)
    if (r === 'ok') return op.to
    if (r === 'missing') {
      // Already renamed (e.g. by a pass whose result was dropped): adopt the name on disk.
      if (await exists(op.to)) return op.to
      console.warn(`[unusedNames] ${op.from} is missing on disk; not renaming it`)
      return null
    }
    // Target exists.
    if (!(await exists(op.from))) return op.to
    console.warn(`[unusedNames] can't rename ${op.from}: ${op.to} already exists`)
    toast(`Couldn't rename ${baseName(op.from)} to ${baseName(op.to)}: a file with that name already exists`, 'error')
    return null
  } catch (e) {
    console.warn(`[unusedNames] renaming ${op.from} → ${op.to} failed`, e)
    return null
  }
}

/** Starts the reconciler (app-wide; survives opening/closing projects). Returns a stop function. */
export function initUnusedNames(): () => void {
  const unsub = useProjectStore.subscribe((s, prev) => {
    const a = s.project
    const b = prev.project
    if (s.dir !== prev.dir || (a && !b)) {
      // Project opened / closed / switched: check its files again and retry earlier failures.
      verifiedDir = null
      stuck.clear()
    }
    if (s.dir !== prev.dir || a?.shots !== b?.shots || a?.storyboard !== b?.storyboard || a?.assets !== b?.assets) schedule()
  })
  schedule()
  return () => {
    unsub()
    if (timer) clearTimeout(timer)
    timer = null
  }
}

/** Tests: shorter debounce. */
export function setUnusedNamesDebounce(ms: number): void {
  debounceMs = ms
}

/** Dev automation / tests: resolves once no pass is pending or running. */
export async function unusedNamesIdle(): Promise<void> {
  while (timer || running) await new Promise((r) => setTimeout(r, 50))
}
