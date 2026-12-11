using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using MrowBridge.Imaging;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// Command-line camera probe for bringing up a new gphoto2 camera (no app, no WebSocket). Steps run in order:
/// <code>
/// MrowBridge.exe --gphoto2-probe [--log file] [--out dir] [--port usb:001,019] [--debug]
///                [--dump] [--get name] [--set name=value] [--preview n] [--capture] [--events ms] [--wait ms] ...
/// </code>
/// --dump prints the camera summary and every config widget (value, type, choices). --set writes one widget and reads
/// it back. --preview grabs n live view frames (sizes; the last is saved). --capture takes a picture the way the app
/// does for non-Canon cameras (gp_camera_capture), downloads it and any extra file events (RAW + JPEG), and saves them.
/// The camera must not be open in Mrow Animate at the same time.
/// </summary>
internal static class GpProbe
{
    private static StreamWriter? _log;
    private static readonly Stopwatch Clock = Stopwatch.StartNew();
    private static bool _debug;
    // Keep the delegates alive while registered.
    private static readonly Gp.ContextTextFunc ErrorFunc = (_, t, _) => Print($"  [gphoto2 error] {Gp.Str(t)?.Trim()}");
    private static readonly Gp.ContextTextFunc StatusFunc = (_, t, _) => Print($"  [gphoto2 status] {Gp.Str(t)?.Trim()}");
    private static readonly Gp.ContextTextFunc MessageFunc = (_, t, _) => Print($"  [gphoto2 message] {Gp.Str(t)?.Trim()}");
    private static readonly Gp.LogFunc DebugFunc = (_, domain, text, _) =>
    {
        if (_debug) Write($"    [dbg {Gp.Str(domain)}] {Gp.Str(text)?.TrimEnd()}");
    };

    private static void Write(string line)
    {
        Console.WriteLine(line);
        _log?.WriteLine(line);
    }

    private static void Print(string line) => Write($"[{Clock.Elapsed.TotalSeconds,7:0.000}] {line}");

    public static int RunCommandLine(string[] args)
    {
        string? port = null;
        var outDir = Directory.GetCurrentDirectory();
        var steps = new List<(string Op, string Arg)>();
        for (var i = 1; i < args.Length; i++)
        {
            string Next() => i + 1 < args.Length ? args[++i] : throw new ArgumentException($"{args[i]} needs a value");
            switch (args[i])
            {
                case "--log": _log = new StreamWriter(Next(), append: true) { AutoFlush = true }; break;
                case "--out": outDir = Next(); break;
                case "--port": port = Next(); break;
                case "--debug": _debug = true; break;
                case "--dump": steps.Add(("dump", "")); break;
                case "--get": steps.Add(("get", Next())); break;
                case "--set": steps.Add(("set", Next())); break;
                case "--preview": steps.Add(("preview", i + 1 < args.Length && int.TryParse(args[i + 1], out _) ? Next() : "1")); break;
                case "--capture": steps.Add(("capture", "")); break;
                case "--events": steps.Add(("events", Next())); break;
                case "--wait": steps.Add(("wait", Next())); break;
                default: Console.Error.WriteLine($"unknown argument {args[i]}"); return 2;
            }
        }
        if (steps.Count == 0) steps.Add(("dump", ""));
        Directory.CreateDirectory(outDir);

        try
        {
            return Run(port, outDir, steps);
        }
        catch (Exception ex)
        {
            Print($"FAILED: {ex.GetBaseException().Message}");
            return 1;
        }
        finally
        {
            _log?.Dispose();
        }
    }

