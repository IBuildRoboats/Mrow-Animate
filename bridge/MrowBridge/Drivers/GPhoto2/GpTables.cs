using System.Globalization;

namespace MrowBridge.Drivers.GPhoto2;

/// <summary>
/// gphoto2 config strings ↔ the semantic values the other drivers use ("8", "1/125", "Daylight", "JPEG_L_FINE", …),
/// so presets and project capture formats carry across drivers. Anything without a mapping passes through unchanged.
/// </summary>
internal static class GpTables
{
    /// <summary>A gphoto2 choice string → (our value, label).</summary>
    public delegate PropertyOption Mapper(string gp);

    public static PropertyOption Identity(string gp) => new(gp, gp);

    private static Mapper Dict(Dictionary<string, string> map) => gp =>
        map.TryGetValue(gp.Trim(), out var v) ? new PropertyOption(v, v) : new PropertyOption(gp, gp);

    // ---------------------------------------------------------------- exposure

    public static PropertyOption Iso(string gp)
    {
        if (gp.Equals("auto", StringComparison.OrdinalIgnoreCase)) return new PropertyOption("Auto", "Auto");
        return new PropertyOption(gp.Trim(), gp.Trim());
    }

    public static PropertyOption Aperture(string gp)
    {
        var s = gp.Trim();
        if (s.StartsWith("f/", StringComparison.OrdinalIgnoreCase)) s = s[2..];
        if (!double.TryParse(s, NumberStyles.Float, CultureInfo.InvariantCulture, out var f) || f <= 0)
            return new PropertyOption(gp, gp); // e.g. "implicit auto"
        PropertyOption? best = null;
        var bestD = double.MaxValue;
        foreach (var (_, opt) in ExposureTables.Aperture.Entries)
        {
            if (opt.Value.StartsWith('#')) continue;
            if (opt.Value == s) return opt;
            var tf = ExposureTables.FNumber(opt.Value);
            if (tf == null) continue;
            var d = Math.Abs(Math.Log(tf.Value / f));
            if (d < bestD)
            {
                bestD = d;
                best = opt;
            }
        }
        return best != null && bestD < 0.03 ? best : new PropertyOption(s, "f/" + s);
    }

    public static PropertyOption Shutter(string gp)
    {
        var s = gp.Trim();
        if (s.Equals("bulb", StringComparison.OrdinalIgnoreCase)) return ExposureTables.Shutter.ToOption(0x0C);
        double sec;
        if (s.StartsWith("1/", StringComparison.Ordinal) &&
            double.TryParse(s[2..], NumberStyles.Float, CultureInfo.InvariantCulture, out var den) && den > 0)
        {
            sec = 1.0 / den;
        }
        else if (double.TryParse(s.TrimEnd('"', 's'), NumberStyles.Float, CultureInfo.InvariantCulture, out var v) && v > 0)
        {
            sec = v;
        }
        else
        {
            return new PropertyOption(gp, gp);
        }

        PropertyOption? best = null;
        var bestD = double.MaxValue;
        foreach (var (_, opt) in ExposureTables.Shutter.Entries)
        {
            if (opt.Value.StartsWith('#')) continue;
            if (opt.Value == s) return opt;
            var ts = ExposureTables.ShutterSeconds(opt.Value);
            if (ts == null) continue;
            var d = Math.Abs(Math.Log(ts.Value / sec));
            if (d < bestD)
            {
                bestD = d;
                best = opt;
            }
        }
        if (best != null && bestD < 0.1) return best;
        var value = s.Contains('/') ? s : s + "\"";
        return new PropertyOption(value, value);
    }

    /// <summary>gphoto2 prints exposure comp as a decimal ("-1.666", "0.5"); ours is "-1 2/3", "+1/2".</summary>
    public static PropertyOption ExposureComp(string gp)
    {
        if (!double.TryParse(gp.Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out var v))
            return new PropertyOption(gp, gp);
        var sign = Math.Sign(v);
        var abs = Math.Abs(v);
        var whole = (int)Math.Floor(abs + 1e-6);
        var frac = abs - whole;
        int eighths;
        if (frac < 0.08) eighths = 0;
        else if (Math.Abs(frac - 1 / 3.0) < 0.06) eighths = 3;
        else if (Math.Abs(frac - 0.5) < 0.06) eighths = 4;
        else if (Math.Abs(frac - 2 / 3.0) < 0.06) eighths = 5;
        else if (frac > 0.92) { whole++; eighths = 0; }
        else return new PropertyOption(gp, gp);
        var e = sign * (whole * 8 + eighths);
        if (e is < -40 or > 40) return new PropertyOption(gp, gp);
        return ExposureTables.ExposureComp.ToOption((uint)(byte)(sbyte)e);
    }

