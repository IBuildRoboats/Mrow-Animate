using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using MrowBridge.Imaging;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// One open gphoto2 camera. Every gp_* call happens on the driver's <see cref="GpThread"/>; the thread's idle hook
/// (<see cref="Idle"/>) pulls live view frames and drains camera events between queued commands.
/// </summary>
internal sealed partial class GpSession : ICameraSession
{
    /// <summary>One config widget, read into managed memory.</summary>
    private sealed class Widget
    {
        public string Name = "";
        public string Label = "";
        public string Section = "";
        public int Type;
        public bool ReadOnly;
        public string Value = "";
        public List<string> Choices = [];
        public float Min, Max, Step;
    }

    /// <summary>A built property plus the our-value → gphoto2-string map used to write it back.</summary>
    private sealed record Built(CameraProperty Prop, Dictionary<string, string> ToGp, string GpName);

    private const int IoErrorsUntilDead = 3;

    private readonly GPhoto2Driver _driver;
    private readonly GpThread _t;
    private readonly ISessionSink _sink;
    private IntPtr _cam;
    private volatile bool _dead;
    private int _disposed;
    private int _ioErrors;

    // Config cache (gphoto2 thread)
    private Dictionary<string, Widget> _widgets = new(StringComparer.Ordinal);
    private Dictionary<string, CameraProperty> _lastProps = new(StringComparer.Ordinal);
    private bool _propsDirty;
    /// <summary>Sony: after a setting change, re-read once more a little later (dependent settings settle slowly).</summary>
    private bool _rereadAgain;
    /// <summary>Lens model from the last capture's EXIF, for cameras that don't report the lens over USB (Sony).</summary>
    private string? _exifLens;
    private long _dirtyAt;
    private long _lastReread;
    private long _lastDrain;

    // Live view (gphoto2 thread)
    private volatile bool _lv;
    private IntPtr _lvFile;
    private int _lvFailures;
    private long _nextPresenceCheck;
    private long _lvLastOk;
    private bool _lvReported;
    private int _zoom = 1;
    private NormRect? _zoomRect;

    // Zoom position coordinate space (EOS: sensor pixels of the live view coordinate system).
    // Default fits the 24 MP APS-C EOS bodies; updated from the first full-size 3:2 capture.
    private int _coordW = 6000;
    private int _coordH = 4000;
    private const double ZoomMarginX = 0.055;
    private const double ZoomMarginY = 0.05;

    private bool _capturing;
    private readonly SemaphoreSlim _captureLock = new(1, 1);

    // Battery (gphoto2 thread). Re-read on its own every 30 s, and shortly after connecting, each capture and each live
    // view start/stop. On Canon EOS the name "batterylevel" resolves to the generic PTP BatteryLevel (0x5001) first, which
    // EOS bodies leave stuck (e.g. 100% until the camera dies); the live value is EOS BatteryPower (0xD111), readable
    // through libgphoto2's generic "d111" widget. ProbeBattery picks the source once per session and logs every candidate.
    private const int BatteryPollMs = 30_000;
    private const int BatterySoonMs = 2_000;
    // d111 / d21c / d1a6 are Canon EOS codes only (0xD111 is something else on Nikon, for one).
    private static readonly string[] BatteryCandidatesEos = ["batterylevel", "d111", "d21c", "d1a6", "5001"];
    private static readonly string[] BatteryCandidatesOther = ["batterylevel", "5001"];
    /// <summary>gphoto2 widget polled for the battery: "d21c", "d111" or "batterylevel"; null = no battery reading.</summary>
    private string? _batterySource;
    /// <summary>Last value read from <see cref="_batterySource"/>, as a batteryLevel value ("75%", "Low"); null = not known yet.</summary>
    private string? _batteryValue;
    private bool _batteryOddLogged;
    private long _nextBatteryAt;
    private string? _batterySent;

    public CameraInfo Info { get; }
    public string Port => Info.Port;

    public GpSession(GPhoto2Driver driver, IntPtr cam, CameraInfo info, ISessionSink sink)
    {
        _driver = driver;
        _t = driver.Thread;
        _cam = cam;
        Info = info;
        _sink = sink;
    }

    private IntPtr Ctx => _driver.Context;

    // ------------------------------------------------------------------ open / close (gphoto2 thread)

    public void Initialize()
    {
        ReadTree();

        // Captures go to the camera's RAM and are downloaded from there: never write to (or delete from) the card.
        if (_widgets.TryGetValue("capturetarget", out var ct) && ct.Choices.Count > 0)
        {
            var ram = ct.Choices.FirstOrDefault(c => c.Contains("RAM", StringComparison.OrdinalIgnoreCase)) ?? ct.Choices[0];
            if (ct.Value != ram)
            {
                var rc = WriteWidget("capturetarget", ram);
                if (rc < Gp.GP_OK) Log.Warn($"gphoto2: capturetarget={ram} failed: {Gp.Describe(rc)}");
                else Log.Info($"gphoto2: capturetarget = {ram}");
            }
        }

        _sony = (_widgets.TryGetValue("vendorextension", out var ve) && ve.Value.Contains("Sony", StringComparison.OrdinalIgnoreCase))
                || _widgets.ContainsKey("pcsaveimgsize");
        if (_sony) SonyInitialize();

        var hasZoom = _widgets.ContainsKey("eoszoom") || (_sony && _widgets.ContainsKey("focusmagnifier"));
        Info.Caps = new CameraCaps
        {
            LiveView = true,
            LiveViewZoom = hasZoom ? [1, 5, 10] : [1],
            FocusDrive = _widgets.ContainsKey("manualfocusdrive") || (_sony && _widgets.ContainsKey("manualfocus")),
            Capture = true,
            Settings = true,
            // EOS: the live view AF frame follows eoszoomposition, so AF can be aimed at a point.
            FocusPoint = (_widgets.ContainsKey("eoszoomposition") && _widgets.ContainsKey("autofocusdrive")) || (_sony && SonyCanAimAf),
        };
        ProbeBattery();
        foreach (var p in BuildAll()) _lastProps[p.Prop.Id] = p.Prop;
        _nextBatteryAt = Environment.TickCount64 + BatteryPollMs;
        var model = _widgets.TryGetValue("cameramodel", out var cm) && cm.Value.Length > 0 ? cm.Value : Info.Name;
        if (Info.Name.Contains("PTP Class", StringComparison.OrdinalIgnoreCase) && model != Info.Name)
        {
            // Generic match (a camera newer than libgphoto2's list): name it from the camera's own device info.
            var maker = _widgets.TryGetValue("manufacturer", out var mf) ? mf.Value.Replace(" Corporation", "").Trim() : "";
            Info.Name = maker.Length > 0 && !model.StartsWith(maker, StringComparison.OrdinalIgnoreCase) ? $"{maker} {model}" : model;
        }
        Log.Info($"gphoto2: session open on {Info.Name} ({model}) at {Info.Port}; {_widgets.Count} config widgets, {_lastProps.Count} properties");
    }

