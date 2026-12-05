namespace MrowBridge;

/// <summary>All logging goes to stderr; stdout is reserved for the single "ready" line.</summary>
public static class Log
{
    private static readonly object Gate = new();

    public static void Info(string msg) => Write("info", msg);
    public static void Warn(string msg) => Write("warn", msg);
    public static void Error(string msg, Exception? ex = null) => Write("error", ex == null ? msg : $"{msg}: {ex}");

    private static void Write(string level, string msg)
    {
        lock (Gate)
        {
            try
            {
                Console.Error.WriteLine($"{DateTime.Now:HH:mm:ss.fff} [{level}] {msg}");
                Console.Error.Flush();
            }
            catch
            {
                // stderr closed: nothing we can do.
            }
        }
    }
}
