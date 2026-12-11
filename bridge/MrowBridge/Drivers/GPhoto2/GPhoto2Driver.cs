using System.Runtime.InteropServices;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// PTP / vendor cameras via libgphoto2 (MSYS2 UCRT64 build on Windows). The runtime is found in $MROW_GPHOTO2_DIR,
/// bridge/vendor/gphoto2 (see scripts/vendor-gphoto2.ps1) or C:\msys64\ucrt64. On Windows the camera must use the
/// WinUSB driver (Zadig) so libusb can open it. Without a runtime the driver reports itself unavailable.
/// </summary>
public sealed class GPhoto2Driver : ICameraDriver
{
    private const int PollIntervalMs = 3000;

    private readonly GpThread? _thread;
    private IntPtr _ctx;
    private IntPtr _abilities;
    private GpSession? _session;
    private List<(string Port, string Model)> _cameras = [];
    /// <summary>
    /// Real name of the last camera that matched libgphoto2's generic "USB PTP Class Camera" entry (learned from its
    /// device info when opened), so the camera list can show it again before connecting.
    /// </summary>
    private string? _genericName;
    private long _nextPoll;
    private bool _disposed;

    // Context callbacks: keep the delegates alive for as long as they are registered.
    private static readonly Gp.ContextTextFunc ErrorFunc = (_, text, _) => Log.Warn($"gphoto2: {Gp.Str(text)?.Trim()}");
    private static readonly Gp.ContextTextFunc StatusFunc = (_, text, _) => Log.Info($"gphoto2 status: {Gp.Str(text)?.Trim()}");
    private static readonly Gp.ContextTextFunc MessageFunc = (_, text, _) => Log.Info($"gphoto2 message: {Gp.Str(text)?.Trim()}");

    public string Kind => "gphoto2";
    public string IdPrefix => "gphoto2:";
    public bool Available { get; }
    public string? UnavailableReason { get; }

    public event Action? CameraListChanged;

    public GPhoto2Driver()
    {
        var rt = Gp.Locate(out var searched);
        if (rt == null)
        {
            UnavailableReason = $"libgphoto2 runtime not found (searched: {searched}). See bridge/README.md.";
            return;
        }

        try
        {
            Gp.Load(rt);
            _thread = new GpThread();
            var init = _thread.Invoke(() =>
            {
                _ctx = Gp.gp_context_new();
                if (_ctx == IntPtr.Zero) throw new InvalidOperationException("gp_context_new failed");
                Gp.gp_context_set_error_func(_ctx, ErrorFunc, IntPtr.Zero);
                Gp.gp_context_set_status_func(_ctx, StatusFunc, IntPtr.Zero);
                Gp.gp_context_set_message_func(_ctx, MessageFunc, IntPtr.Zero);

                Check(Gp.gp_abilities_list_new(out _abilities), "gp_abilities_list_new");
                Check(Gp.gp_abilities_list_load(_abilities, _ctx), "gp_abilities_list_load");
                var models = Gp.gp_abilities_list_count(_abilities);
                if (models <= 0) throw new InvalidOperationException($"no camera drivers (camlibs) loaded from {rt.Camlibs}");
                if (Gp.gp_abilities_list_lookup_model(_abilities, "USB PTP Class Camera") < 0)
                    Log.Warn("gphoto2: the ptp2 camlib did not load; most modern cameras will not be detected");

                Check(Gp.gp_port_info_list_new(out var ports), "gp_port_info_list_new");
                try
                {
                    Check(Gp.gp_port_info_list_load(ports), "gp_port_info_list_load");
                    if (Gp.gp_port_info_list_count(ports) <= 0) throw new InvalidOperationException($"no port drivers (iolibs) loaded from {rt.Iolibs}");
                }
                finally
                {
                    Gp.gp_port_info_list_free(ports);
                }
                _cameras = Detect();
                return models;
            });
            if (!init.Wait(TimeSpan.FromSeconds(20))) throw new TimeoutException("libgphoto2 initialization timed out");
            _nextPoll = Environment.TickCount64 + PollIntervalMs;
            _thread.Idle = Idle;
            Available = true;
            Log.Info($"gphoto2: libgphoto2 loaded from {rt.Source} ({rt.Bin}); {init.Result} camera models; " +
                     $"{_cameras.Count} camera(s) attached{(_cameras.Count > 0 ? ": " + string.Join(", ", _cameras.Select(c => $"{c.Model} @ {c.Port}")) : "")}");
        }
        catch (Exception ex)
        {
            var root = ex is AggregateException ae ? ae.GetBaseException() : ex;
            UnavailableReason = root switch
            {
                BadImageFormatException => $"libgphoto2 in {rt.Bin} is not 64-bit",
                DllNotFoundException => $"libgphoto2 in {rt.Bin} could not be loaded (missing dependency DLL?): {root.Message}",
                EntryPointNotFoundException => $"libgphoto2 in {rt.Bin} is missing functions (too old?): {root.Message}",
                _ => $"libgphoto2 failed to initialize: {root.Message}",
            };
            _thread?.Dispose();
            _thread = null;
        }
    }