    private static int Run(string? wantPort, string outDir, List<(string Op, string Arg)> steps)
    {
        var rt = Gp.Locate(out var searched) ?? throw new InvalidOperationException($"libgphoto2 not found (searched {searched})");
        Gp.Load(rt);
        Print($"MrowBridge {typeof(GpProbe).Assembly.GetName().Version} probe; libgphoto2 from {rt.Bin} ({rt.Source})");
        Print($"camlibs {rt.Camlibs}; iolibs {rt.Iolibs}");
        if (_debug) Gp.gp_log_add_func(Gp.GP_LOG_DEBUG, DebugFunc, IntPtr.Zero);

        var ctx = Gp.gp_context_new();
        Gp.gp_context_set_error_func(ctx, ErrorFunc, IntPtr.Zero);
        Gp.gp_context_set_status_func(ctx, StatusFunc, IntPtr.Zero);
        Gp.gp_context_set_message_func(ctx, MessageFunc, IntPtr.Zero);
        GPhoto2Driver.Check(Gp.gp_abilities_list_new(out var abilities), "gp_abilities_list_new");
        GPhoto2Driver.Check(Gp.gp_abilities_list_load(abilities, ctx), "gp_abilities_list_load");
        Print($"{Gp.gp_abilities_list_count(abilities)} camera models");

        // Detect
        GPhoto2Driver.Check(Gp.gp_port_info_list_new(out var ports), "gp_port_info_list_new");
        GPhoto2Driver.Check(Gp.gp_port_info_list_load(ports), "gp_port_info_list_load");
        GPhoto2Driver.Check(Gp.gp_list_new(out var list), "gp_list_new");
        GPhoto2Driver.Check(Gp.gp_abilities_list_detect(abilities, ports, list, ctx), "gp_abilities_list_detect");
        var cams = new List<(string Model, string Port)>();
        for (var i = 0; i < Gp.gp_list_count(list); i++)
        {
            Gp.gp_list_get_name(list, i, out var n);
            Gp.gp_list_get_value(list, i, out var v);
            var p = Gp.Str(v) ?? "";
            Print($"detected: {Gp.Str(n)} @ {p}");
            if (p.Length > 0 && p != "usb:") cams.Add((Gp.Str(n) ?? "", p));
        }
        Gp.gp_list_free(list);
        var cam = wantPort != null ? cams.FirstOrDefault(c => c.Port == wantPort) : cams.FirstOrDefault();
        if (cam.Port == null) throw new InvalidOperationException(cams.Count == 0 ? "no camera detected" : $"no camera at {wantPort}");

        // Open
        GPhoto2Driver.Check(Gp.gp_camera_new(out var camera), "gp_camera_new");
        var abil = Marshal.AllocHGlobal(Gp.AbilitiesBufferSize);
        unsafe { new Span<byte>((void*)abil, Gp.AbilitiesBufferSize).Clear(); }
        GPhoto2Driver.Check(Gp.gp_abilities_list_get_abilities(abilities, Gp.gp_abilities_list_lookup_model(abilities, cam.Model), abil), "get abilities");
        GPhoto2Driver.Check(Gp.gp_camera_set_abilities(camera, abil), "gp_camera_set_abilities");
        Marshal.FreeHGlobal(abil);
        GPhoto2Driver.Check(Gp.gp_port_info_list_get_info(ports, Gp.gp_port_info_list_lookup_path(ports, cam.Port), out var pinfo), "port info");
        GPhoto2Driver.Check(Gp.gp_camera_set_port_info(camera, pinfo), "gp_camera_set_port_info");
        var sw = Stopwatch.StartNew();
        var rc = Gp.gp_camera_init(camera, ctx);
        Print($"open {cam.Model} @ {cam.Port}: {Gp.Describe(rc)} ({sw.ElapsedMilliseconds} ms)");
        if (rc < Gp.GP_OK) return 1;

        var lvFile = IntPtr.Zero;
        try
        {
            var shot = 0;
            foreach (var (op, arg) in steps)
            {
                Print($"--- {op} {arg}");
                switch (op)
                {
                    case "dump": Dump(camera, ctx); break;
                    case "get": PrintWidget(camera, ctx, arg); break;
                    case "set":
                    {
                        var eq = arg.IndexOf('=');
                        if (eq <= 0) { Print("  --set needs name=value"); break; }
                        var name = arg[..eq];
                        var value = arg[(eq + 1)..];
                        sw.Restart();
                        var src = SetWidget(camera, ctx, name, value);
                        Print($"  set {name} = \"{value}\": {Gp.Describe(src)} ({sw.ElapsedMilliseconds} ms)");
                        PrintWidget(camera, ctx, name);
                        break;
                    }
                    case "wait": Thread.Sleep(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                    case "events": Events(camera, ctx, int.Parse(arg, CultureInfo.InvariantCulture), null); break;
                    case "preview":
                    {
                        if (lvFile == IntPtr.Zero) GPhoto2Driver.Check(Gp.gp_file_new(out lvFile), "gp_file_new");
                        var n = int.Parse(arg, CultureInfo.InvariantCulture);
                        byte[]? last = null;
                        for (var i = 0; i < n; i++)
                        {
                            sw.Restart();
                            var prc = Gp.gp_camera_capture_preview(camera, lvFile, ctx);
                            if (prc < Gp.GP_OK) { Print($"  preview {i}: {Gp.Describe(prc)}"); continue; }
                            Gp.gp_file_get_data_and_size(lvFile, out var data, out var size);
                            var bytes = new byte[size];
                            Marshal.Copy(data, bytes, 0, (int)size);
                            last = bytes;
                            var dims = Jpeg.IsJpeg(bytes) && Jpeg.TryGetSize(bytes, out var w, out var h) ? $"{w}x{h}" : "not a JPEG";
                            Print($"  preview {i}: {size:N0} bytes, {dims} ({sw.ElapsedMilliseconds} ms)");
                        }
                        if (last != null)
                        {
                            var f = Path.Combine(outDir, $"preview-{Clock.ElapsedMilliseconds}.jpg");
                            File.WriteAllBytes(f, last);
                            Print($"  saved {f}");
                        }
                        break;
                    }
                    case "capture":
                    {
                        sw.Restart();
                        rc = Gp.gp_camera_capture(camera, Gp.GP_CAPTURE_IMAGE, out var path, ctx);
                        Print($"  gp_camera_capture: {Gp.Describe(rc)} ({sw.ElapsedMilliseconds} ms){(rc >= Gp.GP_OK ? $" → {path.Folder}/{path.Name}" : "")}");
                        if (rc < Gp.GP_OK) break;
                        var files = new List<Gp.CameraFilePath> { path };
                        Events(camera, ctx, 3000, files);
                        foreach (var p in files)
                        {
                            sw.Restart();
                            Gp.gp_file_new(out var file);
                            try
                            {
                                var grc = Gp.gp_camera_file_get(camera, p.Folder, p.Name, Gp.GP_FILE_TYPE_NORMAL, file, ctx);
                                if (grc < Gp.GP_OK) { Print($"  download {p.Name}: {Gp.Describe(grc)}"); continue; }
                                Gp.gp_file_get_data_and_size(file, out var data, out var size);
                                var bytes = new byte[size];
                                Marshal.Copy(data, bytes, 0, (int)size);
                                var f = Path.Combine(outDir, $"shot{++shot}-{p.Name}");
                                File.WriteAllBytes(f, bytes);
                                var dims = Jpeg.IsJpeg(bytes) && Jpeg.TryGetSize(bytes, out var w, out var h) ? $"JPEG {w}x{h}" : "not a JPEG";
                                Print($"  downloaded {p.Folder}/{p.Name}: {size:N0} bytes, {dims} ({sw.ElapsedMilliseconds} ms) → {f}");
                            }
                            finally
                            {
                                Gp.gp_file_free(file);
                            }
                        }
                        break;
                    }
                }
            }
        }
        finally
        {
            if (lvFile != IntPtr.Zero) Gp.gp_file_free(lvFile);
            Gp.gp_camera_exit(camera, ctx);
            Gp.gp_camera_unref(camera);
            Gp.gp_port_info_list_free(ports);
            Gp.gp_abilities_list_free(abilities);
            Gp.gp_context_unref(ctx);
            Print("closed");
        }
        return 0;
    }

    private static void Events(IntPtr camera, IntPtr ctx, int ms, List<Gp.CameraFilePath>? files)
    {
        var deadline = Environment.TickCount64 + ms;
        while (Environment.TickCount64 < deadline)
        {
            var rc = Gp.gp_camera_wait_for_event(camera, (int)Math.Max(1, deadline - Environment.TickCount64), out var type, out var data, ctx);
            if (rc < Gp.GP_OK) { Print($"  event wait: {Gp.Describe(rc)}"); return; }
            try
            {
                switch (type)
                {
                    case Gp.GP_EVENT_TIMEOUT: return;
                    case Gp.GP_EVENT_FILE_ADDED:
                        var p = Marshal.PtrToStructure<Gp.CameraFilePath>(data);
                        Print($"  event FILE_ADDED {p.Folder}/{p.Name}");
                        files?.Add(p);
                        break;
                    case Gp.GP_EVENT_CAPTURE_COMPLETE: Print("  event CAPTURE_COMPLETE"); break;
                    case Gp.GP_EVENT_UNKNOWN: Print($"  event {Gp.Str(data)}"); break;
                    default: Print($"  event type {type}"); break;
                }
            }
            finally
            {
                if (data != IntPtr.Zero) Gp.CrtFree(data);
            }
        }
    }

    private static void Dump(IntPtr camera, IntPtr ctx)
    {
        var text = Marshal.AllocHGlobal(Gp.CameraTextSize);
        try
        {
            Marshal.WriteByte(text, 0);
            var rc = Gp.gp_camera_get_summary(camera, text, ctx);
            if (rc < Gp.GP_OK) Print($"  summary: {Gp.Describe(rc)}");
            else foreach (var line in (Gp.Str(text) ?? "").Split('\n')) Write("  | " + line.TrimEnd());
        }
        finally
        {
            Marshal.FreeHGlobal(text);
        }
        var sw = Stopwatch.StartNew();
        var grc = Gp.gp_camera_get_config(camera, out var root, ctx);
        if (grc < Gp.GP_OK) { Print($"  get_config: {Gp.Describe(grc)}"); return; }
        Print($"  config read in {sw.ElapsedMilliseconds} ms");
        try { DumpTree(root, ""); }
        finally { Gp.gp_widget_free(root); }
    }

    private static void DumpTree(IntPtr w, string path)
    {
        var n = Gp.gp_widget_count_children(w);
        for (var i = 0; i < n; i++)
        {
            if (Gp.gp_widget_get_child(w, i, out var c) < Gp.GP_OK) continue;
            Gp.gp_widget_get_type(c, out var type);
            Gp.gp_widget_get_name(c, out var np);
            var name = Gp.Str(np) ?? "?";
            if (type is Gp.GP_WIDGET_SECTION or Gp.GP_WIDGET_WINDOW) DumpTree(c, path + "/" + name);
            else Write("  " + Describe(c, path));
        }
    }

    private static string Describe(IntPtr w, string path)
    {
        Gp.gp_widget_get_type(w, out var type);
        Gp.gp_widget_get_name(w, out var np);
        Gp.gp_widget_get_label(w, out var lp);
        Gp.gp_widget_get_readonly(w, out var ro);
        var head = $"{path}/{Gp.Str(np)} \"{Gp.Str(lp)}\"{(ro != 0 ? " RO" : "")}";
        switch (type)
        {
            case Gp.GP_WIDGET_TEXT:
                Gp.gp_widget_get_value_string(w, out var t);
                return $"{head} text = \"{Gp.Str(t)}\"";
            case Gp.GP_WIDGET_RADIO:
            case Gp.GP_WIDGET_MENU:
            {
                Gp.gp_widget_get_value_string(w, out var v);
                var choices = new List<string>();
                for (var i = 0; i < Gp.gp_widget_count_choices(w); i++)
                    if (Gp.gp_widget_get_choice(w, i, out var cp) >= Gp.GP_OK) choices.Add(Gp.Str(cp) ?? "");
                return $"{head} {(type == Gp.GP_WIDGET_RADIO ? "radio" : "menu")} = \"{Gp.Str(v)}\" of [{string.Join(" | ", choices)}]";
            }
            case Gp.GP_WIDGET_RANGE:
                Gp.gp_widget_get_value_float(w, out var f);
                Gp.gp_widget_get_range(w, out var min, out var max, out var step);
                return string.Create(CultureInfo.InvariantCulture, $"{head} range = {f} ({min}..{max} step {step})");
            case Gp.GP_WIDGET_TOGGLE:
                Gp.gp_widget_get_value_int(w, out var tv);
                return $"{head} toggle = {tv}";
            case Gp.GP_WIDGET_DATE:
                Gp.gp_widget_get_value_int(w, out var dv);
                return $"{head} date = {dv}";
            default:
                return $"{head} (type {type})";
        }
    }

    private static void PrintWidget(IntPtr camera, IntPtr ctx, string name)
    {
        var rc = Gp.gp_camera_get_single_config(camera, name, out var w, ctx);
        if (rc < Gp.GP_OK) { Print($"  {name}: {Gp.Describe(rc)}"); return; }
        try { Write("  " + Describe(w, "")); }
        finally { Gp.gp_widget_free(w); }
    }

    private static int SetWidget(IntPtr camera, IntPtr ctx, string name, string value)
    {
        var rc = Gp.gp_camera_get_single_config(camera, name, out var w, ctx);
        if (rc < Gp.GP_OK) return rc;
        try
        {
            Gp.gp_widget_get_type(w, out var type);
            rc = type switch
            {
                Gp.GP_WIDGET_RANGE => Gp.gp_widget_set_value_float(w, float.Parse(value, CultureInfo.InvariantCulture)),
                Gp.GP_WIDGET_TOGGLE or Gp.GP_WIDGET_DATE => Gp.gp_widget_set_value_int(w, int.Parse(value, CultureInfo.InvariantCulture)),
                _ => Gp.gp_widget_set_value_string(w, value),
            };
            if (rc < Gp.GP_OK) return rc;
            return Gp.gp_camera_set_single_config(camera, name, w, ctx);
        }
        finally
        {
            Gp.gp_widget_free(w);
        }
    }
}
