/**
 * Library › Test: the project's test shots (capture style "Test shot"), newest first. They live in `.mrow/tests/`
 * and in session.testShots, never on the timeline. Click = show in the viewer; right-click = delete.
 */
import { useMemo, type ReactNode } from 'react'
import type { FrameAsset, Id } from '@shared/project'
import { fileUrl, joinPath } from '@shared/ipc'
import { Button, cx } from '@/ui/primitives'
import { absPath, useProjectStore } from '@/state/projectStore'
import { toast, useUiStore } from '@/state/uiStore'
import { deleteTestShots } from '@/state/capture'
import { useContextMenu } from '@/panels/timeline/ContextMenu'

const EMPTY: FrameAsset[] = []

/** "14:05:09", with the date in front when it isn't today. */
export function testShotTime(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const time = d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  return d.toDateString() === now.toDateString() ? time : `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} ${time}`
}

/** Newest first (ties: later in the list = newer, since shots are appended). */
export function testShotsNewestFirst(shots: readonly FrameAsset[]): FrameAsset[] {
  return shots
    .map((s, i) => ({ s, i }))
    .sort((a, b) => b.s.capturedAt.localeCompare(a.s.capturedAt) || b.i - a.i)
    .map((x) => x.s)
}

export function TestShotsTab(props: { list: boolean; aspect: string }): ReactNode {
  const dir = useProjectStore((s) => s.dir) ?? ''
  const shots = useProjectStore((s) => s.project?.session.testShots ?? EMPTY)
  const previewId = useUiStore((s) => s.previewAssetId)
  const viewMode = useUiStore((s) => s.viewMode)
  const { open: openMenu, element: menuElement } = useContextMenu()
  const items = useMemo(() => testShotsNewestFirst(shots), [shots])
  const shown = viewMode === 'frame' ? previewId : null

  const preview = (id: Id): void => useUiStore.getState().set({ previewAssetId: id, viewMode: 'frame' })

  const removeAll = async (): Promise<void> => {
    if (!items.length) return
    if (!window.confirm(`Delete all ${items.length} test shot${items.length === 1 ? '' : 's'}?\n\nTheir files in .mrow/tests are deleted.`)) return
    const n = await deleteTestShots(items.map((t) => t.id))
    if (n) toast(`Deleted ${n} test shot${n === 1 ? '' : 's'}`)
  }

  const onMenu = (t: FrameAsset, e: React.MouseEvent): void => {
    openMenu(e, [
      { heading: `Test shot · ${testShotTime(t.capturedAt)}` },
      { label: 'Show in viewer', onSelect: () => preview(t.id) },
      { label: 'Reveal in Explorer', onSelect: () => void window.mrow.fs.reveal(absPath(t.file)) },
      { separator: true },
      {
        label: 'Delete test shot',
        danger: true,
        onSelect: () => void deleteTestShots([t.id]).then((n) => n && toast('Test shot deleted'))
      },
      { label: 'Delete all test shots…', danger: true, onSelect: () => void removeAll() }
    ])
  }

  const byId = (e: React.SyntheticEvent): FrameAsset | undefined => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-tid]')?.dataset.tid
    return id ? shots.find((t) => t.id === id) : undefined
  }

  return (
    <>
      <div className="lib-tools lib-tests-tools">
        <span className="dim">Not part of the project · newest first</span>
        <Button size="sm" variant="ghost" disabled={!items.length} onClick={() => void removeAll()}>
          Delete all
        </Button>
      </div>
      <div
        className={cx('lib-scroll', props.list && 'list')}
        style={{ ['--aspect' as string]: props.aspect }}
        onClick={(e) => {
          const t = byId(e)
          if (t) preview(t.id)
        }}
        onContextMenu={(e) => {
          const t = byId(e)
          if (t) onMenu(t, e)
        }}
      >
        {items.length === 0 ? (
          <div className="lib-empty">
            No test shots. Pick <b>Test shot</b> in the drop-down next to CAPTURE, then capture: test shots land here and
            never on the timeline.
          </div>
        ) : (
          <div className="lib-items">
            {items.map((t) => (
              <div
                key={t.id}
                className={cx('lib-item', 'lib-test', shown === t.id && 'selected')}
                data-tid={t.id}
                title={`Test shot · ${new Date(t.capturedAt).toLocaleString()}${t.preset ? ` · ${t.preset.name}` : ''}`}
              >
                <div className="lib-thumb">
                  <img src={fileUrl(joinPath(dir, t.thumb))} alt="" loading="lazy" decoding="async" draggable={false} />
                </div>
                <div className="lib-label">
                  <span className="lib-name">{testShotTime(t.capturedAt)}</span>
                  {/* Grid cells are too narrow for the time and the preset: the preset is in the tooltip there. */}
                  {props.list && t.preset && (
                    <span className="lib-preset" style={{ color: t.preset.color }}>
                      {t.preset.name}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="lib-foot">
        Test · {items.length} test shot{items.length === 1 ? '' : 's'}
      </div>
      {menuElement}
    </>
  )
}
