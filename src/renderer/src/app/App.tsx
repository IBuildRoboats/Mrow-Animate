import type { ReactNode } from 'react'
import { useEffect } from 'react'
import { useProjectStore } from '@/state/projectStore'
import { StartScreen } from './StartScreen'
import { Editor } from './Editor'
import { runDevScript } from './devAutomation'

if (window.mrow.dev) void runDevScript()

export function App(): ReactNode {
  const name = useProjectStore((s) => s.project?.name)
  useEffect(() => {
    window.mrow.window.setTitle(name ? `${name} — Mrow Animate` : 'Mrow Animate')
  }, [name])
  return name ? <Editor /> : <StartScreen />
}
