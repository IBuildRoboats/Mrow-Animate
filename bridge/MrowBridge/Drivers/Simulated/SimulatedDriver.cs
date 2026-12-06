using System.Diagnostics;
using System.Globalization;
using MrowBridge.Imaging;
using SkiaSharp;

namespace MrowBridge.Drivers.Simulated;

/// <summary>Always-available development camera ("sim:0").</summary>
public sealed class SimulatedDriver : ICameraDriver
{
    public const string CameraId = "sim:0";

    public string Kind => "simulated";
    public string IdPrefix => "sim:";
    public bool Available => true;
    public string? UnavailableReason => null;

    public event Action? CameraListChanged { add { } remove { } }

    public static CameraInfo Info => new()
    {
        Id = CameraId,
        Driver = "simulated",
        Name = "Simulated Camera",
        Port = "virtual",
        Caps = new CameraCaps { LiveView = true, LiveViewZoom = [1, 5, 10], FocusDrive = true, Capture = true, Settings = true, FocusPoint = true },
    };

    public Task<IReadOnlyList<CameraInfo>> ListCamerasAsync() => Task.FromResult<IReadOnlyList<CameraInfo>>([Info]);

    public Task<ICameraSession> OpenAsync(string cameraId, ISessionSink sink)
    {
        if (cameraId != CameraId) throw new BridgeException($"No simulated camera '{cameraId}'");
        return Task.FromResult<ICameraSession>(new SimulatedSession(sink));
    }

    public void Dispose() { }
}

internal sealed class SimulatedSession : ICameraSession
{
    private const int LvWidth = 1280;
    private const int LvHeight = 853;
    private const double LvFps = 24;
    private const double SceneIlluminantK = 4300;

    private readonly ISessionSink _sink;
    private readonly object _gate = new();
    private readonly Dictionary<string, CameraProperty> _props = [];
    private readonly List<string> _order = [];
    private readonly Stopwatch _clock = Stopwatch.StartNew();
    private double _focus = 180;
    private int _zoom = 1;
    private NormPoint _zoomCenter = new(0.5, 0.5);
    private CancellationTokenSource? _lvCts;
    private Task? _lvTask;
    private int _shots = 999;

    // Battery: starts at MROW_SIM_BATTERY ("0".."100" or "AC", default 87 %) and drains about 1 % every two minutes
    // plus a little per shot. Re-read every minute and after each capture, like the real drivers.
    private const double BatteryDrainPerMinute = 0.5;
    private const double BatteryDrainPerShot = 0.05;
    private readonly bool _batteryAc;
    private readonly double _batteryStart = 87;
    private int _batteryShots;
    private readonly Timer _batteryTimer;

    public CameraInfo Info { get; } = SimulatedDriver.Info;

    public SimulatedSession(ISessionSink sink)
    {
        _sink = sink;
        var envBattery = Environment.GetEnvironmentVariable("MROW_SIM_BATTERY")?.Trim();
        if (string.Equals(envBattery, "AC", StringComparison.OrdinalIgnoreCase)) _batteryAc = true;
        else if (double.TryParse(envBattery, NumberStyles.Float, CultureInfo.InvariantCulture, out var b)) _batteryStart = Math.Clamp(b, 0, 100);
        Add(PropIds.Iso, "ISO", PropertyGroups.Exposure, "100", ExposureTables.Range(ExposureTables.Iso, "100", "12800"));
        Add(PropIds.Aperture, "Aperture", PropertyGroups.Exposure, "8", ExposureTables.Range(ExposureTables.Aperture, "2.8", "22"));
        Add(PropIds.Shutter, "Shutter speed", PropertyGroups.Exposure, "1/4", ExposureTables.Range(ExposureTables.Shutter, "2\"", "1/4000"));
        Add(PropIds.ExposureComp, "Exposure comp.", PropertyGroups.Exposure, "0", ExposureTables.Range(ExposureTables.ExposureComp, "+3", "-3"));
        Add(PropIds.MeteringMode, "Metering", PropertyGroups.Exposure, "Evaluative",
            Opts("Evaluative", "Partial", "Spot", "Center-weighted average"));
        Add(PropIds.WhiteBalance, "White balance", PropertyGroups.Image, "Auto",
            Opts("Auto", "Daylight", "Shade", "Cloudy", "Tungsten", "Fluorescent", "Kelvin"));
        Add(PropIds.ColorTemp, "Color temperature", PropertyGroups.Image, "5200",
            Enumerable.Range(0, 76).Select(i => 2500 + i * 100).Select(k => new PropertyOption(k.ToString(CultureInfo.InvariantCulture), $"{k}K")).ToList());
        Add(PropIds.Quality, "Image quality", PropertyGroups.Image, "JPEG_L_FINE",
        [
            new("RAW", "RAW"),
            new("JPEG_L_FINE", "JPEG Large Fine"),
            new("JPEG_L_NORMAL", "JPEG Large Normal"),
            new("JPEG_M_FINE", "JPEG Medium Fine"),
            new("JPEG_S_FINE", "JPEG Small Fine"),
        ]);
        Add(PropIds.PictureStyle, "Picture style", PropertyGroups.Image, "Standard",
            Opts("Auto", "Standard", "Portrait", "Landscape", "Fine Detail", "Neutral", "Faithful", "Monochrome"));
        Add(PropIds.AfMode, "Focus mode", PropertyGroups.Focus, "MF", [], readOnly: true);
        // Not something a real camera reports: lets you (and dev scripts) check focus-drive homing / recall.
        Add(LensPropId, "Lens position (sim)", PropertyGroups.Focus, LensValue(_focus), [], readOnly: true);
        Add(PropIds.DriveMode, "Drive mode", PropertyGroups.Drive, "Single shooting",
            Opts("Single shooting", "High-speed continuous", "Low-speed continuous", "Self-timer: 10 sec", "Self-timer: 2 sec"));
        Add(PropIds.AeMode, "Shooting mode", PropertyGroups.Other, "M", [], readOnly: true);
        Add(PropIds.BatteryLevel, "Battery", PropertyGroups.Other, BatteryValue(), [], readOnly: true);
        Add(PropIds.AvailableShots, "Shots left", PropertyGroups.Other, _shots.ToString(CultureInfo.InvariantCulture), [], readOnly: true);
        _batteryTimer = new Timer(_ => RefreshBattery(), null, TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(1));
    }

