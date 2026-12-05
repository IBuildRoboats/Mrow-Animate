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

## Cameras

| Camera | Status |
|---|---|
| **Simulated Camera** | Always available. Useful to try everything without hardware. |
| **Webcams / HDMI capture cards** | Work out of the box (no bridge needed). |
| **Canon EOS (EDSDK)** | Needs Canon's EDSDK, which can't be redistributed. Request it free from Canon's developer program, then unzip it into `bridge/vendor/EDSDK/` (see [bridge/README.md](bridge/README.md)) and restart the app. Not yet tested on real hardware. |
| Nikon / Sony / gphoto2 | Planned (same driver interface). |

Click the camera pill in the title bar to pick and connect a camera.

## Shortcuts

| Key | Action |
|---|---|
| Enter / Numpad Enter | Capture |
| Space | Play / pause |
| 0 / Numpad 0 | Short play (last N frames → live) |
| ← / → | Step frame · Shift+←/→ jump shot · Home / End |
| O | Onion skin on/off |
| F or Numpad . (hold) | Flip through onion frames |
| T | Live ↔ toggle view |
| G | Rule of thirds |
| P | Focus peaking |
| Shift+L | Edit split lines |
| , / . | Focus near / far (Shift = medium, Ctrl = large) |
| + / − | Hold of selected frames |
| I | Insert next capture before the selected frame |
| Delete | Remove selected frames from the track (files stay in the library) |
| Ctrl+D | Duplicate frames · Ctrl+Z / Ctrl+Shift+Z undo / redo |
| Esc | Stop / clear selection, insert point, retake |

## Dev automation

`MROW_DEV_SCRIPT` runs a scripted session for end-to-end checks (create/open project, connect a camera,
capture, change settings, screenshot, quit). See `src/renderer/src/app/devAutomation.ts`.
