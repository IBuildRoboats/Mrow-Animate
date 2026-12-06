using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// Windows only: lets libgphoto2 (libusb) reach a USB camera without Zadig.
///
/// Windows binds cameras to its own PTP/MTP driver (WPD), which libusb can't use. "Switch" puts Microsoft's
/// inbox WinUSB driver (C:\Windows\INF\winusb.inf, model "WinUsb Device") on that one camera, the same thing
/// as Device Manager → Update driver → pick "WinUsb Device". The driver is Microsoft-signed, so nothing is
/// generated, signed or downloaded. "Restore" uninstalls it (and any Zadig/libwdi package for the camera)
/// and rescans, so Windows puts its normal camera driver back.
///
/// Both need admin rights: the bridge re-runs itself elevated (one UAC prompt) with --usb-setup.
/// </summary>
public static class UsbDriverSetup
{
    public sealed record UsbCamera(string InstanceId, string Name, string Service, ushort Vid, ushort Pid)
    {
        /// <summary>True when libusb can open it (WinUSB / libusbK / libusb0 bound).</summary>
        public bool UsbAccessible => Service is "WinUSB" or "libusbK" or "libusb0";
    }

    // ------------------------------------------------------------------ detection (no admin needed)

    /// <summary>Connected USB still-image (PTP) devices, i.e. cameras, whatever driver they have.</summary>
    public static List<UsbCamera> ListCameras()
    {
        var list = new List<UsbCamera>();
        if (!OperatingSystem.IsWindows()) return list;
        var set = SetupDiGetClassDevsW(IntPtr.Zero, "USB", IntPtr.Zero, DIGCF_PRESENT | DIGCF_ALLCLASSES);
        if (set == INVALID_HANDLE) return list;
        try
        {
            var dev = NewDevInfo();
            for (uint i = 0; SetupDiEnumDeviceInfo(set, i, ref dev); i++)
            {
                var compat = MultiSz(set, ref dev, SPDRP_COMPATIBLEIDS);
                var hw = MultiSz(set, ref dev, SPDRP_HARDWAREID);
                // USB class 6 / subclass 1 / protocol 1 = Still Image Capture (PTP).
                if (!compat.Concat(hw).Any(id => id.StartsWith("USB\\Class_06&SubClass_01", StringComparison.OrdinalIgnoreCase))) continue;
                var id = InstanceId(set, ref dev);
                if (id == null) continue;
                var name = Str(set, ref dev, SPDRP_FRIENDLYNAME) ?? Str(set, ref dev, SPDRP_DEVICEDESC) ?? "USB camera";
                var service = Str(set, ref dev, SPDRP_SERVICE) ?? "";
                ParseVidPid(id, out var vid, out var pid);
                list.Add(new UsbCamera(id, name, service, vid, pid));
            }
        }
        finally
        {
            SetupDiDestroyDeviceInfoList(set);
        }
        return list;
    }

    // ------------------------------------------------------------------ elevation