    private string BatteryValue()
    {
        if (_batteryAc) return "AC";
        var used = _clock.Elapsed.TotalMinutes * BatteryDrainPerMinute + _batteryShots * BatteryDrainPerShot;
        var pct = (int)Math.Round(Math.Clamp(_batteryStart - used, 0, 100));
        return pct.ToString(CultureInfo.InvariantCulture) + "%";
    }

    /// <summary>Re-reads the simulated battery and reports it when the shown percentage changed.</summary>
    private void RefreshBattery()
    {
        CameraProperty changed;
        lock (_gate)
        {
            var p = _props[PropIds.BatteryLevel];
            var v = BatteryValue();
            if (p.Value == v) return;
            p.Value = v;
            changed = p.Clone();
        }
        _sink.PropertyChanged(changed);
    }

    private static List<PropertyOption> Opts(params string[] values) => values.Select(v => new PropertyOption(v, v)).ToList();

    private void Add(string id, string label, string group, string value, List<PropertyOption> options, bool readOnly = false)
    {
        _props[id] = new CameraProperty { Id = id, Label = label, Group = group, Value = value, Options = options, Readonly = readOnly };
        _order.Add(id);
    }

    private string Get(string id)
    {
        lock (_gate) return _props[id].Value;
    }

    public Task<IReadOnlyList<CameraProperty>> GetPropertiesAsync()
    {
        lock (_gate) return Task.FromResult<IReadOnlyList<CameraProperty>>(_order.Select(id => _props[id].Clone()).ToList());
    }

    public Task<CameraProperty> SetPropertyAsync(string id, string value)
    {
        CameraProperty result;
        lock (_gate)
        {
            if (!_props.TryGetValue(id, out var p)) throw new BridgeException($"Unknown property '{id}'");
            if (p.Readonly) throw new BridgeException($"{p.Label} is read-only");
            if (p.Options.Count > 0 && p.Options.All(o => o.Value != value))
                throw new BridgeException($"Invalid value '{value}' for {p.Label}");
            if (p.Value == value) return Task.FromResult(p.Clone());
            p.Value = value;
            result = p.Clone();
        }
        _sink.PropertyChanged(result);
        return Task.FromResult(result);
    }

    // ------------------------------------------------------------------ look

