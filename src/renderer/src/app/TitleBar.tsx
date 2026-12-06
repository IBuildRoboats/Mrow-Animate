import { useState, type ReactNode } from 'react'
import { renameProject } from '@/state/editOps'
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
        <ProjectName name={project.name} />
        <span className="dim"> · {shot.name}</span>
        <span className="dim titlebar-save">{saving ? 'saving…' : dirty ? 'unsaved' : 'saved'}</span>
      </div>
      <div className="titlebar-right">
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
        <Button size="md" onClick={() => useUiStore.getState().set({ exportOpen: true })} title="Export video, image sequence or per-track files (Ctrl+E)">
          Export…
        </Button>
        <Button
          size="md"
          variant="ghost"
          title="Save and go back to the home screen"
          onClick={async () => {
            await saveNow()
            close()
          }}
        >
          Home
        </Button>
      </div>
    </header>
  )
}

/** Project name; double-click to rename (Enter saves, Esc cancels). */
function ProjectName(props: { name: string }): ReactNode {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(props.name)
  if (editing)
    return (
      <input
        className="titlebar-name-input"
        autoFocus
        value={draft}
        maxLength={120}
        size={Math.max(8, draft.length + 1)}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          renameProject(draft)
          setEditing(false)
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Enter') e.currentTarget.blur()
          else if (e.key === 'Escape') {
            setDraft(props.name)
            setEditing(false)
          }
        }}
      />
    )
  return (
    <b
      className="titlebar-name"
      title="Double-click to rename"
      onDoubleClick={() => {
        setDraft(props.name)
        setEditing(true)
      }}
    >
      {props.name}
    </b>
  )
}
