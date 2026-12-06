# Mrow Animate

Stop-motion capture studio: tethered live view, onion skinning (with smart average), multi-track
"duplicate actor" shots stitched along angled split lines, a Premiere-style timeline and a frame library.
See [SPEC.md](SPEC.md) for the full product spec and architecture.

## Run (Windows)

```bash
npm install            # also downloads the Electron binary
npm run bridge:build   # builds the .NET 8 camera bridge (needs the .NET 8 SDK)
npm run dev            # starts the app with hot reload
```

Other scripts: `npm run build` (production bundle), `npm run typecheck`, `npm test`.

## Install on another PC

`npm run dist:win` builds `release/Mrow Animate Setup <version>.exe` (installer) and
`release/Mrow Animate <version> Portable.exe` (runs without installing). Both include everything:
the camera bridge (self-contained, no .NET needed), libgphoto2 (from `bridge/vendor/gphoto2`) and ffmpeg.
The exes aren't code-signed, so Windows SmartScreen asks first: **More info → Run anyway**.
On the new PC, plug the camera in and use **Set up camera** in the Camera panel once (one admin prompt).

If electron-builder fails with "Cannot create symbolic link" while unpacking `winCodeSign`, rename the
extracted folder in `%LOCALAPPDATA%\electron-builder\Cache\winCodeSign` to `winCodeSign-2.6.0`
(only macOS symlinks failed) or turn on Windows Developer Mode.

## Cameras

| Camera | Status |
|---|---|
| **Simulated Camera** | Always available. Useful to try everything without hardware. |
| **Webcams / HDMI capture cards** | Work out of the box (no bridge needed). |
| **Canon EOS (EDSDK)** | Needs Canon's EDSDK, which can't be redistributed. Request it free from Canon's developer program, then unzip it into `bridge/vendor/EDSDK/` (see [bridge/README.md](bridge/README.md)) and restart the app. Not yet tested on real hardware. |
| **USB cameras via gphoto2** (Canon EOS and others) | Built in (libgphoto2 ships with the app). Use **Set up camera** in the Camera panel once per PC. Tested on a Canon EOS 800D / Rebel T7i; other bodies should work but zoom / focus drive are Canon-only for now. |
| Nikon SDK / Sony SDK | Planned (same driver interface). |

Click the camera pill in the title bar to pick and connect a camera.

## Shortcuts

| Key | Action |
|---|---|
| Enter / Numpad Enter | Capture |
| Space | Play / pause |
| 0 / Numpad 0 | Short play (last N frames → live) |
| ← / → | Step frame · Shift+←/→ jump shot · Home / End |
| O or Right Shift (tap) | Onion skin on/off |
| F or Numpad . (hold) | Flip through onion frames |
| T | Live ↔ toggle view |
| G | Rule of thirds |
| P | Focus peaking |
| Shift+L | Edit split lines |
| , / . | Focus near / far (Shift = medium, Ctrl = large) |
| Shift+click on live view | Autofocus on that point |
| + / − | Hold of selected frames |
| I | Insert next capture before the selected frame |
| Delete / Backspace | Remove selected frames from the track (files stay in the library) and leave a gap: later frames keep their position. Deleting the frame you're looking at goes back to live view, and the next capture fills its place |
| Shift+Delete | Ripple delete: remove selected frames and close the gap (later frames slide left) |
| Ctrl+D | Duplicate frames · Ctrl+Z / Ctrl+Shift+Z undo / redo |
| Esc | Stop / clear selection, insert point, retake |

## Export

**Export…** in the title bar (Ctrl+E):

- **Video**: MP4 (H.264) or MOV (ProRes 422 HQ) of the stitched cut, at the project frame rate.
- **Image sequence**: PNG or JPEG, one file per project frame (holds are repeated so numbering matches the timeline).
- **Per-track (Premiere)**: for each track, a PNG sequence with transparency plus a black-and-white matte
  sequence, and a README. Stacking Track 1 at the bottom and the others above it rebuilds the stitched picture.

Sizes: camera size, 4K, HD or 1280 wide (aspect kept). RAW captures export from their 1920px previews.
Encoding uses the bundled ffmpeg (`ffmpeg-static`).

### Deflicker

**Deflicker** in the toolbar above the viewer (after Histogram) evens out small frame-to-frame exposure changes in frame view
and playback; **Light / Normal / Strong** averages over ±2 / ±4 / ±8 frames. Live view, onion skins and
library previews are never changed. The export dialog's **Reduce flicker** checkbox (on when the viewer's
Deflicker is on) applies the same correction to video and image sequences, and to each track on its own in
the per-track export.

