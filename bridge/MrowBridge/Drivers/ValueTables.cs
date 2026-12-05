using System.Globalization;

namespace MrowBridge.Drivers;

/// <summary>
/// A code ↔ (value, label) table. Values are the strings that go over the wire; they are kept
/// semantic ("100", "8", "1/125", "Daylight") so presets carry over between cameras and drivers.
/// Codes that have no table entry are exposed as "#0x..." so they still round-trip.
/// </summary>
public sealed class ValueTable
{
    private readonly Dictionary<uint, PropertyOption> _byCode = [];
    private readonly Dictionary<string, uint> _byValue = new(StringComparer.Ordinal);
    private readonly List<(uint Code, PropertyOption Option)> _ordered = [];

    /// <param name="entries">(code, label, half) — half = half-stop variant (value gets the raw code if its label repeats).</param>
    /// <param name="valueOf">label → value (default: label itself).</param>
    public ValueTable(IEnumerable<(uint Code, string Label, bool Half)> entries, Func<string, string>? valueOf = null)
    {
        var list = entries.ToList();
        // Non-half entries claim semantic values first so the 1/3-stop variant wins on duplicates.
        foreach (var (code, label, half) in list.Where(e => !e.Half).Concat(list.Where(e => e.Half)))
        {
            var value = valueOf?.Invoke(label) ?? label;
            var shownLabel = label;
            if (_byValue.ContainsKey(value))
            {
                value = RawValue(code);
                shownLabel = half ? $"{label} (½)" : $"{label} ({RawValue(code)})";
            }
            var opt = new PropertyOption(value, shownLabel);
            _byCode[code] = opt;
            _byValue[value] = code;
        }
        foreach (var (code, _, _) in list) _ordered.Add((code, _byCode[code]));
    }

    public static ValueTable Simple(params (uint Code, string Label)[] entries) =>
        new(entries.Select(e => (e.Code, e.Label, false)));

    public static string RawValue(uint code) => "#0x" + code.ToString("X", CultureInfo.InvariantCulture);

    public IEnumerable<(uint Code, PropertyOption Option)> Entries => _ordered;

    public PropertyOption ToOption(uint code) =>
        _byCode.TryGetValue(code, out var o) ? o : new PropertyOption(RawValue(code), RawValue(code));

    public bool TryGetCode(string value, out uint code)
    {
        if (_byValue.TryGetValue(value, out code)) return true;
        return TryParseRaw(value, out code);
    }

    public static bool TryParseRaw(string value, out uint code)
    {
        code = 0;
        if (value.StartsWith("#0x", StringComparison.OrdinalIgnoreCase))
            return uint.TryParse(value.AsSpan(3), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out code);
        return false;
    }
}

/// <summary>
/// Exposure tables in Canon EDSDK encoding (the de-facto APEX-like 1/8-stop codes, documented in the EDSDK API reference).
/// Shared by the simulator so both drivers expose identical value strings.
/// </summary>
public static class ExposureTables
{
    private static bool IsHalf(uint code) => (code & 7) == 4;

    public static readonly ValueTable Iso = ValueTable.Simple(
        (0x00, "Auto"), (0x28, "6"), (0x30, "12"), (0x38, "25"), (0x40, "50"), (0x43, "64"), (0x45, "80"),
        (0x48, "100"), (0x4B, "125"), (0x4D, "160"), (0x50, "200"), (0x53, "250"), (0x55, "320"),
        (0x58, "400"), (0x5B, "500"), (0x5D, "640"), (0x60, "800"), (0x63, "1000"), (0x65, "1250"),
        (0x68, "1600"), (0x6B, "2000"), (0x6D, "2500"), (0x70, "3200"), (0x73, "4000"), (0x75, "5000"),
        (0x78, "6400"), (0x7B, "8000"), (0x7D, "10000"), (0x80, "12800"), (0x83, "16000"), (0x85, "20000"),
        (0x88, "25600"), (0x8B, "32000"), (0x8D, "40000"), (0x90, "51200"), (0x93, "64000"), (0x95, "80000"),
        (0x98, "102400"), (0xA0, "204800"), (0xA8, "409600"), (0xB0, "819200"));

    private static readonly (uint, string)[] AvRaw =
    [
        (0x08, "1"), (0x0B, "1.1"), (0x0C, "1.2"), (0x0D, "1.2"), (0x10, "1.4"), (0x13, "1.6"), (0x14, "1.8"), (0x15, "1.8"),
        (0x18, "2"), (0x1B, "2.2"), (0x1C, "2.5"), (0x1D, "2.5"), (0x20, "2.8"), (0x23, "3.2"), (0x24, "3.5"), (0x25, "3.5"),
        (0x28, "4"), (0x2B, "4.5"), (0x2C, "4.5"), (0x2D, "5"), (0x30, "5.6"), (0x33, "6.3"), (0x34, "6.7"), (0x35, "7.1"),
        (0x38, "8"), (0x3B, "9"), (0x3C, "9.5"), (0x3D, "10"), (0x40, "11"), (0x43, "13"), (0x44, "13"), (0x45, "14"),
        (0x48, "16"), (0x4B, "18"), (0x4C, "19"), (0x4D, "20"), (0x50, "22"), (0x53, "25"), (0x54, "27"), (0x55, "29"),
        (0x58, "32"), (0x5B, "36"), (0x5C, "38"), (0x5D, "40"), (0x60, "45"), (0x63, "51"), (0x64, "54"), (0x65, "57"),
        (0x68, "64"), (0x6B, "72"), (0x6C, "76"), (0x6D, "80"), (0x70, "91"),
    ];

