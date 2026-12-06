using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Sdcb.LibRaw;
using Sdcb.LibRaw.Natives;
using SkiaSharp;

namespace MrowBridge.Imaging;

/// <summary>
/// Full-resolution RAW development for export (CLI mode, no camera server):
///   MrowBridge.exe --develop-raw &lt;in&gt; &lt;out.jpg&gt; [--quality N] [--sharpen A] [--no-libraw] [--no-match]
/// Prints one JSON line to stdout: {"ok":true,"source":"raw"|"embedded","width":W,"height":H,"ms":T[,"rawError":"…"]}
/// or {"ok":false,"error":"…"} (exit code 1). Logs go to stderr.
///
/// LibRaw demosaics the sensor data with the camera's white balance into sRGB. Its plain output looks flatter than
/// the camera's JPEG (no picture style), and the app's previews, onion skins and deflicker stats all come from that
/// JPEG, so each channel's tones are then matched to the camera's embedded JPEG (histogram matching). The geometry
/// also follows the embedded JPEG (sensor orientation plus its EXIF orientation, if any), so the developed image
/// lines up with the preview, and a light unsharp mask stands in for the camera's sharpening. If LibRaw fails, the
/// largest embedded JPEG is written as is.
/// </summary>
public static class RawDevelop
{
    public const int DefaultQuality = 95;
    public const float DefaultSharpen = 0.6f;
    private const float SharpenSigma = 0.8f;

    public static int RunCommandLine(string[] args)
    {
        string? input = null, output = null;
        var quality = DefaultQuality;
        var useLibRaw = true;
        var match = true;
        var sharpen = DefaultSharpen;
        for (var i = 1; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--quality" when i + 1 < args.Length:
                    quality = Math.Clamp(int.Parse(args[++i], CultureInfo.InvariantCulture), 1, 100);
                    break;
                case "--no-libraw":
                    useLibRaw = false;
                    break;
                case "--no-match":
                    match = false;
                    break;
                case "--sharpen" when i + 1 < args.Length:
                    sharpen = Math.Clamp(float.Parse(args[++i], CultureInfo.InvariantCulture), 0f, 4f);
                    break;
                default:
                    if (input == null) input = args[i];
                    else if (output == null) output = args[i];
                    else Log.Warn($"ignoring unknown argument '{args[i]}'");
                    break;
            }
        }
        if (input == null || output == null) return Reply(new { ok = false, error = "usage: --develop-raw <in> <out.jpg>" }, 2);

        var sw = Stopwatch.StartNew();
        byte[] bytes;
        try
        {
            bytes = File.ReadAllBytes(input);
        }
        catch (Exception ex)
        {
            return Reply(new { ok = false, error = $"Couldn't read {input}: {ex.Message}" }, 1);
        }

        string? rawError = null;
        if (useLibRaw)
        {
            try
            {
                var (w, h) = Develop(bytes, output, quality, match, sharpen);
                return Reply(new { ok = true, source = "raw", width = w, height = h, ms = sw.ElapsedMilliseconds }, 0);
            }
            catch (Exception ex)
            {
                // DllNotFoundException, unsupported camera, corrupt file…: fall back to the camera's own JPEG.
                // Type initializers wrap the useful part (e.g. the DLL that failed to load).
                var root = ex.GetBaseException();
                rawError = root is LibRawException le ? $"LibRaw: {le.Message}" : root.Message;
                Log.Warn($"develop-raw: LibRaw failed for {input}: {ex}");
            }
        }
        else rawError = "LibRaw disabled (--no-libraw)";

