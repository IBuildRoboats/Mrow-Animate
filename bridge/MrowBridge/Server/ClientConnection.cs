using System.Buffers.Binary;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Threading.Channels;

namespace MrowBridge.Server;

/// <summary>
/// One WebSocket client. All sends go through a single sender loop (WebSocket allows one send at a time).
/// Text messages are queued; live view frames use a single "latest frame" slot so frames are dropped
/// instead of queued when the client (or the socket) is slower than the camera.
/// </summary>
public sealed class ClientConnection
{
    public const byte LiveViewMsgType = 1;

    private readonly WebSocket _ws;
    private readonly TcpClient _tcp;
    private readonly Channel<byte[]> _text = Channel.CreateUnbounded<byte[]>(new UnboundedChannelOptions { SingleReader = true });
    private readonly SemaphoreSlim _wake = new(0);
    private readonly CancellationTokenSource _cts = new();
    private byte[]? _pendingFrame;
    private int _frameInFlight;
    private static int _nextId;

    public int Id { get; } = Interlocked.Increment(ref _nextId);

    public ClientConnection(WebSocket ws, TcpClient tcp)
    {
        _ws = ws;
        _tcp = tcp;
    }

    public bool IsOpen => _ws.State == WebSocketState.Open && !_cts.IsCancellationRequested;

    /// <summary>True when a new live view frame would be sent right away (nothing pending or in flight).</summary>
    public bool CanAcceptFrame => IsOpen && Volatile.Read(ref _pendingFrame) == null && Volatile.Read(ref _frameInFlight) == 0;

    public void SendJson(object message)
    {
        if (!IsOpen) return;
        SendText(JsonSerializer.SerializeToUtf8Bytes(message, Json.Options));
    }

    public void SendText(byte[] utf8)
    {
        if (!IsOpen) return;
        _text.Writer.TryWrite(utf8);
        _wake.Release();
    }

    /// <summary>Offers a live view frame. Replaces any frame that has not started sending yet.</summary>
    public void OfferFrame(LiveViewFrameHeader header, ReadOnlySpan<byte> jpeg)
    {
        if (!IsOpen) return;
        var headerBytes = JsonSerializer.SerializeToUtf8Bytes(header, Json.Options);
        var packet = new byte[1 + 4 + headerBytes.Length + jpeg.Length];
        packet[0] = LiveViewMsgType;
        BinaryPrimitives.WriteUInt32LittleEndian(packet.AsSpan(1, 4), (uint)headerBytes.Length);
        headerBytes.CopyTo(packet.AsSpan(5));
        jpeg.CopyTo(packet.AsSpan(5 + headerBytes.Length));
        Volatile.Write(ref _pendingFrame, packet);
        _wake.Release();
    }

    /// <summary>Runs send + receive loops until the socket closes. <paramref name="onText"/> is invoked per text message.</summary>
    public async Task RunAsync(Action<string> onText)
    {
        var sender = SendLoopAsync();
        try
        {
            await ReceiveLoopAsync(onText).ConfigureAwait(false);
        }
        finally
        {
            _cts.Cancel();
            _wake.Release();
            try { await sender.ConfigureAwait(false); } catch { /* ignore */ }
        }
    }

    private async Task ReceiveLoopAsync(Action<string> onText)
    {
        var buffer = new byte[64 * 1024];
        using var message = new MemoryStream();
        while (_ws.State == WebSocketState.Open && !_cts.IsCancellationRequested)
        {
            WebSocketReceiveResult r;
            try
            {
                r = await _ws.ReceiveAsync(buffer, _cts.Token).ConfigureAwait(false);
            }
            catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or IOException or ObjectDisposedException)
            {
                return;
            }
            if (r.MessageType == WebSocketMessageType.Close)
            {
                try
                {
                    await _ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "bye", CancellationToken.None).ConfigureAwait(false);
                }
                catch { /* ignore */ }
                return;
            }
            message.Write(buffer, 0, r.Count);
            if (message.Length > 16 * 1024 * 1024)
            {
                Log.Warn("client message too large; closing");
                return;
            }
            if (!r.EndOfMessage) continue;
            if (r.MessageType == WebSocketMessageType.Text)
            {
                var text = Encoding.UTF8.GetString(message.GetBuffer(), 0, (int)message.Length);
                try { onText(text); } catch (Exception ex) { Log.Error("message handler failed", ex); }
            }
            message.SetLength(0);
        }
    }

    private async Task SendLoopAsync()
    {
        try
        {
            while (!_cts.IsCancellationRequested)
            {
                await _wake.WaitAsync(_cts.Token).ConfigureAwait(false);
                while (_text.Reader.TryRead(out var msg))
                    await _ws.SendAsync(msg, WebSocketMessageType.Text, true, _cts.Token).ConfigureAwait(false);

                var frame = Interlocked.Exchange(ref _pendingFrame, null);
                if (frame != null)
                {
                    Volatile.Write(ref _frameInFlight, 1);
                    try
                    {
                        await _ws.SendAsync(frame, WebSocketMessageType.Binary, true, _cts.Token).ConfigureAwait(false);
                    }
                    finally
                    {
                        Volatile.Write(ref _frameInFlight, 0);
                    }
                }
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or IOException or ObjectDisposedException)
        {
            // socket closed
        }
        finally
        {
            _cts.Cancel();
        }
    }

    /// <summary>Closes the connection immediately (used when a newer client replaces this one).</summary>
    public void Abort()
    {
        if (_cts.IsCancellationRequested) return;
        _cts.Cancel();
        try { _ws.Abort(); } catch { /* ignore */ }
        try { _tcp.Close(); } catch { /* ignore */ }
        _wake.Release();
    }
}
