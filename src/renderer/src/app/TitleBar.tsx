import type { ReactNode } from 'react'
import { useProject, useActiveShot } from '@/state/selectors'
import { useProjectStore, saveNow } from '@/state/projectStore'
import { setFps } from '@/state/actions'
import { NumberCombo, Button } from '@/ui/primitives'
import { CameraStatus } from '@/panels/camera/CameraStatus'
import { useUiStore } from '@/state/uiStore'

const FPS_PRESETS = [6, 8, 10, 12, 15, 24, 25, 30, 48, 50, 60]

export function TitleBar(): ReactNode {
  const project = useProject()
  const shot = useActiveShot()
  const { saving, dirty, close } = useProjectStore()

  return (
    <header className="titlebar">
      <div className="titlebar-brand">
        <span className="start-mark">◐</span> Mrow Animate
      </div>
      <div className="titlebar-project">
        <b>{project.name}</b>
        <span className="dim"> · {shot.name}</span>
        <span className="dim titlebar-save">{saving ? 'saving…' : dirty ? 'unsaved' : 'saved'}</span>
      </div>
      <div className="titlebar-right">
        <Button size="sm" onClick={() => useUiStore.getState().set({ exportOpen: true })} title="Export video, image sequence or per-track files (Ctrl+E)">
          Export…
        </Button>
        <CameraStatus />
        <NumberCombo
          value={project.fps}
          options={FPS_PRESETS}
          min={1}
          max={120}
          suffix="fps"
          onChange={setFps}
          title="Frame rate: type any value (1–120) or pick one. Timing stays in sync (holds are rescaled)."
        />
        <Button
          size="sm"
          variant="ghost"
          title="Close project"
          onClick={async () => {
            await saveNow()
            close()
          }}
        >
          Close
        </Button>
      </div>
    </header>
  )
}
