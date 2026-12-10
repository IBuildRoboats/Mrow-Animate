/**
 * The menus in the top bar (File, Edit, View, …). Edit this list to add, remove or reorder items.
 *
 * Items that have a keyboard shortcut run that shortcut (`key(...)`), so a menu item always does exactly what its
 * key does, and greys out when nothing on screen handles the key (e.g. timeline items on the home screen).
 */
import type { OpenedProject, WindowCommand, WindowState } from '@shared/ipc'
import { getProject, redo, saveNow, undo, useProjectStore } from '@/state/projectStore'
import { useUiStore, toast } from '@/state/uiStore'
import { updateGuides, updateOnion } from '@/state/actions'
import { DEFAULT_PREFS, usePrefsStore } from '@/state/prefsStore'
import { setTimelineTool, useTimelineTool } from '@/panels/timeline/tools'
import { pickAndImportAudio } from '@/audio/importAudio'
import { isViewerFullscreen } from '@/panels/viewer/viewerFullscreen'
import { comboLabel, hasHotkey, runHotkey } from '../hotkeys'

export type AppMenuItem =
  | {
      label: string
      /** Shown on the right, e.g. "Ctrl+S". */
      shortcut?: string
      run: () => void
      disabled?: boolean
      /** Shows a check mark (on / off settings, the current choice). */
      checked?: boolean
    }
  | { separator: true }
  | { label: string; submenu: AppMenuItem[]; disabled?: boolean }

export interface AppMenu {
  label: string
  items: AppMenuItem[]
}

export interface MenuContext {
  /** Recent project folders, newest first. */
  recent: string[]
  window: WindowState | null
  /** A text field has the keyboard focus (Cut / Copy / Paste / Select All work on it). */
  textFocused: boolean
  /** Opens a Help dialog. */
  showDialog: (d: 'shortcuts' | 'about') => void
}

const SEP = { separator: true } as const

/** A menu item that presses a keyboard shortcut. */
function key(label: string, combo: string, extra?: { checked?: boolean; shortcut?: string }): AppMenuItem {
  return { label, shortcut: extra?.shortcut ?? comboLabel(combo), run: () => void runHotkey(combo), disabled: !hasHotkey(combo), checked: extra?.checked }
}

const win = (cmd: WindowCommand) => (): void => window.mrow.window.command(cmd)

