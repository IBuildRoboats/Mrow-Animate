using System.Globalization;
using System.Runtime.InteropServices;
using MrowBridge.Imaging;

namespace MrowBridge.Drivers.Canon;

/// <summary>
/// Canon EOS / PowerShot cameras via Canon EDSDK. The SDK is not redistributable in this repo: the user downloads it
/// from Canon's developer portal and puts the 64-bit DLLs in bridge/vendor/EDSDK/Dll (or sets MROW_EDSDK_DIR).
/// Without it the driver reports itself unavailable and the bridge keeps working with the simulator.
/// </summary>
public sealed class CanonDriver : ICameraDriver
{
    private readonly EdsThread? _thread;
    private readonly List<CanonSession> _sessions = [];
    private readonly Dictionary<string, string> _portById = [];
    private Eds.EdsCameraAddedHandler? _cameraAdded; // keep the delegate alive while registered
    private bool _disposed;

    public string Kind => "canon-edsdk";
    public string IdPrefix => "canon:";
    public bool Available { get; }
    public string? UnavailableReason { get; }

    public event Action? CameraListChanged;

    public CanonDriver()
    {
        var dir = Eds.Locate(out var searched);
        if (dir == null)
        {
            UnavailableReason = $"Canon EDSDK not found (searched: {searched}). See bridge/README.md.";
            return;
        }

        try
        {
            Eds.Load(dir);
            _thread = new EdsThread();
            var init = _thread.Invoke(() =>
            {
                Eds.Check(Eds.EdsInitializeSDK(), "EdsInitializeSDK");
                _cameraAdded = _ =>
                {
                    Log.Info("Canon: camera added");
                    RaiseListChanged();
                    return Eds.EDS_ERR_OK;
                };
                var err = Eds.EdsSetCameraAddedHandler(_cameraAdded, IntPtr.Zero);
                if (err != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(err, "EdsSetCameraAddedHandler"));
                return true;
            });
            if (!init.Wait(TimeSpan.FromSeconds(10))) throw new TimeoutException("EdsInitializeSDK timed out");
            _thread.StartPumping();
            Available = true;
            Log.Info($"Canon EDSDK loaded from {dir}");
        }
        catch (Exception ex)
        {
            var root = ex is AggregateException ae ? ae.GetBaseException() : ex;
            UnavailableReason = root switch
            {
                BadImageFormatException => $"EDSDK in {dir} is not 64-bit (use the EDSDK_64 DLLs)",
                DllNotFoundException => $"EDSDK in {dir} could not be loaded (missing EdsImage.dll or VC++ runtime?): {root.Message}",
                EntryPointNotFoundException => $"EDSDK in {dir} is missing functions (too old?): {root.Message}",
                _ => $"EDSDK failed to initialize: {root.Message}",
            };
            _thread?.Dispose();
            _thread = null;
        }
    }

    internal EdsThread Thread => _thread ?? throw new BridgeException(UnavailableReason ?? "Canon EDSDK unavailable");

    internal void RaiseListChanged() => Task.Run(() => CameraListChanged?.Invoke());

    public async Task<IReadOnlyList<CameraInfo>> ListCamerasAsync()
    {
        if (!Available) return [];
        var list = await Thread.Invoke(() =>
        {
            var result = new List<(string Port, string Desc)>();
            var listRef = IntPtr.Zero;
            try
            {
                Eds.Check(Eds.EdsGetCameraList(out listRef), "EdsGetCameraList");
                Eds.Check(Eds.EdsGetChildCount(listRef, out var count), "EdsGetChildCount");
                for (var i = 0; i < count; i++)
                {
                    var cam = IntPtr.Zero;
                    try
                    {
                        Eds.Check(Eds.EdsGetChildAtIndex(listRef, i, out cam), "EdsGetChildAtIndex");
                        Eds.Check(Eds.EdsGetDeviceInfo(cam, out var info), "EdsGetDeviceInfo");
                        result.Add((info.szPortName ?? "", info.szDeviceDescription ?? "Canon camera"));
                    }
                    finally
                    {
                        Eds.SafeRelease(ref cam);
                    }
                }
            }
            finally
            {
                Eds.SafeRelease(ref listRef);
            }
            return result;
        }).ConfigureAwait(false);

        var cams = new List<CameraInfo>();
        lock (_portById)
        {
            _portById.Clear();
            for (var i = 0; i < list.Count; i++)
            {
                var id = $"canon:{i}";
                _portById[id] = list[i].Port;
                cams.Add(new CameraInfo
                {
                    Id = id,
                    Driver = Kind,
                    Name = list[i].Desc,
                    Port = list[i].Port,
                    Caps = new CameraCaps { LiveView = true, LiveViewZoom = [1, 5, 10], FocusDrive = true, Capture = true, Settings = true, FocusPoint = true },
                });
            }
        }
        return cams;
    }

