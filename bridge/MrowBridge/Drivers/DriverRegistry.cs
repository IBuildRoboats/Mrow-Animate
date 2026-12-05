namespace MrowBridge.Drivers;

/// <summary>Owns all camera drivers. listCameras merges every available driver.</summary>
public sealed class DriverRegistry : IDisposable
{
    private readonly List<ICameraDriver> _drivers = [];

    public event Action? CameraListChanged;

    public IReadOnlyList<ICameraDriver> Drivers => _drivers;

    public void Add(ICameraDriver driver)
    {
        _drivers.Add(driver);
        driver.CameraListChanged += () => CameraListChanged?.Invoke();
        if (driver.Available) Log.Info($"driver '{driver.Kind}' available");
        else Log.Warn($"driver '{driver.Kind}' unavailable: {driver.UnavailableReason}");
    }

    public async Task<List<CameraInfo>> ListCamerasAsync()
    {
        var all = new List<CameraInfo>();
        foreach (var d in _drivers)
        {
            if (!d.Available) continue;
            try
            {
                all.AddRange(await d.ListCamerasAsync().ConfigureAwait(false));
            }
            catch (Exception ex)
            {
                Log.Warn($"listCameras failed for '{d.Kind}': {ex.Message}");
            }
        }
        return all;
    }

    public ICameraDriver DriverFor(string cameraId)
    {
        var d = _drivers.FirstOrDefault(x => cameraId.StartsWith(x.IdPrefix, StringComparison.Ordinal))
            ?? throw new BridgeException($"Unknown camera id '{cameraId}'");
        if (!d.Available) throw new BridgeException($"{d.Kind} driver unavailable: {d.UnavailableReason}");
        return d;
    }

    public void Dispose()
    {
        foreach (var d in _drivers)
        {
            try { d.Dispose(); }
            catch (Exception ex) { Log.Warn($"dispose '{d.Kind}' failed: {ex.Message}"); }
        }
    }
}
