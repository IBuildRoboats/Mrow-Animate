# Mrow Animate

Stop-motion capture studio: tethered live view, onion skinning (with smart average), multi-track
"duplicate actor" shots stitched along angled split lines, a Premiere-style timeline and a frame library.
See [SPEC.md](SPEC.md) for the full product spec and architecture.

## Screenshots

<p align="center"><img src="docs/screenshots/main-window.png" alt="Main window"><br>Main window</p>

<p align="center"><img src="docs/screenshots/timeline.png" alt="Timeline"><br>Timeline</p>

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/camera-settings.png" alt="Camera settings"><br>Camera settings</td>
    <td align="center"><img src="docs/screenshots/focus.png" alt="Focus"><br>Focus</td>
    <td align="center"><img src="docs/screenshots/onion-skin.png" alt="Onion skin"><br>Onion skin</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/capture-styles.png" alt="Capture styles"><br>Capture styles</td>
    <td align="center"><img src="docs/screenshots/export.png" alt="Export"><br>Export</td>
  </tr>
</table>

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/library.png" alt="Library" width="260"><br>Library</td>
    <td align="center"><img src="docs/screenshots/keyboard-shortcuts.png" alt="Keyboard shortcuts" width="400"><br>Keyboard shortcuts</td>
  </tr>
</table>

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

**Saved focus points** (Focus panel, cameras with focus drive). Cameras can't report where the focus is, so the app
*homes* the lens: it drives the focus into the near end stop (closest focus) with more large steps than the whole
range takes, then counts every near / far nudge (small, medium and large separately, because their real sizes
depend on the lens). Recalling a point always homes first and then replays its counts, so it works after autofocus
and doesn't drift. Autofocus makes the position unknown: click **Home lens**, refocus with the nudge buttons (not AF),
then **Save current** (it offers to home if needed). Points saved before homing existed are marked *approximate*:
recall only zooms to them; refocus and click ↻ to store an exact position. The near stop was chosen because tabletop
focus is a short drive out from it (fewer steps to replay, less error), and because many AF lenses travel past
infinity. Homing uses 30 large steps on real cameras (adjust `homeStepCount` in `camera/propUtils.ts` for a lens with
a longer focus throw).

## Shortcuts

| Key | Action |
|---|---|
| Enter / Numpad Enter | Capture (in the selected capture style, see below) |
| Space | Play / pause (plays the In / Out range when one is set) |
| Alt+I / Alt+O / Alt+X | Play range: set In / set Out at the playhead, clear it |
| 0 / Numpad 0 | Short play: N frames from the playhead (on the LIVE slot: last N frames → live) |
| Shift+F | Full-screen viewer: the picture and the transport bar fill the screen (also the button next to the sound button, or View > Full-Screen Viewer). Esc or Shift+F leaves |
| ← / → | Step frame · Shift+←/→ jump shot · Home / End (plays the sound under the frame: audio scrubbing) |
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
| V / Y / C | Timeline tools: Select, Slip, Razor |
| Esc | Stop / back to the Select tool / clear selection, insert point, retake |

## Capture styles and test shots

The drop-down left of the **CAPTURE** button picks what the button (and Enter / Numpad Enter) does. Picking only
selects; the project remembers the choice.

- **Straight through** (default): every capture goes on the working track.
- **Alternate** between two tracks you choose (T1 / T2 by default; with 3+ tracks the drop-down lists every pair
  under **Alternate between**, e.g. T2 / T3 or T1 / T3). After each capture the other track of the pair becomes the
  working track and shoots the same moment. The button reads e.g. **CAPTURE · T2→T3**, and both tracks get a purple
  dot in the timeline's lane headers (filled = the next capture goes there). If the working track isn't one of the
  pair, the first of the pair takes over. If a chosen track is deleted, the lowest other track stands in. It needs
  2+ tracks; with one track it captures straight through and the drop-down turns orange.
- **Test shot**: the button turns green and reads **TEST SHOT**. The picture is saved in `.mrow/tests/` and
  nothing is added to the timeline. A pending retake or insert point stays armed for the next real capture.

**Library › Test** lists the test shots, newest first, with the time they were taken. Click one to see it in the
viewer; right-click to delete it (its files are deleted) or **Delete all**. Test shots are not undoable edits, so
undo never removes them. Test shots taken before this tab existed aren't listed (their files are still in
`.mrow/tests/`).

## Export

**Export…** in the title bar (Ctrl+E):

- **Video**: MP4 (H.264) or MOV (ProRes 422 HQ) of the stitched cut, at the project frame rate.
- **Image sequence**: PNG or JPEG, one file per project frame (holds are repeated so numbering matches the timeline).
- **Per-track (Premiere)**: for each track, a PNG sequence with transparency plus a black-and-white matte
  sequence, and a README. Stacking Track 1 at the bottom and the others above it rebuilds the stitched picture.

Sizes: camera size, 4K, HD or 1280 wide (aspect kept).