async function guard(what: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn()
  } catch (e) {
    toast(`${what} failed: ${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

/** Saves the open project (if any), then opens another. */
async function switchTo(open: () => Promise<OpenedProject | null>): Promise<void> {
  const r = await open()
  if (!r) return
  if (useProjectStore.getState().project) await saveNow()
  useProjectStore.getState().load(r.dir, r.project)
}

async function closeProject(): Promise<void> {
  await saveNow()
  useProjectStore.getState().close()
}

const folderName = (dir: string): string => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir

export function buildMenus(ctx: MenuContext): AppMenu[] {
  const store = useProjectStore.getState()
  const project = store.project
  const open = !!project
  const ui = useUiStore.getState()
  const lastUndo = store.past[store.past.length - 1]?.label
  const nextRedo = store.future[0]?.label
  const tool = useTimelineTool.getState().tool
  const text = !ctx.textFocused

  return [
    {
      label: 'File',
      items: [
        {
          label: 'New Project…',
          run: () => void guard('New project', closeProject),
          disabled: !open
        },
        { label: 'Open Project…', shortcut: 'Ctrl+O', run: () => void guard('Open', () => switchTo(() => window.mrow.project.openDialog())) },
        {
          label: 'Open Recent',
          disabled: !ctx.recent.length,
          submenu: ctx.recent.slice(0, 10).map((dir) => ({
            label: folderName(dir),
            shortcut: dir.length > 48 ? `…${dir.slice(-46)}` : dir,
            run: () => void guard('Open', () => switchTo(() => window.mrow.project.open(dir)))
          }))
        },
        SEP,
        { label: 'Save', shortcut: 'Ctrl+S', run: () => void saveNow(), disabled: !open },
        { label: 'Close Project', run: () => void guard('Close', closeProject), disabled: !open },
        SEP,
        {
          label: 'Import Audio…',
          disabled: !open,
          run: () =>
            void guard('Import', async () => {
              const added = await pickAndImportAudio()
              if (added.length) {
                useUiStore.getState().set({ libraryTab: 'audio' })
                toast(added.length === 1 ? `Imported ${added[0].name}` : `Imported ${added.length} audio files`)
              }
            })
        },
        key('Export…', 'Ctrl+E'),
        SEP,
        { label: 'Exit', shortcut: 'Alt+F4', run: win('close') }
      ]
    },
    {
      label: 'Edit',
      items: [
        { label: lastUndo ? `Undo ${lastUndo}` : 'Undo', shortcut: 'Ctrl+Z', run: undo, disabled: !lastUndo },
        { label: nextRedo ? `Redo ${nextRedo}` : 'Redo', shortcut: 'Ctrl+Y', run: redo, disabled: !nextRedo },
        SEP,
        { label: 'Cut', shortcut: 'Ctrl+X', run: win('cut'), disabled: text },
        { label: 'Copy', shortcut: 'Ctrl+C', run: win('copy'), disabled: text },
        { label: 'Paste', shortcut: 'Ctrl+V', run: win('paste'), disabled: text },
        { label: 'Select All', shortcut: 'Ctrl+A', run: win('selectAll'), disabled: text },
        SEP,
        key('Delete', 'Delete'),
        key('Ripple Delete', 'Shift+Delete'),
        key('Duplicate Frames', 'Ctrl+D'),
        SEP,
        key('Increase Hold', 'Equal'),
        key('Decrease Hold', 'Minus')
      ]
    },
    {
      label: 'View',
      items: [
        {
          label: 'Live',
          checked: open && ui.viewMode === 'live',
          disabled: !open,
          run: () => useUiStore.getState().set({ viewMode: 'live', previewAssetId: null })
        },
        {
          label: 'Frame (under the playhead)',
          checked: open && ui.viewMode === 'frame',
          disabled: !open,
          run: () => useUiStore.getState().set({ viewMode: 'frame' })
        },
        key('Toggle (live / last frame)', 'T', { checked: open && ui.viewMode === 'toggle' }),
        SEP,
        {
          label: 'Onion Skin',
          shortcut: 'O',
          checked: !!project?.session.onion.enabled,
          disabled: !open,
          run: () => updateOnion({ enabled: !getProject().session.onion.enabled })
        },
        {
          label: 'Rule of Thirds',
          shortcut: 'G',
          checked: !!project?.session.guides.thirds,
          disabled: !open,
          run: () => updateGuides({ thirds: !getProject().session.guides.thirds })
        },
        {
          label: 'Grid',
          checked: !!project?.session.guides.grid,
          disabled: !open,
          run: () => updateGuides({ grid: !getProject().session.guides.grid })
        },
        {
          label: 'Center Mark',
          checked: !!project?.session.guides.center,
          disabled: !open,
          run: () => updateGuides({ center: !getProject().session.guides.center })
        },
        {
          label: 'Safe Areas',
          checked: !!project?.session.guides.safe,
          disabled: !open,
          run: () => updateGuides({ safe: !getProject().session.guides.safe })
        },
        key('Focus Peaking', 'P', { checked: open && ui.peaking }),
        {
          label: 'Histogram',
          checked: open && ui.histogram,
          disabled: !open,
          run: () => useUiStore.getState().set({ histogram: !useUiStore.getState().histogram })
        },
        key('Edit Split Lines', 'Shift+L', { checked: open && ui.editingSplitLines }),
        SEP,
        { label: 'Zoom In', shortcut: 'Ctrl+=', run: win('zoomIn') },
        { label: 'Zoom Out', shortcut: 'Ctrl+-', run: win('zoomOut') },
        { label: 'Actual Size', shortcut: 'Ctrl+0', run: win('zoomReset') },
        SEP,
        key('Full-Screen Viewer', 'Shift+KeyF', { checked: open && isViewerFullscreen() }),
        { label: 'Full Screen', shortcut: 'F11', checked: !!ctx.window?.fullScreen, run: win('fullScreen') }
      ]
    },
    {
      label: 'Playback',
      items: [
        key('Play / Pause', 'Space'),
        key('Short Play', 'Digit0'),
        key('Full-Screen Viewer', 'Shift+KeyF', { checked: open && isViewerFullscreen() }),
        SEP,
        key('Previous Frame', 'ArrowLeft'),
        key('Next Frame', 'ArrowRight'),
        key('Previous Shot', 'Shift+ArrowLeft'),
        key('Next Shot', 'Shift+ArrowRight'),
        key('Go to Start', 'Home'),
        key('Go to End', 'End'),
        SEP,
        key('Set Range In', 'Alt+KeyI'),
        key('Set Range Out', 'Alt+KeyO'),
        key('Clear Range', 'Alt+KeyX')
      ]
    },
    {
      label: 'Tools',
      items: [
        key('Capture Frame', 'Enter'),
        key('Insert Next Capture Before Selected', 'KeyI'),
        SEP,
        key('Select Tool', 'KeyV', { checked: open && tool === 'select' }),
        key('Razor Tool', 'KeyC', { checked: open && tool === 'razor' }),
        key('Slip Tool', 'KeyY', { checked: open && tool === 'slip' }),
        SEP,
        key('Add Marker…', 'M'),
        SEP,
        {
          label: 'Restart Camera Connection',
          run: () =>
            void guard('Restart', async () => {
              await window.mrow.bridge.restart()
              toast('Camera connection restarted')
            })
        }
      ]
    },
    {
      label: 'Window',
      items: [
        { label: 'Minimize', run: win('minimize') },
        { label: ctx.window?.maximized ? 'Restore' : 'Maximize', run: win('maximize') },
        { label: 'Full Screen', shortcut: 'F11', checked: !!ctx.window?.fullScreen, run: win('fullScreen') },
        SEP,
        {
          label: 'Reset Panel Sizes',
          run: () => {
            const { panelLeft, panelRight, panelBottom } = DEFAULT_PREFS
            usePrefsStore.getState().set({ panelLeft, panelRight, panelBottom })
          }
        },
        SEP,
        { label: 'Reload', shortcut: 'Ctrl+R', run: () => void saveNow().finally(win('reload')) },
        { label: 'Developer Tools', shortcut: 'Ctrl+Shift+I', run: win('devTools') }
      ]
    },
    {
      label: 'Help',
      items: [
        { label: 'Keyboard Shortcuts', run: () => ctx.showDialog('shortcuts') },
        SEP,
        { label: 'About Mrow Animate', run: () => ctx.showDialog('about') }
      ]
    }
  ]
}

/** Shortcuts shown in the menus that nothing else handles: registered app-wide by the top bar. */
export const MENU_HOTKEYS: { combo: string; description: string; run: () => void }[] = [
  { combo: 'Ctrl+O', description: 'Open project…', run: () => void guard('Open', () => switchTo(() => window.mrow.project.openDialog())) },
  { combo: 'Ctrl+Equal', description: 'Zoom the app in', run: win('zoomIn') },
  { combo: 'Ctrl+Shift+Equal', description: 'Zoom the app in', run: win('zoomIn') },
  { combo: 'Ctrl+Minus', description: 'Zoom the app out', run: win('zoomOut') },
  { combo: 'Ctrl+Digit0', description: 'Actual size', run: win('zoomReset') },
  { combo: 'F11', description: 'Full screen', run: win('fullScreen') }
]
