/**
 * Pure logic behind the "unused frames start with U" file naming (runtime side: unusedNames.ts).
 *
 * A captured original is `<shot>/<track>/F00012.CR3`. While the asset is unused (no track placement and no
 * storyboard pin) it is named `U00012.CR3` instead, so a backup of the frame folders shows which ones are unused.
 * Only `kind: 'capture'` assets whose file stem is F/U + digits are touched; imports and storyboard images keep
 * their names. No stores, no DOM — unit-tested in unusedNamesPlan.test.ts.
 */
import type { FrameAsset, Id, Project } from '@shared/project'

const STEM = /^([FU])(\d+)$/

/** Splits a project-relative path into folder (with trailing slash), stem and extension (with dot). */
function splitPath(file: string): { dir: string; stem: string; ext: string } {
  const slash = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  const dir = file.slice(0, slash + 1)
  const base = file.slice(slash + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 ? { dir, stem: base.slice(0, dot), ext: base.slice(dot) } : { dir, stem: base, ext: '' }
}

/** True for a capture whose file name follows the F/U + digits scheme. */
export function isRenameable(asset: Pick<FrameAsset, 'kind' | 'file'>): boolean {
  return asset.kind === 'capture' && STEM.test(splitPath(asset.file).stem)
}

/** Stem the asset's file should have: `U…` when unused, `F…` when used (same digits). Null if not renameable. */
export function desiredStem(asset: Pick<FrameAsset, 'kind' | 'file'>, used: boolean): string | null {
  if (asset.kind !== 'capture') return null
  const m = STEM.exec(splitPath(asset.file).stem)
  return m ? `${used ? 'F' : 'U'}${m[2]}` : null
}

/** Project-relative path the asset's file should have, or null if it's already right / not renameable. */
export function desiredFile(asset: Pick<FrameAsset, 'kind' | 'file'>, used: boolean): string | null {
  const stem = desiredStem(asset, used)
  if (!stem) return null
  const { dir, stem: cur, ext } = splitPath(asset.file)
  return stem === cur ? null : `${dir}${stem}${ext}`
}

/** Same file with the other prefix (F ↔ U); null if not renameable. */
export function alternateFile(asset: Pick<FrameAsset, 'kind' | 'file'>): string | null {
  if (asset.kind !== 'capture') return null
  const { dir, stem, ext } = splitPath(asset.file)
  const m = STEM.exec(stem)
  return m ? `${dir}${m[1] === 'F' ? 'U' : 'F'}${m[2]}${ext}` : null
}

/** Asset ids placed on a track or pinned on the storyboard (same rule as editOps' assetUsage). */
export function usedAssetIds(p: Pick<Project, 'shots' | 'storyboard'>): Set<Id> {
  const used = new Set<Id>()
  for (const s of p.shots) for (const t of s.tracks) for (const f of t.frames) used.add(f.assetId)
  for (const pin of p.storyboard) used.add(pin.assetId)
  return used
}

export interface RenameOp {
  assetId: Id
  /** Current project-relative path. */
  from: string
  /** Wanted project-relative path. */
  to: string
}

/** Every rename needed so file names match usage. `skip`: asset ids to leave alone for now. */
export function renamePlan(p: Pick<Project, 'assets' | 'shots' | 'storyboard'>, skip?: ReadonlySet<Id>): RenameOp[] {
  const used = usedAssetIds(p)
  const ops: RenameOp[] = []
  for (const a of Object.values(p.assets)) {
    if (skip?.has(a.id)) continue
    const to = desiredFile(a, used.has(a.id))
    if (to) ops.push({ assetId: a.id, from: a.file, to })
  }
  return ops
}

/**
 * Sets `asset.file` for the given asset ids (asset id → new relative path). Keeps structural sharing: returns the
 * same project object when nothing changes, and only copies `assets` plus the touched assets otherwise.
 * Ids missing from the project are ignored.
 */
export function rewriteAssetFiles<P extends Pick<Project, 'assets'>>(p: P, files: ReadonlyMap<Id, string>): P {
  let assets: Record<Id, FrameAsset> | null = null
  for (const [id, file] of files) {
    const a = p.assets[id]
    if (!a || a.file === file) continue
    assets ??= { ...p.assets }
    assets[id] = { ...a, file }
  }
  return assets ? { ...p, assets } : p
}

/**
 * Applies `rewriteAssetFiles` to every snapshot of an undo/redo stack, so undo never restores a path that no longer
 * exists on disk. Returns the same array when no snapshot changes.
 */
export function rewriteHistory<E extends { project: Pick<Project, 'assets'> }>(entries: E[], files: ReadonlyMap<Id, string>): E[] {
  let out: E[] | null = null
  entries.forEach((e, i) => {
    const project = rewriteAssetFiles(e.project, files)
    if (project === e.project) return
    out ??= entries.slice()
    out[i] = { ...e, project }
  })
  return out ?? entries
}
