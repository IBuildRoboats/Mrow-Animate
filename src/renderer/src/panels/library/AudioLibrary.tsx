/**
 * Library > Audio: the project's imported sound files. Import with the button or by dropping files from
 * Explorer here; drag a file onto an audio lane in the timeline to place it.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import type { AudioAsset, AudioLane, Id } from '@shared/project'
import { formatDuration } from '@shared/audio'
import { Button, cx } from '@/ui/primitives'
import { absPath, getProject, useProjectStore } from '@/state/projectStore'
import { toast } from '@/state/uiStore'
import { audioDrag, isFileDrag, MIME_AUDIO } from '@/audio/audioDrag'
import { audioUsage, placeAudioClips, removeAudioAssets } from '@/audio/audioOps'
import { droppedPaths, importAudioFiles, pickAndImportAudio } from '@/audio/importAudio'
import { useAudioUi, withImporting } from '@/audio/audioUi'
import { useContextMenu, type MenuItem } from '@/panels/timeline/ContextMenu'
import './audioLibrary.css'

const EMPTY_ASSETS: Record<Id, AudioAsset> = {}
const EMPTY_LANES: AudioLane[] = []
const EMPTY_CLIPS: never[] = []

export function AudioLibrary(): ReactNode {
  const assets = useProjectStore((s) => s.project?.audioAssets ?? EMPTY_ASSETS)
  const lanes = useProjectStore((s) => s.project?.audioLanes ?? EMPTY_LANES)
  const clips = useProjectStore((s) => s.project?.audioClips ?? EMPTY_CLIPS)
  const selection = useAudioUi((s) => s.selection)
  const importing = useAudioUi((s) => s.importing)
  const [dropping, setDropping] = useState(false)
  const [filter, setFilter] = useState('')
  const anchor = useRef<Id | null>(null)
  const { open: openMenu, element: menuElement } = useContextMenu()

  const list = useMemo(() => {
    const q = filter.trim().toLowerCase()
    return Object.values(assets)
      .filter((a) => !q || a.name.toLowerCase().includes(q))
      .sort((a, b) => a.importedAt.localeCompare(b.importedAt) || a.name.localeCompare(b.name, undefined, { numeric: true }))
  }, [assets, filter])
  const usage = useMemo(() => audioUsage({ audioAssets: assets, audioLanes: lanes, audioClips: clips }), [assets, lanes, clips])
  const selected = useMemo(() => new Set(selection), [selection])
  const totalSec = list.reduce((a, x) => a + x.duration, 0)

  const setSelection = (ids: Id[]): void => useAudioUi.getState().set({ selection: ids })

  const select = (id: Id, e: React.MouseEvent): void => {
    const cur = useAudioUi.getState().selection
    if (e.shiftKey && anchor.current) {
      const i0 = list.findIndex((a) => a.id === anchor.current)
      const i1 = list.findIndex((a) => a.id === id)
      if (i0 >= 0 && i1 >= 0) {
        const [lo, hi] = i0 < i1 ? [i0, i1] : [i1, i0]
        setSelection(list.slice(lo, hi + 1).map((a) => a.id))
        return
      }
    }
    if (e.ctrlKey || e.metaKey) setSelection(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id])
    else setSelection([id])
    anchor.current = id
  }

  /** Selection in list order, making sure `id` is part of it. */
  const idsFor = (id: Id): Id[] => {
    const cur = useAudioUi.getState().selection
    if (!cur.includes(id)) {
      setSelection([id])
      anchor.current = id
      return [id]
    }
    const sel = new Set(cur)
    return list.filter((a) => sel.has(a.id)).map((a) => a.id)
  }

  const doImport = async (paths?: string[]): Promise<void> => {
    try {
      const added = await withImporting(() => (paths ? importAudioFiles(paths) : pickAndImportAudio()))
      if (added.length) setSelection(added.map((a) => a.id))
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, 'error')
    }
  }

  const placeAtPlayhead = (ids: Id[], laneId: Id): void => {
    const p = getProject()
    let t = p.session.playhead / p.fps
    const items = ids.flatMap((id) => {
      const a = p.audioAssets[id]
      if (!a) return []
      const it = { assetId: id, start: t }
      t = Math.ceil((t + a.duration) * p.fps - 1e-6) / p.fps
      return [it]
    })
    placeAudioClips(items, laneId)
  }

  const onMenu = (id: Id, e: React.MouseEvent): void => {
    const ids = idsFor(id)
    const p = getProject()
    const a = p.audioAssets[id]
    if (!a) return
    const many = ids.length > 1
    const unused = ids.filter((x) => !usage.has(x))
    const items: MenuItem[] = [
      { heading: many ? `${ids.length} audio files` : a.name },
      ...p.audioLanes.map((l) => ({ label: `Place at playhead on ${l.name}`, onSelect: () => placeAtPlayhead(ids, l.id) })),
      { label: 'Reveal in Explorer', onSelect: () => void window.mrow.fs.reveal(absPath(a.file)) },
      { separator: true },
      {
        label: unused.length && many ? `Remove ${unused.length} unused from project…` : 'Remove from project…',
        danger: true,
        disabled: unused.length === 0,
        hint: unused.length === 0 ? 'in use' : undefined,
        onSelect: () => {
          const n = unused.length
          const msg = `Remove ${n === 1 ? `"${p.audioAssets[unused[0]]?.name ?? ''}"` : `${n} unused audio files`} from the project?${
            n < ids.length ? `\n(${ids.length - n} selected file${ids.length - n === 1 ? ' is' : 's are'} used on a lane and will be kept.)` : ''
          }\n\nThe copy in the project's Audio folder is NOT deleted.`
          if (window.confirm(msg)) {
            const removed = removeAudioAssets(unused)
            setSelection(useAudioUi.getState().selection.filter((x) => !unused.includes(x)))
            toast(`Removed ${removed} audio file${removed === 1 ? '' : 's'} from the project`)
          }
        }
      }
    ]
    openMenu(e, items)
  }

  const findId = (e: React.SyntheticEvent): Id | null => (e.target as HTMLElement).closest<HTMLElement>('[data-audio]')?.dataset.audio ?? null

  return (
    <div
      className={cx('alib', dropping && 'dropping')}
      onDragOver={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'copy'
        if (!dropping) setDropping(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      }}
      onDrop={(e) => {
        if (!isFileDrag(e.dataTransfer)) return
        e.preventDefault()
        setDropping(false)
        const paths = droppedPaths(e.dataTransfer)
        if (paths.length) void doImport(paths)
      }}
    >
      <div className="lib-import alib-import">
        <Button
          size="sm"
          onClick={() => void doImport()}
          disabled={importing}
          title="Import audio files into the project. Then drag one onto an audio lane in the timeline to place it."
        >
          {importing ? 'Importing…' : 'Import audio…'}
        </Button>
        <input className="lib-filter" placeholder="Filter audio…" value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div
        className="alib-scroll"
        onClick={(e) => {
          const id = findId(e)
          if (id) select(id, e)
          else setSelection([])
        }}
        onContextMenu={(e) => {
          const id = findId(e)
          if (id) onMenu(id, e)
        }}
        onDragStart={(e) => {
          const id = findId(e)
          if (!id) return
          const ids = idsFor(id)
          const p = getProject()
          audioDrag.items = ids.map((x) => ({ id: x, duration: p.audioAssets[x]?.duration ?? 0 }))
          e.dataTransfer.setData(MIME_AUDIO, JSON.stringify(ids))
          e.dataTransfer.effectAllowed = 'copy'
        }}
        onDragEnd={() => {
          audioDrag.items = []
        }}
      >
        {list.length === 0 && filter.trim() !== '' && <div className="lib-empty">No audio matches the filter.</div>}
        {list.length === 0 && !filter.trim() && (
          <div className="lib-empty">
            No audio yet.
            <br />
            Click <b>Import audio…</b> or drop WAV, MP3, M4A, FLAC, OGG, AIFF — or MP4 / MOV video (its sound is used) — here.
          </div>
        )}
        {list.map((a) => {
          const used = usage.get(a.id)
          return (
            <div
              key={a.id}
              className={cx('alib-item', selected.has(a.id) && 'selected', !used && 'unused')}
              data-audio={a.id}
              draggable
              title={`${a.name}\n${a.file} · ${formatDuration(a.duration)}${used ? `\nOn ${used.join(', ')}` : '\nNot on a lane yet'}`}
            >
              <span className="alib-icon" aria-hidden>
                ♪
              </span>
              <span className="alib-name">{a.name}</span>
              <span className="alib-dur mono">{formatDuration(a.duration)}</span>
              <span className={cx('alib-use', !used && 'unused')}>{used ? used.join(', ') : 'unused'}</span>
            </div>
          )
        })}
      </div>
      <div className="lib-foot">
        Audio · {list.length} file{list.length === 1 ? '' : 's'} · {formatDuration(totalSec)}
        {selection.length > 1 && <span className="lib-foot-sel"> · {selection.length} selected</span>}
      </div>
      {dropping && <div className="alib-dropzone">Drop to import audio</div>}
      {menuElement}
    </div>
  )
}
