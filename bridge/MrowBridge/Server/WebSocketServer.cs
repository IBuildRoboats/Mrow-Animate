using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;

namespace MrowBridge.Server;

/// <summary>
/// Minimal localhost-only WebSocket server: TcpListener + manual HTTP/1.1 upgrade handshake +
/// <see cref="WebSocket.CreateFromStream(Stream, WebSocketCreationOptions)"/>. No HTTP.sys / URL ACLs needed.
/// Every connection must present <c>?token=</c> matching the token given on the command line.
/// </summary>
public sealed class WebSocketServer : IDisposable
{
    private const string WsGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
    private const int MaxHeaderBytes = 16 * 1024;

    private readonly TcpListener _listener;
    private readonly string? _token;
    private readonly CancellationTokenSource _cts = new();

    /// <summary>Called for every authenticated, upgraded connection. The task should complete when the connection ends.</summary>
    public Func<ClientConnection, Task>? OnClient { get; set; }

    public int Port { get; private set; }

    public WebSocketServer(int port, string? token)
    {
        _token = string.IsNullOrEmpty(token) ? null : token;
        _listener = new TcpListener(IPAddress.Loopback, port);
    }

    public void Start()
    {
        _listener.Start();
        Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
        _ = AcceptLoopAsync();
    }

    private async Task AcceptLoopAsync()
    {
        while (!_cts.IsCancellationRequested)
        {
            TcpClient tcp;
            try
            {
                tcp = await _listener.AcceptTcpClientAsync(_cts.Token).ConfigureAwait(false);
            }
            catch (OperationCanceledException) { return; }
            catch (ObjectDisposedException) { return; }
            catch (Exception ex)
            {
                Log.Warn($"accept failed: {ex.Message}");
                continue;
            }
            _ = HandleAsync(tcp);
        }
    }

    private async Task HandleAsync(TcpClient tcp)
    {
        ClientConnection? conn = null;
        try
        {
            tcp.NoDelay = true;
            var stream = tcp.GetStream();
            using var handshakeCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
            handshakeCts.CancelAfter(TimeSpan.FromSeconds(5));

            var head = await ReadHeadAsync(stream, handshakeCts.Token).ConfigureAwait(false);
            if (head == null)
            {
                tcp.Dispose();
                return;
            }

            var lines = head.Split("\r\n");
            var requestLine = lines[0].Split(' ');
            var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var line in lines.Skip(1))
            {
                var colon = line.IndexOf(':');
                if (colon <= 0) continue;
                headers[line[..colon].Trim()] = line[(colon + 1)..].Trim();
            }

            if (requestLine.Length < 3 || requestLine[0] != "GET")
            {
                await RejectAsync(stream, "405 Method Not Allowed").ConfigureAwait(false);
                tcp.Dispose();
                return;
            }
            if (!headers.TryGetValue("Upgrade", out var upgrade) || !upgrade.Contains("websocket", StringComparison.OrdinalIgnoreCase)
                || !headers.TryGetValue("Sec-WebSocket-Key", out var key) || string.IsNullOrWhiteSpace(key))
            {
                await RejectAsync(stream, "426 Upgrade Required").ConfigureAwait(false);
                tcp.Dispose();
                return;
            }
            if (!TokenMatches(requestLine[1]))
            {
                Log.Warn("rejected WebSocket connection with a bad or missing token");
                await RejectAsync(stream, "401 Unauthorized").ConfigureAwait(false);
                tcp.Dispose();
                return;
            }

            var accept = Convert.ToBase64String(SHA1.HashData(Encoding.ASCII.GetBytes(key.Trim() + WsGuid)));
            var response =
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                $"Sec-WebSocket-Accept: {accept}\r\n\r\n";
            var bytes = Encoding.ASCII.GetBytes(response);
            await stream.WriteAsync(bytes, handshakeCts.Token).ConfigureAwait(false);
            await stream.FlushAsync(handshakeCts.Token).ConfigureAwait(false);

            var ws = WebSocket.CreateFromStream(stream, new WebSocketCreationOptions
            {
                IsServer = true,
                KeepAliveInterval = TimeSpan.FromSeconds(20),
            });
            conn = new ClientConnection(ws, tcp);
            if (OnClient != null) await OnClient(conn).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException or WebSocketException)
        {
            Log.Info($"client connection ended: {ex.Message}");
        }
        catch (Exception ex)
        {
            Log.Error("client handler failed", ex);
        }
        finally
        {
            conn?.Abort();
            tcp.Dispose();
        }
    }

    private bool TokenMatches(string target)
    {
        if (_token == null) return true;
        var q = target.IndexOf('?');
        if (q < 0) return false;
        foreach (var part in target[(q + 1)..].Split('&'))
        {
            var eq = part.IndexOf('=');
            if (eq < 0) continue;
            if (part[..eq] != "token") continue;
            var given = Uri.UnescapeDataString(part[(eq + 1)..]);
            return CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(given), Encoding.UTF8.GetBytes(_token));
        }
        return false;
    }

    /// <summary>
    /// Reads the HTTP request head byte by byte so no WebSocket bytes after the blank line are consumed.
    /// </summary>
    private static async Task<string?> ReadHeadAsync(NetworkStream stream, CancellationToken ct)
    {
        var buf = new byte[MaxHeaderBytes];
        var one = new byte[1];
        var len = 0;
        while (len < buf.Length)
        {
            var n = await stream.ReadAsync(one.AsMemory(0, 1), ct).ConfigureAwait(false);
            if (n == 0) return null;
            buf[len++] = one[0];
            if (len >= 4 && buf[len - 4] == '\r' && buf[len - 3] == '\n' && buf[len - 2] == '\r' && buf[len - 1] == '\n')
                return Encoding.ASCII.GetString(buf, 0, len - 4);
        }
        return null;
    }

    private static async Task RejectAsync(NetworkStream stream, string status)
    {
        try
        {
            var bytes = Encoding.ASCII.GetBytes($"HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            await stream.WriteAsync(bytes).ConfigureAwait(false);
        }
        catch
        {
            // ignore
        }
    }

    public void Dispose()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { /* ignore */ }
    }
}
