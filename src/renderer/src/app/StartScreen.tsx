import { useEffect, useState, type ReactNode } from 'react'
import { Button } from '@/ui/primitives'
import { useProjectStore } from '@/state/projectStore'
import type { OpenedProject } from '@shared/ipc'
import './app.css'

export function StartScreen(): ReactNode {
  const [recent, setRecent] = useState<string[]>([])
  const [name, setName] = useState('My Animation')
  const [error, setError] = useState<string | null>(null)
  const load = useProjectStore((s) => s.load)

  useEffect(() => {
    void window.mrow.project.recent().then(setRecent)
  }, [])

  const opened = (r: OpenedProject | null): void => {
    if (r) load(r.dir, r.project)
  }
  const guard = async (fn: () => Promise<void>): Promise<void> => {
    try {
      setError(null)
      await fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="start">
      <div className="start-card">
        <div className="start-logo">
          <span className="start-mark">◐</span> Mrow Animate
        </div>
        <div className="start-sub">Stop-motion capture studio</div>

        <div className="start-section">New project</div>
        <div className="start-new">
          <input autoFocus value={name} onFocus={(e) => e.currentTarget.select()} onChange={(e) => setName(e.target.value)} placeholder="Project name" />
          <Button variant="primary" onClick={() => guard(async () => opened(await window.mrow.project.create(name)))}>
            Create…
          </Button>
        </div>

        <div className="start-section">
          Open
          <Button size="sm" variant="ghost" onClick={() => guard(async () => opened(await window.mrow.project.openDialog()))}>
            Browse…
          </Button>
        </div>
        <div className="start-recent">
          {recent.length === 0 && <div className="dim">No recent projects</div>}
          {recent.map((d) => (
            <button key={d} onClick={() => guard(async () => opened(await window.mrow.project.open(d)))}>
              <span className="start-recent-name">{d.split(/[\\/]/).pop()}</span>
              <span className="dim">{d}</span>
            </button>
          ))}
        </div>
        {error && <div className="start-error">{error}</div>}
      </div>
    </div>
  )
}
