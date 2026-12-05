namespace MrowBridge.Imaging;

/// <summary>Tiny JPEG marker walker: frame size without decoding, and embedded-JPEG extraction from RAW files.</summary>
public static class Jpeg
{
    public static bool IsJpeg(ReadOnlySpan<byte> d) => d.Length > 3 && d[0] == 0xFF && d[1] == 0xD8 && d[2] == 0xFF;

    /// <summary>Reads width/height from the SOF marker. Returns false if not a parsable JPEG.</summary>
    public static bool TryGetSize(ReadOnlySpan<byte> d, out int width, out int height)
    {
        width = height = 0;
        if (!IsJpeg(d)) return false;
        var info = Walk(d, 0, stopAtSof: true);
        if (info == null) return false;
        width = info.Value.Width;
        height = info.Value.Height;
        return width > 0 && height > 0;
    }

    public readonly record struct Range(int Offset, int Length);

    /// <summary>
    /// Scans a RAW file (CR2, CR3, NEF, ARW, DNG…) for embedded baseline/progressive JPEGs and returns the one with
    /// the most pixels. Lossless JPEG (SOF3, used for CR2 raw data) is skipped because it is not a viewable image.
    /// </summary>
    public static Range? FindLargestEmbeddedJpeg(ReadOnlySpan<byte> d, out int width, out int height)
    {
        width = height = 0;
        Range? best = null;
        long bestArea = 0;
        var candidates = 0;
        var pos = 0;
        while (pos < d.Length - 3 && candidates < 256)
        {
            var idx = d[pos..].IndexOf((byte)0xFF);
            if (idx < 0) break;
            var s = pos + idx;
            if (s + 3 >= d.Length) break;
            if (d[s + 1] == 0xD8 && d[s + 2] == 0xFF)
            {
                candidates++;
                var info = Walk(d, s, stopAtSof: false);
                if (info is { } i && i.Viewable && i.End > s)
                {
                    long area = (long)i.Width * i.Height;
                    if (area > bestArea)
                    {
                        bestArea = area;
                        best = new Range(s, i.End - s);
                        width = i.Width;
                        height = i.Height;
                    }
                    // Don't skip past it: the big JPEG may come after a small one embedded in its APP1.
                }
            }
            pos = s + 1;
        }
        return best;
    }

    private readonly record struct WalkInfo(int Width, int Height, bool Viewable, int End);

    private static bool IsSof(byte m) => m is >= 0xC0 and <= 0xCF && m != 0xC4 && m != 0xC8 && m != 0xCC;

    private static WalkInfo? Walk(ReadOnlySpan<byte> d, int start, bool stopAtSof)
    {
        var n = d.Length;
        var pos = start + 2;
        int w = 0, h = 0;
        var viewable = false;
        var sawSof = false;
        for (var segments = 0; segments < 10000; segments++)
        {
            if (pos >= n) return null;
            if (d[pos] != 0xFF) return null;
            while (pos < n && d[pos] == 0xFF) pos++;
            if (pos >= n) return null;
            var m = d[pos++];
            if (m == 0xD8) return null;
            if (m == 0xD9) return sawSof ? new WalkInfo(w, h, viewable, pos) : null;
            if (m is >= 0xD0 and <= 0xD7 or 0x01) continue;
            if (pos + 2 > n) return null;
            var len = (d[pos] << 8) | d[pos + 1];
            if (len < 2) return null;
            var segEnd = pos + len;
            if (segEnd > n) return null;
            if (IsSof(m))
            {
                if (len < 8) return null;
                h = (d[pos + 3] << 8) | d[pos + 4];
                w = (d[pos + 5] << 8) | d[pos + 6];
                viewable = m is 0xC0 or 0xC1 or 0xC2 && w >= 16 && h >= 16;
                sawSof = true;
                if (stopAtSof) return new WalkInfo(w, h, viewable, segEnd);
            }
            pos = segEnd;
            if (m == 0xDA)
            {
                if (!sawSof) return null;
                // Entropy-coded data: FF is followed by 00 (stuffing) or RSTn; anything else is the next marker.
                while (true)
                {
                    var idx = d[pos..].IndexOf((byte)0xFF);
                    if (idx < 0) return null;
                    pos += idx;
                    if (pos + 1 >= n) return null;
                    var next = d[pos + 1];
                    if (next == 0x00 || next is >= 0xD0 and <= 0xD7 || next == 0xFF)
                    {
                        pos += next == 0xFF ? 1 : 2;
                        continue;
                    }
                    break;
                }
            }
        }
        return null;
    }
}
