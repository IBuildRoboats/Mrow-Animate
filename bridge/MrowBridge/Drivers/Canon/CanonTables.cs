using System.Globalization;

namespace MrowBridge.Drivers.Canon;

/// <summary>Canon EDSDK value tables (from the EDSDK API reference, "Properties" chapter).</summary>
internal static class CanonTables
{
    public static readonly ValueTable WhiteBalance = new(new (uint, string, bool)[]
    {
        (0, "Auto", false),
        (23, "Auto (white priority)", false),
        (1, "Daylight", false),
        (8, "Shade", false),
        (2, "Cloudy", false),
        (3, "Tungsten", false),
        (4, "Fluorescent", false),
        (5, "Flash", false),
        (9, "Kelvin", false),
        (6, "Custom", false),
        (15, "Custom 2", false),
        (16, "Custom 3", false),
        (17, "Custom 4", false),
        (18, "Custom 5", false),
        (10, "PC-1", false),
        (11, "PC-2", false),
        (12, "PC-3", false),
        (20, "PC-4", false),
        (21, "PC-5", false),
        (unchecked((uint)-1), "Click", false),
        (unchecked((uint)-2), "Pasted", false),
    });

    public static readonly ValueTable PictureStyle = ValueTable.Simple(
        (0x87, "Auto"), (0x81, "Standard"), (0x82, "Portrait"), (0x83, "Landscape"), (0x88, "Fine Detail"),
        (0x84, "Neutral"), (0x85, "Faithful"), (0x86, "Monochrome"),
        (0x21, "User Def. 1"), (0x22, "User Def. 2"), (0x23, "User Def. 3"),
        (0x41, "PC 1"), (0x42, "PC 2"), (0x43, "PC 3"));

    public static readonly ValueTable DriveMode = ValueTable.Simple(
        (0x00, "Single shooting"), (0x01, "Continuous shooting"), (0x02, "Video"), (0x03, "Not used"),
        (0x04, "High-speed continuous"), (0x05, "Low-speed continuous"), (0x06, "Single: Silent shooting"),
        (0x07, "Self-timer: Continuous"), (0x10, "Self-timer: 10 sec"), (0x11, "Self-timer: 2 sec"),
        (0x12, "14fps super high speed"), (0x13, "Silent single shooting"), (0x14, "Silent continuous shooting"),
        (0x15, "Silent HS continuous"), (0x16, "Silent LS continuous"));

    public static readonly ValueTable AfMode = ValueTable.Simple(
        (0, "One-Shot AF"), (1, "AI Servo AF"), (2, "AI Focus AF"), (3, "MF"), (0xFFFFFFFF, "n/a"));

    public static readonly ValueTable MeteringMode = ValueTable.Simple(
        (3, "Evaluative"), (4, "Partial"), (1, "Spot"), (5, "Center-weighted average"), (0xFFFFFFFF, "n/a"));

    public static readonly ValueTable AeMode = ValueTable.Simple(
        (0, "P"), (1, "Tv"), (2, "Av"), (3, "M"), (4, "Bulb"), (5, "A-DEP"), (6, "DEP"), (7, "Custom"), (8, "Lock"),
        (9, "Green (auto)"), (10, "Night portrait"), (11, "Sports"), (12, "Portrait"), (13, "Landscape"),
        (14, "Close-up"), (15, "Flash off"), (19, "Creative auto"), (20, "Movie"), (21, "Photo in movie"),
        (22, "Scene intelligent auto"), (25, "SCN"), (29, "Creative filters"), (55, "Fv"), (0xFFFFFFFF, "Unknown"));

    // ---------------------------------------------------------------- image quality

