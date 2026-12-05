# Mrow Animate — Product Spec

Stop-motion capture and editing app that tethers to a camera, with multi-track "duplicate actor" shots
stitched along angled split lines. UI direction: **Studio Classic** (`mockups/01-studio-classic.png`); expect UI changes.

## Platform
- Windows first; Mac and Linux later.
- Electron + React + TypeScript UI. Camera access lives in a separate **camera bridge** process (.NET 8, `bridge/`)
  so vendor SDK crashes can't take the UI down.
- Project = a folder on disk. Original images in plain subfolders per shot/track, plus `project.mrow.json`.

## Cameras
- Any tethered camera, via one driver per family: Canon EDSDK (first), Nikon SDK, Sony Camera Remote SDK,
  gphoto2 (Mac/Linux), webcam / HDMI capture (UVC), and a Simulated camera for development.
- One capture format per project (RAW, large JPEG, medium JPEG, …). Never saves multiple formats.
- All camera settings reachable: aperture, shutter, ISO, WB up front; the rest in "More settings".
- **Presets**: named full camera setups, stored per project. Every frame shows a bar with the preset name it was shot with.
- **Focus**: click-to-zoom live view (camera-side 5×/10×), focus drive buttons (near/far, 3 step sizes),
  focus peaking, saved focus points.

## Structure
- **Project timeline** = shots placed one after another. Audio, markers and storyboard pins run across the whole project.
- **Shot** = unlimited stacked tracks. Track 1 = main pass; tracks below = duplicate actor/objects.
  - N straight **split lines** at any angle per shot. Lines cut the frame into regions; click a region to assign a track.
    Feather slider (hard → soft). The line is where frames meet — the actor can't cross it.
- **Frames** have a **hold** (frames), with a project default (e.g. shoot on twos).
- **FPS** changeable any time; audio/markers/storyboard keep real-time (seconds) positions, holds are re-timed.
- **Editing**: undo/redo, delete/reorder/duplicate, retake (old frame stays in library), insert capture mid-track,
  copy frames across tracks and shots.
- Shooting order: whole pass then second pass, or alternating T1/T2 per frame (auto-advance toggle).

## Live view & onion skin
- Default onion = last N frames of the current track (N chosen). Plus pin any frame from any track/shot, any number
  (hover button on timeline frames and library thumbnails).
- **Smart average**: all onion frames merge into one layer with one strength slider. Where frames agree (background)
  they don't stack; a pixel that differs from the rest (actor in 1 of 10 frames) is boosted so it stays visible.
- Modes: opacity blend, flip/toggle, difference, color tints.
- Overlays: split lines with region tints, grid / thirds / safe areas / aspect masks, drawing & annotation.

## Library
Folder-style view of every captured image. Tabs: Storyboard, Track 1 (Track 1 of every shot), Track 2, …, All.

## Audio & storyboard
- Multiple audio lanes, waveform, scrubbing, play-from-here.
- **Markers**: thin line at an exact moment, label + color. Visual only.
- **Storyboard pins**: storyboard image at one exact moment (a target pose), thin line + thumbnail.

## Playback
Loop last N + live, play range/shot, composited (stitched) playback, playback hotkeys.

## Export
Stitched video (MP4/ProRes) with audio; image sequence with holds; per-track image sequences + split mattes for Premiere.

## Capture triggers
Customizable keyboard/numpad hotkeys (foot pedals that send keys work too) + on-screen capture button.

## Later
Deflicker, rig removal / clean plate, second-monitor live view, motion control / DMX.

## Build order
1. **Capture core**: camera connect, live view, settings + presets, focus, capture, tracks, onion skin, library, timeline.
2. Split lines + composited playback.
3. Audio, markers, storyboard, export.

---

# Architecture

```
src/shared/        types shared by main + renderer (project model, camera protocol, IPC API)
src/main/          Electron main: window, project folder IO, spawns camera bridge
src/preload/       contextBridge → window.mrow (typed in src/shared/ipc.ts)
src/renderer/src/
  app/             Studio Classic shell layout
  state/           zustand stores: project (with undo/redo), camera, ui/session
  camera/          CameraClient interface + drivers (bridge client, webcam)
  gl/              WebGL2 live-view compositor (onion, smart average, split regions, difference)
  panels/          Library, LiveView, Camera, Focus, Onion, Timeline, …
bridge/            .NET 8 camera bridge (WebSocket JSON-RPC + binary live-view frames)
```

## Camera bridge protocol
Main spawns `bridge` with `--port 0 --token <t>`; bridge prints one stdout line `{"event":"ready","port":N}`.
Renderer connects `ws://127.0.0.1:N/?token=<t>`.
- Text messages: requests `{id, method, params}` → responses `{id, result}` / `{id, error:{message}}`;
  events `{event, data}`.
- Binary messages (live view): `[u8 type=1][u32 LE headerLen][header JSON][JPEG bytes]`,
  header `{w,h,zoom,zoomRect?:{x,y,w,h}}` (normalized 0..1).
- Full method list: `src/shared/camera.ts`.

Captures are written straight to disk by the bridge. Each capture also gets a JPEG **preview**
(≈1920 px, from the embedded JPEG for RAW). Previews drive the UI/onion/playback; originals are used at export.
