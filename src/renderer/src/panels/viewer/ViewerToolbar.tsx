/** Strip above the viewer: view mode, guides, split lines, onion, camera zoom, peaking, histogram. */
import { useMemo, type ReactNode } from 'react'
import { useProject, onionLayers, activeShot } from '@/state/selectors'
import { updateGuides, updateOnion } from '@/state/actions'
import { useUiStore, type ViewMode } from '@/state/uiStore'
import { useCameraStore } from '@/state/cameraStore'
import { cameraActions } from '@/camera/manager'
import { Button, Segmented, Select, cx } from '@/ui/primitives'
import { useViewerStore } from './viewerStore'
import { splitReadout } from './scene'
import { splitScopeLabel, useSplitContext } from '@/state/splitContext'
import { IconEye, IconGrid, IconHistogram, IconPeaking, IconSafe, IconSplit, IconThirds } from './icons'
import './viewer.css'

const ASPECTS: { value: string; label: string }[] = [
  { value: 'off', label: 'Mask: off' },
  { value: '1.33', label: '4:3' },
  { value: '1.78', label: '16:9' },
  { value: '1.85', label: '1.85' },
  { value: '2', label: '2:1' },
  { value: '2.39', label: '2.39' }
]

const VIEW_OPTIONS: { value: ViewMode; label: string; title: string }[] = [
  { value: 'live', label: 'Live', title: 'Live camera with onion skin' },
  { value: 'frame', label: 'Frame', title: 'Frame under the playhead (stitched when the shot has split lines)' },
  { value: 'toggle', label: 'Toggle', title: 'Alternate live and the last frame (T)' }
]

export function ViewerToolbar(): ReactNode {
  const project = useProject()
  const ui = useUiStore()
  const connected = useCameraStore((s) => s.connected)
  const lvZoom = useCameraStore((s) => s.lvZoom)
  const lvZoomCenter = useCameraStore((s) => s.lvZoomCenter)
  const zoomPick = useViewerStore((s) => s.zoomPick)
  const setViewer = useViewerStore((s) => s.set)
  const g = project.session.guides
  const onion = project.session.onion
  const shot = activeShot(project)
  const splitCtx = useSplitContext()
  const layerCount = useMemo(() => onionLayers(project).length, [project])
  const zoomCaps = connected?.caps.liveViewZoom ?? []

  const setZoom = (z: number): void => {
    if (z === 1) {
      setViewer({ zoomPick: null })
      void cameraActions.setZoom(1)
    } else if (lvZoom > 1) {
      // Already zoomed: change magnification around the current center.
      void cameraActions.setZoom(z, lvZoomCenter)
    } else {
      // At fit: next click on the image picks the zoom center.
      setViewer({ zoomPick: zoomPick === z ? null : z })
      if (ui.viewMode !== 'live') ui.set({ viewMode: 'live', previewAssetId: null })
    }
  }
  const zoomValue = zoomPick ?? lvZoom

  return (
    <div className="vt">
      <div className="vt-group">
        <span className="vt-label">View</span>
        <Segmented
          size="sm"
          value={ui.viewMode}
          options={VIEW_OPTIONS}
          onChange={(v) => ui.set({ viewMode: v, previewAssetId: null })}
        />
      </div>

      <div className="vt-group">
        <span className="vt-label">Guides</span>
        <Button size="sm" active={g.thirds} onClick={() => updateGuides({ thirds: !g.thirds })} title="Rule of thirds (G)">
          <IconThirds /> Thirds
        </Button>
        <Button size="sm" active={g.grid} onClick={() => updateGuides({ grid: !g.grid })} title="Grid">
          <IconGrid /> Grid
        </Button>
        <Button
          size="sm"
          active={g.safe}
          onClick={() => updateGuides({ safe: !g.safe, center: !g.safe })}
          title="Action / title safe areas + center cross"
        >
          <IconSafe /> Safe
        </Button>
        <Select
          value={g.aspectMask ? (ASPECTS.find((a) => Math.abs(Number(a.value) - g.aspectMask!) < 0.01)?.value ?? 'off') : 'off'}
          options={ASPECTS}
          onChange={(v) => updateGuides({ aspectMask: v === 'off' ? null : Number(v) })}
        />
      </div>

      <div className="vt-group">
        <span className="vt-label">Split</span>
        <Button
          size="sm"
          active={g.splitLines}
          onClick={() => updateGuides({ splitLines: !g.splitLines })}
          title={`Show split lines and regions (${splitCtx.split.lines.length} line${splitCtx.split.lines.length === 1 ? '' : 's'} on ${splitScopeLabel(splitCtx)})`}
        >
          <IconSplit /> <span className="mono">{splitReadout(shot, splitCtx.split)}</span>
        </Button>
        <Button
          size="sm"
          active={ui.editingSplitLines}
          onClick={() => ui.set({ editingSplitLines: !ui.editingSplitLines })}
          title="Edit split lines: drag handles, Shift snaps to 15°, click a region to assign a track (Shift+L)"
        >
          {ui.editingSplitLines ? 'Editing…' : 'Edit lines'}
        </Button>
      </div>

      <div className="vt-group">
        <span className="vt-label">Onion</span>
        <Button
          size="sm"
          active={onion.enabled}
          onClick={() => updateOnion({ enabled: !onion.enabled })}
          title="Onion skin on/off (O). Hold F or Numpad . to flip through onion frames"
        >
          <IconEye /> <span className="mono">{onion.enabled ? layerCount : 'off'}</span>
        </Button>
      </div>

      <div className="vt-group">
        <span className="vt-label">Zoom</span>
        <div className="ui-seg s-sm">
          {[1, 5, 10].map((z) => (
            <button
              key={z}
              className={cx(zoomValue === z && 'active')}
              disabled={z !== 1 && (!connected || !zoomCaps.includes(z))}
              title={
                z === 1
                  ? 'Full frame'
                  : !connected || !zoomCaps.includes(z)
                    ? 'Camera-side zoom not supported by this camera'
                    : lvZoom > 1
                      ? `Camera zoom ${z}×`
                      : `Camera zoom ${z}×: click the image where to zoom`
              }
              onClick={() => setZoom(z)}
            >
              {z === 1 ? 'Fit' : `${z}×`}
            </button>
          ))}
        </div>
      </div>

      <div className="vt-group">
        <Button size="sm" active={ui.peaking} onClick={() => ui.set({ peaking: !ui.peaking })} title="Focus peaking (P)">
          <IconPeaking /> Peaking
        </Button>
        <Button size="sm" active={ui.histogram} onClick={() => ui.set({ histogram: !ui.histogram })} title="Histogram">
          <IconHistogram /> Histogram
        </Button>
      </div>
    </div>
  )
}
