/** Export dialog: video (MP4 / ProRes), image sequence (PNG / JPEG), per-track for Premiere. */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { joinPath } from '@shared/ipc'
import { formatTimecode, useProject } from '@/state/selectors'
import { getProjectDir } from '@/state/projectStore'
import { useUiStore, toast } from '@/state/uiStore'
import { Button, Segmented, Select, cx } from '@/ui/primitives'
import { buildPlan, laneCount, planLength } from './plan'
import { exportAudioMix, firstAsset, isRawAsset, outputSize, runExport, type ExportMode, type ExportOptions, type ExportProgress, type ExportQuality } from './runExport'
import { DEFLICKER_STRENGTHS, defaultDeflicker } from '@shared/deflicker'
import './export.css'

const MODES: { value: ExportMode; label: string; title: string }[] = [
  { value: 'video', label: 'Video', title: 'One movie file of the whole cut' },
  { value: 'images', label: 'Image sequence', title: 'One image per frame (holds repeated)' },
  { value: 'tracks', label: 'Per-track (Premiere)', title: 'A transparent image sequence + matte for each track' }
]

const QUALITY: { value: ExportQuality; label: string }[] = [
  { value: 'high', label: 'High' },
  { value: 'standard', label: 'Standard' },
  { value: 'small', label: 'Smaller file' }
]

const safeName = (s: string): string => s.replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ').trim() || 'Export'

type Phase = { kind: 'idle' } | { kind: 'running'; progress: ExportProgress; t0: number } | { kind: 'done'; outputs: string[] } | { kind: 'error'; message: string }

export function ExportDialog(): ReactNode {
  const open = useUiStore((s) => s.exportOpen)
  if (!open) return null
  return <ExportDialogBody close={() => useUiStore.getState().set({ exportOpen: false })} />
}

