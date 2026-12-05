using System.Collections.Concurrent;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// libgphoto2 is not thread-safe: every gp_* call runs on this one thread. Queued work always runs first; when the
/// queue is empty the thread calls <see cref="Idle"/> (event draining, live view frames, discovery polling), which
/// returns how many milliseconds to wait for work before calling it again.
/// </summary>
internal sealed class GpThread : IDisposable
{
    private readonly BlockingCollection<Action> _queue = new();
    private readonly Thread _thread;
    private volatile bool _stopped;

    /// <summary>Runs on the gphoto2 thread when no work is queued. Returns the delay (ms) before the next call.</summary>
    public Func<int>? Idle { get; set; }

    public GpThread()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = "gphoto2" };
        _thread.Start();
    }

    public bool IsCurrent => Thread.CurrentThread == _thread;

    public int PendingWork => _queue.Count;

    private void Run()
    {
        var nextIdle = Environment.TickCount64;
        while (!_stopped)
        {
            try
            {
                var wait = (int)Math.Clamp(nextIdle - Environment.TickCount64, 0, 1000);
                if (_queue.TryTake(out var work, wait))
                {
                    work();
                    continue; // drain the queue before doing idle work
                }
                var idle = Idle;
                var delay = idle == null ? 100 : idle();
                nextIdle = Environment.TickCount64 + Math.Max(0, delay);
            }
            catch (InvalidOperationException) when (_queue.IsAddingCompleted)
            {
                break;
            }
            catch (Exception ex)
            {
                Log.Error("gphoto2 thread work item failed", ex);
                nextIdle = Environment.TickCount64 + 100;
            }
        }
    }

    public Task<T> Invoke<T>(Func<T> fn)
    {
        if (IsCurrent)
        {
            try { return Task.FromResult(fn()); }
            catch (Exception ex) { return Task.FromException<T>(ex); }
        }
        var tcs = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            _queue.Add(() =>
            {
                try { tcs.TrySetResult(fn()); }
                catch (Exception ex) { tcs.TrySetException(ex); }
            });
        }
        catch (InvalidOperationException)
        {
            tcs.TrySetException(new BridgeException("gphoto2 driver has shut down"));
        }
        return tcs.Task;
    }

    public Task Invoke(Action fn) => Invoke(() =>
    {
        fn();
        return true;
    });

    /// <summary>Runs <paramref name="final"/> on the thread, then stops it.</summary>
    public void Shutdown(Action? final, TimeSpan timeout)
    {
        if (_stopped) return;
        try
        {
            if (final != null) Invoke(final).Wait(timeout);
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2 shutdown work failed: {ex.GetBaseException().Message}");
        }
        _stopped = true;
        _queue.CompleteAdding();
        _thread.Join(timeout);
    }

    public void Dispose() => Shutdown(null, TimeSpan.FromSeconds(2));
}
