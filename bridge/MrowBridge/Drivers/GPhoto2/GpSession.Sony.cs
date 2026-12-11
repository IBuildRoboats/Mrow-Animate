using System.Globalization;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// Sony bodies in PC remote mode (libgphoto2's Sony PTP extensions; measured on an a7C II / ILCE-7CM2):
/// <list type="bullet">
/// <item>Captures half-press first and only fire once AF locks; if it never locks, gp_camera_capture fails after ~35 s.
/// Stop motion is focused once, so the session shoots in MF (like the EOS "Press Full MF" release) and restores the
/// camera's own focus mode when it closes.</item>
/// <item>"PC Save Image Size" defaults to 2M (a 1616x1080 JPEG and no RAW at all): always ask for Original.</item>
/// <item>Focus drive is "manualfocus" (-7..7 steps, MF only; 0 means AF/MF hold, never send it). Zoom is
/// "focusmagnifier" ("mag,x,y" in a 640x480 touch space; MF/DMF only). Autofocus is a "autofocus" half-press toggle.</item>
/// <item>libgphoto2 refreshes Sony property values about once a second, so a read right after a write still shows the
/// old value.</item>
/// </list>
/// </summary>
internal sealed partial class GpSession
{
    private const int SonyTouchW = 640, SonyTouchH = 480;

    private bool _sony;
    /// <summary>The camera's focus mode before the session switched it to MF; written back on close.</summary>
    private string? _sonyFocusRestore;
    /// <summary>The camera's PC Save Image Size before the session set it to Original; written back on close.</summary>
    private string? _sonySizeRestore;
    /// <summary>The camera's Focus Area before point AF switched it to a Flexible Spot; written back on close.</summary>
    private string? _sonyAreaRestore;
    private long _sonyManualAt;
    /// <summary>Center last asked for with the focus magnifier, and the zoom to put back after a shot (1 = none).</summary>
    private NormPoint _sonyZoomCenter = new(0.5, 0.5);
    private int _sonyZoomAfterShot = 1;

    /// <summary>
    /// Settings a session couldn't give back (the camera was unplugged / switched off first), by camera serial number,
    /// for the next session with that camera in this bridge process to restore instead.
    /// </summary>
    private static readonly Dictionary<string, (string? Focus, string? Area, string? Size)> SonyPending = new(StringComparer.Ordinal);

    private string SonyKey => _widgets.GetValueOrDefault("serialnumber")?.Value is { Length: > 0 } sn ? sn : Info.Name;

    private void SonyInitialize()
    {
        var fm = _widgets.GetValueOrDefault("focusmode")?.Value ?? "?";
        var fmt = _widgets.GetValueOrDefault("pcsaveimgformat")?.Value ?? "?";
        Log.Info($"gphoto2: Sony PC remote; focus mode {fm}, RAW+J PC save {fmt}");
        lock (SonyPending)
        {
            if (SonyPending.Remove(SonyKey, out var p))
            {
                // The last session lost the camera before it could put these back: this one will, on close.
                _sonyFocusRestore = p.Focus;
                _sonyAreaRestore = p.Area;
                _sonySizeRestore = p.Size;
                Log.Info($"gphoto2: Sony settings to give back from the last session: focus mode {p.Focus ?? "-"}, focus area {p.Area ?? "-"}, PC save size {p.Size ?? "-"}");
            }
        }
        SonyFullSize();
    }

    /// <summary>"PC Save Image Size" = Original, so captures arrive at full size (and RAW arrives at all).</summary>
    private void SonyFullSize()
    {
        if (!_widgets.TryGetValue("pcsaveimgsize", out var w)) return;
        var orig = w.Choices.FirstOrDefault(c => c.Equals("Original", StringComparison.OrdinalIgnoreCase));
        if (orig == null || w.Value == orig) return;
        var rc = WriteWidget("pcsaveimgsize", orig);
        if (rc < Gp.GP_OK)
        {
            Log.Warn($"gphoto2: pcsaveimgsize={orig} failed: {Gp.Describe(rc)}");
            return;
        }
        Log.Info($"gphoto2: PC save image size {w.Value} → {orig}");
        _sonySizeRestore ??= w.Value;
        w.Value = orig;
    }