    public async Task<ICameraSession> OpenAsync(string cameraId, ISessionSink sink)
    {
        if (!Available) throw new BridgeException(UnavailableReason ?? "Canon EDSDK unavailable");
        if (!int.TryParse(cameraId.AsSpan(IdPrefix.Length), NumberStyles.Integer, CultureInfo.InvariantCulture, out var index) || index < 0)
            throw new BridgeException($"Bad Canon camera id '{cameraId}'");
        string? port;
        lock (_portById) _portById.TryGetValue(cameraId, out port);

        var (camRef, info) = await Thread.Invoke(() =>
        {
            var listRef = IntPtr.Zero;
            try
            {
                Eds.Check(Eds.EdsGetCameraList(out listRef), "EdsGetCameraList");
                Eds.Check(Eds.EdsGetChildCount(listRef, out var count), "EdsGetChildCount");
                // Prefer the camera on the same port as when listed (indices shift when cameras come and go).
                var chosen = IntPtr.Zero;
                Eds.EdsDeviceInfo chosenInfo = default;
                for (var i = 0; i < count; i++)
                {
                    Eds.Check(Eds.EdsGetChildAtIndex(listRef, i, out var cam), "EdsGetChildAtIndex");
                    var err = Eds.EdsGetDeviceInfo(cam, out var di);
                    var match = err == Eds.EDS_ERR_OK && (port != null ? di.szPortName == port : i == index);
                    if (match && chosen == IntPtr.Zero)
                    {
                        chosen = cam;
                        chosenInfo = di;
                    }
                    else
                    {
                        Eds.EdsRelease(cam);
                    }
                }
                if (chosen == IntPtr.Zero) throw new BridgeException($"Canon camera '{cameraId}' is no longer connected");
                return (chosen, chosenInfo);
            }
            finally
            {
                Eds.SafeRelease(ref listRef);
            }
        }).ConfigureAwait(false);

        var cameraInfo = new CameraInfo
        {
            Id = cameraId,
            Driver = Kind,
            Name = info.szDeviceDescription ?? "Canon camera",
            Port = info.szPortName ?? "",
            Caps = new CameraCaps { LiveView = true, LiveViewZoom = [1, 5, 10], FocusDrive = true, Capture = true, Settings = true, FocusPoint = true },
        };
        var session = new CanonSession(this, camRef, cameraInfo, sink);
        try
        {
            await session.OpenAsync().ConfigureAwait(false);
        }
        catch
        {
            await session.DisposeAsync().ConfigureAwait(false);
            throw;
        }
        lock (_sessions) _sessions.Add(session);
        return session;
    }

    internal void Forget(CanonSession s)
    {
        lock (_sessions) _sessions.Remove(s);
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_thread == null) return;
        CanonSession[] open;
        lock (_sessions) open = [.. _sessions];
        foreach (var s in open)
        {
            try { s.DisposeAsync().AsTask().Wait(TimeSpan.FromSeconds(3)); }
            catch (Exception ex) { Log.Warn($"Canon: closing session failed: {ex.GetBaseException().Message}"); }
        }
        _thread.Shutdown(() =>
        {
            Eds.EdsSetCameraAddedHandler(null, IntPtr.Zero);
            Eds.EdsTerminateSDK();
        }, TimeSpan.FromSeconds(3));
        _cameraAdded = null;
    }
}

/// <summary>One open Canon camera. All SDK work goes through the driver's <see cref="EdsThread"/>.</summary>
internal sealed class CanonSession : ICameraSession
{
    private sealed record PropDef(
        string Id, string Label, string Group, uint EdsId,
        Func<uint, PropertyOption> ToOption,
        Func<string, uint?> FromValue,
        bool ReadOnly = false,
        Func<List<PropertyOption>>? FallbackOptions = null,
        bool IsString = false);

    private static readonly PropDef[] Defs = BuildDefs();

    private readonly CanonDriver _driver;
    private readonly EdsThread _t;
    private readonly ISessionSink _sink;
    private IntPtr _cam;
    private bool _sessionOpen;
    private volatile bool _dead;
    private int _disposed;

    // Keep delegates referenced for as long as they are registered with the SDK.
    private Eds.EdsPropertyEventHandler? _propHandler;
    private Eds.EdsObjectEventHandler? _objHandler;
    private Eds.EdsStateEventHandler? _stateHandler;

    // Live view
    private readonly object _lvGate = new();
    private CancellationTokenSource? _lvCts;
    private Task? _lvTask;
    private volatile bool _lvPaused;
    private Eds.EdsSize _coord;                 // Evf coordinate system (sensor space for zoom position)
    private Eds.EdsSize _lastZoomRectSize;
    private uint _lastZoom = 1;

    // Capture
    private readonly SemaphoreSlim _captureLock = new(1, 1);
    private TaskCompletionSource<IntPtr>? _pendingTransfer;

    // Battery: the SDK usually reports level changes itself; a cheap re-read every minute (and after each capture)
    // covers bodies that don't. Only pushed when it differs from what the client last got.
    private static readonly TimeSpan BatteryPoll = TimeSpan.FromMinutes(1);
    private static readonly PropDef BatteryDef = Array.Find(Defs, d => d.Id == PropIds.BatteryLevel)!;
    private Timer? _batteryTimer;
    private string? _batterySent;
    private TaskCompletionSource<bool>? _afDone;

    public CameraInfo Info { get; }

    public CanonSession(CanonDriver driver, IntPtr cam, CameraInfo info, ISessionSink sink)
    {
        _driver = driver;
        _t = driver.Thread;
        _cam = cam;
        Info = info;
        _sink = sink;
    }

    // ------------------------------------------------------------------ open / close

    public Task OpenAsync() => _t.Invoke(() =>
    {
        _propHandler = OnPropertyEvent;
        _objHandler = OnObjectEvent;
        _stateHandler = OnStateEvent;
        Eds.Check(Eds.EdsSetPropertyEventHandler(_cam, Eds.kEdsPropertyEvent_All, _propHandler, IntPtr.Zero), "EdsSetPropertyEventHandler");
        Eds.Check(Eds.EdsSetObjectEventHandler(_cam, Eds.kEdsObjectEvent_All, _objHandler, IntPtr.Zero), "EdsSetObjectEventHandler");
        Eds.Check(Eds.EdsSetCameraStateEventHandler(_cam, Eds.kEdsStateEvent_All, _stateHandler, IntPtr.Zero), "EdsSetCameraStateEventHandler");
        Eds.Check(Eds.EdsOpenSession(_cam), "EdsOpenSession");
        _sessionOpen = true;

        // Captures always come to the PC; never to the card.
        PrepareHostSave();

        var name = TryGetString(_cam, Eds.kEdsPropID_ProductName);
        if (!string.IsNullOrWhiteSpace(name)) Info.Name = name;
        Log.Info($"Canon: session open on {Info.Name} ({Info.Port})");
        _batteryTimer = new Timer(_ => PollBattery(), null, BatteryPoll, BatteryPoll);
    });

