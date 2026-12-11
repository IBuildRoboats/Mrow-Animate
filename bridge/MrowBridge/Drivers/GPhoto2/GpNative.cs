using System.Runtime.InteropServices;
using System.Text;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// P/Invoke surface for libgphoto2 2.5.x (C API, cdecl, 64-bit). Only what the bridge uses is declared.
/// Strings are UTF-8 (char*). Notes on the ABI on Windows x64:
///  - <c>unsigned long</c> is 32-bit (gp_file_get_data_and_size size).
///  - <c>gp_camera_set_abilities</c> takes CameraAbilities BY VALUE; on x64 a struct that large is passed as a pointer to
///    a caller-owned copy, so passing a pointer to our own buffer is equivalent.
///  - GPPortInfo is a pointer typedef (struct _GPPortInfo *).
/// </summary>
internal static class Gp
{
    public const string Lib = "libgphoto2-6";
    public const string PortLib = "libgphoto2_port-12";

    // ------------------------------------------------------------------ result codes (gphoto2-port-result.h, gphoto2-result.h)

    public const int GP_OK = 0;
    public const int GP_ERROR = -1;
    public const int GP_ERROR_BAD_PARAMETERS = -2;
    public const int GP_ERROR_NOT_SUPPORTED = -6;
    public const int GP_ERROR_IO = -7;
    public const int GP_ERROR_TIMEOUT = -10;
    public const int GP_ERROR_IO_INIT = -31;
    public const int GP_ERROR_IO_READ = -34;
    public const int GP_ERROR_IO_WRITE = -35;
    public const int GP_ERROR_IO_UPDATE = -37;
    public const int GP_ERROR_IO_USB_CLEAR_HALT = -51;
    public const int GP_ERROR_IO_USB_FIND = -52;
    public const int GP_ERROR_IO_USB_CLAIM = -53;
    public const int GP_ERROR_IO_LOCK = -60;
    public const int GP_ERROR_MODEL_NOT_FOUND = -105;
    public const int GP_ERROR_FILE_NOT_FOUND = -108;
    public const int GP_ERROR_CAMERA_BUSY = -110;
    public const int GP_ERROR_CANCEL = -112;
    public const int GP_ERROR_CAMERA_ERROR = -113;

    /// <summary>USB / port level failure: the usual symptom of an unplugged or switched-off camera.</summary>
    public static bool IsIoError(int rc) => rc is GP_ERROR_IO or (<= -30 and >= -60) && rc != GP_ERROR_IO_USB_CLAIM;

    // ------------------------------------------------------------------ enums

    public const int GP_WIDGET_WINDOW = 0;
    public const int GP_WIDGET_SECTION = 1;
    public const int GP_WIDGET_TEXT = 2;
    public const int GP_WIDGET_RANGE = 3;
    public const int GP_WIDGET_TOGGLE = 4;
    public const int GP_WIDGET_RADIO = 5;
    public const int GP_WIDGET_MENU = 6;
    public const int GP_WIDGET_BUTTON = 7;
    public const int GP_WIDGET_DATE = 8;

    public const int GP_CAPTURE_IMAGE = 0;
    public const int GP_FILE_TYPE_PREVIEW = 0;
    public const int GP_FILE_TYPE_NORMAL = 1;

    public const int GP_EVENT_UNKNOWN = 0;
    public const int GP_EVENT_TIMEOUT = 1;
    public const int GP_EVENT_FILE_ADDED = 2;
    public const int GP_EVENT_FOLDER_ADDED = 3;
    public const int GP_EVENT_CAPTURE_COMPLETE = 4;
    public const int GP_EVENT_FILE_CHANGED = 5;

    /// <summary>CameraFilePath { char name[128]; char folder[1024]; }</summary>
    [StructLayout(LayoutKind.Sequential)]
    public unsafe struct CameraFilePath
    {
        public fixed byte name[128];
        public fixed byte folder[1024];

        public readonly string Name
        {
            get { fixed (byte* p = name) return Utf8Z(p, 128); }
        }

