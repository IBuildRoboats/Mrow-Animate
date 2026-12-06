# MrowBridge — camera bridge

A small .NET 8 process that owns the cameras. Electron's main process spawns it; the renderer talks to it over a
localhost WebSocket. Vendor SDK crashes take down this process, not the UI (main restarts it automatically).

## Build & run

```sh
npm run bridge:build          # = dotnet build bridge/MrowBridge/MrowBridge.csproj -c Debug
```

Needs the .NET 8 SDK. The first build restores SkiaSharp and LibRaw (`Sdcb.LibRaw` + `Sdcb.LibRaw.runtime.win64`)
from NuGet. Output: `bridge/MrowBridge/bin/Debug/net8.0/MrowBridge.exe`, which is where `src/main/bridge.ts` looks for
it. If a running copy locks that file, build elsewhere (`dotnet build -o <dir>`) and start the app with
`MROW_BRIDGE_EXE=<dir>/MrowBridge.exe` (development only).

To run it by hand:

```sh
bridge/MrowBridge/bin/Debug/net8.0/MrowBridge.exe --port 5555 --token dev --no-stdin-watch
# then connect to ws://127.0.0.1:5555/?token=dev
```

| Flag | Meaning |
|---|---|
| `--port N` | Port to listen on (127.0.0.1 only). `0` picks a free port. |
| `--token T` | Clients must connect with `?token=T`. If you leave it out, any local client is accepted (for development only). |
| `--no-canon` | Don't try to load the Canon EDSDK. |
| `--no-gphoto2` | Don't try to load libgphoto2. |
| `--no-stdin-watch` | Don't exit when stdin closes. Use this when running it from a terminal. |

Once it is listening, the bridge prints exactly one line to stdout: `{"event":"ready","port":N}`. All logs go to
stderr. It exits when stdin closes, which happens when the parent Electron process dies.

## RAW development (`--develop-raw`)