    private SimLook CurrentLook()
    {
        double iso, fnum, secs;
        string wb, style, ct;
        double focus;
        lock (_gate)
        {
            iso = ExposureTables.IsoNumber(_props[PropIds.Iso].Value) ?? 100;
            fnum = ExposureTables.FNumber(_props[PropIds.Aperture].Value) ?? 8;
            secs = ExposureTables.ShutterSeconds(_props[PropIds.Shutter].Value) ?? 0.25;
            wb = _props[PropIds.WhiteBalance].Value;
            ct = _props[PropIds.ColorTemp].Value;
            style = _props[PropIds.PictureStyle].Value;
            focus = _focus;
        }
        // Correct exposure for this set: ISO 100, f/8, 1/4 s.
        var gain = (iso / 100.0) * (secs / 0.25) * Math.Pow(8.0 / fnum, 2);

        var wbK = wb switch
        {
            "Daylight" => 5200,
            "Shade" => 7000,
            "Cloudy" => 6000,
            "Tungsten" => 3200,
            "Fluorescent" => 4000,
            "Kelvin" => double.TryParse(ct, NumberStyles.Float, CultureInfo.InvariantCulture, out var k) ? k : 5200,
            _ => SceneIlluminantK, // Auto: neutral
        };
        // Camera WB set warmer than the light → image turns blue, and vice versa.
        var ratio = wbK / SceneIlluminantK;
        var wbR = Math.Pow(ratio, 0.55);
        var wbB = Math.Pow(1 / ratio, 0.55);

        var sat = style switch
        {
            "Monochrome" => 0.0,
            "Landscape" => 1.25,
            "Neutral" => 0.8,
            "Faithful" => 0.9,
            "Portrait" => 0.95,
            "Auto" => 1.1,
            _ => 1.0,
        };
        var noise = Math.Clamp(Math.Log2(Math.Max(iso, 100) / 100.0) * 0.06, 0, 0.45);
        return new SimLook(gain, wbR, wbB, sat, focus, noise);
    }

    private double SceneTime => _clock.Elapsed.TotalSeconds;

    private static string Stamp(double t) => $"SIM  {DateTime.Now:HH:mm:ss.ff}  t={t:0.00}s";

    private NormRect? ZoomRect()
    {
        int zoom;
        NormPoint c;
        lock (_gate)
        {
            zoom = _zoom;
            c = _zoomCenter;
        }
        if (zoom <= 1) return null;
        var w = 1.0 / zoom;
        var h = 1.0 / zoom;
        var x = Math.Clamp(c.X - w / 2, 0, 1 - w);
        var y = Math.Clamp(c.Y - h / 2, 0, 1 - h);
        return new NormRect(x, y, w, h);
    }

    // ------------------------------------------------------------------ live view

    public Task StartLiveViewAsync()
    {
        lock (_gate)
        {
            if (_lvTask is { IsCompleted: false }) return Task.CompletedTask;
            _lvCts = new CancellationTokenSource();
            var ct = _lvCts.Token;
            _lvTask = Task.Run(() => LiveViewLoop(ct), ct);
        }
        return Task.CompletedTask;
    }

    public async Task StopLiveViewAsync()
    {
        Task? task;
        lock (_gate)
        {
            _lvCts?.Cancel();
            task = _lvTask;
            _lvTask = null;
        }
        if (task != null)
        {
            try { await task.ConfigureAwait(false); } catch (OperationCanceledException) { }
        }
    }

    private async Task LiveViewLoop(CancellationToken ct)
    {
        var interval = TimeSpan.FromSeconds(1 / LvFps);
        using var bmp = new SKBitmap(new SKImageInfo(LvWidth, LvHeight, SKColorType.Rgba8888, SKAlphaType.Premul));
        using var canvas = new SKCanvas(bmp);
        using var cache = new SimScene.Cache();
        var next = Stopwatch.GetTimestamp();
        while (!ct.IsCancellationRequested)
        {
            try
            {
                if (_sink.WantsFrame)
                {
                    var rect = ZoomRect();
                    var t = SceneTime;
                    SimScene.Render(canvas, LvWidth, LvHeight, rect ?? new NormRect(0, 0, 1, 1), CurrentLook(), t, Stamp(t), cache);
                    canvas.Flush();
                    var jpeg = Previews.EncodeJpeg(bmp, 80);
                    int zoom;
                    lock (_gate) zoom = _zoom;
                    _sink.LiveFrame(new LiveViewFrameHeader { W = LvWidth, H = LvHeight, Zoom = zoom, ZoomRect = rect }, jpeg);
                }
            }
            catch (Exception ex)
            {
                Log.Error("simulated live view frame failed", ex);
                _sink.Error($"Live view frame failed: {ex.Message}");
                await Task.Delay(500, ct).ConfigureAwait(false);
            }

            next += (long)(interval.TotalSeconds * Stopwatch.Frequency);
            var now = Stopwatch.GetTimestamp();
            if (next < now) next = now; // fell behind: don't try to catch up
            var wait = TimeSpan.FromSeconds((double)(next - now) / Stopwatch.Frequency);
            if (wait > TimeSpan.Zero) await Task.Delay(wait, ct).ConfigureAwait(false);
        }
    }

    public Task SetLiveViewZoomAsync(int zoom, NormPoint center)
    {
        lock (_gate)
        {
            _zoom = zoom;
            _zoomCenter = center;
        }
        return Task.CompletedTask;
    }

    private const string LensPropId = "simLensPosition";

    /// <summary>"180 / 400", plus which end stop the lens is resting on.</summary>
    private static string LensValue(double focus)
    {
        var v = focus.ToString("0", CultureInfo.InvariantCulture) + " / " + SimScene.FocusRange.ToString("0", CultureInfo.InvariantCulture);
        return focus <= 0 ? v + " (near stop)" : focus >= SimScene.FocusRange ? v + " (far stop)" : v;
    }

