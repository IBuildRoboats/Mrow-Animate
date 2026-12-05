import type { ReactNode } from 'react'
import { useProject, useActiveShot } from '@/state/selectors'
import { useProjectStore, saveNow } from '@/state/projectStore'
import { setFps } from '@/state/actions'
import { Select, Button } from '@/ui/primitives'
import { CameraStatus } from '@/panels/camera/CameraStatus'

const FPS_OPTIONS = [6, 8, 10, 12, 15, 24, 25, 30].map((f) => ({ value: String(f), label: `${f} fps` }))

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
        <CameraStatus />
        <Select
          value={String(project.fps)}
          options={FPS_OPTIONS.some((o) => o.value === String(project.fps)) ? FPS_OPTIONS : [...FPS_OPTIONS, { value: String(project.fps), label: `${project.fps} fps` }]}
          onChange={(v) => setFps(Number(v))}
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
