using System.Collections.Concurrent;

namespace MrowBridge.Drivers.Canon;

/// <summary>
/// EDSDK is not thread-safe and delivers callbacks from inside <c>EdsGetEvent</c> on the thread that pumps it.
/// Every SDK call runs on this one STA thread; between work items the thread pumps <c>EdsGetEvent</c> (~every 15 ms).
/// </summary>
internal sealed class EdsThread : IDisposable
{
    private readonly BlockingCollection<Action> _queue = new();
    private readonly Thread _thread;
    private volatile bool _pump;
    private volatile bool _stopped;

    public EdsThread()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = "edsdk" };
        if (OperatingSystem.IsWindows()) _thread.SetApartmentState(ApartmentState.STA);
        _thread.Start();
    }

    /// <summary>Enable EdsGetEvent pumping (after EdsInitializeSDK succeeded).</summary>
    public void StartPumping() => _pump = true;

    public bool IsCurrent => Thread.CurrentThread == _thread;

    private void Run()
    {
        while (!_stopped)
        {
            try
            {
                if (_queue.TryTake(out var work, 15))
                {
                    work();
                    // Drain a few more items before pumping, but keep events flowing under load.
                    for (var i = 0; i < 8 && _queue.TryTake(out work); i++) work();
                }
                if (_pump) Eds.EdsGetEvent();
            }
            catch (InvalidOperationException) when (_queue.IsAddingCompleted)
            {
                break;
            }
            catch (Exception ex)
            {
                Log.Error("EDSDK thread work item failed", ex);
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
            tcs.TrySetException(new BridgeException("Canon SDK has shut down"));
        }
        return tcs.Task;
    }

    public Task Invoke(Action fn) => Invoke(() =>
    {
        fn();
        return true;
    });

    /// <summary>Queue work without waiting (used from SDK callbacks — never call the SDK re-entrantly from a handler).</summary>
    public void Post(Action fn)
    {
        try
        {
            _queue.Add(() =>
            {
                try { fn(); }
                catch (Exception ex) { Log.Warn($"EDSDK posted work failed: {ex.Message}"); }
            });
        }
        catch (InvalidOperationException)
        {
            // shutting down
        }
    }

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
            Log.Warn($"EDSDK shutdown work failed: {ex.GetBaseException().Message}");
        }
        _stopped = true;
        _queue.CompleteAdding();
        _thread.Join(timeout);
    }

    public void Dispose() => Shutdown(null, TimeSpan.FromSeconds(2));
}