    /// <summary>Queues one battery read on the SDK thread (skipped while a capture is in progress).</summary>
    private void PollBattery()
    {
        if (_dead || _lvPaused || Volatile.Read(ref _disposed) == 1) return;
        _t.Post(() =>
        {
            if (_cam == IntPtr.Zero || _dead) return;
            var p = ReadProperty(BatteryDef);
            if (p == null || p.Value == _batterySent) return;
            _batterySent = p.Value;
            _sink.PropertyChanged(p);
        });
    }

    private void PrepareHostSave()
    {
        var err = SetUInt(_cam, Eds.kEdsPropID_SaveTo, Eds.kEdsSaveTo_Host);
        if (err != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(err, "Set SaveTo=Host"));
        // With SaveTo=Host the camera needs to believe the PC has free space, or it reports "card full".
        var cap = new Eds.EdsCapacity { numberOfFreeClusters = 0x7FFFFFFF, bytesPerSector = 0x1000, reset = 1 };
        err = Eds.EdsSetCapacity(_cam, cap);
        if (err != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(err, "EdsSetCapacity"));
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;
        if (_batteryTimer != null) await _batteryTimer.DisposeAsync().ConfigureAwait(false);
        try { await StopLiveViewAsync().ConfigureAwait(false); }
        catch (Exception ex) { Log.Warn($"Canon: stop live view on close failed: {ex.Message}"); }
        _pendingTransfer?.TrySetException(new BridgeException("Camera closed"));
        try
        {
            await _t.Invoke(() =>
            {
                if (_cam == IntPtr.Zero) return;
                Eds.EdsSetPropertyEventHandler(_cam, Eds.kEdsPropertyEvent_All, null, IntPtr.Zero);
                Eds.EdsSetObjectEventHandler(_cam, Eds.kEdsObjectEvent_All, null, IntPtr.Zero);
                Eds.EdsSetCameraStateEventHandler(_cam, Eds.kEdsStateEvent_All, null, IntPtr.Zero);
                if (_sessionOpen && !_dead)
                {
                    var err = Eds.EdsCloseSession(_cam);
                    if (err != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(err, "EdsCloseSession"));
                }
                _sessionOpen = false;
                Eds.SafeRelease(ref _cam);
            }).WaitAsync(TimeSpan.FromSeconds(5)).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            Log.Warn($"Canon: close failed: {ex.Message}");
        }
        _driver.Forget(this);
    }

    private void EnsureAlive()
    {
        if (_dead || Volatile.Read(ref _disposed) == 1) throw new BridgeException("Camera is disconnected");
    }

    // ------------------------------------------------------------------ SDK callbacks (run on the EDSDK thread)

    private uint OnPropertyEvent(uint inEvent, uint propId, uint inParam, IntPtr ctx)
    {
        if (inEvent is Eds.kEdsPropertyEvent_PropertyChanged or Eds.kEdsPropertyEvent_PropertyDescChanged)
        {
            var def = Array.Find(Defs, d => d.EdsId == propId);
            if (def != null)
            {
                _t.Post(() =>
                {
                    if (_cam == IntPtr.Zero || _dead) return;
                    var p = ReadProperty(def);
                    if (p == null) return;
                    if (def == BatteryDef) _batterySent = p.Value;
                    _sink.PropertyChanged(p);
                });
            }
        }
        return Eds.EDS_ERR_OK;
    }

    private uint OnObjectEvent(uint inEvent, IntPtr inRef, IntPtr ctx)
    {
        if (inEvent is Eds.kEdsObjectEvent_DirItemRequestTransfer or Eds.kEdsObjectEvent_DirItemCreated && inRef != IntPtr.Zero)
        {
            var pending = _pendingTransfer;
            if (pending != null && pending.TrySetResult(inRef))
                return Eds.EDS_ERR_OK; // ownership of inRef passes to CaptureAsync, which releases it
            if (inEvent == Eds.kEdsObjectEvent_DirItemRequestTransfer)
            {
                // Shot taken on the camera body (not requested by us): cancel the transfer so the camera isn't stuck.
                Log.Warn("Canon: unexpected transfer request (shutter pressed on the camera?); cancelling it");
                Eds.EdsDownloadCancel(inRef);
                Task.Run(() => _sink.Error("A photo taken with the camera's own shutter button was not saved — use Mrow's capture button."));
            }
        }
        if (inRef != IntPtr.Zero) Eds.EdsRelease(inRef);
        return Eds.EDS_ERR_OK;
    }

