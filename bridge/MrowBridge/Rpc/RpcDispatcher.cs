using System.Text.Json;
using MrowBridge.Drivers;
using MrowBridge.Server;

using MrowBridge.Drivers.GPhoto2;

namespace MrowBridge.Rpc;

/// <summary>
/// JSON-RPC over the WebSocket: <c>{id, method, params}</c> → <c>{id, result}</c> / <c>{id, error:{message}}</c>;
/// events <c>{event, data}</c>. Method list: src/shared/camera.ts (BridgeMethods).
/// One client at a time: a new connection replaces the old one and starts with no camera open.
/// </summary>
public sealed class RpcDispatcher
{
    private readonly DriverRegistry _registry;
    private readonly SemaphoreSlim _sessionLock = new(1, 1);
    private readonly object _gate = new();
    private ClientConnection? _conn;
    private ICameraSession? _session;
    private Sink? _sink;

    public RpcDispatcher(DriverRegistry registry)
    {
        _registry = registry;
        _registry.CameraListChanged += OnCameraListChanged;
    }

    // ---------------------------------------------------------------- connections

    public async Task HandleClientAsync(ClientConnection conn)
    {
        ClientConnection? old;
        lock (_gate)
        {
            old = _conn;
            _conn = conn;
        }
        if (old != null)
        {
            Log.Info($"client #{conn.Id} replaces client #{old.Id}");
            old.Abort();
        }
        else
        {
            Log.Info($"client #{conn.Id} connected");
        }
        await CloseSessionAsync("client reconnected").ConfigureAwait(false);

        try
        {
            await conn.RunAsync(text => _ = HandleMessageAsync(conn, text)).ConfigureAwait(false);
        }
        finally
        {
            bool wasCurrent;
            lock (_gate)
            {
                wasCurrent = _conn == conn;
                if (wasCurrent) _conn = null;
            }
            Log.Info($"client #{conn.Id} disconnected");
            if (wasCurrent) await CloseSessionAsync("client disconnected").ConfigureAwait(false);
        }
    }

    private ClientConnection? Current
    {
        get { lock (_gate) return _conn; }
    }

    private void SendEvent(string name, object? data)
    {
        Current?.SendJson(new EventMessage(name, data));
    }

    private sealed record EventMessage(string Event, object? Data);

    private async void OnCameraListChanged()
    {
        try
        {
            var cams = await _registry.ListCamerasAsync().ConfigureAwait(false);
            SendEvent("cameraListChanged", cams);
        }
        catch (Exception ex)
        {
            Log.Warn($"camera list refresh failed: {ex.Message}");
        }
    }

    // ---------------------------------------------------------------- dispatch

    private async Task HandleMessageAsync(ClientConnection conn, string text)
    {
        JsonElement id = default;
        var hasId = false;
        string? method = null;
        try
        {
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            if (root.TryGetProperty("id", out var idEl))
            {
                id = idEl.Clone();
                hasId = true;
            }
            method = root.TryGetProperty("method", out var m) && m.ValueKind == JsonValueKind.String ? m.GetString() : null;
            var p = root.TryGetProperty("params", out var pe) ? pe.Clone() : default;
            if (method == null) throw new BridgeException("Missing method");

            var result = await InvokeAsync(method, p).ConfigureAwait(false);
            if (hasId) conn.SendText(BuildResponse(id, result, null));
        }
        catch (Exception ex)
        {
            var msg = ex is BridgeException or JsonException ? ex.Message : $"{ex.GetType().Name}: {ex.Message}";
            if (ex is not BridgeException) Log.Error($"'{method}' failed", ex);
            else Log.Warn($"'{method}' failed: {msg}");
            if (hasId) conn.SendText(BuildResponse(id, null, msg));
        }
    }

    private static byte[] BuildResponse(JsonElement id, object? result, string? error)
    {
        using var ms = new MemoryStream();
        using (var w = new Utf8JsonWriter(ms))
        {
            w.WriteStartObject();
            w.WritePropertyName("id");
            id.WriteTo(w);
            if (error != null)
            {
                w.WriteStartObject("error");
                w.WriteString("message", error);
                w.WriteEndObject();
            }
            else
            {
                w.WritePropertyName("result");
                if (result == null) w.WriteNullValue();
                else JsonSerializer.Serialize(w, result, result.GetType(), Json.Options);
            }
            w.WriteEndObject();
        }
        return ms.ToArray();
    }