    /// <summary>Aperture: value "8", label "f/8".</summary>
    public static readonly ValueTable Aperture = new(AvRaw.Select(e => (e.Item1, "f/" + e.Item2, IsHalf(e.Item1))),
        label => label[2..]);

    private static readonly (uint, string)[] TvRaw =
    [
        (0x0C, "Bulb"), (0x10, "30\""), (0x13, "25\""), (0x14, "20\""), (0x15, "20\""), (0x18, "15\""), (0x1B, "13\""),
        (0x1C, "10\""), (0x1D, "10\""), (0x20, "8\""), (0x23, "6\""), (0x24, "6\""), (0x25, "5\""), (0x28, "4\""),
        (0x2B, "3.2\""), (0x2C, "3\""), (0x2D, "2.5\""), (0x30, "2\""), (0x33, "1.6\""), (0x34, "1.5\""), (0x35, "1.3\""),
        (0x38, "1\""), (0x3B, "0.8\""), (0x3C, "0.7\""), (0x3D, "0.6\""), (0x40, "0.5\""), (0x43, "0.4\""), (0x44, "0.3\""),
        (0x45, "0.3\""), (0x48, "1/4"), (0x4B, "1/5"), (0x4C, "1/6"), (0x4D, "1/6"), (0x50, "1/8"), (0x53, "1/10"),
        (0x54, "1/10"), (0x55, "1/13"), (0x58, "1/15"), (0x5B, "1/20"), (0x5C, "1/20"), (0x5D, "1/25"), (0x60, "1/30"),
        (0x63, "1/40"), (0x64, "1/45"), (0x65, "1/50"), (0x68, "1/60"), (0x6B, "1/80"), (0x6C, "1/90"), (0x6D, "1/100"),
        (0x70, "1/125"), (0x73, "1/160"), (0x74, "1/180"), (0x75, "1/200"), (0x78, "1/250"), (0x7B, "1/320"),
        (0x7C, "1/350"), (0x7D, "1/400"), (0x80, "1/500"), (0x83, "1/640"), (0x84, "1/750"), (0x85, "1/800"),
        (0x88, "1/1000"), (0x8B, "1/1250"), (0x8C, "1/1500"), (0x8D, "1/1600"), (0x90, "1/2000"), (0x93, "1/2500"),
        (0x94, "1/3000"), (0x95, "1/3200"), (0x98, "1/4000"), (0x9B, "1/5000"), (0x9C, "1/6000"), (0x9D, "1/6400"),
        (0xA0, "1/8000"), (0xA3, "1/10000"), (0xA5, "1/12800"), (0xA8, "1/16000"),
    ];

    /// <summary>Shutter: values like "1/125", "0.5\"", "2\"", "Bulb".</summary>
    public static readonly ValueTable Shutter = new(TvRaw.Select(e => (e.Item1, e.Item2, IsHalf(e.Item1) && e.Item1 != 0x0C)));

    /// <summary>Exposure compensation: Canon encodes a signed byte in 1/8 stops (3 = 1/3, 4 = 1/2, 5 = 2/3).</summary>
    public static readonly ValueTable ExposureComp = BuildExposureComp();

    private static ValueTable BuildExposureComp()
    {
        // -5..+5 stops in 1/8 units: whole stops plus the 3/8 (1/3), 4/8 (1/2) and 5/8 (2/3) fractions.
        var entries = new List<(uint, string, bool)>();
        for (var e = -40; e <= 40; e++)
        {
            var rem = Math.Abs(e) % 8;
            if (rem is not (0 or 3 or 4 or 5)) continue;
            entries.Add(((uint)(byte)(sbyte)e, FormatComp(e), rem == 4));
        }
        entries.Reverse(); // + first, like a camera menu
        return new ValueTable(entries);
    }

    private static string FormatComp(int eighths)
    {
        if (eighths == 0) return "0";
        var sign = eighths > 0 ? "+" : "-";
        var abs = Math.Abs(eighths);
        var whole = abs / 8;
        var frac = (abs % 8) switch { 3 => "1/3", 4 => "1/2", 5 => "2/3", _ => "" };
        if (whole == 0) return sign + frac;
        return frac.Length == 0 ? $"{sign}{whole}" : $"{sign}{whole} {frac}";
    }

    /// <summary>Seconds for a shutter value ("1/125" → 0.008, "2\"" → 2). Null for Bulb / unknown.</summary>
    public static double? ShutterSeconds(string value)
    {
        var v = value.Trim();
        if (v.StartsWith("1/", StringComparison.Ordinal) &&
            double.TryParse(v[2..], NumberStyles.Float, CultureInfo.InvariantCulture, out var den) && den > 0)
            return 1.0 / den;
        if (v.EndsWith('"') && double.TryParse(v[..^1], NumberStyles.Float, CultureInfo.InvariantCulture, out var s))
            return s;
        return null;
    }

    public static double? FNumber(string value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var f) && f > 0 ? f : null;

    public static double? IsoNumber(string value) =>
        double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var f) && f > 0 ? f : null;

    /// <summary>Whole and third-stop entries between two values (inclusive), in table order.</summary>
    public static List<PropertyOption> Range(ValueTable table, string from, string to)
    {
        var list = new List<PropertyOption>();
        var inRange = false;
        foreach (var (code, opt) in table.Entries)
        {
            if (opt.Value == from) inRange = true;
            if (inRange && !opt.Value.StartsWith('#') && !IsHalf(code)) list.Add(opt);
            if (opt.Value == to) break;
        }
        return list;
    }
}
