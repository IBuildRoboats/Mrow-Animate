using SkiaSharp;

namespace MrowBridge.Imaging;

/// <summary>Preview (~1920 px, q85) and thumbnail (~320 px, q80) generation for captures.</summary>
public static class Previews
{
    public const int PreviewLongEdge = 1920;
    public const int PreviewQuality = 85;
    public const int ThumbLongEdge = 320;
    public const int ThumbQuality = 80;

    private static readonly SKSamplingOptions Sampling = new(SKCubicResampler.Mitchell);

    /// <summary>Writes preview + thumb from an in-memory full-size image.</summary>
    public static void WriteFromBitmap(SKBitmap full, string previewPath, string thumbPath)
    {
        using var preview = ResizeLongEdge(full, PreviewLongEdge);
        WriteJpeg(preview ?? full, previewPath, PreviewQuality);
        using var thumb = ResizeLongEdge(preview ?? full, ThumbLongEdge);
        WriteJpeg(thumb ?? preview ?? full, thumbPath, ThumbQuality);
    }

    /// <summary>
    /// Writes preview + thumb from the bytes of an original file (JPEG, or RAW with an embedded JPEG).
    /// Returns the size of the decoded source image (after EXIF orientation), or null if nothing decodable was found.
    /// </summary>
    public static (int Width, int Height)? WriteFromOriginal(ReadOnlySpan<byte> original, string previewPath, string thumbPath)
    {
        ReadOnlySpan<byte> jpeg;
        if (Jpeg.IsJpeg(original))
        {
            jpeg = original;
        }
        else
        {
            var range = Jpeg.FindLargestEmbeddedJpeg(original, out _, out _);
            if (range == null) return null;
            jpeg = original.Slice(range.Value.Offset, range.Value.Length);
        }

        using var bmp = DecodeForPreview(jpeg, PreviewLongEdge, out var fullW, out var fullH);
        if (bmp == null) return null;
        WriteFromBitmap(bmp, previewPath, thumbPath);
        return (fullW, fullH);
    }

    /// <summary>
    /// Decodes a JPEG at the smallest codec scale that is still >= <paramref name="minLongEdge"/>, applying EXIF orientation.
    /// fullW/fullH = oriented size of the full-resolution image.
    /// </summary>
    public static SKBitmap? DecodeForPreview(ReadOnlySpan<byte> jpeg, int minLongEdge, out int fullW, out int fullH)
    {
        fullW = fullH = 0;
        using var data = SKData.CreateCopy(jpeg);
        using var codec = SKCodec.Create(data);
        if (codec == null) return null;

        var info = codec.Info;
        var origin = codec.EncodedOrigin;
        var swap = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
        fullW = swap ? info.Height : info.Width;
        fullH = swap ? info.Width : info.Height;

        // Pick the smallest supported scale whose long edge still covers the target.
        var size = info.Size;
        var longEdge = Math.Max(info.Width, info.Height);
        foreach (var s in new[] { 0.125f, 0.25f, 0.5f })
        {
            if (longEdge * s >= minLongEdge)
            {
                size = codec.GetScaledDimensions(s);
                break;
            }
        }

        var decodeInfo = new SKImageInfo(size.Width, size.Height, SKColorType.Rgba8888, SKAlphaType.Premul);
        var bmp = new SKBitmap(decodeInfo);
        var res = codec.GetPixels(decodeInfo, bmp.GetPixels());
        if (res != SKCodecResult.Success && res != SKCodecResult.IncompleteInput)
        {
            bmp.Dispose();
            return null;
        }
        if (origin == SKEncodedOrigin.TopLeft) return bmp;

        var oriented = ApplyOrigin(bmp, origin);
        bmp.Dispose();
        return oriented;
    }

    internal static SKBitmap ApplyOrigin(SKBitmap src, SKEncodedOrigin origin)
    {
        var swap = origin is SKEncodedOrigin.LeftTop or SKEncodedOrigin.RightTop or SKEncodedOrigin.RightBottom or SKEncodedOrigin.LeftBottom;
        var w = swap ? src.Height : src.Width;
        var h = swap ? src.Width : src.Height;
        var dst = new SKBitmap(new SKImageInfo(w, h, src.ColorType, src.AlphaType));
        using var canvas = new SKCanvas(dst);
        switch (origin)
        {
            case SKEncodedOrigin.TopRight: canvas.Translate(w, 0); canvas.Scale(-1, 1); break;
            case SKEncodedOrigin.BottomRight: canvas.Translate(w, h); canvas.RotateDegrees(180); break;
            case SKEncodedOrigin.BottomLeft: canvas.Translate(0, h); canvas.Scale(1, -1); break;
            case SKEncodedOrigin.LeftTop: canvas.RotateDegrees(90); canvas.Scale(1, -1); break;
            case SKEncodedOrigin.RightTop: canvas.Translate(w, 0); canvas.RotateDegrees(90); break;
            case SKEncodedOrigin.RightBottom: canvas.Translate(w, h); canvas.RotateDegrees(90); canvas.Scale(-1, 1); break;
            case SKEncodedOrigin.LeftBottom: canvas.Translate(0, h); canvas.RotateDegrees(-90); break;
        }
        canvas.DrawBitmap(src, 0, 0);
        canvas.Flush();
        return dst;
    }

    /// <summary>Returns a resized copy with the given long edge, or null if the source is already small enough.</summary>
    public static SKBitmap? ResizeLongEdge(SKBitmap src, int longEdge)
    {
        var current = Math.Max(src.Width, src.Height);
        if (current <= longEdge) return null;
        var scale = (double)longEdge / current;
        var w = Math.Max(1, (int)Math.Round(src.Width * scale));
        var h = Math.Max(1, (int)Math.Round(src.Height * scale));
        // Big downscales: halve with linear first (fast), then finish with a cubic.
        SKBitmap? stage = null;
        var source = src;
        while (source.Width / 2 >= w * 2)
        {
            var next = source.Resize(new SKImageInfo(source.Width / 2, source.Height / 2, source.ColorType, source.AlphaType),
                new SKSamplingOptions(SKFilterMode.Linear, SKMipmapMode.None));
            stage?.Dispose();
            stage = next;
            source = next;
        }
        var result = source.Resize(new SKImageInfo(w, h, source.ColorType, source.AlphaType), Sampling);
        stage?.Dispose();
        return result;
    }

    public static void WriteJpeg(SKBitmap bmp, string path, int quality)
    {
        var dir = Path.GetDirectoryName(path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        using var image = SKImage.FromBitmap(bmp);
        using var data = image.Encode(SKEncodedImageFormat.Jpeg, quality)
            ?? throw new BridgeException($"JPEG encode failed for {path}");
        var tmp = path + ".tmp";
        using (var fs = File.Create(tmp))
        {
            data.SaveTo(fs);
        }
        File.Move(tmp, path, overwrite: true);
    }

    public static byte[] EncodeJpeg(SKBitmap bmp, int quality)
    {
        using var image = SKImage.FromBitmap(bmp);
        using var data = image.Encode(SKEncodedImageFormat.Jpeg, quality) ?? throw new BridgeException("JPEG encode failed");
        return data.ToArray();
    }
}