    private async Task<object?> InvokeAsync(string method, JsonElement p)
    {
        switch (method)
        {
            case "listCameras":
                return await _registry.ListCamerasAsync().ConfigureAwait(false);

            case "connect":
                return await ConnectAsync(Str(p, "cameraId")).ConfigureAwait(false);

            case "disconnect":
                await CloseSessionAsync("disconnect requested").ConfigureAwait(false);
                return null;

            case "getProperties":
                return await Session().GetPropertiesAsync().ConfigureAwait(false);

            case "setProperty":
                return await Session().SetPropertyAsync(Str(p, "id"), Str(p, "value")).ConfigureAwait(false);

            case "startLiveView":
                await Session().StartLiveViewAsync().ConfigureAwait(false);
                return null;

            case "stopLiveView":
                await Session().StopLiveViewAsync().ConfigureAwait(false);
                return null;

            case "setLiveViewZoom":
            {
                var zoom = (int)Math.Round(Num(p, "zoom"));
                var center = new NormPoint(0.5, 0.5);
                if (p.ValueKind == JsonValueKind.Object && p.TryGetProperty("center", out var c) && c.ValueKind == JsonValueKind.Object)
                    center = new NormPoint(Num(c, "x"), Num(c, "y"));
                if (zoom != 1 && zoom != 5 && zoom != 10) throw new BridgeException($"Unsupported zoom {zoom} (use 1, 5 or 10)");
                center = new NormPoint(Math.Clamp(center.X, 0, 1), Math.Clamp(center.Y, 0, 1));
                await Session().SetLiveViewZoomAsync(zoom, center).ConfigureAwait(false);
                return null;
            }

            case "driveFocus":
            {
                var step = (int)Math.Round(Num(p, "step"));
                if (step == 0 || step < -3 || step > 3) throw new BridgeException($"Invalid focus step {step} (use -3..-1 or 1..3)");
                await Session().DriveFocusAsync(step).ConfigureAwait(false);
                return null;
            }

            case "autoFocus":
            {
                NormPoint? point = null;
                if (p.ValueKind == JsonValueKind.Object && p.TryGetProperty("point", out var pt) && pt.ValueKind == JsonValueKind.Object)
                {
                    var (px, py) = (Num(pt, "x"), Num(pt, "y"));
                    if (!double.IsFinite(px) || !double.IsFinite(py)) throw new BridgeException("autoFocus point must be finite");
                    point = new NormPoint(Math.Clamp(px, 0, 1), Math.Clamp(py, 0, 1));
                }
                await Session().AutoFocusAsync(point).ConfigureAwait(false);
                return null;
            }

            case "capture":
            {
                var req = p.ValueKind == JsonValueKind.Object ? p.Deserialize<CaptureRequest>(Json.Options) : null;
                if (req == null || string.IsNullOrWhiteSpace(req.Dir) || string.IsNullOrWhiteSpace(req.BaseName)
                    || string.IsNullOrWhiteSpace(req.PreviewPath) || string.IsNullOrWhiteSpace(req.ThumbPath))
                    throw new BridgeException("capture needs dir, baseName, previewPath and thumbPath");
                if (!Path.IsPathFullyQualified(req.Dir)) throw new BridgeException("capture dir must be an absolute path");
                if (req.BaseName.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0) throw new BridgeException("capture baseName contains invalid characters");
                return await Session().CaptureAsync(req).ConfigureAwait(false);
            }

            case "usbCameras":
                return UsbDriverSetup.ListCameras()
                    .Select(c => new { instanceId = c.InstanceId, name = c.Name, service = c.Service, usbAccessible = c.UsbAccessible })
                    .ToList();

            case "usbSetup":
            {
                var action = Str(p, "action");
                if (action is not ("switch" or "restore")) throw new BridgeException("usbSetup action must be 'switch' or 'restore'");
                var instanceId = Str(p, "instanceId");
                if (!UsbDriverSetup.ListCameras().Any(c => string.Equals(c.InstanceId, instanceId, StringComparison.OrdinalIgnoreCase)))
                    throw new BridgeException("That camera isn't connected any more.");
                // libgphoto2 holds the USB device open while a session runs.
                if (action == "restore") await CloseSessionAsync("camera driver restore").ConfigureAwait(false);
                try
                {
                    await UsbDriverSetup.RunElevatedAsync(action, instanceId).ConfigureAwait(false);
                }
                catch (InvalidOperationException ex)
                {
                    throw new BridgeException(ex.Message);
                }
                return new { message = action == "switch" ? "Camera set up" : "Windows camera driver restored" };
            }

            default:
                throw new BridgeException($"Unknown method '{method}'");
        }
    }