    internal GpThread Thread => _thread ?? throw new BridgeException(UnavailableReason ?? "gphoto2 unavailable");
    internal IntPtr Context => _ctx;

    internal static void Check(int rc, string what)
    {
        if (rc < Gp.GP_OK) throw new BridgeException($"{what} failed: {Gp.Describe(rc)}");
    }

    internal void RaiseListChanged() => Task.Run(() => CameraListChanged?.Invoke());

    private static string IdFor(string port) => "gphoto2:" + port;

    private static CameraCaps GuessCaps(string model)
    {
        var eos = model.Contains("EOS", StringComparison.OrdinalIgnoreCase);
        return new CameraCaps { LiveView = true, LiveViewZoom = eos ? [1, 5, 10] : [1], FocusDrive = eos, Capture = true, Settings = true };
    }

    // ------------------------------------------------------------------ discovery (gphoto2 thread)

    /// <summary>Like gp_camera_autodetect, but reuses the loaded abilities list (no camlib reload every poll).</summary>
    private List<(string Port, string Model)> Detect()
    {
        var result = new List<(string, string)>();
        var ports = IntPtr.Zero;
        var list = IntPtr.Zero;
        try
        {
            Check(Gp.gp_port_info_list_new(out ports), "gp_port_info_list_new");
            Check(Gp.gp_port_info_list_load(ports), "gp_port_info_list_load");
            Check(Gp.gp_list_new(out list), "gp_list_new");
            Check(Gp.gp_abilities_list_detect(_abilities, ports, list, _ctx), "gp_abilities_list_detect");
            var n = Gp.gp_list_count(list);
            for (var i = 0; i < n; i++)
            {
                Gp.gp_list_get_name(list, i, out var nameP);
                Gp.gp_list_get_value(list, i, out var valueP);
                var model = Gp.Str(nameP) ?? "Camera";
                var port = Gp.Str(valueP) ?? "";
                // Same filter as gp_camera_autodetect: drop the generic "usb:" entry.
                if (port.Length == 0 || port == "usb:") continue;
                if (result.Any(r => r.Item1 == port)) continue;
                result.Add((port, model));
            }
        }
        finally
        {
            if (list != IntPtr.Zero) Gp.gp_list_free(list);
            if (ports != IntPtr.Zero) Gp.gp_port_info_list_free(ports);
        }
        return result;
    }

    /// <summary>True / false = the port is / isn't in a fresh USB scan; null = the scan failed (gphoto2 thread).</summary>
    internal bool? IsPortPresent(string port)
    {
        try
        {
            var now = Detect();
            var present = now.Any(c => c.Port == port);
            if (!present) Log.Info($"gphoto2: {port} is gone; cameras now: {(now.Count == 0 ? "none" : string.Join(", ", now.Select(c => $"{c.Model} @ {c.Port}")))}");
            return present;
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2: detect failed: {ex.Message}");
            return null;
        }
    }

    /// <summary>Re-detects and raises CameraListChanged when the set changed (gphoto2 thread).</summary>
    private void Poll()
    {
        List<(string Port, string Model)> now;
        try
        {
            now = Detect();
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2: detect failed: {ex.Message}");
            return;
        }
        var before = _cameras;
        _cameras = now;
        if (!before.SequenceEqual(now))
        {
            Log.Info($"gphoto2: cameras now: {(now.Count == 0 ? "none" : string.Join(", ", now.Select(c => $"{c.Model} @ {c.Port}")))}");
            RaiseListChanged();
        }
    }

    private int Idle()
    {
        var s = _session;
        if (s != null) return s.Idle();
        if (Environment.TickCount64 >= _nextPoll)
        {
            Poll();
            _nextPoll = Environment.TickCount64 + PollIntervalMs;
        }
        return 200;
    }

    public async Task<IReadOnlyList<CameraInfo>> ListCamerasAsync()
    {
        if (!Available) return [];
        var list = await Thread.Invoke(() =>
        {
            // Don't enumerate USB while a camera is open (libgphoto2 holds the device); report what we know.
            if (_session == null) _cameras = Detect();
            return _cameras;
        }).ConfigureAwait(false);
        var open = _session;
        var generics = list.Count(c => IsGeneric(c.Model));
        return list.Select(c => open != null && open.Info.Port == c.Port
            ? open.Info
            : new CameraInfo { Id = IdFor(c.Port), Driver = Kind, Name = ListName(c.Model, generics), Port = c.Port, Caps = GuessCaps(c.Model) }).ToList();
    }

