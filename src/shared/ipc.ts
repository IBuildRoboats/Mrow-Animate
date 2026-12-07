import type { Project } from './project'
import type { EncodeJob } from './exporting'

/** Custom protocol that serves local files to the renderer: `mrow-file:///D:/path/to/file.jpg`. */
export const FILE_PROTOCOL = 'mrow-file'

export function fileUrl(absPath: string): string {
  const p = absPath.replace(/\\/g, '/')
  return `${FILE_PROTOCOL}:///${encodeURI(p.startsWith('/') ? p.slice(1) : p).replace(/#/g, '%23').replace(/\?/g, '%3F')}`
}

export interface OpenedProject {
  /** Absolute project folder. */
  dir: string
  project: Project
}

export type AudioImportResult =
  | {
      ok: true
      /** Project-relative path of the playable copy (under Audio/). */
      file: string
      /** Duration reported by ffmpeg, seconds (the renderer replaces it with the decoded length). */
      duration: number
      /** Converted to WAV (video container or a codec Chromium can't play). */
      transcoded: boolean
    }
  | { ok: false; error: string }

export interface BridgeConnection {
  port: number
  token: string
}

export interface BridgeStatus {
  state: 'starting' | 'ready' | 'stopped' | 'error' | 'missing'
  message?: string
  connection?: BridgeConnection
}

export type RenameResult = 'ok' | 'missing' | 'exists'

/** 'raw': developed from the sensor data (LibRaw); 'embedded': the camera's full-size JPEG inside the RAW file. */
export type RawDevelopSource = 'raw' | 'embedded'

export type RawDevelopResult =
  | {
      ok: true
      source: RawDevelopSource
      /** Size of the written image. */
      width: number
      height: number
      /** Reused from an earlier export (the original hasn't changed). */
      cached: boolean
      /** Why LibRaw wasn't used, for an embedded fallback. */
      note?: string
    }
  | { ok: false; error: string }

/** API exposed on `window.mrow` by the preload script. */
export interface MrowApi {
  project: {
    /** Shows a folder picker, creates a new project folder inside it. Null if cancelled. */
    create(name: string): Promise<OpenedProject | null>
    /** Shows a folder picker for an existing project. Null if cancelled. */
    openDialog(): Promise<OpenedProject | null>
    open(dir: string): Promise<OpenedProject>
    save(dir: string, project: Project): Promise<void>
    recent(): Promise<string[]>
  }
  fs: {
    /** Writes bytes to an absolute path (creating parent dirs). */
    writeFile(absPath: string, data: ArrayBuffer): Promise<void>
    ensureDir(absPath: string): Promise<void>
    /** Copies a file into the project folder under `subdir`; returns the new relative path. */
    importFile(projectDir: string, srcAbs: string, subdir: string): Promise<string>
    exists(absPath: string): Promise<boolean>
    /** Opens the folder in Explorer/Finder. */
    reveal(absPath: string): Promise<void>
    /**
     * Renames a file inside the project folder (both paths relative to it). Never overwrites: 'exists' when the
     * target is already there, 'missing' when the source isn't. Rejects paths that leave the project folder.
     */
    rename(projectDir: string, fromRel: string, toRel: string): Promise<RenameResult>
    /**
     * Deletes files inside the project's `.mrow/` folder (paths relative to the project; missing files are fine).
     * Limited to `.mrow/` so a bad path can never delete captured frames (used for test shots).
     */
    removeScratch(projectDir: string, rels: string[]): Promise<void>
    /** Absolute path of a File dropped from Explorer ('' if it has none). */
    pathForFile(file: File): string
  }
  audio: {
    /** Copies (or converts to WAV) a sound / video file into the project's Audio/ folder. */
    import(projectDir: string, srcAbs: string): Promise<AudioImportResult>
    /** Converts an imported file the renderer couldn't decode to WAV, replacing it. */
    transcode(projectDir: string, file: string): Promise<AudioImportResult>
  }
  dialog: {
    pickFiles(opts: { title: string; filters: { name: string; extensions: string[] }[]; multi: boolean }): Promise<string[]>
  }
  export: {
    /** Save dialog for a video file. Null if cancelled. */
    pickFile(opts: { title: string; defaultPath: string; ext: string; name: string }): Promise<string | null>
    /** Folder picker for image sequences. Null if cancelled. */
    pickFolder(opts: { title: string; defaultPath: string }): Promise<string | null>
    /** Starts an ffmpeg encode; returns a job id. */
    begin(job: EncodeJob): Promise<number>
    /** Sends one top-down RGBA frame, written `repeat` times (holds). */
    frame(id: number, rgba: Uint8Array, repeat: number): Promise<void>
    /** Finishes the file(s); rejects with ffmpeg's error if encoding failed. */
    end(id: number): Promise<void>
    /** Stops and deletes what was written. */
    cancel(id: number): Promise<void>
  }
  raw: {
    /**
     * Develops a RAW original to a full-size 8-bit JPEG at `outAbs` (camera white balance, tones matched to the
     * camera's JPEG), falling back to the RAW's embedded JPEG. Reuses `outAbs` while the original is unchanged.
     */
    develop(inAbs: string, outAbs: string): Promise<RawDevelopResult>
  }
  bridge: {
    status(): Promise<BridgeStatus>
    restart(): Promise<BridgeStatus>
    onStatus(cb: (s: BridgeStatus) => void): () => void
  }
  window: {
    /** Window buttons, text editing (focused input), page zoom, reload / dev tools: see WindowCommand. */
    command(cmd: WindowCommand): void
    state(): Promise<WindowState | null>
    /** Maximize / full-screen changes. Returns an unsubscribe function. */
    onState(cb: (s: WindowState) => void): () => void
  }
  /** Dev automation (only present when MROW_DEV_SCRIPT is set). */
  dev?: {
    script: string
    createProject(parentDir: string, name: string): Promise<OpenedProject>
    screenshot(path: string): Promise<void>
    mouseDrag(from: { x: number; y: number }, to: { x: number; y: number }, steps?: number): Promise<void>
    log(msg: string): void
    quit(): void
  }
}

/** Joins path segments with forward slashes (works on Windows for Node fs too). */
export function joinPath(...parts: string[]): string {
  return parts
    .filter(Boolean)
    .map((p, i) => (i === 0 ? p.replace(/[\\/]+$/, '') : p.replace(/^[\\/]+|[\\/]+$/g, '')))
    .join('/')
    .replace(/\\/g, '/')
}

export type WindowCommand =
  | 'minimize'
  | 'maximize'
  | 'fullScreen'
  | 'close'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'selectAll'
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'reload'
  | 'devTools'

export interface WindowState {
  maximized: boolean
  fullScreen: boolean
  /** App version (package.json). */
  version: string
}