**RAW frames** (CR2, CR3, …): exports bigger than 1920 px develop each RAW original at full size first
("Developing RAW 3/40" in the progress bar; about 2–3 s per 24 MP frame). The camera bridge does this with LibRaw,
using the camera's white balance and the camera's own crop, then matches each colour channel's tones to the JPEG
the camera embedded in the RAW file, so the export looks like the previews you animated with, only sharper. The
results are cached in `<project>/.mrow/cache/raw/<frame id>.jpg` (JPEG quality 95) and reused until the original
file changes; delete that folder to free space. If LibRaw can't read a file, that frame uses the camera's
full-size embedded JPEG; if that fails too, its 1920 px preview. The export dialog names the frames that fell back.
HD and smaller exports use the previews directly.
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
  on the frame under the cursor at the file's full length. If that spot is taken, the clip goes on the next
  free lane below, or a new lane. Right-click a clip (or select it and press Delete) to remove it.
- **Editing clips** (each edit is one undo step, edges always land on frame boundaries):
  - **Move** (Select tool, V): drag a clip left / right in whole frames, or up / down onto another audio track.
    A spot that's taken by another clip turns the clip red and the move is refused.
  - **Trim** (Select tool): drag a clip's left or right edge. The audio under the other edge stays put; a clip
    can't grow past its file or into the clip next to it.
  - **Cut** (Razor, C): a line follows the pointer over a clip; click to cut it in two at that frame. Delete a
    piece to remove that part of the sound.
  - **Slip** (Slip, Y): drag a trimmed clip to slide the sound inside it while the clip stays where it is.
- **Audio tracks**: a new project starts with one **Music** track. Right-click an audio track's name to add
  more, rename or delete one. The small knob next to the name is the track's volume: press and drag up / down
  (Shift = finer), double-click or right-click it for 100%. It works in decibels like a mixer: 100% (0 dB) at the
  top, +12 dB at the right stop, off at the left stop. Mute and volume take effect immediately, also while
  playing. A limiter on the output (playback and export) keeps tracks turned up past 100% from distorting.
- **Playback**: the unmuted lanes play in sync with the picture (loops and short play too).
- **Scrubbing**: when not playing, every playhead move (dragging on the ruler, clicking the timeline, ← / →,
  Home / End) plays the sound under the new frame for about one frame (at least 60 ms, at most 150 ms), with
  the same lane mute and volume as playback. A fast drag plays only the latest frame instead of queueing.
  Turn it off with the speaker button after **Loop** in the transport bar (remembered per user).
- **Export**: MP4 gets AAC (256 kb/s) and MOV gets PCM audio, mixed from the unmuted lanes and cut or padded
  to exactly the video's length. A single-shot export uses the audio under that shot. Image sequences have no
  sound; the per-track export writes the mix as `Audio.wav` next to the sequences.

## Onion skin

Live view shows the last frames before the capture spot (the Onion panel's count) plus any **pinned** frames
(pin from a frame's or library item's right-click menu; the Onion panel lists and unpins them). When you look at
a frame that's already captured (the playhead on a frame, not live view), the **pinned frames only** are drawn over
it, with the same mode and strength, so you can compare any frame with a reference pose. The viewer's top-right
corner then reads "Onion: N pinned". Not during playback, and never in exports. Flip mode shows them as a
plain blend there. O / Right Shift turns onion skin off everywhere.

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

### Play range, Razor and Slip

- **Play range (In / Out)**: right-click the frame ruler for **Set In here** / **Set Out here** / **Clear play
  range**, or press Alt+I / Alt+O at the playhead (Alt+X clears). In is the first frame played, Out the last. The
  ruler shades everything outside the range and shows bracket handles you can drag (they snap to frames). With a
  range set, Space plays it: it loops when Loop is on and stops at Out otherwise. Short play is unchanged. The
  range is saved with the project and isn't part of undo.
- **Razor** (C, or the scissors in the timeline header): a cut line follows the pointer on the nearest frame
  boundary; click a video lane to split the shot there, for all tracks. Everything from the cut on becomes a new
  shot right after it ("Shot 1 (2)") with the same tracks (names, colours, hide / lock); every frame keeps its place
  on the timeline, a held frame across the cut becomes two placements, and the per-frame splits are divided between
  the two shots. Cutting at a shot's start or end does nothing. Also in the right-click menu of frames and lanes
  (**Split shot here**). One undo step.
- **Slip** (Y, the ↔ button): drag a track left / right inside a shot to move all of that track's frames in that
  shot by whole frames, keeping their timing (handy to offset a duplicate actor). It can't go before the shot start;
  going right can make the shot longer. The frames preview the offset while you drag. Split lines stay where they
  are. One undo step.
- On audio tracks, Razor cuts just the clip you click and Slip slides the sound inside a clip (see Audio).
- Esc (or V) goes back to the Select tool.

## Dev automation

`MROW_DEV_SCRIPT` runs a scripted session for end-to-end checks (create/open project, connect a camera,
capture, change settings, screenshot, quit). See `src/renderer/src/app/devAutomation.ts`.