How it works: each frame's brightness is measured once from its thumbnail (mean R, G, B of a 4×4 grid of
blocks), in the background after capture or when a project opens, and stored in the project file. A frame's
gain is the brightness of its neighbours on the same track (a weighted average over the window) divided by its
own, measured as the median of the per-block ratios, so a puppet moving through part of the frame doesn't
count. Holds count once. Neighbours more than 30% brighter or darker are treated as a deliberate lighting
change and left out. The gain is limited to 0.8–1.25 (colour within ±5% of it) and applied as a single
multiply on the GPU, so playback costs nothing extra.

### Audio

- **Library > Audio**: click **Import audio…** or drop files from Explorer onto the tab. WAV, MP3, M4A/AAC,
  FLAC, OGG/Opus, AIFF, and video files (MP4, MOV, MKV, WebM, AVI: their first audio track) all work.
  Files are copied into the project's `Audio/` folder; anything the app can't play directly (video files,
  AIFF, unusual codecs) is converted to WAV there. WAV gives the most exact lip sync.
- **Placing**: drag a file from the Audio tab (or straight from Explorer) onto an audio lane. The clip starts
  on the frame under the cursor and is always the file's full length: add frames to fit it, clips can't
  be moved or trimmed. If that spot is taken, the clip goes on the next free lane below, or a new lane.
  Right-click a clip (or select it and press Delete) to remove it.
- **Audio tracks**: a new project starts with one **Music** track. Right-click an audio track's name to add
  more, rename or delete one. The small knob next to the name is the track's volume: press and drag up / down
  (Shift = finer), double-click or right-click it for 100%. It works in decibels like a mixer: 100% (0 dB) at the
  top, +12 dB at the right stop, off at the left stop. Mute and volume take effect immediately, also while
  playing. A limiter on the output (playback and export) keeps tracks turned up past 100% from distorting.
- **Playback**: the unmuted lanes play in sync with the picture (loops and short play too).
- **Export**: MP4 gets AAC (256 kb/s) and MOV gets PCM audio, mixed from the unmuted lanes and cut or padded
  to exactly the video's length. A single-shot export uses the audio under that shot. Image sequences have no
  sound; the per-track export writes the mix as `Audio.wav` next to the sequences.

## Layout

Drag the edge between the library and the viewer, between the viewer and the camera column, or the top edge
of the timeline to resize those panels (double-click an edge to reset it). Sizes are remembered across
restarts. The viewer always keeps a usable minimum size; in a small window the side panels shrink to fit.

## Timeline and splits

- Clicking or scrubbing the timeline shows the frame under the playhead. Where the track you're working on
  has no frame yet, the viewer switches to live view instead. Clicking a lane or frame makes that track the
  working track.
- The **+** at the right end of each shot's bar (Shots row) sends the next captures onto the end of that shot,
  on the track you're working on (the + stays lit while it's active). The shots after it move right but keep
  their frames.
- Tracks are shared by every shot: adding, deleting, renaming, hiding or locking a track does it in all shots,
  and a new shot starts with all of them. Each shot still has its own frames on each track.
- Frames keep their position: deleting or moving frames away leaves an empty gap (nothing from that track
  shows there; other tracks show through, else black). Inserting, dropping or lengthening a hold pushes the
  frames after it, but a gap after them absorbs the push first, so frames beyond it stay put.
- Capturing with the playhead on empty space of the working track (a gap, or past its end) puts the frame at
  the playhead and moves on to the next frame, so repeated captures fill a gap left to right; once the gap is
  full it carries on as an insert before the next frame. With the playhead on a frame, a capture appends to the
  end of the track (or goes to the insert point if one is set). Clicking empty lane space clears the insert
  point. Dropping frames on empty lane space puts them exactly there.
- Split lines are stored per frame. Editing a split (or dropping a track on a region) changes only the frame
  shown; with several frames selected (Shift/Ctrl+click), all of them snap to the split you're editing.
  Frames not shot yet start with the split of the frame before them.

## Dev automation

`MROW_DEV_SCRIPT` runs a scripted session for end-to-end checks (create/open project, connect a camera,
capture, change settings, screenshot, quit). See `src/renderer/src/app/devAutomation.ts`.