    // ---------------------------------------------------------------- image

    public static readonly Mapper WhiteBalance = Dict(new(StringComparer.OrdinalIgnoreCase)
    {
        ["Auto"] = "Auto",
        ["AWB White"] = "Auto (white priority)",
        ["Auto White"] = "Auto (white priority)",
        ["Daylight"] = "Daylight",
        ["Shadow"] = "Shade",
        ["Shade"] = "Shade",
        ["Cloudy"] = "Cloudy",
        ["Tungsten"] = "Tungsten",
        ["Fluorescent"] = "Fluorescent",
        ["Flash"] = "Flash",
        ["Manual"] = "Custom",
        ["Custom"] = "Custom",
        ["Automatic"] = "Auto",
        ["Color Temperature"] = "Kelvin",
        ["Choose Color Temperature"] = "Kelvin",
        ["Colour Temperature"] = "Kelvin",
        ["Kelvin"] = "Kelvin",
        ["PC-1"] = "PC-1", ["PC-2"] = "PC-2", ["PC-3"] = "PC-3",
    });

    public static PropertyOption ColorTemp(string gp)
    {
        var s = gp.Trim().TrimEnd('K', 'k');
        return int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out var k)
            ? new PropertyOption(k.ToString(CultureInfo.InvariantCulture), $"{k}K")
            : new PropertyOption(gp, gp);
    }

    public static readonly Mapper PictureStyle = gp =>
    {
        var s = gp.Trim();
        if (s.StartsWith("User defined ", StringComparison.OrdinalIgnoreCase)) s = "User Def. " + s["User defined ".Length..];
        else if (s.Equals("Fine detail", StringComparison.OrdinalIgnoreCase)) s = "Fine Detail";
        return new PropertyOption(s, s);
    };

    /// <summary>
    /// EOS imageformat strings: "L"/"M"/"S1"/"S2"/"S3" = JPEG fine, "cL"/"cM"/… = JPEG normal (compressed more),
    /// "RAW", "mRAW"/"sRAW"/"cRAW", combinations "RAW + L". Some cameras use long names ("Large Fine JPEG").
    /// </summary>
    public static PropertyOption Quality(string gp)
    {
        var parts = gp.Split('+', StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return new PropertyOption(gp, gp);
        var mapped = parts.Select(SingleQuality).ToList();
        if (mapped.Any(m => m == null)) return new PropertyOption(gp, gp);
        if (mapped.Count == 1) return new PropertyOption(mapped[0]!.Value.Value, mapped[0]!.Value.Label);
        return new PropertyOption(string.Join("+", mapped.Select(m => m!.Value.Value)), string.Join(" + ", mapped.Select(m => m!.Value.Label)));
    }

    private static (string Value, string Label)? SingleQuality(string s)
    {
        switch (s)
        {
            case "RAW": return ("RAW", "RAW");
            case "cRAW": case "C-RAW": return ("CRAW", "C-RAW");
            case "mRAW": case "M-RAW": return ("MRAW", "M-RAW");
            case "sRAW": case "S-RAW": return ("SRAW", "S-RAW");
        }
        // Short EOS codes.
        var normal = s.StartsWith('c') && s.Length > 1 && char.IsUpper(s[1]);
        var code = normal ? s[1..] : s;
        string? size = code switch
        {
            "L" => "L", "M" => "M", "S" => "S", "M1" => "M1", "M2" => "M2", "S1" => "S1", "S2" => "S2", "S3" => "S3", _ => null,
        };
        if (size != null)
        {
            // S2 / S3 have a single quality on EOS; CanonTables calls them *_FINE.
            var q = normal ? "NORMAL" : "FINE";
            return ($"JPEG_{size}_{q}", $"JPEG {SizeName(size)} {(normal ? "Normal" : "Fine")}");
        }
        // Long names ("Large Fine JPEG", "Medium Normal JPEG", "Small Fine JPEG").
        var lower = s.ToLowerInvariant();
        if (lower.Contains("jpeg") || lower.Contains("jpg"))
        {
            var sz = lower.Contains("large") ? "L" : lower.Contains("medium") ? "M" : lower.Contains("small") ? "S" : null;
            if (sz != null)
            {
                var fine = !lower.Contains("normal") && !lower.Contains("basic");
                return ($"JPEG_{sz}_{(fine ? "FINE" : "NORMAL")}", $"JPEG {SizeName(sz)} {(fine ? "Fine" : "Normal")}");
            }
        }
        return null;
    }

    private static string SizeName(string size) => size switch
    {
        "L" => "Large", "M" => "Medium", "S" => "Small", "M1" => "Medium 1", "M2" => "Medium 2",
        "S1" => "Small 1", "S2" => "Small 2", "S3" => "Small 3", _ => size,
    };

    /// <summary>
    /// Camera choices not offered in the app (unless current): Sony's "Multi Frame Noise Reduction" ISOs merge a burst of
    /// shots into one (no use for stop motion, and the ISO up/down buttons would step into them), and Sony's brackets.
    /// </summary>
    public static bool SkipChoice(string gpName, string choice) =>
        (gpName == "iso" && choice.Contains("Multi Frame", StringComparison.OrdinalIgnoreCase))
        // Sony lists ~120 exposure / WB / DRO / focus brackets as drive modes; each shot saves several files.
        || (gpName == "capturemode" && choice.Contains("Bracket", StringComparison.OrdinalIgnoreCase));

    /// <summary>True for combinations that save two files ("RAW + L").</summary>
    public static bool IsCombo(string gpQuality) => gpQuality.Contains('+');

    // ---------------------------------------------------------------- drive / focus / metering / mode

    public static readonly Mapper DriveMode = Dict(new(StringComparer.OrdinalIgnoreCase)
    {
        ["Single"] = "Single shooting",
        ["Single Shot"] = "Single shooting",
        ["Self Timer 10 Sec."] = "Self-timer: 10 sec",
        ["Self Timer 2 Sec."] = "Self-timer: 2 sec",
        ["Continuous"] = "Continuous shooting",
        ["Continuous high speed"] = "High-speed continuous",
        ["Continuous low speed"] = "Low-speed continuous",
        ["Single: Silent shooting"] = "Single: Silent shooting",
        ["Single silent"] = "Single: Silent shooting",
        ["Silent single"] = "Silent single shooting",
        ["Timer 10 sec"] = "Self-timer: 10 sec",
        ["Timer 2 sec"] = "Self-timer: 2 sec",
        ["Continuous timer"] = "Self-timer: Continuous",
        ["Super high speed continuous shooting"] = "14fps super high speed",
    });

    public static readonly Mapper AfMode = Dict(new(StringComparer.OrdinalIgnoreCase)
    {
        ["One Shot"] = "One-Shot AF",
        ["AI Focus"] = "AI Focus AF",
        ["AI Servo"] = "AI Servo AF",
        ["Manual"] = "MF",
        ["MF"] = "MF",
    });

    /// <summary>Sony focus modes: "Automatic" is AF-S (single-shot AF) on these bodies.</summary>
    public static readonly Mapper SonyAfMode = gp => gp.Trim() switch
    {
        "Automatic" => new PropertyOption("AF-S", "AF-S"),
        "Manual" => new PropertyOption("MF", "MF"),
        var s => new PropertyOption(s, s),
    };

    public static readonly Mapper MeteringMode = Dict(new(StringComparer.OrdinalIgnoreCase)
    {
        ["Evaluative"] = "Evaluative",
        ["Partial"] = "Partial",
        ["Spot"] = "Spot",
        ["Center-weighted average"] = "Center-weighted average",
        ["Center Weighted Average"] = "Center-weighted average",
    });

    public static readonly Mapper AeMode = Dict(new(StringComparer.OrdinalIgnoreCase)
    {
        ["P"] = "P", ["TV"] = "Tv", ["AV"] = "Av", ["Manual"] = "M", ["Bulb"] = "Bulb", ["A_DEP"] = "A-DEP", ["DEP"] = "DEP",
        ["Custom"] = "Custom", ["Lock"] = "Lock", ["Green"] = "Green (auto)", ["Night Portrait"] = "Night portrait",
        ["Sports"] = "Sports", ["Portrait"] = "Portrait", ["Landscape"] = "Landscape", ["Closeup"] = "Close-up",
        ["Close-up"] = "Close-up", ["Flash Off"] = "Flash off", ["Creative Auto"] = "Creative auto", ["Movie"] = "Movie",
        ["Scene Intelligent Auto"] = "Scene intelligent auto", ["SCN"] = "SCN", ["Creative filters"] = "Creative filters",
        ["Fv"] = "Fv",
    });

    public static PropertyOption Toggle(string gp) =>
        gp == "1" ? new PropertyOption("1", "On") : gp == "0" ? new PropertyOption("0", "Off") : new PropertyOption(gp, gp);

    // ---------------------------------------------------------------- property table

    /// <summary>One exposed property. GpNames are alternatives (first one the camera has wins).</summary>
    public sealed record Def(string Id, string Label, string Group, string[] GpNames, Mapper Map, bool ReadOnly = false);

    public static readonly Def[] Known =
    [
        new(PropIds.Iso, "ISO", PropertyGroups.Exposure, ["iso", "isospeed"], Iso),
        new(PropIds.Aperture, "Aperture", PropertyGroups.Exposure, ["aperture", "f-number"], Aperture),
        new(PropIds.Shutter, "Shutter speed", PropertyGroups.Exposure, ["shutterspeed", "shutterspeed2"], Shutter),
        new(PropIds.ExposureComp, "Exposure comp.", PropertyGroups.Exposure, ["exposurecompensation"], ExposureComp),
        new(PropIds.MeteringMode, "Metering", PropertyGroups.Exposure, ["meteringmode", "exposuremetermode"], MeteringMode),
        new(PropIds.WhiteBalance, "White balance", PropertyGroups.Image, ["whitebalance"], WhiteBalance),
        new(PropIds.ColorTemp, "Color temperature", PropertyGroups.Image, ["colortemperature"], ColorTemp),
        new(PropIds.Quality, "Image quality", PropertyGroups.Image, ["imageformat", "imagequality"], Quality),
        new(PropIds.PictureStyle, "Picture style", PropertyGroups.Image, ["picturestyle"], PictureStyle),
        new(PropIds.AfMode, "Focus mode", PropertyGroups.Focus, ["focusmode"], AfMode),
        new(PropIds.DriveMode, "Drive mode", PropertyGroups.Drive, ["drivemode", "capturemode"], DriveMode),
        new(PropIds.AeMode, "Shooting mode", PropertyGroups.Other, ["autoexposuremode", "expprogram"], AeMode, ReadOnly: true),
        new(PropIds.BatteryLevel, "Battery", PropertyGroups.Other, ["batterylevel"], Identity, ReadOnly: true),
        new(PropIds.AvailableShots, "Shots left", PropertyGroups.Other, ["availableshots", "d249"], Identity, ReadOnly: true),
        new("lensName", "Lens", PropertyGroups.Other, ["lensname"], Identity, ReadOnly: true),
        // Useful extras, exposed under their gphoto2 names.
        new("aeb", "Exposure bracketing", PropertyGroups.Exposure, ["aeb"], Identity),
        new("colorspace", "Color space", PropertyGroups.Image, ["colorspace"], Identity),
        new("aspectratio", "Aspect ratio", PropertyGroups.Image, ["aspectratio"], Identity),
        new("highisonr", "High ISO noise reduction", PropertyGroups.Image, ["highisonr"], Identity),
        new("alomode", "Auto Lighting Optimizer", PropertyGroups.Image, ["alomode"], Identity),
        new("dro", "D-Range Optimizer", PropertyGroups.Image, ["dro"], Identity),
        new("whitebalanceadjusta", "WB shift (A/B)", PropertyGroups.Image, ["whitebalanceadjusta"], Identity),
        new("whitebalanceadjustb", "WB shift (G/M)", PropertyGroups.Image, ["whitebalanceadjustb"], Identity),
        new("afmethod", "AF method", PropertyGroups.Focus, ["afmethod"], Identity),
        new("continuousaf", "Continuous AF", PropertyGroups.Focus, ["continuousaf"], Identity),
        new("liveviewsize", "Live view size", PropertyGroups.Other, ["liveviewsize"], Identity),
        new("cameramodel", "Camera model", PropertyGroups.Other, ["cameramodel"], Identity, ReadOnly: true),
        new("deviceversion", "Firmware", PropertyGroups.Other, ["deviceversion"], Identity, ReadOnly: true),
        new("serialnumber", "Serial number", PropertyGroups.Other, ["eosserialnumber", "serialnumber"], Identity, ReadOnly: true),
    ];

    /// <summary>gphoto2 names that are consumed by the table above or must never be shown (actions, duplicates).</summary>
    public static readonly HashSet<string> Hidden = new(StringComparer.Ordinal)
    {
        "imageformatsd", "imageformatcf", "imageformatexthd", "autoexposuremodedial", "storageid", "bracketmode",
        "movieservoaf", "zoomspeed", "pcsaveimgsize", "pcsaveimgformat", "zoom", "focalposition", "whitebalancexa", "whitebalancexb", "focusarea", "capturetarget", "capture",
        "remotemode", "eventmode", "testolc", "output", "evfmode", "movierecordtarget", "customfuncex", "focusinfo",
        "viewfinder", "eoszoom", "eoszoomposition", "manualfocusdrive", "autofocusdrive", "cancelautofocus",
    };

    /// <summary>Config sections whose other radio/menu/toggle/range widgets are exposed generically (other cameras).</summary>
    public static string? GroupForSection(string section) => section switch
    {
        "imgsettings" => PropertyGroups.Image,
        "capturesettings" => PropertyGroups.Other,
        _ => null,
    };
}
