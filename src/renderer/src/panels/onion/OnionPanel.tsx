/** Right-column Onion Skin panel: source frames, pins, strength, mode, smart average, layer list. */
import { useMemo, type ReactNode } from 'react'
import type { OnionMode, Project } from '@shared/project'
import { fileUrl } from '@shared/ipc'
import { useProject, onionLayers, type OnionLayer } from '@/state/selectors'
import { updateOnion, togglePinnedOnion } from '@/state/actions'
import { absPath } from '@/state/projectStore'
import { Panel, Row, Segmented, Select, Slider, Toggle, Button } from '@/ui/primitives'
import './onion.css'

const FRAME_OPTIONS = [
  { value: '0', label: 'Off' },
  ...Array.from({ length: 10 }, (_, i) => ({ value: String(i + 1), label: i === 0 ? 'Last frame' : `Last ${i + 1} frames` }))
]

const MODE_OPTIONS: { value: OnionMode; label: string; title: string }[] = [
  { value: 'blend', label: 'Blend', title: 'Blend onion frames over live at the chosen strength' },
  { value: 'flip', label: 'Flip', title: 'Plain live view; hold F or Numpad . to flip through onion frames' },
  { value: 'difference', label: 'Diff', title: 'Show what changed between live and onion (spot bumped props)' },
  { value: 'tint', label: 'Tint', title: 'Tint each onion frame with its track color' }
]

/** Layers to list even when onion is disabled (shown dimmed). */
function listedLayers(p: Project): OnionLayer[] {
  if (p.session.onion.enabled) return onionLayers(p)
  return onionLayers({ ...p, session: { ...p.session, onion: { ...p.session.onion, enabled: true } } })
}

export function OnionPanel(): ReactNode {
  const project = useProject()
  const o = project.session.onion
  const layers = useMemo(() => listedLayers(project), [project])

  return (
    <Panel
      title="Onion Skin"
      collapsible
      right={<Toggle checked={o.enabled} onChange={(v) => updateOnion({ enabled: v })} title="Onion skin on/off (O)" />}
    >
      <div className={o.enabled ? undefined : 'onion-off'}>
        <Row label="Frames">
          <Select
            value={String(Math.min(10, o.lastN))}
            options={FRAME_OPTIONS}
            onChange={(v) => updateOnion({ lastN: Number(v) })}
            className="onion-grow"
          />
        </Row>
        <Row label="Pinned">
          <span className="onion-count">{o.pinned.length === 0 ? 'none' : `${o.pinned.length} frame${o.pinned.length === 1 ? '' : 's'}`}</span>
          <Button size="sm" variant="ghost" disabled={!o.pinned.length} onClick={() => updateOnion({ pinned: [] })}>
            Clear pins
          </Button>
        </Row>
        <Row label="Strength">
          <Slider
            value={o.strength}
            min={0}
            max={1}
            step={0.01}
            onChange={(v) => updateOnion({ strength: v })}
            format={(v) => `${Math.round(v * 100)}%`}
          />
        </Row>
        <Row label="Mode">
          <Segmented size="sm" value={o.mode} options={MODE_OPTIONS} onChange={(v) => updateOnion({ mode: v })} />
        </Row>
        <Row label="Smart avg">
          <Toggle
            checked={o.smartAverage}
            onChange={(v) => updateOnion({ smartAverage: v })}
            title="Frames merge into one layer; details that appear in only one frame stay visible instead of averaging away"
          />
          <span className="onion-hint">keeps single-frame details visible</span>
        </Row>
        <div className="onion-layers">
          {layers.length === 0 ? (
            <div className="onion-empty">No onion frames yet. Pin frames from the timeline or library.</div>
          ) : (
            layers.map((l) => <LayerThumb key={`${l.source}:${l.assetId}`} project={project} layer={l} />)
          )}
        </div>
      </div>
    </Panel>
  )
}

function LayerThumb(props: { project: Project; layer: OnionLayer }): ReactNode {
  const { project, layer } = props
  const asset = project.assets[layer.assetId]
  if (!asset) return null
  const label = layer.source === 'auto' ? (layer.order === 0 ? 'prev' : `-${layer.order + 1}`) : 'pin'
  return (
    <div className={`onion-thumb ${layer.source}`} style={{ borderColor: layer.color }} title={asset.file}>
      <img src={fileUrl(absPath(asset.thumb))} alt="" draggable={false} />
      <span className="onion-thumb-tag" style={{ background: layer.color }}>
        {label}
      </span>
      {layer.source === 'pinned' && (
        <button className="onion-thumb-x" title="Unpin" onClick={() => togglePinnedOnion(layer.assetId)}>
          ×
        </button>
      )}
    </div>
  )
}
