using System.Collections.Concurrent;
using System.Reflection;
using System.Runtime.InteropServices;

namespace MrowBridge.Drivers;

/// <summary>
/// One DllImport resolver for the whole assembly (.NET allows only one per assembly). Drivers that load vendor
/// libraries from a custom directory register the loaded handle under the name their [DllImport] uses.
/// </summary>
internal static class NativeLibs
{
    private static readonly ConcurrentDictionary<string, IntPtr> Map = new(StringComparer.OrdinalIgnoreCase);
    private static int _installed;

    public static void Register(string importName, IntPtr handle)
    {
        Map[importName] = handle;
        if (Interlocked.Exchange(ref _installed, 1) == 0)
        {
            NativeLibrary.SetDllImportResolver(Assembly.GetExecutingAssembly(), (name, _, _) =>
                Map.TryGetValue(name, out var h) ? h : IntPtr.Zero);
        }
    }

    /// <summary>Walks up from the exe directory looking for the repo's bridge/ folder (dev layout).</summary>
    public static string? FindBridgeDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 8 && dir != null; i++, dir = dir.Parent)
        {
            if (dir.Name.Equals("bridge", StringComparison.OrdinalIgnoreCase) && Directory.Exists(Path.Combine(dir.FullName, "MrowBridge")))
                return dir.FullName;
            var nested = Path.Combine(dir.FullName, "bridge");
            if (Directory.Exists(Path.Combine(nested, "MrowBridge"))) return nested;
        }
        return null;
    }
}