    private static bool IsManualFocus(string v) =>
        v.Equals("Manual", StringComparison.OrdinalIgnoreCase) || v.Equals("MF", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Puts the camera in MF (gphoto2 thread). Returns true when it was just switched (the camera then needs a moment
    /// before MF-only controls accept writes).
    /// </summary>
    private bool SonyEnsureManual(string why)
    {
        if (!_widgets.TryGetValue("focusmode", out var w)) return false;
        var manual = w.Choices.FirstOrDefault(IsManualFocus);
        if (manual == null) return false;
        var now = Environment.TickCount64;
        if (w.Value == manual && now - _sonyManualAt < 10_000) return false;
        if (w.Value == manual && ReadSingle("focusmode")?.Value == manual)
        {
            // Still MF (nobody changed it on the body). Don't write it again: rewriting the focus mode closes the
            // focus magnifier.
            _sonyManualAt = now;
            return false;
        }
        var was = w.Value;
        var rc = SonyWriteFocusMode(manual);
        if (rc < Gp.GP_OK)
        {
            var ex = Fail(rc, "Switch to manual focus");
            throw _dead ? ex : new BridgeException($"{ex.Message} — set the camera's Focus Mode to MF");
        }
        _sonyManualAt = now;
        w.Value = manual;
        if (IsManualFocus(was)) return false;
        _sonyFocusRestore ??= was;
        Log.Info($"gphoto2: Sony focus mode {was} → {manual} ({why})");
        DirtyIn(1500);
        return true;
    }

    /// <summary>
    /// Writes Focus Mode, retrying for up to ~4 s: right after a half-press, a shot or a mode change the camera reports
    /// it as read-only for a moment (gphoto2 thread).
    /// </summary>
    private int SonyWriteFocusMode(string mode)
    {
        var rc = WriteWidget("focusmode", mode);
        for (var i = 0; rc < Gp.GP_OK && i < 16 && !_dead && !Gp.IsIoError(rc); i++)
        {
            Thread.Sleep(250);
            rc = WriteWidget("focusmode", mode);
        }
        return rc;
    }

    /// <summary>Re-read the settings (and tell the app about changes) once libgphoto2's Sony cache has caught up.</summary>
    private void DirtyIn(int ms)
    {
        _propsDirty = true;
        _dirtyAt = Environment.TickCount64 + ms;
    }

    /// <summary>Writes a Sony MF-only control, retrying for a while after a focus mode switch (gphoto2 thread).</summary>
    private int SonyWriteMfControl(string name, string value, bool justSwitched)
    {
        var rc = WriteWidget(name, value);
        for (var i = 0; rc < Gp.GP_OK && justSwitched && i < 8 && !_dead && !Gp.IsIoError(rc); i++)
        {
            Thread.Sleep(250);
            rc = WriteWidget(name, value);
        }
        return rc;
    }

    private void SonyDriveFocus(int step)
    {
        if (step == 0) return;
        var just = SonyEnsureManual("focus nudge");
        // App steps 1 / 2 / 3 (fine / medium / coarse) → Sony's -7..7 step sizes. Negative = near.
        var amount = Math.Abs(step) switch { 1 => 1, 2 => 3, _ => 7 } * Math.Sign(step);
        var rc = SonyWriteMfControl("manualfocus", amount.ToString(CultureInfo.InvariantCulture), just);
        if (rc < Gp.GP_OK)
        {
            var ex = Fail(rc, "Drive focus");
            throw _dead ? ex : new BridgeException($"{ex.Message} — focus drive needs live view and a lens that can be driven (MF)");
        }
        Log.Info($"gphoto2: Sony focus drive {amount:+0;-0}");
    }

    private void SonySetZoom(int zoom, NormPoint center)
    {
        if (!_widgets.TryGetValue("focusmagnifier", out var w)) throw new BridgeException("This camera has no live view zoom");
        if (zoom <= 1)
        {
            SonyZoomOff();
            return;
        }
        var mags = w.Choices
            .Select(c => (Name: c, Mag: double.TryParse(c, NumberStyles.Float, CultureInfo.InvariantCulture, out var m) ? m : 0))
            .Where(c => c.Mag > 1)
            .OrderBy(c => c.Mag)
            .ToList();
        if (mags.Count == 0) throw new BridgeException("This camera has no live view zoom");
        var pick = zoom >= 10 ? mags[^1] : mags[0];

        var just = SonyEnsureManual("focus magnifier");
        // Keep the magnified box inside the frame so the reported rectangle matches what is shown.
        double half = 0.5 / pick.Mag;
        var cx = Math.Clamp(center.X, half, 1 - half);
        var cy = Math.Clamp(center.Y, half, 1 - half);
        var x = Math.Clamp((int)Math.Round(cx * SonyTouchW), 0, SonyTouchW - 1);
        var y = Math.Clamp((int)Math.Round(cy * SonyTouchH), 0, SonyTouchH - 1);
        var value = string.Create(CultureInfo.InvariantCulture, $"{pick.Name},{x},{y}");
        var rc = SonyWriteMfControl("focusmagnifier", value, just);
        if (rc < Gp.GP_OK)
        {
            var ex = Fail(rc, "Live view zoom");
            throw _dead ? ex : new BridgeException($"{ex.Message} — the focus magnifier needs the camera in MF or DMF");
        }
        Log.Info($"gphoto2: Sony focus magnifier {value}");
        _sonyZoomCenter = center;
        _zoom = zoom;
        _zoomRect = new NormRect(cx - half, cy - half, 2 * half, 2 * half);
    }

    private void SonyZoomOff()
    {
        if (_zoom > 1 && _widgets.ContainsKey("focusmagnifier"))
        {
            var rc = WriteWidget("focusmagnifier", "Off");
            if (rc < Gp.GP_OK) Log.Warn($"gphoto2: focus magnifier off: {Gp.Describe(rc)}");
            else Log.Info("gphoto2: Sony focus magnifier off");
        }
        _zoom = 1;
        _zoomRect = null;
    }

    /// <summary>Focus Area choice that puts a movable AF spot where "spotfocusarea" says: a Flexible Spot (M first).</summary>
    private string? SonySpotArea() =>
        _widgets.TryGetValue("focusarea", out var w)
            ? w.Choices.FirstOrDefault(c => c.Equals("Flexible Spot: M", StringComparison.OrdinalIgnoreCase))
              ?? w.Choices.FirstOrDefault(c => c.StartsWith("Flexible Spot", StringComparison.OrdinalIgnoreCase))
            : null;

    /// <summary>Point AF: a Flexible Spot focus area positioned with "spotfocusarea" (640x480 touch space).</summary>
    private bool SonyCanAimAf => _widgets.ContainsKey("autofocus") && _widgets.ContainsKey("spotfocusarea") && SonySpotArea() != null;

    /// <summary>Moves the AF spot to <paramref name="point"/> (gphoto2 thread; camera already in an AF mode).</summary>
    private void SonyAimAf(NormPoint point)
    {
        var spot = SonySpotArea() ?? throw new BridgeException("This camera can't move its AF point from the app — autofocus without a point instead");
        var area = _widgets["focusarea"];
        if (area.Value != spot)
        {
            var arc = WriteWidget("focusarea", spot);
            if (arc < Gp.GP_OK)
            {
                var ex = Fail(arc, "Set focus area");
                throw _dead ? ex : new BridgeException($"{ex.Message} — set the camera's Focus Area to Flexible Spot");
            }
            _sonyAreaRestore ??= area.Value;
            Log.Info($"gphoto2: Sony focus area {area.Value} → {spot} (point AF)");
            area.Value = spot;
            Thread.Sleep(150);
        }
        var x = Math.Clamp((int)Math.Round(point.X * SonyTouchW), 0, SonyTouchW - 1);
        var y = Math.Clamp((int)Math.Round(point.Y * SonyTouchH), 0, SonyTouchH - 1);
        var pos = string.Create(CultureInfo.InvariantCulture, $"{x},{y}");
        var rc = WriteWidget("spotfocusarea", pos);
        for (var i = 0; rc < Gp.GP_OK && i < 6 && !_dead && !Gp.IsIoError(rc); i++)
        {
            Thread.Sleep(250);
            rc = WriteWidget("spotfocusarea", pos);
        }
        if (rc < Gp.GP_OK)
        {
            var ex = Fail(rc, "Move AF point");
            throw _dead ? ex : new BridgeException($"{ex.Message} — set the camera's Focus Area to Flexible Spot");
        }
        Log.Info($"gphoto2: Sony AF point → {pos}");
        Thread.Sleep(150);
    }

    /// <summary>
    /// One-shot AF: in MF a half-press does nothing, so briefly switch to AF-S ("Automatic"), (aim the AF spot,)
    /// half-press, release and go back to MF. The lens stays where AF put it. A magnified view comes back afterwards,
    /// centered on the AF point.
    /// </summary>
    private async Task SonyAutoFocusAsync(NormPoint? point)
    {
        string? back = null;
        var zoomBack = 1;
        await _t.Invoke(() =>
        {
            EnsureAlive();
            if (!_widgets.ContainsKey("autofocus")) throw new BridgeException("This camera can't autofocus remotely");
            if (point != null && !SonyCanAimAf) throw new BridgeException("This camera can't move its AF point from the app — autofocus without a point instead");
            zoomBack = _zoom;
            SonyZoomOff();
            // One-shot AF runs in AF-S ("Automatic"): MF ignores the half-press, and AF-C / AF-A keep tracking instead
            // of locking. The mode the camera was in comes back afterwards.
            if (_widgets.TryGetValue("focusmode", out var fm))
            {
                var af = fm.Choices.FirstOrDefault(c => c.Equals("Automatic", StringComparison.OrdinalIgnoreCase))
                         ?? fm.Choices.FirstOrDefault(c => c.StartsWith("AF", StringComparison.OrdinalIgnoreCase));
                if (af != null && fm.Value != af)
                {
                    var frc = SonyWriteFocusMode(af);
                    if (frc < Gp.GP_OK) throw Fail(frc, "Switch to autofocus");
                    Log.Info($"gphoto2: Sony focus mode {fm.Value} → {af} for autofocus");
                    back = fm.Value;
                    fm.Value = af;
                    // Give the body time to enter AF before the half-press (too soon and it is ignored).
                    Thread.Sleep(400);
                }
            }
            if (point == null && _sonyAreaRestore != null && _widgets.TryGetValue("focusarea", out var area))
            {
                // Plain AF after a point AF: back to the camera's own focus area (e.g. Wide), not the last spot.
                if (WriteWidget("focusarea", _sonyAreaRestore) >= Gp.GP_OK)
                {
                    Log.Info($"gphoto2: Sony focus area {area.Value} → {_sonyAreaRestore} (plain AF)");
                    area.Value = _sonyAreaRestore;
                    _sonyAreaRestore = null;
                    Thread.Sleep(150);
                }
            }
            if (point != null)
            {
                try
                {
                    SonyAimAf(point);
                }
                catch
                {
                    if (back != null) RestoreFocus(back);
                    throw;
                }
            }
            var rc = WriteWidget("autofocus", "1");
            if (rc < Gp.GP_OK)
            {
                if (back != null) RestoreFocus(back);
                var ex = Fail(rc, "Autofocus");
                throw _dead ? ex : new BridgeException($"{ex.Message} — check the lens can autofocus");
            }
        }).ConfigureAwait(false);
        await Task.Delay(1500).ConfigureAwait(false);
        if (_dead || Volatile.Read(ref _disposed) == 1) return;
        await _t.Invoke(() =>
        {
            if (_cam == IntPtr.Zero || _dead) return;
            WriteWidget("autofocus", "0");
            var ind = ReadSingle("focusindication")?.Value;
            if (back != null) RestoreFocus(back);
            _lvLastOk = Environment.TickCount64;
            Log.Info($"gphoto2: Sony autofocus done{(ind != null ? $" ({ind})" : "")}");
            if (zoomBack > 1 && _lv)
            {
                try
                {
                    SonySetZoom(zoomBack, point ?? _sonyZoomCenter);
                }
                catch (Exception ex)
                {
                    Log.Warn($"gphoto2: restoring the focus magnifier after AF: {ex.Message}");
                }
            }
        }).ConfigureAwait(false);

        void RestoreFocus(string mode)
        {
            // Right after the half-press the camera reports Focus Mode as read-only for a moment: keep trying.
            var rc = SonyWriteFocusMode(mode);
            if (rc < Gp.GP_OK)
            {
                // The next capture / nudge / zoom switches to MF anyway.
                Log.Warn($"gphoto2: Sony focus mode back to {mode} failed: {Gp.Describe(rc)}");
                return;
            }
            if (_widgets.TryGetValue("focusmode", out var f)) f.Value = mode;
            Log.Info($"gphoto2: Sony focus mode back to {mode}");
            DirtyIn(1500);
            if (IsManualFocus(mode)) _sonyManualAt = Environment.TickCount64;
        }
    }

    /// <summary>Before a Sony shot (gphoto2 thread, after the settings were read).</summary>
    private void SonyBeforeCapture()
    {
        SonyFullSize();
        _sonyZoomAfterShot = _zoom;
        SonyZoomOff();
        if (SonyEnsureManual("capture")) Thread.Sleep(300);
    }

    /// <summary>After a Sony shot (gphoto2 thread): the app still shows the magnified view, so put the magnifier back.</summary>
    private void SonyAfterCapture()
    {
        var z = _sonyZoomAfterShot;
        _sonyZoomAfterShot = 1;
        if (z <= 1 || !_lv || _dead) return;
        try
        {
            SonySetZoom(z, _sonyZoomCenter);
        }
        catch (Exception ex)
        {
            Log.Warn($"gphoto2: restoring the focus magnifier after the shot: {ex.Message}");
        }
    }

    /// <summary>True when a Sony RAW + JPEG setting really sends both files to the PC.</summary>
    private bool SonyCombo() =>
        _widgets.TryGetValue("pcsaveimgformat", out var f) && f.Value.Contains('&');

    /// <summary>On close: give the camera back the settings the session changed on its own.</summary>
    private void SonyRestore()
    {
        if (_dead || _cam == IntPtr.Zero)
        {
            SonyKeepPending();
            return;
        }
        if (_sonyFocusRestore != null)
        {
            var rc = WriteWidget("focusmode", _sonyFocusRestore, attempts: 3);
            if (rc < Gp.GP_OK) Log.Warn($"gphoto2: restoring focus mode {_sonyFocusRestore}: {Gp.Describe(rc)}");
            else
            {
                Log.Info($"gphoto2: Sony focus mode restored to {_sonyFocusRestore}");
                _sonyFocusRestore = null;
            }
        }
        if (_sonyAreaRestore != null)
        {
            var rc = WriteWidget("focusarea", _sonyAreaRestore, attempts: 3);
            if (rc < Gp.GP_OK) Log.Warn($"gphoto2: restoring focus area {_sonyAreaRestore}: {Gp.Describe(rc)}");
            else
            {
                Log.Info($"gphoto2: Sony focus area restored to {_sonyAreaRestore}");
                _sonyAreaRestore = null;
            }
        }
        if (_sonySizeRestore != null)
        {
            var rc = WriteWidget("pcsaveimgsize", _sonySizeRestore, attempts: 3);
            if (rc < Gp.GP_OK) Log.Warn($"gphoto2: restoring PC save image size {_sonySizeRestore}: {Gp.Describe(rc)}");
            else
            {
                Log.Info($"gphoto2: Sony PC save image size restored to {_sonySizeRestore}");
                _sonySizeRestore = null;
            }
        }
        SonyKeepPending();
    }

    /// <summary>Whatever couldn't be given back waits for the next session with this camera.</summary>
    private void SonyKeepPending()
    {
        if (_sonyFocusRestore == null && _sonyAreaRestore == null && _sonySizeRestore == null) return;
        lock (SonyPending) SonyPending[SonyKey] = (_sonyFocusRestore, _sonyAreaRestore, _sonySizeRestore);
        Log.Info($"gphoto2: Sony settings not given back yet (next session will): focus mode {_sonyFocusRestore ?? "-"}, focus area {_sonyAreaRestore ?? "-"}, PC save size {_sonySizeRestore ?? "-"}");
    }
}
