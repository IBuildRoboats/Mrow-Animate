import type { ReactNode } from 'react'
import { TitleBar } from './TitleBar'
import { LibraryPanel } from '@/panels/library/LibraryPanel'
import { ViewerToolbar } from '@/panels/viewer/ViewerToolbar'
import { LiveView } from '@/panels/viewer/LiveView'
import { TransportBar } from '@/panels/viewer/TransportBar'
import { CameraPanel } from '@/panels/camera/CameraPanel'
import { FocusPanel } from '@/panels/camera/FocusPanel'
import { OnionPanel } from '@/panels/onion/OnionPanel'
import { Timeline } from '@/panels/timeline/Timeline'
import { useUiStore } from '@/state/uiStore'
import { useHotkey } from './hotkeys'
import { ExportDialog } from '@/export/ExportDialog'
import { undo, redo, saveNow } from '@/state/projectStore'
import '@/audio/audioPlayback'
import './app.css'

/** Studio Classic layout: library | viewer | inspector, timeline across the bottom. */
export function Editor(): ReactNode {
  const toast = useUiStore((s) => s.toast)
  useHotkey('Ctrl+Z', 'Undo', () => undo(), true)
  useHotkey('Ctrl+Shift+Z', 'Redo', () => redo(), true)
  useHotkey('Ctrl+Y', 'Redo', () => redo(), true)
  useHotkey('Ctrl+S', 'Save', () => void saveNow())
  useHotkey('Ctrl+E', 'Export', () => useUiStore.getState().set({ exportOpen: true }))

  return (
    <div className="editor">
      <TitleBar />
      <aside className="editor-left">
        <LibraryPanel />
      </aside>
      <main className="editor-center">
        <ViewerToolbar />
        <div className="editor-viewer">
          <LiveView />
        </div>
        <TransportBar />
      </main>
      <aside className="editor-right">
        <CameraPanel />
        <FocusPanel />
        <OnionPanel />
      </aside>
      <section className="editor-bottom">
        <Timeline />
      </section>
      <ExportDialog />
      {toast && <div className={`toast t-${toast.tone}`}>{toast.text}</div>}
    </div>
  )
}