    private static string Str(JsonElement p, string name)
    {
        if (p.ValueKind == JsonValueKind.Object && p.TryGetProperty(name, out var v))
        {
            if (v.ValueKind == JsonValueKind.String) return v.GetString()!;
            if (v.ValueKind == JsonValueKind.Number) return v.GetRawText();
        }
        throw new BridgeException($"Missing string param '{name}'");
    }

    private static double Num(JsonElement p, string name)
    {
        if (p.ValueKind == JsonValueKind.Object && p.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number)
            return v.GetDouble();
        throw new BridgeException($"Missing number param '{name}'");
    }

    // ---------------------------------------------------------------- sessions

    private ICameraSession Session()
    {
        lock (_gate) return _session ?? throw new BridgeException("No camera connected");
    }

    private async Task<CameraInfo> ConnectAsync(string cameraId)
    {
        await _sessionLock.WaitAsync().ConfigureAwait(false);
        try
        {
            ICameraSession? existing;
            lock (_gate) existing = _session;
            if (existing != null && existing.Info.Id == cameraId) return existing.Info;
            await CloseSessionLockedAsync("switching camera").ConfigureAwait(false);

            var driver = _registry.DriverFor(cameraId);
            var sink = new Sink(this);
            var session = await driver.OpenAsync(cameraId, sink).ConfigureAwait(false);
            lock (_gate)
            {
                _session = session;
                _sink = sink;
            }
            Log.Info($"connected {cameraId} ({session.Info.Name})");
            return session.Info;
        }
        finally
        {
            _sessionLock.Release();
        }
    }

    private async Task CloseSessionAsync(string reason)
    {
        await _sessionLock.WaitAsync().ConfigureAwait(false);
        try { await CloseSessionLockedAsync(reason).ConfigureAwait(false); }
        finally { _sessionLock.Release(); }
    }

    private async Task CloseSessionLockedAsync(string reason)
    {
        ICameraSession? s;
        lock (_gate)
        {
            s = _session;
            _session = null;
            _sink = null;
        }
        if (s == null) return;
        Log.Info($"closing {s.Info.Id}: {reason}");
        try { await s.DisposeAsync().ConfigureAwait(false); }
        catch (Exception ex) { Log.Warn($"closing {s.Info.Id} failed: {ex.Message}"); }
    }

    /// <summary>Called by a session's sink when the camera vanished.</summary>
    private async void OnSessionLost(Sink sink, string reason)
    {
        ICameraSession? s;
        lock (_gate)
        {
            if (_sink != sink) return;
            s = _session;
        }
        if (s == null) return;
        SendEvent("disconnected", new { cameraId = s.Info.Id, reason });
        try
        {
            await _sessionLock.WaitAsync().ConfigureAwait(false);
            try
            {
                lock (_gate)
                {
                    if (_session != s) return;
                }
                await CloseSessionLockedAsync(reason).ConfigureAwait(false);
            }
            finally { _sessionLock.Release(); }
        }
        catch (Exception ex)
        {
            Log.Warn($"cleanup after disconnect failed: {ex.Message}");
        }
    }

    private sealed class Sink(RpcDispatcher owner) : ISessionSink
    {
        private bool IsActive
        {
            get { lock (owner._gate) return owner._sink == this; }
        }

        public bool WantsFrame => IsActive && owner.Current is { CanAcceptFrame: true };

        public void LiveFrame(LiveViewFrameHeader header, ReadOnlySpan<byte> jpeg)
        {
            if (!IsActive) return;
            owner.Current?.OfferFrame(header, jpeg);
        }

        public void PropertyChanged(CameraProperty property)
        {
            if (IsActive) owner.SendEvent("propertyChanged", property);
        }

        public void Disconnected(string reason) => owner.OnSessionLost(this, reason);

        public void Error(string message)
        {
            Log.Warn($"camera error: {message}");
            if (IsActive) owner.SendEvent("error", new { message });
        }
    }
}