    /// <summary>Publishes the simulated lens position (read-only property) after focus drive / AF.</summary>
    private void ReportLens()
    {
        CameraProperty changed;
        lock (_gate)
        {
            var p = _props[LensPropId];
            var v = LensValue(_focus);
            if (p.Value == v) return;
            p.Value = v;
            changed = p.Clone();
        }
        _sink.PropertyChanged(changed);
    }

    public Task DriveFocusAsync(int step)
    {
        // Like a real lens the focus has hard end stops (0 = closest focus, FocusRange = infinity): driving into a
        // stop moves nothing. Large steps cover the whole range in 16 steps, so homing can be tested.
        var amount = Math.Abs(step) switch { 1 => 1, 2 => 5, _ => 25 };
        double before, after;
        lock (_gate)
        {
            before = _focus;
            _focus = after = Math.Clamp(_focus + Math.Sign(step) * amount, 0, SimScene.FocusRange);
        }
        if (after != before && (after <= 0 || after >= SimScene.FocusRange))
            Log.Info($"sim: lens reached the {(after <= 0 ? "near" : "far")} stop ({LensValue(after)})");
        ReportLens();
        return Task.Delay(Math.Abs(step) * 15);
    }

    public async Task AutoFocusAsync(NormPoint? point = null)
    {
        // Like an EOS body: the AF frame is the zoom position, so when zoomed, AF at a point recenters the zoomed area.
        if (point != null)
        {
            lock (_gate) _zoomCenter = point;
        }
        // Pretend AF hunts (no point: onto the character's plane, like a centered AF frame on the set).
        await Task.Delay(point == null ? 350 : 450).ConfigureAwait(false);
        var depth = point == null ? SimScene.DefaultAfDepth : SimScene.DepthAt(point.X, point.Y, SceneTime);
        lock (_gate) _focus = depth;
        ReportLens();
    }

    // ------------------------------------------------------------------ capture

    public async Task<CaptureResult> CaptureAsync(CaptureRequest req)
    {
        var quality = Get(PropIds.Quality);
        var secs = ExposureTables.ShutterSeconds(Get(PropIds.Shutter)) ?? 0.25;
        var t = SceneTime;
        var look = CurrentLook();
        Dictionary<string, string> settings;
        lock (_gate) settings = _order.ToDictionary(id => id, id => _props[id].Value);

        // Mimic exposure + processing time.
        await Task.Delay(TimeSpan.FromSeconds(Math.Min(secs, 2) + 0.15)).ConfigureAwait(false);

        var (w, h) = quality switch
        {
            "JPEG_M_FINE" => (3984, 2656),
            "JPEG_S_FINE" => (2976, 1984),
            _ => (6000, 4000),
        };
        var jpegQ = quality == "JPEG_L_NORMAL" ? 80 : 95;
        // The simulator cannot write a real RAW; for "RAW" it writes a full-size JPEG named *.SIM.JPG.
        var ext = quality == "RAW" ? ".SIM.JPG" : ".JPG";
        var file = Path.GetFullPath(Path.Combine(req.Dir, req.BaseName + ext));

        await Task.Run(() =>
        {
            Directory.CreateDirectory(req.Dir);
            using var bmp = new SKBitmap(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul));
            using (var canvas = new SKCanvas(bmp))
            {
                SimScene.Render(canvas, w, h, new NormRect(0, 0, 1, 1), look, t, Stamp(t));
                canvas.Flush();
            }
            Previews.WriteJpeg(bmp, file, jpegQ);
            Previews.WriteFromBitmap(bmp, req.PreviewPath, req.ThumbPath);
        }).ConfigureAwait(false);

        if (quality == "RAW") Log.Info($"simulator: RAW capture written as JPEG ({file})");

        CameraProperty shots;
        lock (_gate)
        {
            _shots = Math.Max(0, _shots - 1);
            _batteryShots++;
            _props[PropIds.AvailableShots].Value = _shots.ToString(CultureInfo.InvariantCulture);
            shots = _props[PropIds.AvailableShots].Clone();
            settings[PropIds.AvailableShots] = shots.Value;
        }
        _sink.PropertyChanged(shots);
        RefreshBattery();

        return new CaptureResult
        {
            File = file,
            PreviewPath = req.PreviewPath,
            ThumbPath = req.ThumbPath,
            Width = w,
            Height = h,
            Settings = settings,
        };
    }

    public async ValueTask DisposeAsync()
    {
        await _batteryTimer.DisposeAsync().ConfigureAwait(false);
        await StopLiveViewAsync().ConfigureAwait(false);
    }
}