    /// <summary>
    /// Runs "--usb-setup &lt;action&gt; &lt;instanceId&gt;" in an elevated copy of the bridge (UAC prompt) and waits.
    /// Throws with a readable message on failure or when the prompt is declined.
    /// </summary>
    public static async Task RunElevatedAsync(string action, string instanceId, CancellationToken ct = default)
    {
        var exe = Environment.ProcessPath ?? throw new InvalidOperationException("bridge path unknown");
        var resultFile = Path.Combine(Path.GetTempPath(), $"mrow-usb-setup-{Guid.NewGuid():N}.txt");
        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = true,
            Verb = "runas",
            WindowStyle = ProcessWindowStyle.Hidden,
            Arguments = $"--usb-setup {action} \"{instanceId}\" \"{resultFile}\""
        };
        Process? p;
        try
        {
            p = Process.Start(psi);
        }
        catch (System.ComponentModel.Win32Exception ex) when (ex.NativeErrorCode == 1223)
        {
            throw new InvalidOperationException("Camera setup needs administrator permission (the Windows prompt was declined).");
        }
        if (p == null) throw new InvalidOperationException("Could not start camera setup.");
        await p.WaitForExitAsync(ct).ConfigureAwait(false);
        var message = File.Exists(resultFile) ? File.ReadAllText(resultFile).Trim() : "";
        try { File.Delete(resultFile); } catch { /* ignore */ }
        if (p.ExitCode != 0) throw new InvalidOperationException(message.Length > 0 ? message : $"Camera setup failed (code {p.ExitCode}).");
    }

    /// <summary>Entry point of the elevated helper: MrowBridge.exe --usb-setup switch|restore|probe &lt;instanceId&gt; [resultFile].</summary>
    public static int RunCommandLine(string[] args)
    {
        var action = args.Length > 1 ? args[1] : "";
        var id = args.Length > 2 ? args[2] : "";
        var resultFile = args.Length > 3 ? args[3] : null;
        try
        {
            string msg = action switch
            {
                "list" => string.Join("\n", ListCameras().Select(c => $"{c.InstanceId}\t{c.Name}\t{c.Service}")),
                "probe" => Probe(id),
                "switch" => SwitchToWinUsb(id),
                "restore" => Restore(id),
                _ => throw new ArgumentException("usage: --usb-setup list | probe|switch|restore <instanceId>")
            };
            Console.WriteLine(msg);
            if (resultFile != null) File.WriteAllText(resultFile, msg);
            return 0;
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine(ex.Message);
            if (resultFile != null) try { File.WriteAllText(resultFile, ex.Message); } catch { /* ignore */ }
            return 1;
        }
    }

    // ------------------------------------------------------------------ switch / restore (admin)

    static readonly string WinUsbInf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "INF", "winusb.inf");

    /// <summary>Dry run: finds the WinUSB driver node for the device without installing (no admin).</summary>
    static string Probe(string instanceId)
    {
        using var d = OpenDevice(instanceId);
        if (d.Dev.ClassGuid != UsbDeviceClass)
            return $"ok: would move {instanceId} from class {d.Dev.ClassGuid} to USBDevice, then install WinUsb Device";
        var drv = FindWinUsbNode(d);
        return $"ok: would install \"{drv.Description}\" ({drv.ProviderName}) on {instanceId}";
    }

    static string SwitchToWinUsb(string instanceId)
    {
        // winusb.inf is a USBDevice-class INF: Windows only lists its driver for USBDevice-class devices,
        // so a camera on its WPD/Image driver is moved to that class first (what Device Manager does too).
        Guid oldClass;
        using (var d = OpenDevice(instanceId))
        {
            oldClass = d.Dev.ClassGuid;
            if (oldClass != UsbDeviceClass) SetClass(d, UsbDeviceClass);
        }
        try
        {
            using var d = OpenDevice(instanceId);
            var drv = FindWinUsbNode(d);
            var dev = d.Dev;
            if (!DiInstallDevice(IntPtr.Zero, d.Set, ref dev, ref drv, DIIDFLAG_NOFINISHINSTALLUI, out var reboot))
                throw new InvalidOperationException($"Windows refused to install WinUSB for the camera ({Win32Message(Marshal.GetLastWin32Error())}).");
            return reboot ? "switched (restart Windows to finish)" : "switched";
        }
        catch
        {
            if (oldClass != UsbDeviceClass && oldClass != Guid.Empty)
                try { using var d = OpenDevice(instanceId); SetClass(d, oldClass); } catch { /* best effort */ }
            throw;
        }
    }

    static readonly Guid UsbDeviceClass = new("88BAE032-5A81-49f0-BC3D-A4FF138216D6");

    static void SetClass(DeviceHandle d, Guid cls)
    {
        var dev = d.Dev;
        var bytes = Encoding.Unicode.GetBytes(cls.ToString("B").ToUpperInvariant() + " ");
        if (!SetupDiSetDeviceRegistryPropertyW(d.Set, ref dev, SPDRP_CLASSGUID, bytes, (uint)bytes.Length))
            throw Last("change the camera's device class");
    }

    static string Restore(string instanceId)
    {
        ParseVidPid(instanceId, out var vid, out var pid);
        using (var d = OpenDevice(instanceId))
        {
            var dev = d.Dev;
            if (!DiUninstallDevice(IntPtr.Zero, d.Set, ref dev, 0, out _))
                throw new InvalidOperationException($"Could not remove the camera's WinUSB driver ({Win32Message(Marshal.GetLastWin32Error())}).");
        }
        // Zadig/libwdi leaves an INF matching this exact camera in the driver store; Windows would pick it again.
        var removed = new List<string>();
        var hwid = $"USB\\VID_{vid:X4}&PID_{pid:X4}";
        foreach (var inf in Directory.EnumerateFiles(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "INF"), "oem*.inf"))
        {
            string text;
            try { text = ReadInf(inf); } catch { continue; }
            if (text.Contains(hwid, StringComparison.OrdinalIgnoreCase) && text.Contains("libwdi", StringComparison.OrdinalIgnoreCase)
                && SetupUninstallOEMInfW(Path.GetFileName(inf), SUOI_FORCEDELETE, IntPtr.Zero))
                removed.Add(Path.GetFileName(inf));
        }
        // Rescan: the camera comes back with Windows' own driver.
        if (CM_Locate_DevNodeW(out var root, null, 0) == 0) CM_Reenumerate_DevNode(root, CM_REENUMERATE_SYNCHRONOUS);
        return removed.Count > 0 ? $"restored (removed {string.Join(", ", removed)})" : "restored";
    }

    static SP_DRVINFO_DATA FindWinUsbNode(DeviceHandle d)
    {
        if (!File.Exists(WinUsbInf)) throw new InvalidOperationException("This Windows has no inbox WinUSB driver.");
        var dev = d.Dev;
        var p = new SP_DEVINSTALL_PARAMS { cbSize = Marshal.SizeOf<SP_DEVINSTALL_PARAMS>() };
        if (!SetupDiGetDeviceInstallParamsW(d.Set, ref dev, ref p)) throw Last("read install params");
        p.Flags |= DI_ENUMSINGLEINF;
        p.FlagsEx |= DI_FLAGSEX_ALLOWEXCLUDEDDRVS;
        p.DriverPath = WinUsbInf;
        if (!SetupDiSetDeviceInstallParamsW(d.Set, ref dev, ref p)) throw Last("set install params");
        foreach (var type in new[] { SPDIT_CLASSDRIVER, SPDIT_COMPATDRIVER })
        {
            if (!SetupDiBuildDriverInfoList(d.Set, ref dev, type)) continue;
            var drv = new SP_DRVINFO_DATA { cbSize = Marshal.SizeOf<SP_DRVINFO_DATA>() };
            for (uint i = 0; SetupDiEnumDriverInfoW(d.Set, ref dev, type, i, ref drv); i++)
            {
                if (drv.Description.Contains("WinUsb", StringComparison.OrdinalIgnoreCase) && !drv.Description.Contains("Billboard", StringComparison.OrdinalIgnoreCase))
                    return drv;
            }
        }
        throw new InvalidOperationException("Couldn't find the WinUSB driver entry for this camera.");
    }

    // ------------------------------------------------------------------ helpers

    sealed class DeviceHandle : IDisposable
    {
        public IntPtr Set;
        public SP_DEVINFO_DATA Dev;
        public void Dispose() => SetupDiDestroyDeviceInfoList(Set);
    }

    static DeviceHandle OpenDevice(string instanceId)
    {
        if (!OperatingSystem.IsWindows()) throw new PlatformNotSupportedException();
        if (string.IsNullOrWhiteSpace(instanceId)) throw new ArgumentException("no device instance id");
        var set = SetupDiCreateDeviceInfoList(IntPtr.Zero, IntPtr.Zero);
        if (set == INVALID_HANDLE) throw Last("create device list");
        var dev = NewDevInfo();
        if (!SetupDiOpenDeviceInfoW(set, instanceId, IntPtr.Zero, 0, ref dev))
        {
            var err = Marshal.GetLastWin32Error();
            SetupDiDestroyDeviceInfoList(set);
            throw new InvalidOperationException($"Camera not found — is it plugged in and on? ({Win32Message(err)})");
        }
        return new DeviceHandle { Set = set, Dev = dev };
    }

    static string ReadInf(string path)
    {
        var bytes = File.ReadAllBytes(path);
        return bytes.Length > 1 && bytes[0] == 0xFF && bytes[1] == 0xFE ? Encoding.Unicode.GetString(bytes) : Encoding.UTF8.GetString(bytes);
    }

    static void ParseVidPid(string id, out ushort vid, out ushort pid)
    {
        vid = pid = 0;
        var u = id.ToUpperInvariant();
        var v = u.IndexOf("VID_", StringComparison.Ordinal);
        var p = u.IndexOf("PID_", StringComparison.Ordinal);
        if (v >= 0 && v + 8 <= u.Length) ushort.TryParse(u.AsSpan(v + 4, 4), System.Globalization.NumberStyles.HexNumber, null, out vid);
        if (p >= 0 && p + 8 <= u.Length) ushort.TryParse(u.AsSpan(p + 4, 4), System.Globalization.NumberStyles.HexNumber, null, out pid);
    }

    static SP_DEVINFO_DATA NewDevInfo() => new() { cbSize = Marshal.SizeOf<SP_DEVINFO_DATA>() };

    static string? InstanceId(IntPtr set, ref SP_DEVINFO_DATA dev)
    {
        var buf = new char[512];
        return SetupDiGetDeviceInstanceIdW(set, ref dev, buf, buf.Length, out var n) ? new string(buf, 0, Math.Max(0, n - 1)) : null;
    }

    static byte[]? Prop(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop)
    {
        SetupDiGetDeviceRegistryPropertyW(set, ref dev, prop, out _, null, 0, out var size);
        if (size == 0) return null;
        var buf = new byte[size];
        return SetupDiGetDeviceRegistryPropertyW(set, ref dev, prop, out _, buf, size, out _) ? buf : null;
    }

    static string? Str(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop)
    {
        var b = Prop(set, ref dev, prop);
        return b == null ? null : Encoding.Unicode.GetString(b).TrimEnd('\0');
    }

    static string[] MultiSz(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop)
    {
        var b = Prop(set, ref dev, prop);
        return b == null ? [] : Encoding.Unicode.GetString(b).Split('\0', StringSplitOptions.RemoveEmptyEntries);
    }

    static Exception Last(string what) => new InvalidOperationException($"{what}: {Win32Message(Marshal.GetLastWin32Error())}");

    static string Win32Message(int err) => $"{new System.ComponentModel.Win32Exception(err).Message} [0x{err:X}]";

    // ------------------------------------------------------------------ Win32

    static readonly IntPtr INVALID_HANDLE = new(-1);
    const uint DIGCF_PRESENT = 0x2, DIGCF_ALLCLASSES = 0x4;
    const uint SPDRP_DEVICEDESC = 0x0, SPDRP_HARDWAREID = 0x1, SPDRP_COMPATIBLEIDS = 0x2, SPDRP_SERVICE = 0x4, SPDRP_CLASSGUID = 0x8, SPDRP_FRIENDLYNAME = 0xC;
    const uint DI_ENUMSINGLEINF = 0x00010000, DI_FLAGSEX_ALLOWEXCLUDEDDRVS = 0x00000800;
    const uint SPDIT_CLASSDRIVER = 1, SPDIT_COMPATDRIVER = 2;
    const uint DIIDFLAG_NOFINISHINSTALLUI = 0x2;
    const uint SUOI_FORCEDELETE = 0x1;
    const uint CM_REENUMERATE_SYNCHRONOUS = 0x1;

    [StructLayout(LayoutKind.Sequential)]
    struct SP_DEVINFO_DATA
    {
        public int cbSize;
        public Guid ClassGuid;
        public uint DevInst;
        public IntPtr Reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SP_DEVINSTALL_PARAMS
    {
        public int cbSize;
        public uint Flags;
        public uint FlagsEx;
        public IntPtr hwndParent;
        public IntPtr InstallMsgHandler;
        public IntPtr InstallMsgHandlerContext;
        public IntPtr FileQueue;
        public UIntPtr ClassInstallReserved;
        public uint Reserved;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string DriverPath;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct SP_DRVINFO_DATA
    {
        public int cbSize;
        public uint DriverType;
        public UIntPtr Reserved;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Description;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string MfgName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string ProviderName;
        public System.Runtime.InteropServices.ComTypes.FILETIME DriverDate;
        public ulong DriverVersion;
    }

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr SetupDiGetClassDevsW(IntPtr classGuid, string? enumerator, IntPtr hwnd, uint flags);

    [DllImport("setupapi.dll", SetLastError = true)]
    static extern IntPtr SetupDiCreateDeviceInfoList(IntPtr classGuid, IntPtr hwnd);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiOpenDeviceInfoW(IntPtr set, string instanceId, IntPtr hwnd, uint flags, ref SP_DEVINFO_DATA dev);

    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiEnumDeviceInfo(IntPtr set, uint index, ref SP_DEVINFO_DATA dev);

    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiGetDeviceInstanceIdW(IntPtr set, ref SP_DEVINFO_DATA dev, char[] buf, int size, out int required);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiGetDeviceRegistryPropertyW(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop, out uint regType, byte[]? buf, uint size, out uint required);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiSetDeviceRegistryPropertyW(IntPtr set, ref SP_DEVINFO_DATA dev, uint prop, byte[] buf, uint size);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiGetDeviceInstallParamsW(IntPtr set, ref SP_DEVINFO_DATA dev, ref SP_DEVINSTALL_PARAMS p);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiSetDeviceInstallParamsW(IntPtr set, ref SP_DEVINFO_DATA dev, ref SP_DEVINSTALL_PARAMS p);

    [DllImport("setupapi.dll", SetLastError = true)]
    static extern bool SetupDiBuildDriverInfoList(IntPtr set, ref SP_DEVINFO_DATA dev, uint type);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupDiEnumDriverInfoW(IntPtr set, ref SP_DEVINFO_DATA dev, uint type, uint index, ref SP_DRVINFO_DATA drv);

    [DllImport("setupapi.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool SetupUninstallOEMInfW(string infName, uint flags, IntPtr reserved);

    [DllImport("newdev.dll", SetLastError = true)]
    static extern bool DiInstallDevice(IntPtr hwnd, IntPtr set, ref SP_DEVINFO_DATA dev, ref SP_DRVINFO_DATA drv, uint flags, out bool needReboot);

    [DllImport("newdev.dll", SetLastError = true)]
    static extern bool DiUninstallDevice(IntPtr hwnd, IntPtr set, ref SP_DEVINFO_DATA dev, uint flags, out bool needReboot);

    [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)]
    static extern int CM_Locate_DevNodeW(out uint devInst, string? id, uint flags);

    [DllImport("cfgmgr32.dll")]
    static extern int CM_Reenumerate_DevNode(uint devInst, uint flags);
}
