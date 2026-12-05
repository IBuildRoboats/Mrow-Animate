namespace MrowBridge.Drivers;

/// <summary>
/// A family of cameras (Canon EDSDK, simulated, later Nikon / Sony / gphoto2).
/// Camera ids are prefixed with <see cref="IdPrefix"/> (e.g. "sim:0", "canon:0") so the registry can route them.
/// </summary>
public interface ICameraDriver : IDisposable
{
    /// <summary>CameraDriverKind on the wire: 'simulated', 'canon-edsdk', …</summary>
    string Kind { get; }

    /// <summary>Prefix including the colon, e.g. "sim:".</summary>
    string IdPrefix { get; }

    /// <summary>False when the vendor SDK is missing / failed to initialize. The bridge still runs.</summary>
    bool Available { get; }

    string? UnavailableReason { get; }

    /// <summary>Raised (from any thread) when cameras are plugged in / removed.</summary>
    event Action? CameraListChanged;

    Task<IReadOnlyList<CameraInfo>> ListCamerasAsync();

    /// <summary>Opens a session. The driver reports async things (property changes, frames, disconnects) to <paramref name="sink"/>.</summary>
    Task<ICameraSession> OpenAsync(string cameraId, ISessionSink sink);
}

/// <summary>An open camera.</summary>
public interface ICameraSession : IAsyncDisposable
{
    CameraInfo Info { get; }
    Task<IReadOnlyList<CameraProperty>> GetPropertiesAsync();
    Task<CameraProperty> SetPropertyAsync(string id, string value);
    Task StartLiveViewAsync();
    Task StopLiveViewAsync();
    /// <summary>zoom = 1 | 5 | 10; center = normalized point on the full frame.</summary>
    Task SetLiveViewZoomAsync(int zoom, NormPoint center);
    /// <summary>-3..-1 near (large..small), 1..3 far (small..large).</summary>
    Task DriveFocusAsync(int step);
    /// <summary>
    /// Runs autofocus once. With <paramref name="point"/> (normalized on the full frame), first moves the live view
    /// AF frame there (drivers with <see cref="CameraCaps.FocusPoint"/>); null = AF wherever the camera's frame is.
    /// </summary>
    Task AutoFocusAsync(NormPoint? point = null);
    Task<CaptureResult> CaptureAsync(CaptureRequest req);
}

/// <summary>Where a session sends its asynchronous output. Implemented by the RPC layer.</summary>
public interface ISessionSink
{
    /// <summary>True if a frame offered now would be sent immediately. Drivers should skip producing frames otherwise.</summary>
    bool WantsFrame { get; }
    void LiveFrame(LiveViewFrameHeader header, ReadOnlySpan<byte> jpeg);
    void PropertyChanged(CameraProperty property);
    /// <summary>The camera went away (unplugged, powered off). The session is dead after this.</summary>
    void Disconnected(string reason);
    void Error(string message);
}