    /// <summary>Releases the camera (gphoto2 thread).</summary>
    public void Destroy()
    {
        if (_lvFile != IntPtr.Zero)
        {
            Gp.gp_file_free(_lvFile);
            _lvFile = IntPtr.Zero;
        }
        if (_cam == IntPtr.Zero) return;
        var rc = Gp.gp_camera_exit(_cam, Ctx);
        if (rc < Gp.GP_OK && !_dead) Log.Warn($"gphoto2: gp_camera_exit: {Gp.Describe(rc)}");
        Gp.gp_camera_unref(_cam);
        _cam = IntPtr.Zero;
    }

    public async ValueTask DisposeAsync()
    {
        if (Interlocked.Exchange(ref _disposed, 1) == 1) return;
        try
        {
            await _t.Invoke(() =>
            {
                if (_lv && !_dead) StopLiveViewOnThread();
                _lv = false;
                if (_sony) SonyRestore();
                Destroy();
                _driver.Forget(this);
            }).WaitAsync(TimeSpan.FromSeconds(8)).ConfigureAwait(false);
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2: close failed: {ex.Message}");
        }
        Log.Info($"gphoto2: closed {Info.Name}");
    }

    private void EnsureAlive()
    {
        if (_dead || Volatile.Read(ref _disposed) == 1 || _cam == IntPtr.Zero) throw new BridgeException("Camera is disconnected");
    }

    /// <summary>Tracks I/O errors (gphoto2 thread); a few in a row mean the camera is gone.</summary>
    private void NoteResult(int rc)
    {
        if (rc >= Gp.GP_OK)
        {
            _ioErrors = 0;
            return;
        }
        if (!Gp.IsIoError(rc)) return;
        _ioErrors++;
        if (_ioErrors >= IoErrorsUntilDead || rc == Gp.GP_ERROR_IO_USB_FIND) MarkDead(Gp.Describe(rc));
    }

    /// <summary>
    /// Live view has failed for a while with errors that aren't I/O errors (a Sony that was unplugged or switched off
    /// answers "Unspecified error" forever): check the camera is still on USB, at most every 3 s (gphoto2 thread).
    /// Only then: USB isn't scanned while a working camera is open.
    /// </summary>
    private void CheckStillThere(string what)
    {
        var now = Environment.TickCount64;
        if (_dead || now < _nextPresenceCheck) return;
        _nextPresenceCheck = now + 3000;
        if (_driver.IsPortPresent(Info.Port) == false) MarkDead($"{what}; no longer on {Info.Port}");
    }

    private void MarkDead(string why)
    {
        if (_dead) return;
        _dead = true;
        _lv = false;
        Log.Warn($"gphoto2: {Info.Name} disconnected ({why})");
        Task.Run(() => _sink.Disconnected("Camera disconnected or turned off"));
        _driver.RaiseListChanged();
    }

    private BridgeException Fail(int rc, string what)
    {
        NoteResult(rc);
        if (_dead) return new BridgeException($"{what} failed: camera disconnected");
        return new BridgeException($"{what} failed: {Gp.Describe(rc)}");
    }

    // ------------------------------------------------------------------ idle: events + live view (gphoto2 thread)

    public int Idle()
    {
        if (_dead || _cam == IntPtr.Zero || _capturing) return 200;
        var now = Environment.TickCount64;
        if (_batterySource != null && now >= _nextBatteryAt) PollBattery(now);
        if (_lv)
        {
            if (_sink.WantsFrame)
            {
                var ok = GrabFrame();
                if (now - _lastDrain >= 250) DrainEvents(0);
                MaybeReread(now, 1500);
                return ok ? 0 : Math.Min(500, 20 * _lvFailures);
            }
            if (now - _lastDrain >= 100) DrainEvents(0);
            MaybeReread(now, 1500);
            return 5;
        }
        if (now - _lastDrain >= 100) DrainEvents(10);
        MaybeReread(now, 400);
        return 30;
    }

    /// <summary>Reads pending camera events (gphoto2 thread). Returns files that appeared.</summary>
    private List<Gp.CameraFilePath> DrainEvents(int timeoutMs, int max = 32)
    {
        _lastDrain = Environment.TickCount64;
        var files = new List<Gp.CameraFilePath>();
        var more = true;
        for (var i = 0; i < max && more && !_dead; i++)
        {
            var rc = Gp.gp_camera_wait_for_event(_cam, i == 0 ? timeoutMs : 0, out var type, out var data, Ctx);
            if (rc < Gp.GP_OK)
            {
                NoteResult(rc);
                break;
            }
            NoteResult(rc);
            try
            {
                switch (type)
                {
                    case Gp.GP_EVENT_TIMEOUT:
                        more = false;
                        break;
                    case Gp.GP_EVENT_UNKNOWN:
                        var text = Gp.Str(data);
                        if (text != null && text.Contains("Property", StringComparison.OrdinalIgnoreCase))
                        {
                            _propsDirty = true;
                            _dirtyAt = Environment.TickCount64;
                        }
                        break;
                    case Gp.GP_EVENT_FILE_ADDED:
                        if (data != IntPtr.Zero) files.Add(Marshal.PtrToStructure<Gp.CameraFilePath>(data));
                        break;
                }
            }
            finally
            {
                if (data != IntPtr.Zero) Gp.CrtFree(data);
            }
        }
        if (files.Count > 0 && !_capturing)
        {
            // Shot taken with the camera's own shutter button: it sits in the camera's RAM waiting for a download.
            // There is no project slot for it, so fetch and drop it (keeps the camera from stalling) and tell the user.
            foreach (var f in files)
            {
                Log.Warn($"gphoto2: unexpected new file {f.Folder}/{f.Name} (shutter pressed on the camera?); discarding");
                try { DownloadFile(f); } catch (Exception ex) { Log.Warn($"gphoto2: discard failed: {ex.Message}"); }
            }
            Task.Run(() => _sink.Error("A photo taken with the camera's own shutter button was not saved — use Mrow's capture button."));
            files.Clear();
        }
        return files;
    }

    private void MaybeReread(long now, int minIntervalMs)
    {
        if (!_propsDirty || now - _dirtyAt < 250 || now - _lastReread < minIntervalMs) return;
        _propsDirty = false;
        _lastReread = now;
        if (_rereadAgain)
        {
            _rereadAgain = false;
            _propsDirty = true;
            _dirtyAt = now + 2500;
        }
        try
        {
            ReadTree();
            foreach (var b in BuildAll())
            {
                if (_lastProps.TryGetValue(b.Prop.Id, out var old) && Same(old, b.Prop)) continue;
                _lastProps[b.Prop.Id] = b.Prop;
                if (b.Prop.Id == PropIds.BatteryLevel) _batterySent = b.Prop.Value;
                _sink.PropertyChanged(b.Prop);
            }
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2: re-reading config failed: {ex.Message}");
        }
    }

