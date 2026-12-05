# MrowBridge — camera bridge

A small .NET 8 process that owns the cameras. Electron's main process spawns it; the renderer talks to it over a
localhost WebSocket. Vendor SDK crashes take down this process, not the UI (main restarts it automatically).

## Build & run

```sh
npm run bridge:build          # = dotnet build bridge/MrowBridge/MrowBridge.csproj -c Debug
```

Needs the .NET 8 SDK. The first build restores SkiaSharp from NuGet. Output:
`bridge/MrowBridge/bin/Debug/net8.0/MrowBridge.exe`, which is where `src/main/bridge.ts` looks for it.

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
| `--no-stdin-watch` | Don't exit when stdin closes. Use this when running it from a terminal. |

Once it is listening, the bridge prints exactly one line to stdout: `{"event":"ready","port":N}`. All logs go to
stderr. It exits when stdin closes, which happens when the parent Electron process dies.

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
  Drivers/DriverRegistry.cs  merges listCameras across drivers, routes ids by prefix ("sim:", "canon:")
  Drivers/ValueTables.cs     shared ISO / aperture / shutter / exposure-comp tables (semantic values)
  Drivers/Simulated/         always-available "Simulated Camera" (sim:0)
  Drivers/Canon/             Canon EDSDK driver (EdsdkNative, EdsThread, CanonTables, CanonDriver)
  Imaging/                   SkiaSharp previews/thumbs, JPEG marker walker, embedded-JPEG-from-RAW extraction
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
  moves the focus by 1, 5 or 25 units for steps 1, 2 or 3. `autoFocus` snaps back onto the cat.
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
  `DoEvfAf` ON, waits for the AF result or 2.5 s, then OFF.
- **Errors** are reported with the SDK's symbolic name, for example
  `Take picture failed: EDS_ERR_TAKE_PICTURE_AF_NG (0x00008D01) — autofocus failed`.

**Assumptions** (written without access to the SDK or a camera; check these the first time you run against real
hardware):

- EDSDK 13.x, 64-bit, where `EdsDownload` and `EdsCreateMemoryStream` take `EdsUInt64` and
  `EdsDirectoryItemInfo.size` is `EdsUInt64`.
- Default struct packing.
- Exposure-comp values are the low byte of the property.
- Camera ids are `canon:<index>`, re-matched by port name when connecting.

## Future drivers

Each new camera family is another `ICameraDriver` with its own id prefix, registered in `Program.cs`:

- **Nikon** (`nikon:`): the Nikon SDK (MAID/Type0020-style modules) on its own thread, like Canon.
- **Sony** (`sony:`): the Sony Camera Remote SDK (`Cr_Core.dll`), with live view from `GetLiveViewImage`.
- **gphoto2** (`gphoto2:`, Mac/Linux): libgphoto2 via P/Invoke, which covers most PTP cameras. This means making
  the project's `PlatformTarget` and SkiaSharp native assets cross-platform (`SkiaSharp.NativeAssets.Linux` /
  `macOS`).
- Webcams and HDMI capture devices stay in the renderer (getUserMedia), not in the bridge.