    public async Task<ICameraSession> OpenAsync(string cameraId, ISessionSink sink)
    {
        if (!Available) throw new BridgeException(UnavailableReason ?? "gphoto2 unavailable");
        if (!cameraId.StartsWith(IdPrefix, StringComparison.Ordinal)) throw new BridgeException($"Bad gphoto2 camera id '{cameraId}'");
        var port = cameraId[IdPrefix.Length..];

        var session = await Thread.Invoke(() =>
        {
            if (_session != null) throw new BridgeException($"{_session.Info.Name} is already open");
            var cam = _cameras.FirstOrDefault(c => c.Port == port);
            if (cam.Port == null)
            {
                _cameras = Detect();
                cam = _cameras.FirstOrDefault(c => c.Port == port);
            }
            if (cam.Port == null) throw new BridgeException($"Camera '{cameraId}' is no longer connected");

            var info = new CameraInfo { Id = cameraId, Driver = Kind, Name = GpNames.DisplayName(cam.Model), Port = port, Caps = GuessCaps(cam.Model) };
            var camera = OpenCamera(cam.Model, port);
            var s = new GpSession(this, camera, info, sink);
            try
            {
                s.Initialize();
            }
            catch
            {
                s.Destroy();
                throw;
            }
            _session = s;
            if (IsGeneric(cam.Model) && !IsGeneric(s.Info.Name)) _genericName = s.Info.Name;
            return s;
        }).ConfigureAwait(false);
        return session;
    }

    /// <summary>gp_camera_new + abilities + port + init (gphoto2 thread).</summary>
    private IntPtr OpenCamera(string model, string port)
    {
        Check(Gp.gp_camera_new(out var camera), "gp_camera_new");
        var ports = IntPtr.Zero;
        var abil = Marshal.AllocHGlobal(Gp.AbilitiesBufferSize);
        try
        {
            unsafe { new Span<byte>((void*)abil, Gp.AbilitiesBufferSize).Clear(); }
            var mi = Gp.gp_abilities_list_lookup_model(_abilities, model);
            if (mi < 0) throw new BridgeException($"gphoto2 does not know the model '{model}'");
            Check(Gp.gp_abilities_list_get_abilities(_abilities, mi, abil), "gp_abilities_list_get_abilities");
            Check(Gp.gp_camera_set_abilities(camera, abil), "gp_camera_set_abilities");

            Check(Gp.gp_port_info_list_new(out ports), "gp_port_info_list_new");
            Check(Gp.gp_port_info_list_load(ports), "gp_port_info_list_load");
            var pi = Gp.gp_port_info_list_lookup_path(ports, port);
            if (pi < 0) throw new BridgeException($"Camera port '{port}' is gone (unplugged?)");
            Check(Gp.gp_port_info_list_get_info(ports, pi, out var info), "gp_port_info_list_get_info");
            Check(Gp.gp_camera_set_port_info(camera, info), "gp_camera_set_port_info");

            var rc = Gp.gp_camera_init(camera, _ctx);
            if (rc < Gp.GP_OK)
            {
                throw new BridgeException(rc switch
                {
                    Gp.GP_ERROR_IO_USB_CLAIM or Gp.GP_ERROR_IO_LOCK =>
                        $"{model} is busy: another program is using it (another Mrow Animate window, gphoto2, or Windows Photos). Close it and try again.",
                    Gp.GP_ERROR_IO_USB_FIND or Gp.GP_ERROR_IO_INIT or Gp.GP_ERROR_IO =>
                        $"Could not open {model} ({Gp.Describe(rc)}). Is the camera on, and does it use the WinUSB driver (Zadig)?",
                    _ => $"Could not open {model}: {Gp.Describe(rc)}",
                });
            }
            return camera;
        }
        catch
        {
            Gp.gp_camera_unref(camera);
            throw;
        }
        finally
        {
            Marshal.FreeHGlobal(abil);
            if (ports != IntPtr.Zero) Gp.gp_port_info_list_free(ports);
        }
    }

    /// <summary>The session is closed (gphoto2 thread). Polling resumes.</summary>
    private static bool IsGeneric(string model) => model.Contains("PTP Class", StringComparison.OrdinalIgnoreCase);

    private string ListName(string model, int generics) =>
        IsGeneric(model) && generics == 1 && _genericName != null ? _genericName : GpNames.DisplayName(model);

    internal void Forget(GpSession s)
    {
        if (_session != s) return;
        _session = null;
        _nextPoll = Environment.TickCount64 + 500;
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_thread == null) return;
        var s = _session;
        if (s != null)
        {
            try { s.DisposeAsync().AsTask().Wait(TimeSpan.FromSeconds(5)); }
            catch (Exception ex) { Log.Warn($"gphoto2: closing session failed: {ex.GetBaseException().Message}"); }
        }
        _thread.Idle = null;
        _thread.Shutdown(() =>
        {
            if (_abilities != IntPtr.Zero) Gp.gp_abilities_list_free(_abilities);
            _abilities = IntPtr.Zero;
            if (_ctx != IntPtr.Zero) Gp.gp_context_unref(_ctx);
            _ctx = IntPtr.Zero;
        }, TimeSpan.FromSeconds(3));
    }
}