        try
        {
            var range = Jpeg.FindLargestEmbeddedJpeg(bytes, out _, out _) ?? throw new BridgeException("no embedded JPEG");
            var jpeg = bytes.AsSpan(range.Offset, range.Length);
            if (!Jpeg.TryGetSize(jpeg, out var w, out var h)) throw new BridgeException("embedded JPEG is unreadable");
            using (var data = SKData.CreateCopy(jpeg))
            using (var codec = SKCodec.Create(data))
            {
                if (codec != null && IsSwapped(codec.EncodedOrigin)) (w, h) = (h, w);
            }
            WriteAtomic(output, fs => fs.Write(bytes, range.Offset, range.Length));
            return Reply(new { ok = true, source = "embedded", width = w, height = h, ms = sw.ElapsedMilliseconds, rawError }, 0);
        }
        catch (Exception ex)
        {
            return Reply(new { ok = false, error = $"{rawError}; embedded JPEG: {ex.Message}" }, 1);
        }
    }

    private static int Reply(object o, int code)
    {
        var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
        stdout.Write(JsonSerializer.Serialize(o) + "\n");
        return code;
    }

    /// <summary>Develops a RAW file to an 8-bit sRGB JPEG. Returns the written size.</summary>
    public static (int Width, int Height) Develop(byte[] raw, string output, int quality, bool match, float sharpen = DefaultSharpen)
    {
        PreloadNative();
        using var ctx = RawContext.FromBuffer(raw);
        ctx.Unpack();
        var crop = CameraCrop(ctx);
        ctx.DcrawProcess(c =>
        {
            c.UseCameraWb = true;
            c.UseAutoWb = false;
            c.OutputColor = LibRawColorSpace.SRGB;
            // 16 bits so the tone match below doesn't posterize steep parts of the curve.
            c.OutputBps = 16;
            // sRGB transfer curve (LibRaw defaults to BT.709).
            c.Gamma = [1 / 2.4, 12.92, 0, 0, 0, 0];
            // Sensor orientation: the embedded JPEG's own EXIF orientation (if any) is applied below instead, the
            // same way the preview was made, so both line up.
            c.UserFlip = 0;
            // Clip highlights (what the camera does) instead of LibRaw's pinkish unclipped blend.
            c.HighlightMode = 0;
        });
        using var img = ctx.MakeDcrawMemoryImage();
        if (img.Bits != 16 || img.Channels != 3) throw new BridgeException($"unexpected LibRaw output: {img.Channels}ch {img.Bits}-bit");
        var stride = img.Width * 3;
        var px = img.AsSpan<ushort>();
        // The camera's JPEG area inside LibRaw's visible area (e.g. 6000x4000 at 12,12 of 6024x4020 on an EOS 800D).
        var (cx, cy, w, h) = crop is { } c && c.X + c.W <= img.Width && c.Y + c.H <= img.Height ? c : (0, 0, img.Width, img.Height);

        // The camera's JPEG: tone target and orientation.
        var origin = SKEncodedOrigin.TopLeft;
        Luts? luts = null;
        var embedded = Jpeg.FindLargestEmbeddedJpeg(raw, out _, out _);
        if (embedded is { } r)
        {
            using var data = SKData.CreateCopy(raw.AsSpan(r.Offset, r.Length));
            using var codec = SKCodec.Create(data);
            if (codec != null)
            {
                origin = codec.EncodedOrigin;
                if (match) luts = MatchLuts(codec, px, stride, cx, cy, w, h);
            }
        }
        luts ??= Luts.Identity();

        using var bmp = new SKBitmap(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Opaque));
        unsafe
        {
            var dst = (byte*)bmp.GetPixels();
            var lr = luts.R;
            var lg = luts.G;
            var lb = luts.B;
            var d = 0;
            for (var y = 0; y < h; y++)
            {
                var s = (cy + y) * stride + cx * 3;
                for (var x = 0; x < w; x++, s += 3, d += 4)
                {
                    if (luts.Mono)
                    {
                        dst[d] = dst[d + 1] = dst[d + 2] = lr[Luma(px[s], px[s + 1], px[s + 2]) >> Luts.Shift];
                    }
                    else
                    {
                        dst[d] = lr[px[s] >> Luts.Shift];
                        dst[d + 1] = lg[px[s + 1] >> Luts.Shift];
                        dst[d + 2] = lb[px[s + 2] >> Luts.Shift];
                    }
                    dst[d + 3] = 255;
                }
            }
        }

        using var sharp = sharpen > 0 ? Sharpen(bmp, SharpenSigma, sharpen) : null;
        var final = sharp ?? bmp;
        if (origin != SKEncodedOrigin.TopLeft)
        {
            using var oriented = Previews.ApplyOrigin(final, origin);
            Write(oriented, output, quality);
            return (oriented.Width, oriented.Height);
        }
        Write(final, output, quality);
        return (w, h);
    }

    /// <summary>
    /// Unsharp mask: (1 + amount) * image - amount * blurred. Camera JPEGs are sharpened (picture style sharpness);
    /// without it the developed frame looks softer than the preview the animator worked from.
    /// </summary>
    private static SKBitmap Sharpen(SKBitmap src, float sigma, float amount)
    {
        var dst = new SKBitmap(src.Info);
        using var canvas = new SKCanvas(dst);
        using var blur = SKImageFilter.CreateBlur(sigma, sigma, SKShaderTileMode.Clamp);
        using var filter = SKImageFilter.CreateArithmetic(0, 1 + amount, -amount, 0, false, blur, null);
        using var paint = new SKPaint { ImageFilter = filter };
        canvas.DrawBitmap(src, 0, 0, paint);
        canvas.Flush();
        return dst;
    }

    /// <summary>
    /// Crop the camera applies to its own JPEG (Canon makernote sensor info, exposed by LibRaw as raw_inset_crops),
    /// relative to LibRaw's output. Read before processing, while sizes still describe the unrotated frame.
    /// </summary>
    private static (int X, int Y, int W, int H)? CameraCrop(RawContext ctx)
    {
        try
        {
            var s = Marshal.PtrToStructure<LibRawData>(ctx.UnsafeGetHandle()).ImageSizes;
            if (s.RawInsetCrops is not { Length: > 0 }) return null;
            var c = s.RawInsetCrops[0];
            int x = c.CLeft - s.LeftMargin, y = c.CTop - s.TopMargin;
            if (c.CLeft == 0xFFFF || c.CWidth == 0 || c.CHeight == 0 || x < 0 || y < 0) return null;
            if (x + c.CWidth > s.Width || y + c.CHeight > s.Height) return null;
            return (x, y, c.CWidth, c.CHeight);
        }
        catch (Exception ex)
        {
            Log.Warn($"develop-raw: no camera crop: {ex.Message}");
            return null;
        }
    }

    private static int Luma(int r, int g, int b) => (r * 54 + g * 183 + b * 19) >> 8;

    private static bool IsSwapped(SKEncodedOrigin o) =>
        o is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;

    /// <summary>16-bit (quantized to 12) -> 8-bit lookup tables, one per channel.</summary>
    private sealed class Luts
    {
        public const int Shift = 4;
        public const int Size = 65536 >> Shift;
        public byte[] R = new byte[Size], G = new byte[Size], B = new byte[Size];
        /// <summary>The camera JPEG is black and white (Monochrome picture style): develop luma only, through R.</summary>
        public bool Mono;

        public static Luts Identity()
        {
            var l = new Luts();
            for (var i = 0; i < Size; i++) l.R[i] = l.G[i] = l.B[i] = (byte)(i >> (8 - Shift));
            return l;
        }
    }

    /// <summary>
    /// Per-channel histogram matching of the developed image to the camera JPEG. Histograms don't depend on pixel
    /// positions, so a downscaled decode of the JPEG is enough and crop/orientation differences don't matter.
    /// </summary>
    private static Luts? MatchLuts(SKCodec codec, ReadOnlySpan<ushort> px, int stride, int cx, int cy, int w, int h)
    {
        // The smallest decode that still gives a few hundred thousand samples (or the whole thumbnail).
        var size = codec.Info.Size;
        foreach (var scale in new[] { 0.125f, 0.25f, 0.5f })
        {
            var d = codec.GetScaledDimensions(scale);
            if (Math.Max(d.Width, d.Height) < 640) continue;
            size = d;
            break;
        }
        var info = new SKImageInfo(size.Width, size.Height, SKColorType.Rgba8888, SKAlphaType.Opaque);
        using var small = new SKBitmap(info);
        var res = codec.GetPixels(info, small.GetPixels());
        if (res != SKCodecResult.Success && res != SKCodecResult.IncompleteInput) return null;

        var target = new long[3][];
        for (var c = 0; c < 3; c++) target[c] = new long[256];
        long chroma = 0;
        var tpx = small.GetPixelSpan();
        for (var i = 0; i < tpx.Length; i += 4)
        {
            target[0][tpx[i]]++;
            target[1][tpx[i + 1]]++;
            target[2][tpx[i + 2]]++;
            chroma += Math.Abs(tpx[i] - tpx[i + 1]) + Math.Abs(tpx[i + 1] - tpx[i + 2]);
        }
        var count = tpx.Length / 4;
        if (count == 0) return null;
        var mono = chroma < count; // average |R-G|+|G-B| under 1 level

        // Every 3rd pixel of every 3rd row is plenty for a histogram (a 24 MP frame still gives 2.7 M samples).
        var source = new long[3][];
        for (var c = 0; c < 3; c++) source[c] = new long[Luts.Size];
        for (var y = 0; y < h; y += 3)
        for (int x = 0, s = (cy + y) * stride + cx * 3; x < w; x += 3, s += 9)
        {
            if (mono)
            {
                source[0][Luma(px[s], px[s + 1], px[s + 2]) >> Luts.Shift]++;
            }
            else
            {
                source[0][px[s] >> Luts.Shift]++;
                source[1][px[s + 1] >> Luts.Shift]++;
                source[2][px[s + 2] >> Luts.Shift]++;
            }
        }

        var luts = new Luts { Mono = mono };
        if (mono)
        {
            var gray = new long[256];
            for (var v = 0; v < 256; v++) gray[v] = target[0][v] + target[1][v] + target[2][v];
            luts.R = Match(source[0], gray);
        }
        else
        {
            luts.R = Match(source[0], target[0]);
            luts.G = Match(source[1], target[1]);
            luts.B = Match(source[2], target[2]);
        }
        return luts;
    }

    /// <summary>
    /// Maps each source level to the target level at the same cumulative fraction, interpolating inside target bins
    /// so the 8-bit result changes smoothly instead of in steps.
    /// </summary>
    internal static byte[] Match(long[] source, long[] target)
    {
        double sTotal = 0, tTotal = 0;
        foreach (var v in source) sTotal += v;
        foreach (var v in target) tTotal += v;
        var lut = new byte[source.Length];
        if (sTotal == 0 || tTotal == 0)
        {
            for (var i = 0; i < lut.Length; i++) lut[i] = (byte)(i * 256 / lut.Length);
            return lut;
        }

        // Target CDF at the upper edge of each 8-bit level.
        var tCdf = new double[256];
        double acc = 0;
        for (var v = 0; v < 256; v++)
        {
            acc += target[v];
            tCdf[v] = acc / tTotal;
        }

        acc = 0;
        var j = 0;
        double prev = 0;
        for (var i = 0; i < source.Length; i++)
        {
            // Midpoint of this source bin's share of the CDF.
            var f = (acc + source[i] * 0.5) / sTotal;
            acc += source[i];
            while (j < 255 && tCdf[j] < f) j++;
            var lo = j == 0 ? 0 : tCdf[j - 1];
            var span = tCdf[j] - lo;
            var level = j - 0.5 + (span > 0 ? (f - lo) / span : 0.5);
            level = Math.Max(level, prev); // monotonic
            prev = level;
            lut[i] = (byte)Math.Clamp((int)Math.Round(level), 0, 255);
        }
        return lut;
    }

    private static void Write(SKBitmap bmp, string path, int quality)
    {
        using var image = SKImage.FromBitmap(bmp);
        using var data = image.Encode(SKEncodedImageFormat.Jpeg, quality) ?? throw new BridgeException("JPEG encode failed");
        WriteAtomic(path, fs => data.SaveTo(fs));
    }

    private static void WriteAtomic(string path, Action<FileStream> write)
    {
        var dir = Path.GetDirectoryName(Path.GetFullPath(path));
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        var tmp = path + ".tmp";
        using (var fs = File.Create(tmp))
        {
            write(fs);
        }
        File.Move(tmp, path, overwrite: true);
    }

    private static int _preloaded;

    /// <summary>
    /// The packaged app keeps LibRaw and its own jpeg/lcms/zlib DLLs in a libraw/ subfolder, so its zlib1.dll can't
    /// shadow the one libgphoto2 loads next to the exe. Loading raw_r.dll by full path first makes Sdcb.LibRaw's own
    /// loader (which asks for it by name) reuse it, and Windows resolves its dependencies from the same folder.
    /// Dev builds find the DLLs under runtimes/win-x64/native through the deps.json instead.
    /// </summary>
    private static void PreloadNative()
    {
        if (Interlocked.Exchange(ref _preloaded, 1) != 0) return;
        var dll = Path.Combine(AppContext.BaseDirectory, "libraw", "raw_r.dll");
        if (File.Exists(dll) && !NativeLibrary.TryLoad(dll, out _)) Log.Warn($"develop-raw: couldn't load {dll}");
    }
}
