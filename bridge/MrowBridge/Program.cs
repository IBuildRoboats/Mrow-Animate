using System.Globalization;
using System.Text;
using MrowBridge;
using MrowBridge.Drivers;
using MrowBridge.Drivers.Canon;
using MrowBridge.Drivers.GPhoto2;
using MrowBridge.Drivers.Simulated;
using MrowBridge.Rpc;
using MrowBridge.Server;

// Mrow Animate camera bridge.
//   MrowBridge.exe --port 0 --token <hex> [--no-canon] [--no-gphoto2] [--no-stdin-watch]
//   MrowBridge.exe --gphoto2-probe [--dump] [--set name=value] [--preview n] [--capture] ...  (Drivers/GPhoto2/GpProbe.cs)
//   MrowBridge.exe --develop-raw <in> <out.jpg>   (full-size RAW development for export, see Imaging/RawDevelop.cs)
// Prints exactly one line to stdout once listening: {"event":"ready","port":N}. Logs go to stderr.
// Exits when stdin closes (the Electron parent died) or on Ctrl+C.

// Elevated helper mode (Windows camera driver switch/restore), see UsbDriverSetup.
if (args.Length > 0 && args[0] == "--usb-setup") return UsbDriverSetup.RunCommandLine(args);
if (args.Length > 0 && args[0] == "--gphoto2-probe") return MrowBridge.Drivers.GPhoto2.GpProbe.RunCommandLine(args);
// RAW development for export (one file per run, no camera server), see RawDevelop.
if (args.Length > 0 && args[0] == "--develop-raw") return MrowBridge.Imaging.RawDevelop.RunCommandLine(args);

var port = 0;
string? token = null;
var enableCanon = true;
var enableGphoto2 = true;
var watchStdin = true;
for (var i = 0; i < args.Length; i++)
{
    switch (args[i])
    {
        case "--port" when i + 1 < args.Length:
            port = int.Parse(args[++i], CultureInfo.InvariantCulture);
            break;
        case "--token" when i + 1 < args.Length:
            token = args[++i];
            break;
        case "--no-canon":
            enableCanon = false;
            break;
        case "--no-gphoto2":
            enableGphoto2 = false;
            break;
        case "--no-stdin-watch":
            watchStdin = false;
            break;
        default:
            Log.Warn($"ignoring unknown argument '{args[i]}'");
            break;
    }
}
if (string.IsNullOrEmpty(token)) Log.Warn("no --token given: accepting any local client (development only)");

var exit = new TaskCompletionSource<int>(TaskCreationOptions.RunContinuationsAsynchronously);
AppDomain.CurrentDomain.UnhandledException += (_, e) => Log.Error("unhandled exception", e.ExceptionObject as Exception);
TaskScheduler.UnobservedTaskException += (_, e) =>
{
    Log.Warn($"unobserved task exception: {e.Exception.GetBaseException().Message}");
    e.SetObserved();
};
Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    exit.TrySetResult(0);
};

var registry = new DriverRegistry();
registry.Add(new SimulatedDriver());
if (enableCanon) registry.Add(new CanonDriver());
if (enableGphoto2) registry.Add(new GPhoto2Driver());

var dispatcher = new RpcDispatcher(registry);
var server = new WebSocketServer(port, token) { OnClient = dispatcher.HandleClientAsync };
try
{
    server.Start();
}
catch (Exception ex)
{
    Log.Error($"could not listen on 127.0.0.1:{port}", ex);
    return 2;
}

var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
stdout.Write($"{{\"event\":\"ready\",\"port\":{server.Port}}}\n");
stdout.Flush();
Log.Info($"listening on ws://127.0.0.1:{server.Port}/");

if (watchStdin)
{
    var stdinThread = new Thread(() =>
    {
        try
        {
            using var stdin = Console.OpenStandardInput();
            var buf = new byte[256];
            while (stdin.Read(buf, 0, buf.Length) > 0) { }
        }
        catch
        {
            // treat errors like EOF
        }
        Log.Info("stdin closed; exiting");
        exit.TrySetResult(0);
    }) { IsBackground = true, Name = "stdin-watch" };
    stdinThread.Start();
}

var code = await exit.Task;
Log.Info("shutting down");
// Dispose drivers (closes camera sessions, terminates the Canon SDK); guard against hangs.
var shutdown = Task.Run(() =>
{
    server.Dispose();
    registry.Dispose();
});
if (!shutdown.Wait(TimeSpan.FromSeconds(5))) Log.Warn("shutdown timed out");
return code;
