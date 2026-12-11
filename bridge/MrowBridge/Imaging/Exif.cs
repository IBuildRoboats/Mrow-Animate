using System.Buffers.Binary;
using System.Text;

namespace MrowBridge.Imaging;

/// <summary>Minimal EXIF reader for JPEG and TIFF-based RAW files (ARW, NEF, CR2, DNG).</summary>
public static class Exif
{
    private const ushort TagExifIfd = 0x8769;
    private const ushort TagLensModel = 0xA434;

    /// <summary>The EXIF LensModel string ("FE 28-60mm F4-5.6"), or null when the file has none.</summary>
    public static string? LensModel(ReadOnlySpan<byte> file)
    {
        try
        {
            var tiff = FindTiff(file);
            if (tiff < 0) return null;
            var t = file[tiff..];
            bool le;
            if (t.Length < 8) return null;
            if (t[0] == 'I' && t[1] == 'I') le = true;
            else if (t[0] == 'M' && t[1] == 'M') le = false;
            else return null;
            var ifd0 = (int)U32(t, 4, le);
            var exifIfd = FindEntry(t, ifd0, TagExifIfd, le) is { } e ? (int)U32(t, e + 8, le) : -1;
            var lens = exifIfd > 0 ? FindEntry(t, exifIfd, TagLensModel, le) : null;
            lens ??= FindEntry(t, ifd0, TagLensModel, le);
            if (lens is not { } l) return null;
            var count = (int)U32(t, l + 4, le);
            if (count <= 0 || count > 256) return null;
            var at = count <= 4 ? l + 8 : (int)U32(t, l + 8, le);
            if (at < 0 || at + count > t.Length) return null;
            var s = Encoding.ASCII.GetString(t.Slice(at, count)).TrimEnd('\0', ' ').Trim();
            return s.Length > 0 && s != "----" ? s : null;
        }
        catch (Exception)
        {
            return null;
        }
    }

    /// <summary>Offset of the TIFF header: 0 for a TIFF-based file, inside APP1 "Exif" for a JPEG, -1 if none.</summary>
    private static int FindTiff(ReadOnlySpan<byte> f)
    {
        if (f.Length >= 4 && ((f[0] == 'I' && f[1] == 'I' && f[2] == 42 && f[3] == 0) || (f[0] == 'M' && f[1] == 'M' && f[2] == 0 && f[3] == 42)))
            return 0;
        if (f.Length < 4 || f[0] != 0xFF || f[1] != 0xD8) return -1;
        var pos = 2;
        while (pos + 4 <= f.Length && f[pos] == 0xFF)
        {
            var marker = f[pos + 1];
            if (marker == 0xDA || marker == 0xD9) break; // start of scan / end of image
            var len = BinaryPrimitives.ReadUInt16BigEndian(f.Slice(pos + 2, 2));
            if (len < 2) break;
            if (marker == 0xE1 && pos + 10 <= f.Length && f.Slice(pos + 4, 6).SequenceEqual("Exif\0\0"u8)) return pos + 10;
            pos += 2 + len;
        }
        return -1;
    }

    /// <summary>Offset (within the TIFF block) of the 12-byte IFD entry with <paramref name="tag"/>, or null.</summary>
    private static int? FindEntry(ReadOnlySpan<byte> t, int ifd, ushort tag, bool le)
    {
        if (ifd <= 0 || ifd + 2 > t.Length) return null;
        var n = U16(t, ifd, le);
        for (var i = 0; i < n; i++)
        {
            var e = ifd + 2 + i * 12;
            if (e + 12 > t.Length) return null;
            if (U16(t, e, le) == tag) return e;
        }
        return null;
    }

    private static ushort U16(ReadOnlySpan<byte> t, int at, bool le) =>
        le ? BinaryPrimitives.ReadUInt16LittleEndian(t.Slice(at, 2)) : BinaryPrimitives.ReadUInt16BigEndian(t.Slice(at, 2));

    private static uint U32(ReadOnlySpan<byte> t, int at, bool le) =>
        le ? BinaryPrimitives.ReadUInt32LittleEndian(t.Slice(at, 4)) : BinaryPrimitives.ReadUInt32BigEndian(t.Slice(at, 4));
}
