import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useProjectStore } from '@/state/projectStore'
import { StartScreen } from './StartScreen'
import { Editor } from './Editor'
import { runDevScript } from './devAutomation'
import { initLiveViewIdle } from '@/camera/liveViewIdle'
import { initUnusedNames } from '@/state/unusedNames'
import { initFrameLuma } from '@/lib/frameLuma'

if (window.mrow.dev) void runDevScript()

export function App(): ReactNode {
  const name = useProjectStore((s) => s.project?.name)
  // Live view inactivity shutoff: app-wide, so a pause survives closing / opening projects.
  useEffect(() => initLiveViewIdle(), [])
  // Captured files: F… while used, U… while unused (app-wide, follows whichever project is open).
  useEffect(() => initUnusedNames(), [])
  // Deflicker: measure each frame's brightness once, in the background (app-wide).
  useEffect(() => initFrameLuma(), [])
  useEffect(() => {
    window.mrow.window.setTitle(name ? `${name} — Mrow Animate` : 'Mrow Animate')
  }, [name])
  return name ? <Editor /> : <StartScreen />
}