A second, one-shot mode used by export (`src/main/raw.ts`, one process per frame, so a LibRaw crash on a bad file
can't take the camera connection with it):

```sh
MrowBridge.exe --develop-raw IMG_0001.CR2 out.jpg [--quality 95] [--sharpen 0.6] [--no-match] [--no-libraw]
# stdout: {"ok":true,"source":"raw","width":6000,"height":4000,"ms":2900}
```

1. LibRaw (AHD demosaic) with the camera's white balance, sRGB primaries and the sRGB curve, 16 bits, highlights
   clipped, no rotation.
2. Cropped to the camera's own JPEG area (Canon sensor info, `raw_inset_crops`): 6000×4000 on an EOS 800D instead
   of LibRaw's 6024×4020.
3. Each channel is histogram-matched to the camera's embedded JPEG (`--no-match` skips this). Plain LibRaw output
   is much flatter than a picture style; on a 800D sample this took the mean per-channel difference from the
   camera JPEG from ~25 levels to ~2. Histograms don't depend on pixel positions, so a ⅛-scale decode of the JPEG
   is enough. If the camera JPEG is black and white (Monochrome style), the result is too.
4. A light unsharp mask (`--sharpen`, 0 = off) stands in for the camera's sharpening, then the embedded JPEG's EXIF
   orientation (if any) is applied so the result lines up with the preview. Written as JPEG q95 (~5 MB per 24 MP).

If LibRaw fails (unsupported camera, damaged file, DLL missing), the largest embedded JPEG is written as is and the
reply says `"source":"embedded"` with `rawError`. `{"ok":false,"error":…}` (exit code 1) means neither worked.

LibRaw's native DLLs are `raw_r.dll`, `jpeg8.dll`, `lcms2.dll` and `zlib1.dll`. Dev builds load them from
`runtimes/win-x64/native` (deps.json). `scripts/package-win.mjs` moves them into `libraw/` next to the published
exe, because LibRaw's `zlib1.dll` would otherwise sit in the exe folder where the gphoto2 camlibs look first; the
bridge preloads `libraw/raw_r.dll` before first use.

## Protocol

See `SPEC.md` ("Camera bridge protocol") and `src/shared/camera.ts`. That file is the contract, and the C# DTOs in
`MrowBridge/Models.cs` mirror it in camelCase.

- Text: `{id, method, params}` → `{id, result}` / `{id, error:{message}}`. Events are `{event, data}`:
  `cameraListChanged`, `disconnected`, `propertyChanged`, `error`.
- Binary (live view): `[u8 1][u32 LE headerLen][header JSON {w,h,zoom,zoomRect?}][JPEG]`.
  The bridge keeps only one frame slot per client. A new frame replaces one that hasn't been sent yet, and drivers
  skip producing frames while the slot is busy, so live view runs at whatever rate the client can take and never
  builds a queue.
- Only one client at a time. A new connection replaces the old one, and any open camera session is closed when
  its client goes away.

## Code layout

```
MrowBridge/
  Program.cs                 args, ready line, stdin watch, shutdown
  Models.cs                  wire DTOs (CameraInfo, CameraProperty, CaptureRequest/Result, ...)
  Server/WebSocketServer.cs  TcpListener + manual HTTP upgrade + token check (no HTTP.sys / URL ACLs)
  Server/ClientConnection.cs single sender loop, text queue + latest-frame slot
  Rpc/RpcDispatcher.cs       JSON-RPC methods, session lifecycle, events
  Drivers/ICameraDriver.cs   ICameraDriver / ICameraSession / ISessionSink
  Drivers/DriverRegistry.cs  merges listCameras across drivers, routes ids by prefix ("sim:", "canon:", "gphoto2:")
  Drivers/ValueTables.cs     shared ISO / aperture / shutter / exposure-comp tables (semantic values)
  Drivers/Simulated/         always-available "Simulated Camera" (sim:0)
  Drivers/NativeLibs.cs      the one DllImport resolver shared by the native drivers
  Drivers/Canon/             Canon EDSDK driver (EdsdkNative, EdsThread, CanonTables, CanonDriver)
  Drivers/GPhoto2/           libgphoto2 driver (GpNative, GpThread, GpTables, GPhoto2Driver, GpSession)
scripts/vendor-gphoto2.ps1   copies a libgphoto2 runtime from MSYS2 into vendor/gphoto2
  Imaging/                   SkiaSharp previews/thumbs, JPEG marker walker, embedded-JPEG-from-RAW extraction,
                             RawDevelop (--develop-raw: LibRaw full-size development for export)
```

Property values are semantic strings such as `"100"`, `"8"`, `"1/125"`, `"Daylight"` and `"JPEG_L_FINE"`, so the
same preset works across cameras and drivers. A code that has no table entry is sent as `"#0x..."` and still
round-trips.

## Simulated camera

`sim:0` is always available. It draws a little tabletop set (wall, poster, clock, lamp, focus chart, a walking cat
and a foreground mug) at about 24 fps and reacts to its settings:

- **Exposure** follows ISO, shutter and aperture. ISO 100, 1/4 s and f/8 is correctly exposed. Higher ISO adds
  grain.
- **White balance** shifts the colors (the scene light is about 4300K). Kelvin mode uses `colorTemp`.
- **Picture style** changes saturation. Monochrome is black and white.
- **Focus**: each layer sits at a depth and is blurred by its distance from the focus position. `driveFocus`
  moves the focus by 1, 5 or 25 units for steps 1, 2 or 3, between hard end stops at 0 (near) and 400 (far), so
  16 large steps cover the whole range and the app's lens homing can be tested. The read-only property
  `simLensPosition` ("Lens position (sim)", e.g. `81 / 400` or `0 / 400 (near stop)`) reports the position after
  every drive / AF, and reaching a stop is logged (`sim: lens reached the near stop`). `autoFocus` snaps back onto the cat.
  `autoFocus` with a `point` focuses on whatever layer is under it (mug, cat, chart, lamp, table or wall). When the
  view is zoomed, it also moves the zoomed area to that point, the same way an EOS body does.
- **Zoom**: 5× and 10× crop around the chosen center and fill in `zoomRect`.
- **Capture** renders full resolution: 6000×4000 for RAW and L, 3984×2656 for M, 2976×1984 for S. The simulator
  can't write a real RAW file, so the RAW quality writes a JPEG named `<baseName>.SIM.JPG`.

## Canon EDSDK

Canon's SDK can't be redistributed, so it is not in the repo. To enable Canon cameras:

1. Request the EDSDK from the Canon developer program for your region
   (e.g. <https://developercommunity.usa.canon.com> or <https://www.canon-europe.com/business/imaging-solutions/sdk/>).
   Approval can take a few days.
2. Unzip it and copy the **64-bit** DLLs (`EDSDK.dll` and `EdsImage.dll`, usually from `EDSDK_64/Dll`) into
   `bridge/vendor/EDSDK/Dll/`. The whole `bridge/vendor/EDSDK*` folder is gitignored.
3. Restart the app.

The driver looks for the DLLs in this order:

1. `$MROW_EDSDK_DIR` (or `$MROW_EDSDK_DIR/Dll`)
2. `bridge/vendor/EDSDK/Dll`
3. `bridge/vendor/EDSDK`
4. `bridge/vendor/EDSDK/EDSDK_64/Dll`
5. The exe's own directory

If the DLLs aren't found, or they fail to load, the driver reports itself unavailable with the reason on stderr.
The bridge keeps working with the simulator.

### How the Canon driver works

- All SDK calls run on one STA thread with a work queue. The thread calls `EdsGetEvent` every ~15 ms so that
  callbacks fire. Callback delegates are kept in fields so the GC can't collect them.
- **Captures** go to the host (`SaveTo=Host`, plus a large fake `EdsSetCapacity`). The bridge sends
  `PressShutterButton` with `Completely_NonAF`, then `OFF`, falling back to `TakePicture` on older bodies. It then
  waits for `DirItemRequestTransfer` and downloads the file into memory. The file is written as
  `<dir>/<baseName><camera's extension>` (`.CR3`, `.CR2` or `.JPG`).
  - Previews come from the JPEG itself. For RAW files they come from the largest embedded baseline or progressive
    JPEG found by scanning the file. Lossless SOF3 streams are skipped.
  - Shots taken with the camera's own shutter button are cancelled and reported as an error, because there is no
    project slot to put them in.
- **Live view** sets `Evf_OutputDevice |= PC` (after `Evf_Mode=1`) and polls `EdsDownloadEvfImage`.
  `OBJECT_NOTREADY` and busy are retried. `Evf_Zoom`, `Evf_ZoomRect` and `Evf_CoordinateSystem` fill in the frame
  header. Zoom sets `Evf_ZoomPosition` (clamped, in the camera's coordinate system) and `Evf_Zoom`.
- **Focus** uses `DriveLensEvf` (Near3..1 / Far1..3, which needs live view and the lens switch on AF). AF uses
  `DoEvfAf` ON, waits for the AF result or 2.5 s, then OFF. `autoFocus` with a `point` first sets `Evf_ZoomPosition`
  so that a 5×-sized box (or the current zoom box, when zoomed) is centered on the point. That position is also the
  live view AF frame.
- **Errors** are reported with the SDK's symbolic name, for example
  `Take picture failed: EDS_ERR_TAKE_PICTURE_AF_NG (0x00008D01) — autofocus failed`.

**Assumptions** (written without access to the SDK or a camera; check these the first time you run against real
hardware):

- EDSDK 13.x, 64-bit, where `EdsDownload` and `EdsCreateMemoryStream` take `EdsUInt64` and
  `EdsDirectoryItemInfo.size` is `EdsUInt64`.
- Default struct packing.
- Exposure-comp values are the low byte of the property.
- Camera ids are `canon:<index>`, re-matched by port name when connecting.

## gphoto2 (libgphoto2)

Covers most PTP cameras, including Canon EOS bodies without the Canon SDK (tested on an EOS 800D / Rebel T7i with
libgphoto2 2.5.34). Camera ids are `gphoto2:<port>`, for example `gphoto2:usb:002,008`.

### Setup on Windows

1. Install libgphoto2 in MSYS2 (UCRT64): `pacman -S mingw-w64-ucrt-x86_64-libgphoto2` (the `gphoto2` CLI package
   is handy for exploring: `gphoto2 --auto-detect`, `--list-all-config`).
2. Plug in the camera and click the camera pill in the title bar: a camera on Windows' own driver shows
   **Set up camera**. That switches just that camera to Microsoft's inbox WinUSB driver (`C:\Windows\INF\winusb.inf`,
   model "WinUsb Device", the same as Device Manager → Update driver → pick "WinUsb Device") after one UAC prompt.
   Nothing is downloaded or self-signed. libusb can't open the camera otherwise. While switched, Windows
   Photos/Explorer and Canon's EDSDK don't see the camera; **Restore Windows driver** in the same popover undoes
   it (it also removes a Zadig/libwdi driver package for that camera if one is installed). Code:
   `Drivers/GPhoto2/UsbDriverSetup.cs`; from a shell: `MrowBridge.exe --usb-setup list|probe|switch|restore <instanceId>`
   (switch/restore need an elevated shell). Zadig still works too.
3. Optional: run `powershell -ExecutionPolicy Bypass -File bridge/scripts/vendor-gphoto2.ps1`. It copies a
   self-contained runtime (about 20 MB) into `bridge/vendor/gphoto2/`: `bin/` holds libgphoto2 and every DLL it,
   the camlibs and the iolibs import (found by walking the PE import tables), `camlibs/` holds all camera drivers
   (`-Camlibs ptp2,canon` for a subset), `iolibs/` holds usb1, ptpip and disk, and `licenses/` + `NOTICE.txt` hold
   the LGPL and other package licenses. The folder is gitignored.

The driver looks for the runtime in this order:

1. `$MROW_GPHOTO2_DIR`: either the vendor layout (`bin/`, `camlibs/`, `iolibs/`) or an MSYS2 prefix
2. `bridge/vendor/gphoto2`
3. `gphoto2/` next to the exe
4. `C:\msys64\ucrt64` (`bin/`, `lib/libgphoto2/<newest ver>/`, `lib/libgphoto2_port/<newest ver>/`)

The MSYS2 build has its camlib/iolib paths baked in from the build machine (`D:/M/msys64/...`), so the driver always
sets **CAMLIBS** and **IOLIBS**. libgphoto2 reads them with the CRT's `getenv`, which doesn't see
`SetEnvironmentVariable` once the CRT has started, so they are also set with `_putenv_s` in `ucrtbase.dll` (the CRT the
UCRT64 DLLs use). The `bin` directory goes on the DLL search path (`SetDllDirectory` + `PATH`) so the camlibs find
their own dependencies. The driver checks that camlibs and iolibs actually loaded. If they didn't, or no runtime was
found, it reports itself unavailable with the reason and the bridge keeps working.

### How the gphoto2 driver works

- **One thread** owns libgphoto2 (it is not thread-safe). Queued commands always run first. When the queue is empty
  the thread pulls live view frames, drains camera events, or polls for cameras.
- **Discovery** works like `gp_camera_autodetect` but reuses the loaded abilities list. It runs on every
  `listCameras` and every 3 s while no gphoto2 camera is open, and raises `cameraListChanged` when the set changes.
  While a camera is open, the list is not re-scanned.
- **Connect** opens the camera, then sets `capturetarget = Internal RAM`, so shots are downloaded from the camera's
  RAM and never written to or deleted from the card. No other setting is changed. Caps come from the config:
  zoom needs `eoszoom` and focus drive needs `manualfocusdrive`.
- **Properties**: gphoto2 widgets are mapped onto the shared ids and value strings, so presets and the project
  capture format carry across drivers. For example `shutterspeed` "1/200" becomes `shutter` "1/200", "10.3" becomes
  "10\"", `aperture` "5.6" becomes "5.6", and `imageformat` "L" / "cL" / "RAW" / "RAW + L" become
  `JPEG_L_FINE` / `JPEG_L_NORMAL` / `RAW` / `RAW+JPEG_L_FINE`. Useful extras (aeb, colorspace, aspectratio, highisonr,
  alomode, WB shift, afmethod, continuousaf, liveviewsize, model, firmware, serial) keep their gphoto2 names. Other
  radio/menu/toggle widgets in `imgsettings` / `capturesettings` are shown generically. Values with no mapping pass
  through unchanged, and a clash gets `gp:<raw>`. Settings are written with `gp_camera_set_single_config` (falling
  back to the whole tree) and retried while the camera is busy. EOS "PTP Property … changed" events trigger a
  throttled re-read and `propertyChanged` for the values that changed.
- **Live view**: `viewfinder=1`, then `gp_camera_capture_preview` in a loop on the camera thread, only while the
  client can take a frame. The EOS 800D gives about 30 fps at 960×640 (1200×800 when zoomed).
  `viewfinder=0` turns it off.
- **Zoom**: `eoszoom` 1/5/10 plus `eoszoomposition` "x,y". That position is the top-left corner of the zoomed area,
  in sensor pixels (6000×4000 on the 800D, updated from the first full-size 3:2 capture). The area is 1/zoom of the
  frame. Measured on the 800D by template-matching zoomed frames against the full view: the camera keeps the area
  about 5.5% (horizontal) and 5% (vertical) in from the edges. The driver clamps to the same limits, so `zoomRect`
  matches what is shown. These widgets are write-only (reading them back always gives "0"), so the driver tracks
  zoom itself.
- **Focus**: `manualfocusdrive` = "Near 3/2/1" or "Far 1/2/3", then "None". AF sets `autofocusdrive=1`, waits 1.5 s
  with live view still running, then sets it back to 0. Both need the lens switch on AF. `autoFocus` with a `point`
  (`caps.focusPoint`, which is set when `eoszoomposition` exists) first writes `eoszoomposition` so that the AF frame
  is centered on the point. At 1× it uses a box 1/5 of the frame. When zoomed, it uses the current zoom box and
  recenters the zoomed view. The same clamping applies. The camera's live view AF method must be a single-point
  mode, not face tracking.
- **Capture** (EOS): `eosremoterelease` "Press Full MF" (no autofocus, so a dark or plain set never blocks the
  shutter), then "Release Full" and "Release Half". Without the half release the camera answers every later
  setting change with PTP Device Busy. The driver then waits for `GP_EVENT_FILE_ADDED` (30 s plus the exposure time)
  and downloads with `gp_camera_file_get`, which also frees the camera's RAM. Other cameras use `gp_camera_capture`.
  The file is written as `<dir>/<baseName><camera extension, uppercase>` (`.CR2`, `.JPG`). With RAW + JPEG both
  files are downloaded and only the RAW is kept (one format per project). Previews come from Imaging/Previews (the
  embedded JPEG for CR2). On the 800D a JPEG L shot takes 1.4 s and a CR2 takes 3.9 s end to end (1.9 s of that is
  the camera).
- **Shots from the camera's own shutter button** are downloaded and thrown away (so the camera doesn't stall), and
  an `error` event tells the user.
- **Disconnects**: three I/O errors in a row (or `GP_ERROR_IO_USB_FIND`) mark the camera gone. The driver sends
  `disconnected`, the session is closed, and polling resumes.
- **Busy camera**: if another process holds the camera (the app's own bridge, the `gphoto2` CLI, …), `connect`
  fails with "… is busy: another program is using it".

## Future drivers

Each new camera family is another `ICameraDriver` with its own id prefix, registered in `Program.cs`:

- **Nikon** (`nikon:`): the Nikon SDK (MAID/Type0020-style modules) on its own thread, like Canon.
- **Sony** (`sony:`): the Sony Camera Remote SDK (`Cr_Core.dll`), with live view from `GetLiveViewImage`.
- **gphoto2 on Mac/Linux**: the driver above should mostly work as it is. The project's `PlatformTarget` and
  SkiaSharp native assets would need to be cross-platform (`SkiaSharp.NativeAssets.Linux` / `macOS`), the library
  names would need resolving to `libgphoto2.so.6` / `.dylib`, and `_putenv_s` would need to become `setenv`.
- Webcams and HDMI capture devices stay in the renderer (getUserMedia), not in the bridge.