function ExportDialogBody(props: { close: () => void }): ReactNode {
  const p = useProject()
  const activeShotIndex = Math.max(0, p.shots.findIndex((s) => s.id === p.session.activeShotId))
  const [mode, setMode] = useState<ExportMode>('video')
  const [videoFormat, setVideoFormat] = useState<'mp4' | 'prores'>('mp4')
  const [imageFormat, setImageFormat] = useState<'png' | 'jpeg'>('png')
  const [size, setSize] = useState<string>('1920')
  const [quality, setQuality] = useState<ExportQuality>('high')
  const [rangeKind, setRangeKind] = useState<'project' | 'shot'>('project')
  // Defaults to the viewer's deflicker state (and strength).
  const viewDf = p.session.deflicker ?? defaultDeflicker()
  const [deflicker, setDeflicker] = useState(viewDf.enabled)
  const [outByMode, setOutByMode] = useState<Partial<Record<ExportMode, string>>>({})
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  /** Which RAW frames couldn't be developed (from the last run). */
  const [notice, setNotice] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)

  const range = rangeKind === 'shot' ? { shotIndex: activeShotIndex } : {}
  const steps = useMemo(() => buildPlan(p, range), [p, rangeKind, activeShotIndex]) // eslint-disable-line react-hooks/exhaustive-deps
  const frames = planLength(steps)
  const lanes = laneCount(p, range)
  const audioClips = useMemo(() => exportAudioMix(p, range, frames).inputs.length, [p, rangeKind, activeShotIndex, frames]) // eslint-disable-line react-hooks/exhaustive-deps
  const sizeValue: 'source' | number = size === 'source' ? 'source' : Number(size)
  const dims = outputSize(p, steps, sizeValue)
  const src = firstAsset(p, steps)
  const hasRaw = steps.some((s) => s.lanes.some((id) => id && p.assets[id] && isRawAsset(p.assets[id])))
  const empty = !src

  const baseName = safeName(rangeKind === 'shot' ? `${p.name} - ${p.shots[activeShotIndex]?.name ?? 'Shot'}` : p.name)
  const exportsDir = joinPath(getProjectDir(), 'Exports')
  const ext = videoFormat === 'mp4' ? 'mp4' : 'mov'
  const defaultOut =
    mode === 'video' ? joinPath(exportsDir, `${baseName}.${ext}`) : joinPath(exportsDir, mode === 'images' ? `${baseName} frames` : `${baseName} tracks`)
  let out = outByMode[mode] ?? defaultOut
  if (mode === 'video') out = out.replace(/\.(mp4|mov)$/i, `.${ext}`)

  const sizeOptions = [
    { value: 'source', label: `Camera size${src ? ` (${outputSize(p, steps, 'source').w} × ${outputSize(p, steps, 'source').h})` : ''}` },
    { value: '3840', label: '4K (3840 wide)' },
    { value: '1920', label: 'HD (1920 wide)' },
    { value: '1280', label: '1280 wide' }
  ]

  // Esc closes while idle.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && phase.kind !== 'running') {
        e.stopPropagation()
        props.close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [phase.kind, props])

  const choose = async (): Promise<void> => {
    const picked =
      mode === 'video'
        ? await window.mrow.export.pickFile({ title: 'Export video', defaultPath: out, ext, name: videoFormat === 'mp4' ? 'MP4 video' : 'QuickTime (ProRes)' })
        : await window.mrow.export.pickFolder({ title: mode === 'images' ? 'Folder for the image sequence' : 'Folder for the track sequences', defaultPath: out })
    if (picked) setOutByMode((m) => ({ ...m, [mode]: picked }))
  }

  const start = async (): Promise<void> => {
    if (mode !== 'video' && (await window.mrow.fs.exists(out))) {
      if (!confirm(`"${out}" already exists. Files with the same names will be overwritten. Continue?`)) return
    }
    const opt: ExportOptions = { mode, videoFormat, imageFormat, size: sizeValue, quality, range, out, name: baseName, deflickerRadius: deflicker ? viewDf.radius : 0 }
    const ctl = new AbortController()
    abort.current = ctl
    setNotice(null)
    setPhase({ kind: 'running', progress: { done: 0, total: mode === 'tracks' ? frames * lanes : frames, label: 'Starting…' }, t0: performance.now() })
    // The time estimate restarts when RAW development hands over to encoding.
    const onProgress = (progress: ExportProgress): void =>
      setPhase((ph) => ({ kind: 'running', progress, t0: ph.kind === 'running' && ph.progress.stage === progress.stage ? ph.t0 : performance.now() }))
    try {
      const outputs = await runExport(p, opt, onProgress, ctl.signal, setNotice)
      setPhase({ kind: 'done', outputs })
    } catch (e) {
      if (e instanceof Error && e.name === 'AbortError') {
        setPhase({ kind: 'idle' })
        toast('Export cancelled')
      } else setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) })
    } finally {
      abort.current = null
    }
  }

  const running = phase.kind === 'running'
  const duration = formatTimecode(frames, p.fps)

  return (
    <div className="ex-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !running && props.close()}>
      <div className="ex-dialog" role="dialog" aria-label="Export">
        <div className="ex-head">
          <b>Export</b>
          <span className="dim">
            {frames} frame{frames === 1 ? '' : 's'} · {duration} at {p.fps} fps
          </span>
        </div>

        <fieldset className="ex-body" disabled={running}>
          <Segmented value={mode} options={MODES} onChange={(v) => setMode(v)} />

          <div className="ex-grid">
            <span className="ex-label">Range</span>
            <Segmented
              size="sm"
              value={rangeKind}
              options={[
                { value: 'project', label: 'Whole project' },
                { value: 'shot', label: p.shots[activeShotIndex]?.name ?? 'Current shot' }
              ]}
              onChange={(v) => setRangeKind(v)}
            />

            {mode === 'video' && (
              <>
                <span className="ex-label">Format</span>
                <Segmented
                  size="sm"
                  value={videoFormat}
                  options={[
                    { value: 'mp4', label: 'MP4 (H.264)', title: 'Plays everywhere, small files' },
                    { value: 'prores', label: 'MOV (ProRes 422 HQ)', title: 'Editing quality, large files' }
                  ]}
                  onChange={(v) => setVideoFormat(v)}
                />
              </>
            )}
            {mode === 'images' && (
              <>
                <span className="ex-label">Format</span>
                <Segmented
                  size="sm"
                  value={imageFormat}
                  options={[
                    { value: 'png', label: 'PNG', title: 'Lossless' },
                    { value: 'jpeg', label: 'JPEG', title: 'Smaller files' }
                  ]}
                  onChange={(v) => setImageFormat(v)}
                />
              </>
            )}
            {mode === 'tracks' && (
              <>
                <span className="ex-label">Format</span>
                <span className="ex-note">
                  PNG with transparency + a black-and-white matte, for each of {lanes} track{lanes === 1 ? '' : 's'}
                </span>
              </>
            )}

            <span className="ex-label">Size</span>
            <span className="ex-row">
              <Select value={size} options={sizeOptions} onChange={setSize} />
              <span className="dim mono">
                {dims.w} × {dims.h}
              </span>
            </span>

            {((mode === 'video' && videoFormat === 'mp4') || (mode === 'images' && imageFormat === 'jpeg')) && (
              <>
                <span className="ex-label">Quality</span>
                <Segmented size="sm" value={quality} options={QUALITY} onChange={(v) => setQuality(v)} />
              </>
            )}

            <span className="ex-label">Picture</span>
            <label
              className="ex-check"
              title={
                mode === 'tracks'
                  ? 'Evens out frame-to-frame exposure flicker; each track is corrected on its own'
                  : 'Evens out frame-to-frame exposure flicker (like Deflicker in the viewer)'
              }
            >
              <input type="checkbox" checked={deflicker} onChange={(e) => setDeflicker(e.target.checked)} />
              <span>Reduce flicker</span>
              {deflicker && (
                <span className="dim">({DEFLICKER_STRENGTHS.find((o) => o.value === viewDf.radius)?.label ?? `±${viewDf.radius}`}, the viewer's strength)</span>
              )}
            </label>

            <span className="ex-label">{mode === 'video' ? 'File' : 'Folder'}</span>
            <span className="ex-row">
              <span className="ex-path" title={out}>
                {out}
              </span>
              <Button size="sm" onClick={() => void choose()}>
                Choose…
              </Button>
            </span>
          </div>

          {hasRaw && Math.max(dims.w, dims.h) > 1920 && (
            <div className="ex-note">
              RAW frames are developed at full size first (camera white balance, matched to the camera's JPEG look). That takes a
              couple of seconds per frame the first time; later exports reuse them.
            </div>
          )}
          {audioClips > 0 && (
            <div className="ex-note">
              {mode === 'video'
                ? `Sound: ${audioClips} clip${audioClips === 1 ? '' : 's'} from the unmuted audio lanes, mixed to ${videoFormat === 'mp4' ? 'AAC' : 'PCM'} and cut to the video's length.`
                : mode === 'tracks'
                  ? 'Sound: the unmuted audio lanes are mixed into Audio.wav next to the sequences.'
                  : 'Image sequences have no sound (export a video or per-track sequences to get the audio).'}
            </div>
          )}
          {mode === 'tracks' && (
            <div className="ex-note">
              Folders “Track 1”, “Track 1 matte”, … and a README with Premiere steps. Stack Track 1 at the bottom and the others above
              it to get the stitched picture back.
            </div>
          )}
        </fieldset>

        {phase.kind === 'running' && <ProgressBar progress={phase.progress} t0={phase.t0} />}
        {notice && phase.kind !== 'idle' && <div className="ex-warn">{notice}</div>}
        {phase.kind === 'error' && <div className="ex-error">Export failed: {phase.message}</div>}
        {phase.kind === 'done' && (
          <div className="ex-done">
            Exported ✓ <span className="dim">{phase.outputs.length > 1 ? `${phase.outputs.length} sequences` : ''}</span>
          </div>
        )}

        <div className="ex-foot">
          {phase.kind === 'done' ? (
            <>
              <Button onClick={() => void window.mrow.fs.reveal(phase.outputs[0])}>Show in folder</Button>
              <Button variant="primary" onClick={props.close}>
                Close
              </Button>
            </>
          ) : running ? (
            <Button onClick={() => abort.current?.abort()}>Cancel export</Button>
          ) : (
            <>
              <Button onClick={props.close}>Cancel</Button>
              <Button variant="primary" disabled={empty} onClick={() => void start()} title={empty ? 'No frames to export yet' : undefined}>
                Export
              </Button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function ProgressBar(props: { progress: ExportProgress; t0: number }): ReactNode {
  const { done, total, label } = props.progress
  const frac = total ? Math.min(1, done / total) : 0
  const elapsed = (performance.now() - props.t0) / 1000
  const left = done > 0 && frac < 1 ? (elapsed / done) * (total - done) : null
  const fmt = (s: number): string => (s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.max(1, Math.round(s))}s`)
  return (
    <div className="ex-progress">
      <div className={cx('ex-bar')}>
        <i style={{ width: `${frac * 100}%` }} />
      </div>
      <div className="ex-progress-text">
        <span>{label}</span>
        <span className="dim">{left !== null ? `about ${fmt(left)} left` : `${Math.round(frac * 100)}%`}</span>
      </div>
    </div>
  )
}
