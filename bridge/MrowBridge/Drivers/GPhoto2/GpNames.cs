namespace MrowBridge.Drivers.GPhoto2;

internal static class GpNames
{
    /// <summary>"Sony:Alpha-A7 IV (PC Control)" → "Sony Alpha-A7 IV"; "Canon EOS 800D" stays.</summary>
    public static string DisplayName(string model)
    {
        var s = model.Replace(':', ' ').Trim();
        foreach (var suffix in new[] { " (PC Control)", " (Control)", " (MTP mode)", " (MTP)", " (PTP mode)", " (PTP)" })
            if (s.EndsWith(suffix, StringComparison.OrdinalIgnoreCase)) s = s[..^suffix.Length];
        return s;
    }
}