        public readonly string Folder
        {
            get { fixed (byte* p = folder) return Utf8Z(p, 1024); }
        }
    }

    /// <summary>sizeof(CameraAbilities) is ~2.6 KB on x64; this buffer is comfortably larger.</summary>
    public const int AbilitiesBufferSize = 8192;

    // ------------------------------------------------------------------ context / logging

    public const int GP_LOG_DEBUG = 2;

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate void LogFunc(int level, IntPtr domain, IntPtr text, IntPtr data);

    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_log_add_func(int level, LogFunc func, IntPtr data);

    [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
    public delegate void ContextTextFunc(IntPtr context, IntPtr text, IntPtr data);

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr gp_context_new();
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern void gp_context_unref(IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern void gp_context_set_error_func(IntPtr context, ContextTextFunc? func, IntPtr data);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern void gp_context_set_status_func(IntPtr context, ContextTextFunc? func, IntPtr data);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern void gp_context_set_message_func(IntPtr context, ContextTextFunc? func, IntPtr data);

    // ------------------------------------------------------------------ abilities / ports

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_new(out IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_free(IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_load(IntPtr list, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_count(IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_detect(IntPtr list, IntPtr portInfoList, IntPtr cameraList, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_lookup_model(IntPtr list, [MarshalAs(UnmanagedType.LPUTF8Str)] string model);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_abilities_list_get_abilities(IntPtr list, int index, IntPtr abilities);
    /// <summary>Takes CameraAbilities by value (a pointer to our buffer on x64, see the class notes).</summary>

    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_new(out IntPtr list);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_free(IntPtr list);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_load(IntPtr list);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_count(IntPtr list);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_lookup_path(IntPtr list, [MarshalAs(UnmanagedType.LPUTF8Str)] string path);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_port_info_list_get_info(IntPtr list, int n, out IntPtr info);
    [DllImport(PortLib, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr gp_port_result_as_string(int result);

    // ------------------------------------------------------------------ lists

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_list_new(out IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_list_free(IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_list_count(IntPtr list);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_list_get_name(IntPtr list, int index, out IntPtr name);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_list_get_value(IntPtr list, int index, out IntPtr value);

    // ------------------------------------------------------------------ camera

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_new(out IntPtr camera);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_set_abilities(IntPtr camera, IntPtr abilitiesByValue);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_set_port_info(IntPtr camera, IntPtr portInfo);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_init(IntPtr camera, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_exit(IntPtr camera, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_unref(IntPtr camera);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_autodetect(IntPtr list, IntPtr context);
    /// <summary>summary = CameraText (char text[32 * 1024]).</summary>
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_get_summary(IntPtr camera, IntPtr summary, IntPtr context);
    public const int CameraTextSize = 32 * 1024;

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_get_config(IntPtr camera, out IntPtr window, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_set_config(IntPtr camera, IntPtr window, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_get_single_config(IntPtr camera, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, out IntPtr widget, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_set_single_config(IntPtr camera, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, IntPtr widget, IntPtr context);

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_capture(IntPtr camera, int type, out CameraFilePath path, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_trigger_capture(IntPtr camera, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_capture_preview(IntPtr camera, IntPtr file, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_wait_for_event(IntPtr camera, int timeoutMs, out int eventType, out IntPtr eventData, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_file_get(IntPtr camera, [MarshalAs(UnmanagedType.LPUTF8Str)] string folder, [MarshalAs(UnmanagedType.LPUTF8Str)] string file, int type, IntPtr cameraFile, IntPtr context);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_camera_file_delete(IntPtr camera, [MarshalAs(UnmanagedType.LPUTF8Str)] string folder, [MarshalAs(UnmanagedType.LPUTF8Str)] string file, IntPtr context);

    // ------------------------------------------------------------------ widgets

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_free(IntPtr widget);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_child_by_name(IntPtr widget, [MarshalAs(UnmanagedType.LPUTF8Str)] string name, out IntPtr child);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_count_children(IntPtr widget);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_child(IntPtr widget, int index, out IntPtr child);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_type(IntPtr widget, out int type);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_name(IntPtr widget, out IntPtr name);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_label(IntPtr widget, out IntPtr label);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_readonly(IntPtr widget, out int readOnly);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_count_choices(IntPtr widget);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_choice(IntPtr widget, int index, out IntPtr choice);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_range(IntPtr widget, out float min, out float max, out float increment);

    // gp_widget_get_value / set_value take void*: char* for TEXT/RADIO/MENU, float for RANGE, int for TOGGLE/DATE.
    [DllImport(Lib, EntryPoint = "gp_widget_get_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_value_string(IntPtr widget, out IntPtr value);
    [DllImport(Lib, EntryPoint = "gp_widget_get_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_value_float(IntPtr widget, out float value);
    [DllImport(Lib, EntryPoint = "gp_widget_get_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_get_value_int(IntPtr widget, out int value);
    [DllImport(Lib, EntryPoint = "gp_widget_set_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_set_value_string(IntPtr widget, [MarshalAs(UnmanagedType.LPUTF8Str)] string value);
    [DllImport(Lib, EntryPoint = "gp_widget_set_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_set_value_float(IntPtr widget, in float value);
    [DllImport(Lib, EntryPoint = "gp_widget_set_value", CallingConvention = CallingConvention.Cdecl)] public static extern int gp_widget_set_value_int(IntPtr widget, in int value);

    // ------------------------------------------------------------------ files

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_file_new(out IntPtr file);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_file_free(IntPtr file);
    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern int gp_file_get_data_and_size(IntPtr file, out IntPtr data, out uint size);

    [DllImport(Lib, CallingConvention = CallingConvention.Cdecl)] public static extern IntPtr gp_result_as_string(int result);

    // ------------------------------------------------------------------ CRT (the UCRT the MSYS2 UCRT64 DLLs link against)

    [DllImport("ucrtbase.dll", CallingConvention = CallingConvention.Cdecl)]
    private static extern int _putenv_s([MarshalAs(UnmanagedType.LPStr)] string name, [MarshalAs(UnmanagedType.LPStr)] string value);

    /// <summary>free() for event data malloc'ed inside libgphoto2.</summary>
    [DllImport("ucrtbase.dll", EntryPoint = "free", CallingConvention = CallingConvention.Cdecl)]
    public static extern void CrtFree(IntPtr p);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool SetDllDirectoryW(string? path);

    // ------------------------------------------------------------------ helpers

    public static string Describe(int rc)
    {
        if (rc == GP_OK) return "OK";
        string? s = null;
        try { s = Marshal.PtrToStringUTF8(gp_result_as_string(rc)); }
        catch { /* library not loaded */ }
        return $"{s ?? "error"} ({rc})";
    }

    public static string? Str(IntPtr p) => p == IntPtr.Zero ? null : Marshal.PtrToStringUTF8(p);

    private static unsafe string Utf8Z(byte* p, int max)
    {
        var n = 0;
        while (n < max && p[n] != 0) n++;
        return Encoding.UTF8.GetString(p, n);
    }

    // ------------------------------------------------------------------ runtime discovery / loading

    /// <summary>A libgphoto2 runtime: bin (DLLs), camlibs and iolibs directories.</summary>
    public sealed record Runtime(string Bin, string Camlibs, string Iolibs, string Source);

    /// <summary>
    /// Search order: $MROW_GPHOTO2_DIR (vendor layout or an MSYS2 prefix), bridge/vendor/gphoto2, C:\msys64\ucrt64.
    /// Vendor layout: bin/, camlibs/, iolibs/. MSYS2 prefix: bin/, lib/libgphoto2/&lt;ver&gt;/, lib/libgphoto2_port/&lt;ver&gt;/.
    /// </summary>
    public static Runtime? Locate(out string searched)
    {
        var roots = new List<(string Dir, string Source)>();
        var env = Environment.GetEnvironmentVariable("MROW_GPHOTO2_DIR");
        if (!string.IsNullOrWhiteSpace(env)) roots.Add((env.Trim(), "MROW_GPHOTO2_DIR"));
        var bridge = NativeLibs.FindBridgeDir();
        if (bridge != null) roots.Add((Path.Combine(bridge, "vendor", "gphoto2"), "bridge/vendor/gphoto2"));
        roots.Add((Path.Combine(AppContext.BaseDirectory, "gphoto2"), "next to the exe"));
        roots.Add((@"C:\msys64\ucrt64", "MSYS2 UCRT64"));
        searched = string.Join("; ", roots.Select(r => r.Dir));

        foreach (var (dir, source) in roots)
        {
            var bin = Path.Combine(dir, "bin");
            if (!File.Exists(Path.Combine(bin, "libgphoto2-6.dll"))) continue;
            // Vendor layout
            var camlibs = Path.Combine(dir, "camlibs");
            var iolibs = Path.Combine(dir, "iolibs");
            if (Directory.Exists(camlibs) && Directory.Exists(iolibs)) return new Runtime(bin, camlibs, iolibs, source);
            // MSYS2 prefix layout: newest versioned dir
            camlibs = NewestVersionDir(Path.Combine(dir, "lib", "libgphoto2"));
            iolibs = NewestVersionDir(Path.Combine(dir, "lib", "libgphoto2_port"));
            if (camlibs != null && iolibs != null) return new Runtime(bin, camlibs, iolibs, source);
        }
        return null;
    }

    private static string? NewestVersionDir(string parent)
    {
        if (!Directory.Exists(parent)) return null;
        return Directory.GetDirectories(parent)
            .Where(d => Directory.EnumerateFiles(d, "*.dll").Any())
            .OrderByDescending(d => Version.TryParse(Path.GetFileName(d), out var v) ? v : new Version(0, 0))
            .FirstOrDefault();
    }

    private static bool _loaded;

    /// <summary>
    /// Makes the runtime loadable: bin on the DLL search path (camlibs load their own deps, e.g. libjpeg/libxml2),
    /// CAMLIBS / IOLIBS in the CRT environment (libgphoto2 reads them with getenv), then loads the two main DLLs.
    /// </summary>
    public static void Load(Runtime rt)
    {
        if (_loaded) return;
        if (OperatingSystem.IsWindows())
        {
            SetDllDirectoryW(rt.Bin);
            var path = Environment.GetEnvironmentVariable("PATH") ?? "";
            if (!path.Split(';').Any(p => string.Equals(p.TrimEnd('\\'), rt.Bin.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)))
                Environment.SetEnvironmentVariable("PATH", rt.Bin + ";" + path);
        }
        // The OS environment (for anything that reads it later) ...
        Environment.SetEnvironmentVariable("CAMLIBS", rt.Camlibs);
        Environment.SetEnvironmentVariable("IOLIBS", rt.Iolibs);
        // ... and the UCRT's own copy, which is what getenv() inside libgphoto2 reads. The CRT snapshots the
        // environment at startup, so SetEnvironmentVariable alone is not visible to it.
        if (OperatingSystem.IsWindows())
        {
            try
            {
                if (_putenv_s("CAMLIBS", rt.Camlibs) != 0) Log.Warn("gphoto2: _putenv_s(CAMLIBS) failed");
                if (_putenv_s("IOLIBS", rt.Iolibs) != 0) Log.Warn("gphoto2: _putenv_s(IOLIBS) failed");
            }
            catch (Exception ex)
            {
                Log.Warn($"gphoto2: could not set CRT environment ({ex.Message}); camlibs may not load");
            }
        }

        var port = NativeLibrary.Load(Path.Combine(rt.Bin, "libgphoto2_port-12.dll"));
        var main = NativeLibrary.Load(Path.Combine(rt.Bin, "libgphoto2-6.dll"));
        NativeLibs.Register(PortLib, port);
        NativeLibs.Register(Lib, main);
        _loaded = true;
    }
}