    // Single-format codes (second image = none: low 16 bits 0xFF0F) and common RAW+JPEG combinations.
    // Encoding: [size1:8][format1:8][size2:8][format2:8]; format nibbles: 0x1x JPEG (x: 2 normal, 3 fine),
    // 0x64 RAW, 0x63 C-RAW; size: 0 L, 1 M, 2 S, 5 M1, 6 M2, 0x0E S1, 0x0F S2, 0x10 S3.
    private static readonly (uint Code, string Value, string Label)[] QualityKnown =
    [
        (0x0064FF0F, "RAW", "RAW"),
        (0x0063FF0F, "CRAW", "C-RAW"),
        (0x0164FF0F, "MRAW", "M-RAW"),
        (0x0264FF0F, "SRAW", "S-RAW"),
        (0x0013FF0F, "JPEG_L_FINE", "JPEG Large Fine"),
        (0x0012FF0F, "JPEG_L_NORMAL", "JPEG Large Normal"),
        (0x0113FF0F, "JPEG_M_FINE", "JPEG Medium Fine"),
        (0x0112FF0F, "JPEG_M_NORMAL", "JPEG Medium Normal"),
        (0x0513FF0F, "JPEG_M1_FINE", "JPEG Medium 1 Fine"),
        (0x0512FF0F, "JPEG_M1_NORMAL", "JPEG Medium 1 Normal"),
        (0x0613FF0F, "JPEG_M2_FINE", "JPEG Medium 2 Fine"),
        (0x0612FF0F, "JPEG_M2_NORMAL", "JPEG Medium 2 Normal"),
        (0x0213FF0F, "JPEG_S_FINE", "JPEG Small Fine"),
        (0x0212FF0F, "JPEG_S_NORMAL", "JPEG Small Normal"),
        (0x0E13FF0F, "JPEG_S1_FINE", "JPEG Small 1 Fine"),
        (0x0E12FF0F, "JPEG_S1_NORMAL", "JPEG Small 1 Normal"),
        (0x0F13FF0F, "JPEG_S2_FINE", "JPEG Small 2 Fine"),
        (0x0F12FF0F, "JPEG_S2_NORMAL", "JPEG Small 2 Normal"),
        (0x1013FF0F, "JPEG_S3_FINE", "JPEG Small 3"),
    ];

    private static readonly Dictionary<uint, PropertyOption> QualityByCode =
        QualityKnown.ToDictionary(q => q.Code, q => new PropertyOption(q.Value, q.Label));

    private static readonly Dictionary<string, uint> QualityByValue =
        QualityKnown.ToDictionary(q => q.Value, q => q.Code, StringComparer.Ordinal);

    /// <summary>True when the code saves exactly one file (the project rule: one capture format).</summary>
    public static bool IsSingleFormat(uint code) => (code & 0xFFFF) == 0xFF0F;

    public static PropertyOption QualityOption(uint code)
    {
        if (QualityByCode.TryGetValue(code, out var o)) return o;
        // Generic decode, e.g. RAW + JPEG combinations: "RAW + JPEG Large Fine".
        var first = DescribeImage((code >> 24) & 0xFF, (code >> 16) & 0xFF);
        string label;
        if (IsSingleFormat(code)) label = first ?? ValueTable.RawValue(code);
        else
        {
            var second = DescribeImage((code >> 8) & 0xFF, code & 0xFF);
            label = first != null && second != null ? $"{first} + {second}" : ValueTable.RawValue(code);
        }
        return new PropertyOption(ValueTable.RawValue(code), label);
    }

    public static bool TryQualityCode(string value, out uint code) =>
        QualityByValue.TryGetValue(value, out code) || ValueTable.TryParseRaw(value, out code);

    private static string? DescribeImage(uint size, uint format)
    {
        var sizeName = size switch
        {
            0x00 => "Large", 0x01 => "Medium", 0x02 => "Small", 0x05 => "Medium 1", 0x06 => "Medium 2",
            0x0E => "Small 1", 0x0F => "Small 2", 0x10 => "Small 3", _ => null,
        };
        return format switch
        {
            0x64 => size == 0 ? "RAW" : sizeName != null ? $"{sizeName[0]}-RAW" : "RAW",
            0x63 => "C-RAW",
            0x13 => sizeName != null ? $"JPEG {sizeName} Fine" : "JPEG Fine",
            0x12 => sizeName != null ? $"JPEG {sizeName} Normal" : "JPEG Normal",
            _ => null,
        };
    }

    /// <summary>File extension the camera will use for a quality code (used only as a hint; the real name comes from the camera).</summary>
    public static bool IsRaw(uint code) => ((code >> 16) & 0xFF) is 0x64 or 0x63;

    // ---------------------------------------------------------------- color temperature

    public static List<PropertyOption> ColorTempOptions() =>
        Enumerable.Range(0, 76).Select(i => 2500 + i * 100)
            .Select(k => new PropertyOption(k.ToString(CultureInfo.InvariantCulture), $"{k}K")).ToList();
}