    /// <summary>
    /// Reads every battery candidate once (gphoto2 thread, on connect), logs what each one says, and picks the source to
    /// poll. Preference: EOS BatteryInfoEx ("d21c") only if libgphoto2 hands it over as an explicit percentage, then EOS
    /// BatteryPower ("d111"), then "batterylevel" (generic PTP 0x5001 when the camera lists it, else the vendor entry).
    /// </summary>
    private void ProbeBattery()
    {
        var eos = _widgets.ContainsKey("eosremoterelease") || Info.Name.Contains("Canon EOS", StringComparison.OrdinalIgnoreCase);
        var found = new Dictionary<string, Widget>(StringComparer.Ordinal);
        foreach (var name in eos ? BatteryCandidatesEos : BatteryCandidatesOther)
        {
            var rc = Gp.gp_camera_get_single_config(_cam, name, out var w, Ctx);
            if (rc < Gp.GP_OK)
            {
                if (rc is not (Gp.GP_ERROR_BAD_PARAMETERS or Gp.GP_ERROR_NOT_SUPPORTED)) NoteResult(rc);
                Log.Info($"gphoto2: battery probe {name}: not available ({Gp.Describe(rc)})");
                continue;
            }
            Widget? info;
            try
            {
                info = ReadWidget(w, "");
            }
            finally
            {
                Gp.gp_widget_free(w);
            }
            NoteResult(rc);
            if (info == null)
            {
                Log.Info($"gphoto2: battery probe {name}: unreadable widget");
                continue;
            }
            found[name] = info;
            var meaning = name switch
            {
                "d111" => BatteryFromEosPower(info.Value) ?? "unknown code",
                "d21c" => BatteryFromInfoEx(info.Value) ?? "not a usable percentage",
                "d1a6" => "logged only",
                _ => info.Value,
            };
            Log.Info($"gphoto2: battery probe {name}: raw \"{info.Value}\" ({WidgetTypeName(info.Type)}{(info.ReadOnly ? ", read-only" : "")}" +
                     $"{(info.Label.Length > 0 ? $", \"{info.Label}\"" : "")}) → {meaning}");
        }

        string? source = null, value = null, why;
        if (found.TryGetValue("d21c", out var ex) && BatteryFromInfoEx(ex.Value) is { } exv)
        {
            (source, value, why) = ("d21c", exv, "EOS BatteryInfoEx percentage");
        }
        else if (found.TryGetValue("d111", out var bp))
        {
            value = BatteryFromEosPower(bp.Value);
            (source, why) = ("d111", value != null ? "EOS BatteryPower" : "EOS BatteryPower, code not known yet");
        }
        else if (found.TryGetValue("batterylevel", out var bl))
        {
            (source, value, why) = ("batterylevel", bl.Value, "no EOS battery property");
        }
        else if (_widgets.ContainsKey("batterylevel"))
        {
            (source, why) = ("batterylevel", "single read failed, using the config tree");
        }
        else why = "camera reports no battery level";
        _batterySource = source;
        _batteryValue = value;
        Log.Info($"gphoto2: battery source = {source ?? "none"} ({why}){(value != null ? $"; level {value}" : "")}");
    }

    /// <summary>Canon EOS BatteryPower (0xD111) codes, as libgphoto2's _get_Canon_EOS_BatteryLevel maps them.</summary>
    internal static string? BatteryFromEosPower(string raw)
    {
        if (!double.TryParse(raw.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var d) || d != Math.Floor(d)) return null;
        return (int)d switch
        {
            0 => "Low",
            1 => "50%",
            2 => "100%",
            4 => "75%",
            5 => "25%",
            _ => null,
        };
    }

    /// <summary>
    /// EOS BatteryInfoEx (0xD21C) is a struct; libgphoto2 (master) gives it no data type, so the generic widget carries
    /// no value. Only an explicit "NN%" string (a future libgphoto2 that decodes it) is trusted — never a bare number,
    /// which could be the struct's size or count word.
    /// </summary>
    internal static string? BatteryFromInfoEx(string raw)
    {
        var m = System.Text.RegularExpressions.Regex.Match(raw, @"^\s*(\d{1,3})\s*%\s*$");
        if (!m.Success) return null;
        var pct = int.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
        return pct <= 100 ? $"{pct}%" : null;
    }

    private static string WidgetTypeName(int type) => type switch
    {
        Gp.GP_WIDGET_TEXT => "text",
        Gp.GP_WIDGET_RANGE => "range",
        Gp.GP_WIDGET_TOGGLE => "toggle",
        Gp.GP_WIDGET_RADIO => "radio",
        Gp.GP_WIDGET_MENU => "menu",
        Gp.GP_WIDGET_DATE => "date",
        _ => $"type {type}",
    };

    /// <summary>Asks for a battery re-read within a couple of seconds (after a shot, live view start/stop).</summary>
    private void PollBatterySoon() =>
        _nextBatteryAt = Math.Min(_nextBatteryAt, Environment.TickCount64 + BatterySoonMs);

    /// <summary>
    /// Re-reads just the battery source widget (gphoto2 thread; one PTP round trip at most) and pushes it when the value
    /// differs from what the client last got. Never reads the whole tree, so live view barely notices.
    /// </summary>
    private void PollBattery(long now)
    {
        _nextBatteryAt = now + BatteryPollMs;
        var source = _batterySource;
        if (source == null) return;
        var rc = Gp.gp_camera_get_single_config(_cam, source, out var w, Ctx);
        if (rc < Gp.GP_OK)
        {
            NoteResult(rc);
            if (rc is Gp.GP_ERROR_NOT_SUPPORTED or Gp.GP_ERROR_BAD_PARAMETERS)
            {
                _batterySource = source != "batterylevel" && _widgets.ContainsKey("batterylevel") ? "batterylevel" : null;
                _batteryValue = null;
                Log.Warn($"gphoto2: battery source {source} stopped working ({Gp.Describe(rc)}); now {_batterySource ?? "none"}");
                if (_batterySource != null) _nextBatteryAt = now + BatterySoonMs;
            }
            return;
        }
        Widget? info;
        try
        {
            var section = _widgets.TryGetValue(source, out var old) ? old.Section : "";
            info = ReadWidget(w, section);
        }
        finally
        {
            Gp.gp_widget_free(w);
        }
        NoteResult(rc);
        if (info == null) return;
        _widgets[info.Name] = info;
        var value = source switch
        {
            "d111" => BatteryFromEosPower(info.Value),
            "d21c" => BatteryFromInfoEx(info.Value),
            _ => info.Value,
        };
        if (value == null)
        {
            // Keep the last good level rather than showing something made up.
            if (!_batteryOddLogged) Log.Warn($"gphoto2: battery {source} gave unrecognized value \"{info.Value}\"; keeping {_batteryValue ?? "nothing"}");
            _batteryOddLogged = true;
            return;
        }
        if (value != _batteryValue) Log.Info($"gphoto2: battery {source} = \"{info.Value}\" → {value}");
        _batteryValue = value;
        if (BuildBattery() is not { } built) return;
        var prop = built.Prop;
        _lastProps[prop.Id] = prop;
        if (prop.Value == _batterySent) return;
        _batterySent = prop.Value;
        _sink.PropertyChanged(prop);
    }

    /// <summary>The batteryLevel property: from the chosen battery source when it has a value, else the tree's "batterylevel".</summary>
    private Built? BuildBattery()
    {
        var def = Array.Find(GpTables.Known, d => d.Id == PropIds.BatteryLevel);
        if (def == null) return null;
        if (_batteryValue != null && _batterySource != null)
        {
            var w = new Widget { Name = _batterySource, Label = def.Label, Type = Gp.GP_WIDGET_TEXT, ReadOnly = true, Value = _batteryValue };
            return Build(w, def.Id, def.Label, def.Group, MapOf(def), true);
        }
        var name = def.GpNames.FirstOrDefault(_widgets.ContainsKey);
        return name == null ? null : Build(_widgets[name], def.Id, def.Label, def.Group, MapOf(def), def.ReadOnly);
    }

    private static bool Same(CameraProperty a, CameraProperty b) =>
        a.Value == b.Value && a.Readonly == b.Readonly && a.Options.Count == b.Options.Count &&
        a.Options.Zip(b.Options).All(p => p.First == p.Second);

    // ------------------------------------------------------------------ config tree (gphoto2 thread)

    private void ReadTree()
    {
        var rc = Gp.gp_camera_get_config(_cam, out var root, Ctx);
        if (rc < Gp.GP_OK) throw Fail(rc, "Reading camera settings");
        try
        {
            var map = new Dictionary<string, Widget>(StringComparer.Ordinal);
            Walk(root, "", map, 0);
            _widgets = map;
        }
        finally
        {
            Gp.gp_widget_free(root);
        }
    }

    private static void Walk(IntPtr w, string section, Dictionary<string, Widget> map, int depth)
    {
        if (depth > 8) return;
        var n = Gp.gp_widget_count_children(w);
        for (var i = 0; i < n; i++)
        {
            if (Gp.gp_widget_get_child(w, i, out var child) < Gp.GP_OK) continue;
            Gp.gp_widget_get_type(child, out var type);
            if (type is Gp.GP_WIDGET_SECTION or Gp.GP_WIDGET_WINDOW)
            {
                Gp.gp_widget_get_name(child, out var sn);
                Walk(child, depth == 0 ? Gp.Str(sn) ?? "" : section, map, depth + 1);
                continue;
            }
            var info = ReadWidget(child, section);
            if (info != null) map.TryAdd(info.Name, info); // first wins (e.g. batterylevel appears twice)
        }
    }

    private static Widget? ReadWidget(IntPtr w, string section)
    {
        Gp.gp_widget_get_type(w, out var type);
        Gp.gp_widget_get_name(w, out var np);
        Gp.gp_widget_get_label(w, out var lp);
        Gp.gp_widget_get_readonly(w, out var ro);
        var info = new Widget
        {
            Name = Gp.Str(np) ?? "",
            Label = Gp.Str(lp) ?? "",
            Section = section,
            Type = type,
            ReadOnly = ro != 0,
        };
        if (info.Name.Length == 0) return null;
        switch (type)
        {
            case Gp.GP_WIDGET_TEXT:
            case Gp.GP_WIDGET_RADIO:
            case Gp.GP_WIDGET_MENU:
                if (Gp.gp_widget_get_value_string(w, out var sp) >= Gp.GP_OK) info.Value = Gp.Str(sp) ?? "";
                if (type != Gp.GP_WIDGET_TEXT)
                {
                    var c = Gp.gp_widget_count_choices(w);
                    for (var i = 0; i < c; i++)
                        if (Gp.gp_widget_get_choice(w, i, out var cp) >= Gp.GP_OK && Gp.Str(cp) is { } s)
                            info.Choices.Add(s);
                }
                break;
            case Gp.GP_WIDGET_RANGE:
                if (Gp.gp_widget_get_value_float(w, out var f) >= Gp.GP_OK) info.Value = f.ToString("G", CultureInfo.InvariantCulture);
                Gp.gp_widget_get_range(w, out info.Min, out info.Max, out info.Step);
                break;
            case Gp.GP_WIDGET_TOGGLE:
            case Gp.GP_WIDGET_DATE:
                if (Gp.gp_widget_get_value_int(w, out var iv) >= Gp.GP_OK) info.Value = iv.ToString(CultureInfo.InvariantCulture);
                break;
            default:
                return null; // buttons
        }
        return info;
    }

    /// <summary>Writes one widget by name (gphoto2 thread). Retries while the camera is busy.</summary>
    private int WriteWidget(string name, string value, int attempts = 10)
    {
        var rc = Gp.GP_OK;
        for (var attempt = 0; attempt < attempts; attempt++)
        {
            rc = WriteWidgetOnce(name, value);
            if (rc != Gp.GP_ERROR_CAMERA_BUSY) break;
            Thread.Sleep(100);
        }
        NoteResult(rc);
        return rc;
    }

    private int WriteWidgetOnce(string name, string value)
    {
        var rc = Gp.gp_camera_get_single_config(_cam, name, out var w, Ctx);
        if (rc == Gp.GP_OK)
        {
            try
            {
                rc = SetValue(w, value);
                if (rc < Gp.GP_OK) return rc;
                rc = Gp.gp_camera_set_single_config(_cam, name, w, Ctx);
                if (rc != Gp.GP_ERROR_NOT_SUPPORTED) return rc;
            }
            finally
            {
                Gp.gp_widget_free(w);
            }
        }
        else if (rc != Gp.GP_ERROR_NOT_SUPPORTED && rc != Gp.GP_ERROR_BAD_PARAMETERS)
        {
            return rc;
        }

        // Fallback: whole tree.
        rc = Gp.gp_camera_get_config(_cam, out var root, Ctx);
        if (rc < Gp.GP_OK) return rc;
        try
        {
            rc = Gp.gp_widget_get_child_by_name(root, name, out var child);
            if (rc < Gp.GP_OK) return rc;
            rc = SetValue(child, value);
            if (rc < Gp.GP_OK) return rc;
            return Gp.gp_camera_set_config(_cam, root, Ctx);
        }
        finally
        {
            Gp.gp_widget_free(root);
        }
    }

    private static int SetValue(IntPtr w, string value)
    {
        Gp.gp_widget_get_type(w, out var type);
        switch (type)
        {
            case Gp.GP_WIDGET_TEXT:
            case Gp.GP_WIDGET_RADIO:
            case Gp.GP_WIDGET_MENU:
                return Gp.gp_widget_set_value_string(w, value);
            case Gp.GP_WIDGET_RANGE:
                if (!float.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var f)) return Gp.GP_ERROR_BAD_PARAMETERS;
                return Gp.gp_widget_set_value_float(w, f);
            case Gp.GP_WIDGET_TOGGLE:
            case Gp.GP_WIDGET_DATE:
                if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out var i)) return Gp.GP_ERROR_BAD_PARAMETERS;
                return Gp.gp_widget_set_value_int(w, i);
            default:
                return Gp.GP_ERROR_NOT_SUPPORTED;
        }
    }

    private Widget? ReadSingle(string name)
    {
        var rc = Gp.gp_camera_get_single_config(_cam, name, out var w, Ctx);
        if (rc < Gp.GP_OK)
        {
            NoteResult(rc);
            ReadTree();
            return _widgets.GetValueOrDefault(name);
        }
        try
        {
            var section = _widgets.TryGetValue(name, out var old) ? old.Section : "";
            var info = ReadWidget(w, section);
            if (info != null) _widgets[name] = info;
            return info;
        }
        finally
        {
            Gp.gp_widget_free(w);
        }
    }

    // ------------------------------------------------------------------ properties

    private static readonly HashSet<string> KnownGpNames =
        new(GpTables.Known.SelectMany(d => d.GpNames), StringComparer.Ordinal);

    private GpTables.Mapper MapOf(GpTables.Def def) => _sony && def.Id == PropIds.AfMode ? GpTables.SonyAfMode : def.Map;

    private List<Built> BuildAll()
    {
        var list = new List<Built>();
        foreach (var def in GpTables.Known)
        {
            if (def.Id == PropIds.BatteryLevel)
            {
                if (BuildBattery() is { } battery) list.Add(battery);
                continue;
            }
            var name = def.GpNames.FirstOrDefault(_widgets.ContainsKey);
            if (name == null) continue;
            list.Add(Build(_widgets[name], def.Id, def.Label, def.Group, MapOf(def), def.ReadOnly));
        }
        if (_exifLens != null && !_widgets.ContainsKey("lensname")) list.Add(ExifLensProp());
        foreach (var w in _widgets.Values)
        {
            if (KnownGpNames.Contains(w.Name) || GpTables.Hidden.Contains(w.Name)) continue;
            var group = GpTables.GroupForSection(w.Section);
            if (group == null) continue;
            if (w.Type is not (Gp.GP_WIDGET_RADIO or Gp.GP_WIDGET_MENU or Gp.GP_WIDGET_TOGGLE or Gp.GP_WIDGET_RANGE)) continue;
            list.Add(Build(w, w.Name, w.Label.Length > 0 ? w.Label : w.Name, group,
                w.Type == Gp.GP_WIDGET_TOGGLE ? GpTables.Toggle : GpTables.Identity, false));
        }
        return list;
    }

    private Built ExifLensProp() => new(new CameraProperty
    {
        Id = "lensName",
        Label = "Lens",
        Group = PropertyGroups.Other,
        Value = _exifLens ?? "",
        Options = [],
        Readonly = true,
    }, new Dictionary<string, string>(), "exif");

    private static Built Build(Widget w, string id, string label, string group, GpTables.Mapper map, bool forceReadOnly)
    {
        var options = new List<PropertyOption>();
        var toGp = new Dictionary<string, string>(StringComparer.Ordinal);
        var fromGp = new Dictionary<string, PropertyOption>(StringComparer.Ordinal);

        IEnumerable<string> choices = w.Type switch
        {
            Gp.GP_WIDGET_RADIO or Gp.GP_WIDGET_MENU => w.Choices,
            Gp.GP_WIDGET_TOGGLE => ["0", "1"],
            Gp.GP_WIDGET_RANGE when w.Step > 0 && (w.Max - w.Min) / w.Step <= 200 =>
                Enumerable.Range(0, (int)Math.Round((w.Max - w.Min) / w.Step) + 1)
                    .Select(i => (w.Min + i * w.Step).ToString("G", CultureInfo.InvariantCulture)),
            _ => [],
        };
        foreach (var c in choices)
        {
            if (fromGp.ContainsKey(c)) continue;
            if (c != w.Value && GpTables.SkipChoice(w.Name, c)) continue;
            var opt = map(c);
            // Two camera choices that map to the same semantic value: keep the raw string for the second.
            if (toGp.ContainsKey(opt.Value)) opt = new PropertyOption("gp:" + c, $"{opt.Label} ({c})");
            toGp[opt.Value] = c;
            fromGp[c] = opt;
            options.Add(opt);
        }

        var current = fromGp.TryGetValue(w.Value, out var cur) ? cur : map(w.Value);
        var readOnly = forceReadOnly || w.ReadOnly || (w.Type != Gp.GP_WIDGET_TEXT && options.Count == 0);
        if (readOnly) options.Clear();
        else if (options.Count > 0 && options.All(o => o.Value != current.Value))
        {
            options.Insert(0, current);
            toGp.TryAdd(current.Value, w.Value);
        }
        return new Built(new CameraProperty
        {
            Id = id,
            Label = label,
            Group = group,
            Value = current.Value,
            Options = options,
            Readonly = readOnly,
        }, toGp, w.Name);
    }

    public Task<IReadOnlyList<CameraProperty>> GetPropertiesAsync()
    {
        EnsureAlive();
        return _t.Invoke<IReadOnlyList<CameraProperty>>(() =>
        {
            EnsureAlive();
            ReadTree();
            var list = BuildAll();
            foreach (var b in list) _lastProps[b.Prop.Id] = b.Prop;
            if (_lastProps.TryGetValue(PropIds.BatteryLevel, out var battery)) _batterySent = battery.Value;
            return list.Select(b => b.Prop).ToList();
        });
    }

    public Task<CameraProperty> SetPropertyAsync(string id, string value)
    {
        EnsureAlive();
        return _t.Invoke(() =>
        {
            EnsureAlive();
            var (gpName, def) = Resolve(id);
            var w = ReadSingle(gpName) ?? throw new BridgeException($"Unknown property '{id}'");
            var label = def?.Label ?? (w.Label.Length > 0 ? w.Label : id);
            if (def?.ReadOnly == true || w.ReadOnly) throw new BridgeException($"{label} is read-only");
            var map = (def != null ? MapOf(def) : null) ?? (w.Type == Gp.GP_WIDGET_TOGGLE ? GpTables.Toggle : GpTables.Identity);
            var built = Build(w, id, label, def?.Group ?? PropertyGroups.Other, map, false);

            string gpValue;
            if (built.ToGp.TryGetValue(value, out var g)) gpValue = g;
            else if (value.StartsWith("gp:", StringComparison.Ordinal)) gpValue = value[3..];
            else if (w.Choices.Contains(value) || w.Type is Gp.GP_WIDGET_TEXT or Gp.GP_WIDGET_RANGE || w.Choices.Count == 0) gpValue = value;
            else throw new BridgeException($"{label} '{value}' is not available on this camera right now");

            var rc = WriteWidget(gpName, gpValue);
            if (rc < Gp.GP_OK) throw Fail(rc, $"Set {label} to {value}");

            var after = ReadSingle(gpName) ?? w;
            if (_sony)
            {
                // libgphoto2 refreshes Sony values about once a second: wait for the new value to show up.
                for (var i = 0; i < 10 && after.Value != gpValue && after.Type is Gp.GP_WIDGET_RADIO or Gp.GP_WIDGET_MENU && !_dead; i++)
                {
                    Thread.Sleep(200);
                    after = ReadSingle(gpName) ?? after;
                }
                if (gpName == "focusmode")
                {
                    // The user picked a focus mode: that is the one to give back on close.
                    _sonyFocusRestore = null;
                    _sonyManualAt = 0;
                }
            }
            var prop = Build(after, id, label, def?.Group ?? GpTables.GroupForSection(after.Section) ?? PropertyGroups.Other, map, def?.ReadOnly ?? false).Prop;
            _lastProps[id] = prop;
            if (_sony || gpName is "imageformat" or "imagequality" or "iso" or "shutterspeed" or "aperture" or "f-number" or "whitebalance" or "expprogram")
            {
                // Dependent settings (e.g. colorTemp availability, exposure comp range) may change: re-read soon.
                // Sony values reach libgphoto2 about a second late, so wait for them there.
                _propsDirty = true;
                _dirtyAt = Environment.TickCount64 + (_sony ? 1200 : 0);
                _rereadAgain = _sony;
            }
            return prop;
        });
    }

    private (string GpName, GpTables.Def? Def) Resolve(string id)
    {
        var def = Array.Find(GpTables.Known, d => d.Id == id);
        if (def != null)
        {
            var name = def.GpNames.FirstOrDefault(_widgets.ContainsKey) ?? throw new BridgeException($"This camera has no '{def.Label}' setting");
            return (name, def);
        }
        if (_widgets.ContainsKey(id) && !GpTables.Hidden.Contains(id) && !KnownGpNames.Contains(id)) return (id, null);
        throw new BridgeException($"Unknown property '{id}'");
    }

    // ------------------------------------------------------------------ live view

    public Task StartLiveViewAsync()
    {
        EnsureAlive();
        return _t.Invoke(() =>
        {
            EnsureAlive();
            if (_lv) return;
            if (_widgets.ContainsKey("viewfinder"))
            {
                var rc = WriteWidget("viewfinder", "1");
                if (rc < Gp.GP_OK) Log.Warn($"gphoto2: viewfinder=1: {Gp.Describe(rc)}");
            }
            if (_lvFile == IntPtr.Zero) GPhoto2Driver.Check(Gp.gp_file_new(out _lvFile), "gp_file_new");
            // Probe one frame so errors surface to the caller instead of silently in the loop.
            var probe = Gp.GP_OK;
            for (var i = 0; i < 20; i++)
            {
                probe = Gp.gp_camera_capture_preview(_cam, _lvFile, Ctx);
                if (probe >= Gp.GP_OK || Gp.IsIoError(probe)) break;
                Thread.Sleep(50);
            }
            if (probe < Gp.GP_OK) throw Fail(probe, "Start live view");
            _zoom = 1;
            _zoomRect = null;
            _lvFailures = 0;
            _lvReported = false;
            _lvLastOk = Environment.TickCount64;
            _lv = true;
            PollBatterySoon();
            Log.Info("gphoto2: live view on");
        });
    }

    public Task StopLiveViewAsync()
    {
        if (_dead || Volatile.Read(ref _disposed) == 1) return Task.CompletedTask;
        return _t.Invoke(() =>
        {
            if (!_lv || _cam == IntPtr.Zero) return;
            StopLiveViewOnThread();
        });
    }

    private void StopLiveViewOnThread()
    {
        _lv = false;
        if (_zoom != 1 && _widgets.ContainsKey("eoszoom")) WriteWidget("eoszoom", "1");
        if (_sony) SonyZoomOff();
        _zoom = 1;
        _zoomRect = null;
        if (_widgets.ContainsKey("viewfinder"))
        {
            var rc = WriteWidget("viewfinder", "0", attempts: 30);
            if (rc < Gp.GP_OK) Log.Warn($"gphoto2: viewfinder=0: {Gp.Describe(rc)}");
        }
        if (_lvFile != IntPtr.Zero)
        {
            Gp.gp_file_free(_lvFile);
            _lvFile = IntPtr.Zero;
        }
        PollBatterySoon();
        Log.Info("gphoto2: live view off");
    }

    /// <summary>One live view frame (gphoto2 thread). False when the camera had nothing / failed.</summary>
    private bool GrabFrame()
    {
        if (_lvFile == IntPtr.Zero && Gp.gp_file_new(out _lvFile) < Gp.GP_OK) return false;
        var rc = Gp.gp_camera_capture_preview(_cam, _lvFile, Ctx);
        if (rc < Gp.GP_OK)
        {
            NoteResult(rc);
            _lvFailures++;
            if (_lvFailures >= 5 && !Gp.IsIoError(rc) && Environment.TickCount64 - _lvLastOk >= 5000)
                CheckStillThere($"live view failing: {Gp.Describe(rc)}");
            if (_lvFailures >= 20 && !_lvReported && !_dead)
            {
                _lvReported = true;
                var msg = $"Live view: {Gp.Describe(rc)}";
                Task.Run(() => _sink.Error(msg));
            }
            return false;
        }
        NoteResult(rc);
        if (Gp.gp_file_get_data_and_size(_lvFile, out var data, out var size) < Gp.GP_OK || data == IntPtr.Zero || size < 4) return false;
        var jpeg = new byte[size];
        Marshal.Copy(data, jpeg, 0, (int)size);
        if (!Jpeg.IsJpeg(jpeg) || !Jpeg.TryGetSize(jpeg, out var w, out var h))
        {
            _lvFailures++;
            return false;
        }
        _lvFailures = 0;
        _lvReported = false;
        _lvLastOk = Environment.TickCount64;
        _sink.LiveFrame(new LiveViewFrameHeader { W = w, H = h, Zoom = _zoom, ZoomRect = _zoom > 1 ? _zoomRect : null }, jpeg);
        return true;
    }

    public Task SetLiveViewZoomAsync(int zoom, NormPoint center)
    {
        EnsureAlive();
        return _t.Invoke(() =>
        {
            EnsureAlive();
            if (_sony && !_widgets.ContainsKey("eoszoom"))
            {
                SonySetZoom(zoom >= 10 ? 10 : zoom >= 5 ? 5 : 1, center);
                return;
            }
            if (!_widgets.ContainsKey("eoszoom")) throw new BridgeException("This camera has no live view zoom");
            zoom = zoom >= 10 ? 10 : zoom >= 5 ? 5 : 1;
            if (zoom == 1)
            {
                var rc1 = WriteWidget("eoszoom", "1");
                if (rc1 < Gp.GP_OK) throw Fail(rc1, "Live view zoom");
                _zoom = 1;
                _zoomRect = null;
                return;
            }
            var (pos, rect) = ZoomPosition(zoom, center);
            if (_widgets.ContainsKey("eoszoomposition")) WriteWidget("eoszoomposition", pos);
            var rc = WriteWidget("eoszoom", zoom.ToString(CultureInfo.InvariantCulture));
            if (rc < Gp.GP_OK) throw Fail(rc, "Live view zoom");
            // Some bodies only take the position once zoomed in.
            if (_widgets.ContainsKey("eoszoomposition")) WriteWidget("eoszoomposition", pos);
            _zoom = zoom;
            _zoomRect = rect;
        });
    }

    /// <summary>
    /// eoszoomposition value for a zoom box of 1/<paramref name="zoom"/> of the frame centered on <paramref name="center"/>.
    /// The position is the top-left corner of the box in sensor pixels (measured on an EOS 800D: 6000x4000 space).
    /// The camera keeps the box inside an inner region, about 5.5% / 5% in from the edges, so clamp to that too and the
    /// reported zoomRect matches what is shown. At 1x the same position places the AF frame (and the next 5x box).
    /// </summary>
    private (string Pos, NormRect Rect) ZoomPosition(int zoom, NormPoint center)
    {
        double rw = _coordW / (double)zoom, rh = _coordH / (double)zoom;
        double mx = ZoomMarginX * _coordW, my = ZoomMarginY * _coordH;
        var x = (int)Math.Round(Math.Clamp(center.X * _coordW - rw / 2, mx, Math.Max(mx, _coordW - mx - rw)));
        var y = (int)Math.Round(Math.Clamp(center.Y * _coordH - rh / 2, my, Math.Max(my, _coordH - my - rh)));
        var pos = string.Create(CultureInfo.InvariantCulture, $"{x},{y}");
        return (pos, new NormRect(x / (double)_coordW, y / (double)_coordH, rw / _coordW, rh / _coordH));
    }

    // ------------------------------------------------------------------ focus

    public Task DriveFocusAsync(int step)
    {
        EnsureAlive();
        return _t.Invoke(() =>
        {
            EnsureAlive();
            if (_sony && !_widgets.ContainsKey("manualfocusdrive") && _widgets.ContainsKey("manualfocus"))
            {
                SonyDriveFocus(Math.Clamp(step, -3, 3));
                return;
            }
            if (!_widgets.TryGetValue("manualfocusdrive", out var w)) throw new BridgeException("This camera can't drive the focus remotely");
            var want = step switch
            {
                <= -3 => "Near 3",
                -2 => "Near 2",
                -1 => "Near 1",
                1 => "Far 1",
                2 => "Far 2",
                _ => "Far 3",
            };
            var choice = w.Choices.FirstOrDefault(c => string.Equals(c.Trim(), want, StringComparison.OrdinalIgnoreCase)) ?? want;
            if (!_lv) Log.Info("gphoto2: focus drive without live view (the camera may refuse)");
            var rc = WriteWidget("manualfocusdrive", choice);
            if (rc < Gp.GP_OK)
            {
                var ex = Fail(rc, "Drive focus");
                throw _dead ? ex : new BridgeException($"{ex.Message} — focus drive needs live view running and the lens switch on AF");
            }
            // Leave the widget at "None" so the next identical step counts as a change.
            var none = w.Choices.FirstOrDefault(c => c.Equals("None", StringComparison.OrdinalIgnoreCase));
            if (none != null) WriteWidget("manualfocusdrive", none);
        });
    }

    public async Task AutoFocusAsync(NormPoint? point = null)
    {
        EnsureAlive();
        if (_sony && !_widgets.ContainsKey("autofocusdrive"))
        {
            await SonyAutoFocusAsync(point).ConfigureAwait(false);
            return;
        }
        await _t.Invoke(() =>
        {
            EnsureAlive();
            if (!_widgets.ContainsKey("autofocusdrive")) throw new BridgeException("This camera can't autofocus remotely");
            if (point != null)
            {
                if (!_widgets.ContainsKey("eoszoomposition"))
                    throw new BridgeException("This camera can't move its AF point from the app — autofocus without a point instead");
                // EOS live view: the AF frame is the zoom box. Not zoomed: place a 5x-sized box (the AF frame) centered
                // on the point. Zoomed: keep the zoom and recenter the zoomed area on the point.
                var (pos, rect) = ZoomPosition(_zoom > 1 ? _zoom : 5, point);
                var prc = WriteWidget("eoszoomposition", pos);
                if (prc < Gp.GP_OK)
                {
                    var ex = Fail(prc, "Move AF point");
                    throw _dead ? ex : new BridgeException($"{ex.Message} — set live view AF to a single-point mode (not face tracking)");
                }
                if (_zoom > 1) _zoomRect = rect;
                Log.Info($"gphoto2: AF point → {pos} (zoom {_zoom})");
                // Give the body a moment to move the frame before AF starts.
                Thread.Sleep(120);
            }
            var rc = WriteWidget("autofocusdrive", "1");
            if (rc < Gp.GP_OK)
            {
                var ex = Fail(rc, "Autofocus");
                throw _dead ? ex : new BridgeException($"{ex.Message} — check the lens switch is on AF");
            }
        }).ConfigureAwait(false);
        // Let the AF run with live view still streaming, then release it (like letting go of a half-press).
        await Task.Delay(1500).ConfigureAwait(false);
        if (_dead || Volatile.Read(ref _disposed) == 1) return;
        await _t.Invoke(() =>
        {
            if (_cam != IntPtr.Zero && !_dead) WriteWidget("autofocusdrive", "0");
        }).ConfigureAwait(false);
    }

    // ------------------------------------------------------------------ capture

    private sealed record Downloaded(string Name, byte[] Bytes);

    public async Task<CaptureResult> CaptureAsync(CaptureRequest req)
    {
        EnsureAlive();
        await _captureLock.WaitAsync().ConfigureAwait(false);
        try
        {
            var sw = Stopwatch.StartNew();
            var (files, settings, combo) = await _t.Invoke(() =>
            {
                EnsureAlive();
                _capturing = true;
                try
                {
                    return CaptureOnThread();
                }
                finally
                {
                    _capturing = false;
                    _lvLastOk = Environment.TickCount64;
                    // A shot is the biggest battery drain: look again once the camera has settled.
                    PollBatterySoon();
                }
            }).ConfigureAwait(false);
            var shotMs = sw.ElapsedMilliseconds;

            // One format per project: a RAW + JPEG setting still produces one file (the RAW).
            var chosen = combo
                ? files.FirstOrDefault(f => !Jpeg.IsJpeg(f.Bytes)) ?? files[0]
                : files[0];
            var ext = Path.GetExtension(chosen.Name);
            if (string.IsNullOrEmpty(ext)) ext = Jpeg.IsJpeg(chosen.Bytes) ? ".JPG" : ".CR2";
            var file = Path.GetFullPath(Path.Combine(req.Dir, req.BaseName + ext.ToUpperInvariant()));

            var size = await Task.Run(() =>
            {
                Directory.CreateDirectory(req.Dir);
                var tmp = file + ".tmp";
                File.WriteAllBytes(tmp, chosen.Bytes);
                File.Move(tmp, file, overwrite: true);
                return Previews.WriteFromOriginal(chosen.Bytes, req.PreviewPath, req.ThumbPath);
            }).ConfigureAwait(false);
            if (size == null) throw new BridgeException($"Saved {file} but could not make a preview (no embedded JPEG found)");
            var (fw, fh) = (Math.Max(size.Value.Width, size.Value.Height), Math.Min(size.Value.Width, size.Value.Height));
            var fullSize = settings.TryGetValue(PropIds.Quality, out var qv) &&
                           (qv.StartsWith("RAW", StringComparison.Ordinal) || qv.StartsWith("CRAW", StringComparison.Ordinal) || qv.StartsWith("JPEG_L_", StringComparison.Ordinal));
            if (fullSize && fw >= 2000 && Math.Abs(fw * 2 - fh * 3) <= 8)
            {
                // A full-size 3:2 frame tells us the sensor size: use it as the zoom coordinate space.
                _coordW = fw;
                _coordH = fh;
            }
            if (!_widgets.ContainsKey("lensname") && Exif.LensModel(chosen.Bytes) is { } lens && lens != _exifLens)
            {
                // No lens property over USB (Sony): show the lens the camera wrote into the picture.
                await _t.Invoke(() =>
                {
                    Log.Info($"gphoto2: lens (from EXIF) = {lens}");
                    _exifLens = lens;
                    var lp = ExifLensProp().Prop;
                    _lastProps[lp.Id] = lp;
                    _sink.PropertyChanged(lp);
                }).ConfigureAwait(false);
            }
            Log.Info($"gphoto2: captured {chosen.Name} → {file} ({chosen.Bytes.Length:N0} bytes, {size.Value.Width}x{size.Value.Height}); " +
                     $"camera {shotMs} ms, total {sw.ElapsedMilliseconds} ms{(files.Count > 1 ? $", dropped {files.Count - 1} extra file(s)" : "")}");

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
            _captureLock.Release();
        }
    }

    private (List<Downloaded> Files, Dictionary<string, string> Settings, bool Combo) CaptureOnThread()
    {
        // Settings at capture time.
        ReadTree();
        var built = BuildAll();
        foreach (var b in built) _lastProps[b.Prop.Id] = b.Prop;
        var settings = built.ToDictionary(b => b.Prop.Id, b => b.Prop.Value);
        var gpQuality = (_widgets.GetValueOrDefault("imageformat") ?? _widgets.GetValueOrDefault("imagequality"))?.Value ?? "";
        // Sony: RAW + JPEG only sends both files when the camera menu's "RAW+J PC Save Img" says so.
        var combo = _sony && _widgets.ContainsKey("pcsaveimgformat") ? SonyCombo() : GpTables.IsCombo(gpQuality);
        if (_sony) SonyBeforeCapture();

        // Make sure the shot lands in RAM (someone may have changed it on the camera).
        if (_widgets.TryGetValue("capturetarget", out var ct) && !ct.Value.Contains("RAM", StringComparison.OrdinalIgnoreCase))
        {
            var ram = ct.Choices.FirstOrDefault(c => c.Contains("RAM", StringComparison.OrdinalIgnoreCase));
            if (ram != null) WriteWidget("capturetarget", ram);
        }

        var exposure = settings.TryGetValue(PropIds.Shutter, out var tv) ? ExposureTables.ShutterSeconds(tv) ?? 0 : 0;
        var paths = TryEosReleaseNonAf(exposure);
        if (paths == null)
        {
            // Generic path (non-EOS cameras): gp_camera_capture triggers, waits and returns the new file.
            Gp.CameraFilePath path = default;
            var rc = Gp.GP_OK;
            for (var attempt = 0; attempt < 30; attempt++)
            {
                rc = Gp.gp_camera_capture(_cam, Gp.GP_CAPTURE_IMAGE, out path, Ctx);
                if (rc != Gp.GP_ERROR_CAMERA_BUSY) break;
                Thread.Sleep(100);
            }
            if (rc < Gp.GP_OK)
            {
                var ex = Fail(rc, "Take picture");
                throw _dead ? ex : new BridgeException($"{ex.Message} (autofocus failure, or the camera is busy/in a menu?)");
            }
            NoteResult(rc);
            paths = [path];
        }

        if (combo)
        {
            // RAW + JPEG: the second file arrives as an event; it must be downloaded too or the camera's buffer fills.
            var deadline = Environment.TickCount64 + 8000;
            while (paths.Count < 2 && Environment.TickCount64 < deadline && !_dead)
                paths.AddRange(DrainEvents(200));
        }

        var files = new List<Downloaded>();
        foreach (var p in paths) files.Add(DownloadFile(p));
        if (_sony) SonyAfterCapture();
        return (files, settings, combo);
    }

    /// <summary>
    /// EOS: full shutter press WITHOUT autofocus (stop motion is focused once, by hand or with AF before shooting),
    /// then wait for the new file. gp_camera_capture would press with AF and fails whenever AF can't lock.
    /// Returns null when the camera has no eosremoterelease (caller falls back to gp_camera_capture).
    /// </summary>
    private List<Gp.CameraFilePath>? TryEosReleaseNonAf(double exposureSeconds)
    {
        if (!_widgets.TryGetValue("eosremoterelease", out var rr)) return null;
        string? Pick(string s) => rr.Choices.FirstOrDefault(c => c.Equals(s, StringComparison.OrdinalIgnoreCase));
        var press = Pick("Press Full MF");
        var release = Pick("Release Full");
        var releaseHalf = Pick("Release Half");
        if (press == null || release == null) return null;

        // Clear stale events so the next FILE_ADDED is ours (stale files still need downloading to free the RAM).
        foreach (var stale in DrainEvents(0))
        {
            Log.Warn($"gphoto2: dropping stale file {stale.Folder}/{stale.Name}");
            DownloadFile(stale);
        }
        var rc = WriteWidget("eosremoterelease", press);
        // A full press also holds the half press: release both, or the camera stays "busy" (PTP 0x2019) for every
        // later settings change until something releases the half press.
        var rc2 = WriteWidget("eosremoterelease", release);
        if (releaseHalf != null) WriteWidget("eosremoterelease", releaseHalf);
        if (rc < Gp.GP_OK)
        {
            var ex = Fail(rc, "Take picture");
            throw _dead ? ex : new BridgeException($"{ex.Message} (is the camera busy, in a menu, or out of card/buffer space?)");
        }
        if (rc2 < Gp.GP_OK) Log.Warn($"gphoto2: release shutter: {Gp.Describe(rc2)}");

        var timeoutMs = (long)(30_000 + Math.Min(exposureSeconds, 60) * 1000);
        var deadline = Environment.TickCount64 + timeoutMs;
        var files = new List<Gp.CameraFilePath>();
        while (files.Count == 0 && Environment.TickCount64 < deadline && !_dead)
            files.AddRange(DrainEvents(250));
        if (_dead) throw new BridgeException("Take picture failed: camera disconnected");
        if (files.Count == 0) throw new BridgeException($"Camera did not deliver the picture within {timeoutMs / 1000} s");
        return files;
    }

    /// <summary>Downloads a file from the camera into memory (gphoto2 thread). On EOS this also releases it from RAM.</summary>
    private Downloaded DownloadFile(Gp.CameraFilePath p)
    {
        GPhoto2Driver.Check(Gp.gp_file_new(out var file), "gp_file_new");
        try
        {
            var folder = p.Folder;
            var name = p.Name;
            var rc = Gp.gp_camera_file_get(_cam, folder, name, Gp.GP_FILE_TYPE_NORMAL, file, Ctx);
            if (rc < Gp.GP_OK) throw Fail(rc, $"Download {name}");
            GPhoto2Driver.Check(Gp.gp_file_get_data_and_size(file, out var data, out var size), "gp_file_get_data_and_size");
            if (data == IntPtr.Zero || size == 0) throw new BridgeException($"Camera sent an empty file for {name}");
            var bytes = new byte[size];
            Marshal.Copy(data, bytes, 0, (int)size);
            Log.Info($"gphoto2: downloaded {folder}/{name} ({bytes.Length:N0} bytes)");
            return new Downloaded(name, bytes);
        }
        finally
        {
            Gp.gp_file_free(file);
        }
    }
}