    private uint OnStateEvent(uint inEvent, uint data, IntPtr ctx)
    {
        switch (inEvent)
        {
            case Eds.kEdsStateEvent_Shutdown:
                _dead = true;
                Log.Warn($"Canon: {Info.Name} shut down / disconnected");
                _pendingTransfer?.TrySetException(new BridgeException("Camera disconnected during capture"));
                _lvCts?.Cancel();
                // Off the SDK thread: the session teardown this triggers calls back into the SDK,
                // which must not happen re-entrantly from inside an event handler.
                Task.Run(() => _sink.Disconnected("Camera disconnected or turned off"));
                _driver.RaiseListChanged();
                break;
            case Eds.kEdsStateEvent_WillSoonShutDown:
                _t.Post(() =>
                {
                    if (_cam != IntPtr.Zero && !_dead) Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_ExtendShutDownTimer, 0);
                });
                break;
            case Eds.kEdsStateEvent_CaptureError:
                _pendingTransfer?.TrySetException(new BridgeException($"Camera reported a capture error ({Eds.ErrorName(data)})"));
                break;
            case Eds.kEdsStateEvent_InternalError:
                Task.Run(() => _sink.Error("Camera reported an internal error"));
                break;
            case Eds.kEdsStateEvent_AfResult:
                _afDone?.TrySetResult(data != 0);
                break;
        }
        return Eds.EDS_ERR_OK;
    }

    // ------------------------------------------------------------------ properties

    private static PropDef[] BuildDefs()
    {
        static Func<string, uint?> From(ValueTable t) => v => t.TryGetCode(v, out var c) ? c : null;
        var compTable = ExposureTables.ExposureComp;
        return
        [
            new(PropIds.Iso, "ISO", PropertyGroups.Exposure, Eds.kEdsPropID_ISOSpeed, ExposureTables.Iso.ToOption, From(ExposureTables.Iso)),
            new(PropIds.Aperture, "Aperture", PropertyGroups.Exposure, Eds.kEdsPropID_Av, ExposureTables.Aperture.ToOption, From(ExposureTables.Aperture)),
            new(PropIds.Shutter, "Shutter speed", PropertyGroups.Exposure, Eds.kEdsPropID_Tv, ExposureTables.Shutter.ToOption, From(ExposureTables.Shutter)),
            new(PropIds.ExposureComp, "Exposure comp.", PropertyGroups.Exposure, Eds.kEdsPropID_ExposureCompensation,
                c => compTable.ToOption(c & 0xFF), From(compTable)),
            new(PropIds.MeteringMode, "Metering", PropertyGroups.Exposure, Eds.kEdsPropID_MeteringMode, CanonTables.MeteringMode.ToOption, From(CanonTables.MeteringMode)),
            new(PropIds.WhiteBalance, "White balance", PropertyGroups.Image, Eds.kEdsPropID_WhiteBalance, CanonTables.WhiteBalance.ToOption, From(CanonTables.WhiteBalance)),
            new(PropIds.ColorTemp, "Color temperature", PropertyGroups.Image, Eds.kEdsPropID_ColorTemperature,
                c => new PropertyOption(c.ToString(CultureInfo.InvariantCulture), $"{c}K"),
                v => uint.TryParse(v, NumberStyles.Integer, CultureInfo.InvariantCulture, out var k) && k is >= 2000 and <= 12000 ? k : null,
                FallbackOptions: CanonTables.ColorTempOptions),
            new(PropIds.Quality, "Image quality", PropertyGroups.Image, Eds.kEdsPropID_ImageQuality, CanonTables.QualityOption,
                v => CanonTables.TryQualityCode(v, out var c) ? c : null),
            new(PropIds.PictureStyle, "Picture style", PropertyGroups.Image, Eds.kEdsPropID_PictureStyle, CanonTables.PictureStyle.ToOption, From(CanonTables.PictureStyle)),
            new(PropIds.AfMode, "Focus mode", PropertyGroups.Focus, Eds.kEdsPropID_AFMode, CanonTables.AfMode.ToOption, From(CanonTables.AfMode)),
            new(PropIds.DriveMode, "Drive mode", PropertyGroups.Drive, Eds.kEdsPropID_DriveMode, CanonTables.DriveMode.ToOption, From(CanonTables.DriveMode)),
            new(PropIds.AeMode, "Shooting mode", PropertyGroups.Other, Eds.kEdsPropID_AEMode, CanonTables.AeMode.ToOption, _ => null, ReadOnly: true),
            new(PropIds.BatteryLevel, "Battery", PropertyGroups.Other, Eds.kEdsPropID_BatteryLevel,
                c => c == 0xFFFFFFFF ? new PropertyOption("AC", "AC power") : new PropertyOption($"{c}%", $"{c}%"), _ => null, ReadOnly: true),
            new(PropIds.AvailableShots, "Shots left", PropertyGroups.Other, Eds.kEdsPropID_AvailableShots,
                c => new PropertyOption(c.ToString(CultureInfo.InvariantCulture), c.ToString(CultureInfo.InvariantCulture)), _ => null, ReadOnly: true),
            new("lensName", "Lens", PropertyGroups.Other, Eds.kEdsPropID_LensName, _ => new PropertyOption("", ""), _ => null, ReadOnly: true, IsString: true),
        ];
    }

    /// <summary>Reads one property (SDK thread). Null when the camera does not have it.</summary>
    private CameraProperty? ReadProperty(PropDef def)
    {
        if (def.IsString)
        {
            var s = TryGetString(_cam, def.EdsId);
            if (string.IsNullOrEmpty(s)) return null;
            return new CameraProperty { Id = def.Id, Label = def.Label, Group = def.Group, Value = s, Readonly = true };
        }

        var err = GetUInt(_cam, def.EdsId, out var code);
        if (err != Eds.EDS_ERR_OK)
        {
            if (err is not (Eds.EDS_ERR_PROPERTIES_UNAVAILABLE or Eds.EDS_ERR_NOT_SUPPORTED))
                Log.Warn(Eds.Describe(err, $"read {def.Id}"));
            return null;
        }

        var options = new List<PropertyOption>();
        if (!def.ReadOnly)
        {
            foreach (var c in GetDescCodes(def.EdsId))
            {
                var opt = def.ToOption(c);
                if (options.All(o => o.Value != opt.Value)) options.Add(opt);
            }
            if (options.Count == 0 && def.FallbackOptions != null) options = def.FallbackOptions();
        }
        var current = def.ToOption(code);
        var readOnly = def.ReadOnly || options.Count == 0;
        if (!readOnly && options.All(o => o.Value != current.Value)) options.Insert(0, current);
        return new CameraProperty
        {
            Id = def.Id,
            Label = def.Label,
            Group = def.Group,
            Value = current.Value,
            Options = options,
            Readonly = readOnly,
        };
    }

    private unsafe List<uint> GetDescCodes(uint propId)
    {
        var list = new List<uint>();
        var err = Eds.EdsGetPropertyDesc(_cam, propId, out var desc);
        if (err != Eds.EDS_ERR_OK) return list;
        var n = Math.Clamp(desc.numElements, 0, 128);
        for (var i = 0; i < n; i++) list.Add(unchecked((uint)desc.propDesc[i]));
        return list;
    }

    public Task<IReadOnlyList<CameraProperty>> GetPropertiesAsync()
    {
        EnsureAlive();
        return _t.Invoke<IReadOnlyList<CameraProperty>>(() =>
        {
            var list = new List<CameraProperty>();
            foreach (var def in Defs)
            {
                var p = ReadProperty(def);
                if (p != null) list.Add(p);
            }
            return list;
        });
    }

    public async Task<CameraProperty> SetPropertyAsync(string id, string value)
    {
        EnsureAlive();
        var def = Array.Find(Defs, d => d.Id == id) ?? throw new BridgeException($"Unknown property '{id}'");
        if (def.ReadOnly) throw new BridgeException($"{def.Label} is read-only");
        var code = def.FromValue(value) ?? throw new BridgeException($"Invalid value '{value}' for {def.Label}");

        await RetryBusyAsync(() =>
        {
            var allowed = GetDescCodes(def.EdsId);
            if (allowed.Count > 0 && !allowed.Contains(code) && def.FallbackOptions == null)
                throw new BridgeException($"{def.Label} '{value}' is not available on this camera right now");
            return SetUInt(_cam, def.EdsId, code);
        }, $"set {def.Label}").ConfigureAwait(false);

        var updated = await _t.Invoke(() => ReadProperty(def)).ConfigureAwait(false);
        return updated ?? throw new BridgeException($"{def.Label} is not available");
    }

    /// <summary>Runs an SDK call on the SDK thread, retrying while the camera reports busy.</summary>
    private async Task RetryBusyAsync(Func<uint> call, string what, int attempts = 10)
    {
        for (var i = 0; ; i++)
        {
            var err = await _t.Invoke(call).ConfigureAwait(false);
            if (err == Eds.EDS_ERR_OK) return;
            if ((err == Eds.EDS_ERR_DEVICE_BUSY || err == 0x00002019 /* PTP_DEVICE_BUSY */) && i < attempts - 1)
            {
                await Task.Delay(100).ConfigureAwait(false);
                continue;
            }
            if (err == Eds.EDS_ERR_COMM_DISCONNECTED) _dead = true;
            throw new BridgeException(Eds.Describe(err, what));
        }
    }

    // ------------------------------------------------------------------ live view

    public async Task StartLiveViewAsync()
    {
        EnsureAlive();
        lock (_lvGate)
        {
            if (_lvTask is { IsCompleted: false }) return;
        }
        await _t.Invoke(() =>
        {
            // Some bodies need Evf_Mode=1 before the PC output can be enabled; ignore errors (not all have it).
            var err = SetUInt(_cam, Eds.kEdsPropID_Evf_Mode, 1);
            if (err != Eds.EDS_ERR_OK) Log.Info($"Canon: {Eds.Describe(err, "Evf_Mode=1")} (ignored)");
            uint device = 0;
            GetUInt(_cam, Eds.kEdsPropID_Evf_OutputDevice, out device);
            Eds.Check(SetUInt(_cam, Eds.kEdsPropID_Evf_OutputDevice, device | Eds.kEdsEvfOutputDevice_PC), "Enable live view (Evf_OutputDevice |= PC)");
            if (GetStruct(_cam, Eds.kEdsPropID_Evf_CoordinateSystem, out Eds.EdsSize coord) == Eds.EDS_ERR_OK) _coord = coord;
        }).ConfigureAwait(false);

        lock (_lvGate)
        {
            _lvCts = new CancellationTokenSource();
            var ct = _lvCts.Token;
            _lvTask = Task.Run(() => LiveViewLoop(ct), ct);
        }
    }

    public async Task StopLiveViewAsync()
    {
        Task? task;
        lock (_lvGate)
        {
            _lvCts?.Cancel();
            task = _lvTask;
            _lvTask = null;
        }
        if (task == null) return;
        try { await task.ConfigureAwait(false); } catch (OperationCanceledException) { }
        if (_dead || _cam == IntPtr.Zero) return;
        await _t.Invoke(() =>
        {
            if (_cam == IntPtr.Zero) return;
            if (GetUInt(_cam, Eds.kEdsPropID_Evf_OutputDevice, out var device) == Eds.EDS_ERR_OK)
            {
                var err = SetUInt(_cam, Eds.kEdsPropID_Evf_OutputDevice, device & ~Eds.kEdsEvfOutputDevice_PC);
                if (err != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(err, "Disable live view"));
            }
        }).ConfigureAwait(false);
    }

    private sealed record EvfFrame(byte[] Jpeg, LiveViewFrameHeader Header);

    private async Task LiveViewLoop(CancellationToken ct)
    {
        var failures = 0;
        var reported = false;
        while (!ct.IsCancellationRequested && !_dead)
        {
            if (_lvPaused || !_sink.WantsFrame)
            {
                await Task.Delay(8, ct).ConfigureAwait(false);
                continue;
            }
            try
            {
                var frame = await _t.Invoke(DownloadEvfFrame).ConfigureAwait(false);
                if (frame == null)
                {
                    // Not ready yet (live view starting up) or busy: try again shortly.
                    await Task.Delay(30, ct).ConfigureAwait(false);
                    continue;
                }
                failures = 0;
                reported = false;
                _sink.LiveFrame(frame.Header, frame.Jpeg);
            }
            catch (OperationCanceledException) { throw; }
            catch (Exception ex)
            {
                failures++;
                if (ex is EdsException { Code: Eds.EDS_ERR_COMM_DISCONNECTED })
                {
                    _dead = true;
                    _sink.Disconnected("Camera disconnected");
                    return;
                }
                if (failures >= 20 && !reported)
                {
                    reported = true;
                    _sink.Error($"Live view: {ex.Message}");
                }
                await Task.Delay(Math.Min(1000, 50 * failures), ct).ConfigureAwait(false);
            }
        }
    }

    /// <summary>One live view frame (SDK thread). Null when the camera isn't ready.</summary>
    private EvfFrame? DownloadEvfFrame()
    {
        if (_cam == IntPtr.Zero) return null;
        var stream = IntPtr.Zero;
        var evf = IntPtr.Zero;
        try
        {
            Eds.Check(Eds.EdsCreateMemoryStream(0, out stream), "EdsCreateMemoryStream");
            Eds.Check(Eds.EdsCreateEvfImageRef(stream, out evf), "EdsCreateEvfImageRef");
            var err = Eds.EdsDownloadEvfImage(_cam, evf);
            if (err is Eds.EDS_ERR_OBJECT_NOTREADY or Eds.EDS_ERR_DEVICE_BUSY) return null;
            Eds.Check(err, "EdsDownloadEvfImage");

            Eds.Check(Eds.EdsGetPointer(stream, out var ptr), "EdsGetPointer");
            Eds.Check(Eds.EdsGetLength(stream, out var len), "EdsGetLength");
            if (len == 0 || len > int.MaxValue) return null;
            var jpeg = new byte[(int)len];
            Marshal.Copy(ptr, jpeg, 0, jpeg.Length);
            if (!Jpeg.TryGetSize(jpeg, out var w, out var h)) return null;

            var zoom = GetUInt(evf, Eds.kEdsPropID_Evf_Zoom, out var z) == Eds.EDS_ERR_OK && z > 0 ? z : 1u;
            if (GetStruct(evf, Eds.kEdsPropID_Evf_CoordinateSystem, out Eds.EdsSize coord) == Eds.EDS_ERR_OK && coord.width > 0)
                _coord = coord;

            NormRect? rect = null;
            if (zoom > 1 && _coord.width > 0 && _coord.height > 0)
            {
                if (GetStruct(evf, Eds.kEdsPropID_Evf_ZoomRect, out Eds.EdsRect zr) == Eds.EDS_ERR_OK && zr.size.width > 0)
                {
                    _lastZoomRectSize = zr.size;
                    rect = Normalize(zr.point.x, zr.point.y, zr.size.width, zr.size.height);
                }
                else if (GetStruct(evf, Eds.kEdsPropID_Evf_ZoomPosition, out Eds.EdsPoint zp) == Eds.EDS_ERR_OK)
                {
                    // Older bodies: no ZoomRect; approximate its size from the zoom factor.
                    rect = Normalize(zp.x, zp.y, _coord.width / (int)zoom, _coord.height / (int)zoom);
                }
            }
            _lastZoom = zoom;
            return new EvfFrame(jpeg, new LiveViewFrameHeader { W = w, H = h, Zoom = (int)zoom, ZoomRect = rect });
        }
        finally
        {
            Eds.SafeRelease(ref evf);
            Eds.SafeRelease(ref stream);
        }
    }

    private NormRect Normalize(int x, int y, int w, int h)
    {
        double cw = _coord.width, ch = _coord.height;
        var nx = Math.Clamp(x / cw, 0, 1);
        var ny = Math.Clamp(y / ch, 0, 1);
        return new NormRect(nx, ny, Math.Clamp(w / cw, 0, 1 - nx), Math.Clamp(h / ch, 0, 1 - ny));
    }

    public async Task SetLiveViewZoomAsync(int zoom, NormPoint center)
    {
        EnsureAlive();
        await RetryBusyAsync(() =>
        {
            if (_coord.width <= 0 && GetStruct(_cam, Eds.kEdsPropID_Evf_CoordinateSystem, out Eds.EdsSize coord) == Eds.EDS_ERR_OK)
                _coord = coord;
            if (_coord.width <= 0) return SetUInt(_cam, Eds.kEdsPropID_Evf_Zoom, (uint)zoom);

            var pos = EvfPosition(zoom, center);
            // Position first so the zoom lands where the user clicked; some bodies only accept it once zoomed.
            var posErr = SetStruct(_cam, Eds.kEdsPropID_Evf_ZoomPosition, pos);
            var err = SetUInt(_cam, Eds.kEdsPropID_Evf_Zoom, (uint)zoom);
            if (err != Eds.EDS_ERR_OK) return err;
            if (posErr != Eds.EDS_ERR_OK && zoom > 1) return SetStruct(_cam, Eds.kEdsPropID_Evf_ZoomPosition, pos);
            return Eds.EDS_ERR_OK;
        }, "Set live view zoom").ConfigureAwait(false);
    }

    /// <summary>
    /// Evf zoom position (top-left of the zoom box, camera coordinate system) for a box centered on
    /// <paramref name="center"/>. At 1x the same position places the live view AF frame (and the next 5x box).
    /// Needs <see cref="_coord"/>.
    /// </summary>
    private Eds.EdsPoint EvfPosition(int zoom, NormPoint center)
    {
        // Size of the zoomed area in the coordinate system: use what the camera last reported for this zoom.
        int rw, rh;
        if (zoom > 1 && _lastZoom == (uint)zoom && _lastZoomRectSize.width > 0)
        {
            rw = _lastZoomRectSize.width;
            rh = _lastZoomRectSize.height;
        }
        else
        {
            var z = Math.Max(zoom, 5); // at 1x the position is the AF/zoom frame for the next 5x
            rw = _coord.width / z;
            rh = _coord.height / z;
        }
        return new Eds.EdsPoint
        {
            x = Math.Clamp((int)Math.Round(center.X * _coord.width - rw / 2.0), 0, Math.Max(0, _coord.width - rw)),
            y = Math.Clamp((int)Math.Round(center.Y * _coord.height - rh / 2.0), 0, Math.Max(0, _coord.height - rh)),
        };
    }

    public Task DriveFocusAsync(int step)
    {
        EnsureAlive();
        var param = step switch
        {
            -3 => Eds.kEdsEvfDriveLens_Near3,
            -2 => Eds.kEdsEvfDriveLens_Near2,
            -1 => Eds.kEdsEvfDriveLens_Near1,
            1 => Eds.kEdsEvfDriveLens_Far1,
            2 => Eds.kEdsEvfDriveLens_Far2,
            _ => Eds.kEdsEvfDriveLens_Far3,
        };
        return RetryBusyAsync(() => Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_DriveLensEvf, param),
            "Drive focus (needs live view and the lens switch on AF)");
    }

    public async Task AutoFocusAsync(NormPoint? point = null)
    {
        EnsureAlive();
        if (point != null)
        {
            // Move the live view AF frame (= the zoom box: zoomed in, this recenters the zoomed area; the frames'
            // ZoomRect reports where it landed).
            await RetryBusyAsync(() =>
            {
                if (_coord.width <= 0 && GetStruct(_cam, Eds.kEdsPropID_Evf_CoordinateSystem, out Eds.EdsSize coord) == Eds.EDS_ERR_OK)
                    _coord = coord;
                if (_coord.width <= 0) return Eds.EDS_ERR_NOT_SUPPORTED;
                return SetStruct(_cam, Eds.kEdsPropID_Evf_ZoomPosition, EvfPosition((int)Math.Max(1u, _lastZoom), point));
            }, "Move AF point (live view on, AF method set to a single-point mode?)").ConfigureAwait(false);
            await Task.Delay(120).ConfigureAwait(false);
        }
        var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        _afDone = done;
        try
        {
            await RetryBusyAsync(() => Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_DoEvfAf, Eds.kEdsCameraCommand_EvfAf_ON),
                "Autofocus").ConfigureAwait(false);
            // Wait for the AF result event (not all bodies send it).
            await Task.WhenAny(done.Task, Task.Delay(2500)).ConfigureAwait(false);
        }
        finally
        {
            _afDone = null;
            if (!_dead)
            {
                await _t.Invoke(() => Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_DoEvfAf, Eds.kEdsCameraCommand_EvfAf_OFF))
                    .ConfigureAwait(false);
            }
        }
    }

    // ------------------------------------------------------------------ capture

    public async Task<CaptureResult> CaptureAsync(CaptureRequest req)
    {
        EnsureAlive();
        await _captureLock.WaitAsync().ConfigureAwait(false);
        var tcs = new TaskCompletionSource<IntPtr>(TaskCreationOptions.RunContinuationsAsynchronously);
        IntPtr item = IntPtr.Zero;
        var consumed = false;
        try
        {
            // Settings at capture time.
            var props = await GetPropertiesAsync().ConfigureAwait(false);
            var settings = props.ToDictionary(p => p.Id, p => p.Value);
            var exposure = props.FirstOrDefault(p => p.Id == PropIds.Shutter) is { } tv ? ExposureTables.ShutterSeconds(tv.Value) ?? 0 : 0;

            _lvPaused = true;
            _pendingTransfer = tcs;
            await _t.Invoke(PrepareHostSave).ConfigureAwait(false);
            await RetryBusyAsync(() =>
            {
                var err = Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_PressShutterButton, Eds.kEdsCameraCommand_ShutterButton_Completely_NonAF);
                if (err == Eds.EDS_ERR_OK)
                {
                    var off = Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_PressShutterButton, Eds.kEdsCameraCommand_ShutterButton_OFF);
                    if (off != Eds.EDS_ERR_OK) Log.Warn(Eds.Describe(off, "Release shutter button"));
                    return err;
                }
                if (err is Eds.EDS_ERR_DEVICE_BUSY or 0x00002019) return err;
                // Older bodies without PressShutterButton.
                Log.Info($"Canon: {Eds.Describe(err, "PressShutterButton")}; falling back to TakePicture");
                return Eds.EdsSendCommand(_cam, Eds.kEdsCameraCommand_TakePicture, 0);
            }, "Take picture", attempts: 30).ConfigureAwait(false);

            var timeout = TimeSpan.FromSeconds(30 + Math.Min(exposure, 60));
            try
            {
                item = await tcs.Task.WaitAsync(timeout).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                throw new BridgeException($"Camera took the picture but did not send it within {timeout.TotalSeconds:0}s");
            }

            var toDownload = item;
            item = IntPtr.Zero;
            consumed = true; // DownloadItem always releases it
            var (bytes, cameraName) = await _t.Invoke(() => DownloadItem(toDownload)).ConfigureAwait(false);

            var ext = Path.GetExtension(cameraName);
            if (string.IsNullOrEmpty(ext)) ext = Jpeg.IsJpeg(bytes) ? ".JPG" : ".CR3";
            var file = Path.GetFullPath(Path.Combine(req.Dir, req.BaseName + ext.ToUpperInvariant()));

            var size = await Task.Run(() =>
            {
                Directory.CreateDirectory(req.Dir);
                var tmp = file + ".tmp";
                File.WriteAllBytes(tmp, bytes);
                File.Move(tmp, file, overwrite: true);
                return Previews.WriteFromOriginal(bytes, req.PreviewPath, req.ThumbPath);
            }).ConfigureAwait(false);
            if (size == null)
                throw new BridgeException($"Saved {file} but could not make a preview (no embedded JPEG found)");

            return new CaptureResult
            {
                File = file,
                PreviewPath = req.PreviewPath,
                ThumbPath = req.ThumbPath,
                Width = size.Value.Width,
                Height = size.Value.Height,
                Settings = settings,
            };
        }
        finally
        {
            _pendingTransfer = null;
            _lvPaused = false;
            // A shot is the biggest battery drain: look again soon.
            try { _batteryTimer?.Change(TimeSpan.FromSeconds(2), BatteryPoll); } catch (ObjectDisposedException) { }
            // Seal the TCS so a late transfer goes to the "unexpected" path (cancel + release) in OnObjectEvent.
            // If it completed but we never took the item (timeout / error race), hand it back to the camera here.
            if (!tcs.TrySetCanceled() && tcs.Task.IsCompletedSuccessfully && !consumed && item == IntPtr.Zero)
                item = tcs.Task.Result;
            if (item != IntPtr.Zero)
            {
                var leaked = item;
                await _t.Invoke(() =>
                {
                    Eds.EdsDownloadCancel(leaked);
                    Eds.EdsRelease(leaked);
                }).ConfigureAwait(false);
            }
            _captureLock.Release();
        }
    }

    /// <summary>Downloads a directory item fully into memory (SDK thread). Always releases <paramref name="item"/>.</summary>
    private (byte[] Bytes, string FileName) DownloadItem(IntPtr item)
    {
        var stream = IntPtr.Zero;
        var completed = false;
        try
        {
            Eds.Check(Eds.EdsGetDirectoryItemInfo(item, out var info), "EdsGetDirectoryItemInfo");
            if (info.size == 0 || info.size > int.MaxValue) throw new BridgeException($"Unexpected image size {info.size} bytes");
            Eds.Check(Eds.EdsCreateMemoryStream(info.size, out stream), "EdsCreateMemoryStream");
            Eds.Check(Eds.EdsDownload(item, info.size, stream), "EdsDownload");
            Eds.Check(Eds.EdsDownloadComplete(item), "EdsDownloadComplete");
            completed = true;
            Eds.Check(Eds.EdsGetPointer(stream, out var ptr), "EdsGetPointer");
            Eds.Check(Eds.EdsGetLength(stream, out var len), "EdsGetLength");
            var n = (int)Math.Min(len, info.size);
            var bytes = new byte[n];
            Marshal.Copy(ptr, bytes, 0, n);
            Log.Info($"Canon: downloaded {info.szFileName} ({n:N0} bytes)");
            return (bytes, info.szFileName ?? "");
        }
        finally
        {
            if (!completed) Eds.EdsDownloadCancel(item);
            Eds.SafeRelease(ref stream);
            Eds.EdsRelease(item);
        }
    }

    // ------------------------------------------------------------------ property helpers (SDK thread)

    private static unsafe uint GetUInt(IntPtr r, uint propId, out uint value)
    {
        uint v = 0;
        var err = Eds.EdsGetPropertyData(r, propId, 0, sizeof(uint), (IntPtr)(&v));
        value = v;
        return err;
    }

    private static unsafe uint SetUInt(IntPtr r, uint propId, uint value) =>
        Eds.EdsSetPropertyData(r, propId, 0, sizeof(uint), (IntPtr)(&value));

    private static unsafe uint GetStruct<T>(IntPtr r, uint propId, out T value) where T : unmanaged
    {
        T v = default;
        var err = Eds.EdsGetPropertyData(r, propId, 0, (uint)sizeof(T), (IntPtr)(&v));
        value = v;
        return err;
    }

    private static unsafe uint SetStruct<T>(IntPtr r, uint propId, T value) where T : unmanaged =>
        Eds.EdsSetPropertyData(r, propId, 0, (uint)sizeof(T), (IntPtr)(&value));

    private static string? TryGetString(IntPtr r, uint propId)
    {
        if (Eds.EdsGetPropertySize(r, propId, 0, out _, out var size) != Eds.EDS_ERR_OK || size == 0 || size > 4096) return null;
        var buf = Marshal.AllocHGlobal((int)size);
        try
        {
            if (Eds.EdsGetPropertyData(r, propId, 0, size, buf) != Eds.EDS_ERR_OK) return null;
            return Marshal.PtrToStringAnsi(buf)?.Trim();
        }
        finally
        {
            Marshal.FreeHGlobal(buf);
        }
    }
}
