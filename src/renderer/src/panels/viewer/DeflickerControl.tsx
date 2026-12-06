/** Deflicker toggle + strength in the viewer toolbar (sits in the Peaking / Histogram group). */
import { useMemo, type ReactNode } from 'react'
import { DEFLICKER_STRENGTHS, defaultDeflicker } from '@shared/deflicker'
import { Button, Select } from '@/ui/primitives'
import { useProjectStore } from '@/state/projectStore'
import { updateDeflicker } from '@/state/actions'
import { pendingLumaCount } from '@/lib/frameLuma'
import { IconDeflicker } from './icons'

/** Deflicker on/off + strength for frame view / playback (stored in the project session). */
export function DeflickerControl(): ReactNode {
  const df = useProjectStore((s) => s.project?.session.deflicker) ?? defaultDeflicker()
  const assets = useProjectStore((s) => s.project?.assets)
  const measuring = useMemo(() => (df.enabled && assets ? pendingLumaCount({ assets }) : 0), [df.enabled, assets])
  return (
    <>
      <Button
        size="sm"
        active={df.enabled}
        onClick={() => updateDeflicker({ enabled: !df.enabled })}
        title={
          'Deflicker: evens out small frame-to-frame exposure changes in frame view and playback ' +
          '(live view stays as the camera sees it). Export has its own "Reduce flicker" option.' +
          (measuring
            ? `
Measuring ${measuring} frame${measuring === 1 ? '' : 's'}…`
            : '')
        }
      >
        <IconDeflicker /> <span className="vt-text">Deflicker</span>
        {measuring > 0 && <span className="vt-busy" />}
      </Button>
      {df.enabled && (
        <Select
          className="vt-df-strength"
          value={String(df.radius)}
          options={DEFLICKER_STRENGTHS.map((o) => ({
            value: String(o.value),
            label: o.label
          }))}
          onChange={(v) => updateDeflicker({ radius: Number(v) })}
        />
      )}
    </>
  )
}
