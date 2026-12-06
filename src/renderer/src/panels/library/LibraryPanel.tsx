/**
 * Library (left column): every captured / imported image, folder-style.
 * Tabs: Storyboard | Track 1 | Track 2 … (originTrackIndex across all shots) | All | Test (test shots) | Audio.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { FrameAsset, Id, Project, Shot, StoryboardPin } from '@shared/project'
import { fileUrl, joinPath } from '@shared/ipc'
import { Button, Select, cx } from '@/ui/primitives'
import { absPath, getProject, useProjectStore } from '@/state/projectStore'
import { activeTrack, captureSlot, onionLayers } from '@/state/selectors'
import { togglePinnedOnion } from '@/state/actions'
import { toast, useUiStore, type LibraryTab } from '@/state/uiStore'
import { usePrefsStore } from '@/state/prefsStore'
import { addStoryboardPin, assetUsage, deleteAssets, fileStem, isAssetUsed, liveSlotStart, placeAssets } from '@/state/editOps'
import { useContextMenu, type MenuItem } from '@/panels/timeline/ContextMenu'
import { IconEye, IconGrid, IconList } from '@/panels/timeline/icons'
import { MIME_ASSETS, laneCountOf, presetShort } from '@/panels/timeline/timelineMath'
import { importStoryboardImages } from './importStoryboard'
import { AudioLibrary } from './AudioLibrary'
import { TestShotsTab } from './TestShots'
import './library.css'

type Sort = 'oldest' | 'newest'
type View = 'grid' | 'list'
type OnionKind = 'auto' | 'pinned'

const EMPTY_SHOTS: Shot[] = []
const EMPTY_PINS: StoryboardPin[] = []
const EMPTY_ASSETS: Record<Id, FrameAsset> = {}

interface Group {
  key: string
  title: string | null
  items: FrameAsset[]
}

function tabLabel(tab: LibraryTab): string {
  if (tab === 'storyboard') return 'Storyboard'
  if (tab === 'all') return 'All'
  if (tab === 'tests') return 'Test'
  if (tab === 'audio') return 'Audio'
  return `Track ${Number(tab.slice(6)) + 1}`
}

function matchesTab(a: FrameAsset, tab: LibraryTab): boolean {
  if (tab === 'storyboard') return a.kind === 'storyboard'
  if (a.kind === 'storyboard' || tab === 'tests' || tab === 'audio') return false
  if (tab === 'all') return true
  return a.originTrackIndex === Number(tab.slice(6))
}

export function LibraryPanel(): ReactNode {
  const dir = useProjectStore((s) => s.dir) ?? ''
  const projectName = useProjectStore((s) => s.project?.name ?? '')
  const shots = useProjectStore((s) => s.project?.shots ?? EMPTY_SHOTS)
  const assets = useProjectStore((s) => s.project?.assets ?? EMPTY_ASSETS)
  const pins = useProjectStore((s) => s.project?.storyboard ?? EMPTY_PINS)
  const aspect = useProjectStore((s) => s.project?.aspect)
  const activeShotId = useProjectStore((s) => s.project?.session.activeShotId ?? null)
  const activeTrackId = useProjectStore((s) => s.project?.session.activeTrackId ?? null)
  // Index where the next capture lands (onion "last N" = the frames before it).
  const insertIndex = useProjectStore((s) => (s.project ? captureSlot(s.project).index : null))
  const onionSettings = useProjectStore((s) => s.project?.session.onion)
  const rawTab = useUiStore((s) => s.libraryTab)
  const selection = useUiStore((s) => s.librarySelection)
  const showUnused = usePrefsStore((s) => s.showUnusedFrames)

  const [view, setView] = useState<View>('grid')
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<Sort>('oldest')
  const [importing, setImporting] = useState(false)
  const anchor = useRef<Id | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const tabsRef = useRef<HTMLDivElement>(null)
  const { open: openMenu, element: menuElement } = useContextMenu()

  const laneCount = laneCountOf(shots)
  const tab: LibraryTab = rawTab.startsWith('track:') && Number(rawTab.slice(6)) >= laneCount ? 'all' : rawTab
  const activeShot = shots.find((s) => s.id === activeShotId) ?? shots[0]

  const usage = useMemo(() => assetUsage({ shots, storyboard: pins }), [shots, pins])

  const onion = useMemo(() => {
    const m = new Map<Id, OnionKind>()
    if (!onionSettings) return m
    const pseudo = { shots, assets, session: { onion: onionSettings, insertIndex, activeShotId, activeTrackId } } as unknown as Project
    for (const l of onionLayers(pseudo)) m.set(l.assetId, l.source)
    return m
  }, [shots, assets, onionSettings, insertIndex, activeShotId, activeTrackId])

  // "Show unused frames" off: frame tabs hide frames that are neither placed nor pinned (Storyboard tab unaffected).
  const hideUnused = !showUnused && tab !== 'storyboard' && tab !== 'tests'
  const hiddenUnused = useMemo(
    () => (hideUnused ? Object.values(assets).filter((a) => matchesTab(a, tab) && !isAssetUsed(usage, a.id)).length : 0),
    [hideUnused, assets, tab, usage]
  )

  const groups: Group[] = useMemo(() => {
    // Only the Storyboard tab has a filter box (captured frames are just numbers).
    const q = tab === 'storyboard' ? filter.trim().toLowerCase() : ''
    const list = Object.values(assets).filter(
      (a) =>
        matchesTab(a, tab) &&
        (!hideUnused || isAssetUsed(usage, a.id)) &&
        (!q || fileStem(a.file).toLowerCase().includes(q) || (a.preset?.name.toLowerCase().includes(q) ?? false))
    )
    const dirn = sort === 'oldest' ? 1 : -1
    list.sort((a, b) => dirn * (a.capturedAt.localeCompare(b.capturedAt) || a.file.localeCompare(b.file, undefined, { numeric: true })))
    if (tab === 'storyboard') return [{ key: 'sb', title: null, items: list }]
    const byShot = new Map<string, FrameAsset[]>()
    for (const a of list) {
      const k = a.originShotId && shots.some((s) => s.id === a.originShotId) ? a.originShotId : '_other'
      byShot.set(k, [...(byShot.get(k) ?? []), a])
    }
    const out: Group[] = []
    for (const s of shots) if (byShot.has(s.id)) out.push({ key: s.id, title: s.name, items: byShot.get(s.id)! })
    if (byShot.has('_other')) out.push({ key: '_other', title: 'Imported / other', items: byShot.get('_other')! })
    if (sort === 'newest') out.reverse()
    return out
  }, [assets, tab, filter, sort, shots, hideUnused, usage])

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups])
  const selected = useMemo(() => new Set(selection), [selection])
  const onionInTab = flat.filter((a) => onion.has(a.id)).length

  // Scroll a selection made elsewhere ("Show in library") into view.
  useEffect(() => {
    const id = selection[0]
    if (!id) return
    const el = scrollRef.current?.querySelector(`[data-aid="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [selection, tab])

  // Keep the selected tab visible in the (scrollable) tab strip when it changes.
  useEffect(() => {
    tabsRef.current?.querySelector<HTMLElement>('button.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [tab])

  const setTab = (t: LibraryTab): void => useUiStore.getState().set({ libraryTab: t })

  const select = (id: Id, e: React.MouseEvent): void => {
    const ui = useUiStore.getState()
    if (e.shiftKey && anchor.current) {
      const i0 = flat.findIndex((a) => a.id === anchor.current)
      const i1 = flat.findIndex((a) => a.id === id)
      if (i0 >= 0 && i1 >= 0) {
        const [lo, hi] = i0 < i1 ? [i0, i1] : [i1, i0]
        ui.set({ librarySelection: flat.slice(lo, hi + 1).map((a) => a.id) })
        return
      }
    }
    if (e.ctrlKey || e.metaKey) {
      ui.set({ librarySelection: ui.librarySelection.includes(id) ? ui.librarySelection.filter((x) => x !== id) : [...ui.librarySelection, id] })
    } else ui.set({ librarySelection: [id] })
    anchor.current = id
  }

  /** Selection in display order, making sure `id` is part of it. */
  const idsFor = (id: Id): Id[] => {
    const ui = useUiStore.getState()
    if (!ui.librarySelection.includes(id)) {
      ui.set({ librarySelection: [id] })
      anchor.current = id
      return [id]
    }
    const sel = new Set(ui.librarySelection)
    return flat.filter((a) => sel.has(a.id)).map((a) => a.id)
  }

  const preview = (id: Id): void => useUiStore.getState().set({ previewAssetId: id, viewMode: 'frame' })

  const onMenu = (id: Id, e: React.MouseEvent): void => {
    const ids = idsFor(id)
    const p = getProject()
    const a = p.assets[id]
    if (!a) return
    const many = ids.length > 1
    const unused = ids.filter((x) => !isAssetUsed(usage, x))
    const pinned = p.session.onion.pinned.includes(id)
    const track = activeTrack(p)
    const items: MenuItem[] = [
      { heading: many ? `${ids.length} images` : fileStem(a.file) },
      {
        label: `Place at insert point (${track.name})`,
        disabled: track.locked,
        onSelect: () => placeAssets(ids, track.id, liveSlotStart(getProject()))
      },
      {
        label: 'Add storyboard pin at playhead',
        onSelect: () => {
          const pp = getProject()
          ids.forEach((x, i) => addStoryboardPin(x, pp.session.playhead / pp.fps + i * 0.5))
        }
      },
      { label: pinned ? 'Unpin onion skin' : 'Pin as onion skin', onSelect: () => togglePinnedOnion(id) },
      { label: 'Preview in viewer', hint: 'double-click', onSelect: () => preview(id) },
      { label: 'Reveal in Explorer', onSelect: () => void window.mrow.fs.reveal(absPath(a.file)) },
      { separator: true },
      {
        label: unused.length && many ? `Delete ${unused.length} unused from project…` : 'Delete from project…',
        danger: true,
        disabled: unused.length === 0,
        hint: unused.length === 0 ? 'in use' : undefined,
        onSelect: () => {
          const n = unused.length
          const msg = `Remove ${n === 1 ? `"${fileStem(p.assets[unused[0]]?.file ?? '')}"` : `${n} unused images`} from the project?${
            n < ids.length ? `\n(${ids.length - n} selected image${ids.length - n === 1 ? ' is' : 's are'} in use and will be kept.)` : ''
          }\n\nFiles on disk are NOT deleted.`
          if (window.confirm(msg)) {
            const removed = deleteAssets(unused)
            toast(`Removed ${removed} image${removed === 1 ? '' : 's'} from the project (files kept on disk)`)
          }
        }
      }
    ]
    openMenu(e, items)
  }

  const findId = (e: React.SyntheticEvent): Id | null =>
    (e.target as HTMLElement).closest<HTMLElement>('[data-aid]')?.dataset.aid ?? null

  const tabs: { value: LibraryTab; label: string }[] = [
    { value: 'storyboard', label: 'Storyboard' },
    ...Array.from({ length: laneCount }, (_, i) => ({ value: `track:${i}` as LibraryTab, label: `Track ${i + 1}` })),
    { value: 'all', label: 'All' },
    { value: 'tests', label: 'Test' },
    { value: 'audio', label: 'Audio' }
  ]

  const doImport = async (): Promise<void> => {
    setImporting(true)
    try {
      const added = await importStoryboardImages()
      if (added.length) useUiStore.getState().set({ librarySelection: added.map((a) => a.id) })
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, 'error')
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className={cx('lib', tab === 'audio' && 'lib-audio')}>
      <div className="lib-head">
        <span className="lib-title">Library</span>
        <div className="lib-views">
          <button className={cx('lib-iconbtn', view === 'grid' && 'on')} title="Grid" onClick={() => setView('grid')}>
            <IconGrid size={12} />
          </button>
          <button className={cx('lib-iconbtn', view === 'list' && 'on')} title="List" onClick={() => setView('list')}>
            <IconList size={12} />
          </button>
        </div>
      </div>
      <div className="lib-crumb" title={`${projectName} › ${activeShot?.name ?? ''} › ${tabLabel(tab)}`}>
        {projectName} <span>›</span> {activeShot?.name} <span>›</span> <b>{tabLabel(tab)}</b>
      </div>
      <div
        className="lib-tabs"
        ref={tabsRef}
        onWheel={(e) => {
          // Mouse wheel scrolls the tab strip sideways (trackpads already send deltaX).
          const el = e.currentTarget
          if (el.scrollWidth <= el.clientWidth) return
          el.scrollLeft += Math.abs(e.deltaY) > Math.abs(e.deltaX) ? e.deltaY : e.deltaX
        }}
      >
        {tabs.map((t) => (
          <button
            key={t.value}
            className={cx(t.value === tab && 'active')}
            onClick={() => setTab(t.value)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === 'tests' && <TestShotsTab list={view === 'list'} aspect={aspect ? `${aspect.w} / ${aspect.h}` : '16 / 9'} />}
      {tab !== 'tests' && (
        <>
          <div className="lib-tools">
            {tab === 'storyboard' && (
              <input className="lib-filter" placeholder="Filter images…" value={filter} onChange={(e) => setFilter(e.target.value)} />
            )}
            {tab !== 'storyboard' && tab !== 'audio' && (
              <label
                className="lib-showunused"
                title="Unused frames are on no track and pinned nowhere. Their files are named U… instead of F…"
              >
                <input
                  type="checkbox"
                  checked={showUnused}
                  onChange={(e) => usePrefsStore.getState().set({ showUnusedFrames: e.target.checked })}
                />
                <span>Show unused frames</span>
                {hiddenUnused > 0 && <span className="dim">({hiddenUnused} hidden)</span>}
              </label>
            )}
            <Select<Sort>
              value={sort}
              options={[
                { value: 'oldest', label: 'Oldest' },
                { value: 'newest', label: 'Newest' }
              ]}
              onChange={setSort}
              className="lib-sort"
            />
          </div>
          {tab === 'storyboard' && (
            <div className="lib-import">
              <Button size="sm" onClick={() => void doImport()} disabled={importing}>
                {importing ? 'Importing…' : 'Import images…'}
              </Button>
              <span className="dim">Drag onto the Storyboard lane to pin</span>
            </div>
          )}
          <div
            ref={scrollRef}
            className={cx('lib-scroll', view === 'list' && 'list')}
            style={{ ['--aspect' as string]: aspect ? `${aspect.w} / ${aspect.h}` : '16 / 9' }}
            onClick={(e) => {
              const eye = (e.target as HTMLElement).closest<HTMLElement>('[data-eye]')
              if (eye) {
                togglePinnedOnion(eye.dataset.eye!)
                return
              }
              const id = findId(e)
              if (id) select(id, e)
              else useUiStore.getState().set({ librarySelection: [] })
            }}
            onDoubleClick={(e) => {
              const id = findId(e)
              if (id && !(e.target as HTMLElement).closest('[data-eye]')) preview(id)
            }}
            onContextMenu={(e) => {
              const id = findId(e)
              if (id) onMenu(id, e)
            }}
            onDragStart={(e) => {
              const id = findId(e)
              if (!id) return
              e.dataTransfer.setData(MIME_ASSETS, JSON.stringify(idsFor(id)))
              e.dataTransfer.effectAllowed = 'copy'
            }}
          >
            {flat.length === 0 && (
              <div className="lib-empty">
                {filter && tab === 'storyboard'
                  ? 'No images match the filter.'
                  : tab === 'storyboard'
                    ? 'No storyboard images yet. Import some to pin target poses on the timeline.'
                    : hiddenUnused > 0
                      ? 'Only unused frames here — tick "Show unused frames" to see them.'
                      : 'No captures yet.'}
              </div>
            )}
            {groups.map((g) =>
              g.items.length ? (
                <section key={g.key} className="lib-group">
                  {g.title && (
                    <header className="lib-group-head">
                      {g.title} <span>{g.items.length}</span>
                    </header>
                  )}
                  <div className="lib-items">
                    {g.items.map((a) => (
                      <LibraryItem
                        key={a.id}
                        id={a.id}
                        thumb={fileUrl(joinPath(dir, a.thumb))}
                        name={fileStem(a.file)}
                        preset={a.preset?.name ?? null}
                        presetColor={a.preset?.color ?? null}
                        uses={usage.placements.get(a.id) ?? 0}
                        unused={!isAssetUsed(usage, a.id)}
                        onion={onion.get(a.id) ?? null}
                        selected={selected.has(a.id)}
                        capturedAt={a.capturedAt}
                        list={view === 'list'}
                      />
                    ))}
                  </div>
                </section>
              ) : null
            )}
          </div>
          <div className="lib-foot">
            {tabLabel(tab)} · {flat.length} {tab === 'storyboard' ? 'images' : 'frames'} · {onionInTab} onion
            {selection.length > 1 && <span className="lib-foot-sel"> · {selection.length} selected</span>}
          </div>
        </>
      )}
      {tab === 'audio' && <AudioLibrary />}
      {menuElement}
    </div>
  )
}

const LibraryItem = memo(function LibraryItem(p: {
  id: Id
  thumb: string
  name: string
  preset: string | null
  presetColor: string | null
  uses: number
  unused: boolean
  onion: OnionKind | null
  selected: boolean
  capturedAt: string
  list: boolean
}): ReactNode {
  const eye = (
    <button
      className="lib-eye"
      data-eye={p.id}
      title={p.onion === 'pinned' ? 'Unpin onion skin' : p.onion === 'auto' ? 'In auto onion (last N) – click to pin' : 'Pin as onion skin'}
    >
      <IconEye size={11} />
    </button>
  )
  return (
    <div
      className={cx('lib-item', p.selected && 'selected', p.unused && 'unused', p.onion && `onion-${p.onion}`)}
      data-aid={p.id}
      draggable
      title={`${p.name}${p.preset ? ` · ${p.preset}` : ''} · used ${p.uses}×`}
    >
      <div className="lib-thumb">
        <img src={p.thumb} alt="" loading="lazy" decoding="async" draggable={false} />
        {p.uses > 1 && <span className="lib-uses">×{p.uses}</span>}
        {p.unused && <span className="lib-unused">unused</span>}
        {!p.list && eye}
      </div>
      <div className="lib-label">
        <span className="lib-name">{p.name}</span>
        {p.preset && (
          <span className="lib-preset" style={{ color: p.presetColor ?? undefined }}>
            {p.list ? p.preset : presetShort(p.preset)}
          </span>
        )}
        {p.list && <span className="lib-time dim">{new Date(p.capturedAt).toLocaleTimeString()}</span>}
        {p.list && eye}
      </div>
    </div>
  )
})
