using SkiaSharp;

namespace MrowBridge.Drivers.Simulated;

/// <summary>Camera state that affects how the simulated scene looks.</summary>
public sealed record SimLook(
    double ExposureGain,   // linear exposure multiplier vs. "correct" (1 = correct)
    double WbRed,          // per-channel white balance multipliers
    double WbBlue,
    double Saturation,     // 0 = monochrome
    double FocusPosition,  // 0 (near) .. FocusRange (far)
    double IsoNoise);      // 0..1 grain strength

/// <summary>
/// Draws a little tabletop stop-motion set: wall with a poster and clock, a lamp, a table top, a focus chart,
/// a moving cat-ish character and a mug in the foreground. Each layer sits at a depth and is blurred by its
/// distance from the focus position, so focus drive has a visible, sharp focal plane.
/// Design space is 1280 x 853; the canvas transform maps it to any output size / zoom crop.
/// </summary>
public static class SimScene
{
    public const float DesignW = 1280f;
    public const float DesignH = 853f;
    public const double FocusRange = 400;
    private const float HorizonY = 520f;

    private static SKImage? _grain;
    private static readonly object GrainGate = new();

    // Depths in focus units (0 = nearest focus distance, 400 = infinity-ish).
    private const double DepthWall = 340, DepthLamp = 290, DepthTable = 205, DepthChart = 190, DepthCat = 180, DepthMug = 60;

    /// <summary>Where autofocus without a point lands (the character's plane).</summary>
    public const double DefaultAfDepth = DepthCat;

    /// <summary>
    /// Depth (focus units) of the frontmost scene layer under a normalized point of the full frame at scene time
    /// <paramref name="t"/> — what a contrast/phase AF frame placed there would lock onto. Rough layout boxes.
    /// </summary>
    public static double DepthAt(double nx, double ny, double t)
    {
        var x = nx * DesignW;
        var y = ny * DesignH;
        // Mug (body, rim and handle), nearest.
        if ((x >= 40 && x <= 230 && y >= 618) || (x >= 205 && x <= 300 && y >= 680 && y <= 800)) return DepthMug;
        // Cat: body, head + ears, tail (follows its walk).
        var (cx, dir) = CatPosition(t);
        var hx = cx + dir * 80;
        if ((x >= cx - 90 && x <= cx + 90 && y >= 480 && y <= 650)
            || (x >= hx - 55 && x <= hx + 55 && y >= 430 && y <= 575)
            || (Math.Min(cx - dir * 160, cx - dir * 60) <= x && x <= Math.Max(cx - dir * 160, cx - dir * 60) && y >= 450 && y <= 590))
            return DepthCat;
        if (x >= 925 && x <= 1085 && y >= 425 && y <= 615) return DepthChart;
        // Lamp: shade, bulb, stem, base.
        if ((x >= 685 && x <= 835 && y >= 165 && y <= 275) || (x >= 745 && x <= 775 && y >= 250 && y <= 520)
            || (x >= 690 && x <= 830 && y >= 505 && y <= 535))
            return DepthLamp;
        if (y >= HorizonY) return DepthTable;
        return DepthWall;
    }

    private static float Sigma(double focus, double depth) => (float)Math.Min(22, Math.Abs(focus - depth) * 0.05);

    /// <summary>
    /// Caches the static, blurred parts of the scene (everything but the character) for live view.
    /// They only change when focus, zoom/crop, output size or the wall clock's minute changes.
    /// </summary>
    public sealed class Cache : IDisposable
    {
        internal SKImage? Background;
        internal SKImage? Foreground;
        internal (int W, int H, NormRect Crop, double Focus, long Minute)? Key;

        public void Dispose()
        {
            Background?.Dispose();
            Foreground?.Dispose();
            Background = Foreground = null;
            Key = null;
        }
    }

    /// <summary>
    /// Renders into <paramref name="canvas"/> of size (w,h). <paramref name="crop"/> is the normalized region of the
    /// full scene to show (1x = whole frame). t = scene time in seconds (drives the character motion).
    /// Pass a <paramref name="cache"/> for repeated (live view) rendering.
    /// </summary>
    public static void Render(SKCanvas canvas, int w, int h, NormRect crop, SimLook look, double t, string stamp, Cache? cache = null)
    {
        var f = look.FocusPosition;
        canvas.Clear(SKColors.Black);

        // Camera "processing": exposure, white balance, saturation — applied to everything drawn inside.
        using (var grade = new SKPaint { ColorFilter = BuildGrade(look) })
        {
            canvas.SaveLayer(grade);
            if (cache != null)
            {
                var key = (w, h, crop, f, DateTime.Now.Ticks / TimeSpan.TicksPerMinute);
                if (cache.Key != key)
                {
                    cache.Dispose();
                    cache.Background = Snapshot(w, h, c =>
                    {
                        MapDesign(c, w, h, crop);
                        DrawBackground(c, f);
                    });
                    cache.Foreground = Snapshot(w, h, c =>
                    {
                        MapDesign(c, w, h, crop);
                        Layer(c, Sigma(f, DepthMug), DrawMug);
                    });
                    cache.Key = key;
                }
                canvas.DrawImage(cache.Background, 0, 0);
                canvas.Save();
                MapDesign(canvas, w, h, crop);
                DrawCatLayer(canvas, f, t);
                canvas.Restore();
                canvas.DrawImage(cache.Foreground, 0, 0);
            }
            else
            {
                canvas.Save();
                MapDesign(canvas, w, h, crop);
                DrawBackground(canvas, f);
                DrawCatLayer(canvas, f, t);
                Layer(canvas, Sigma(f, DepthMug), DrawMug);
                canvas.Restore();
            }
            canvas.Restore();
        }

        // Sensor grain (device space so it stays pixel sized).
        if (look.IsoNoise > 0.01)
        {
            using var shader = SKShader.CreateImage(Grain(), SKShaderTileMode.Repeat, SKShaderTileMode.Repeat,
                SKMatrix.CreateTranslation((float)(t * 977 % 256), (float)(t * 631 % 256)));
            using var p = new SKPaint { Shader = shader, BlendMode = SKBlendMode.Overlay, Color = SKColors.White.WithAlpha((byte)Math.Clamp(look.IsoNoise * 255, 0, 255)) };
            canvas.DrawRect(0, 0, w, h, p);
        }

        // Timestamp overlay (like a slate), scaled with the output size.
        var scale = w / DesignW;
        using var font = new SKFont(SKTypeface.Default, 18 * scale);
        using var tp = new SKPaint { Color = new SKColor(255, 255, 255, 200), IsAntialias = true };
        using var bg = new SKPaint { Color = new SKColor(0, 0, 0, 120) };
        var tw = font.MeasureText(stamp);
        canvas.DrawRect(10 * scale, h - 36 * scale, tw + 16 * scale, 26 * scale, bg);
        canvas.DrawText(stamp, 18 * scale, h - 17 * scale, SKTextAlign.Left, font, tp);
    }

    /// <summary>Maps design space → output, through the crop rect.</summary>
    private static void MapDesign(SKCanvas canvas, int w, int h, NormRect crop)
    {
        canvas.Scale((float)(w / (crop.W * DesignW)), (float)(h / (crop.H * DesignH)));
        canvas.Translate((float)(-crop.X * DesignW), (float)(-crop.Y * DesignH));
    }

    private static void DrawBackground(SKCanvas c, double f)
    {
        Layer(c, Sigma(f, DepthWall), DrawWall);
        Layer(c, Sigma(f, DepthLamp), DrawLamp);
        Layer(c, Sigma(f, DepthTable), DrawTable);
        Layer(c, Sigma(f, DepthChart), DrawChart);
    }

    private static void DrawCatLayer(SKCanvas c, double f, double t)
    {
        // Bound the blur layer to the character's area — it is the only thing redrawn every frame.
        var (x, _) = CatPosition(t);
        var sigma = Sigma(f, DepthCat);
        var pad = 3 * sigma + 10;
        var bounds = new SKRect(x - 260 - pad, 380 - pad, x + 260 + pad, 700 + pad);
        Layer(c, sigma, cc => DrawCat(cc, t), bounds);
    }

    private static SKImage Snapshot(int w, int h, Action<SKCanvas> draw)
    {
        using var surface = SKSurface.Create(new SKImageInfo(w, h, SKColorType.Rgba8888, SKAlphaType.Premul));
        surface.Canvas.Clear(SKColors.Transparent);
        draw(surface.Canvas);
        surface.Canvas.Flush();
        return surface.Snapshot();
    }

    private static void Layer(SKCanvas canvas, float sigma, Action<SKCanvas> draw, SKRect? bounds = null)
    {
        if (sigma < 0.3f)
        {
            draw(canvas);
            return;
        }
        using var blur = SKImageFilter.CreateBlur(sigma, sigma);
        using var p = new SKPaint { ImageFilter = blur };
        if (bounds is { } b) canvas.SaveLayer(b, p);
        else canvas.SaveLayer(p);
        draw(canvas);
        canvas.Restore();
    }

    private static SKColorFilter BuildGrade(SimLook look)
    {
        // sRGB-ish: a linear gain g appears as g^(1/2.2) on encoded values.
        var g = (float)Math.Pow(Math.Clamp(look.ExposureGain, 1.0 / 64, 64), 1 / 2.2);
        var r = g * (float)look.WbRed;
        var gg = g;
        var b = g * (float)look.WbBlue;
        var s = (float)look.Saturation;
        // Saturation matrix (Rec.709 luma weights).
        const float lr = 0.2126f, lg = 0.7152f, lb = 0.0722f;
        float[] sat =
        [
            lr + (1 - lr) * s, lg - lg * s, lb - lb * s,
            lr - lr * s, lg + (1 - lg) * s, lb - lb * s,
            lr - lr * s, lg - lg * s, lb + (1 - lb) * s,
        ];
        var m = new float[20];
        for (var row = 0; row < 3; row++)
        {
            m[row * 5 + 0] = sat[row * 3 + 0] * r;
            m[row * 5 + 1] = sat[row * 3 + 1] * gg;
            m[row * 5 + 2] = sat[row * 3 + 2] * b;
        }
        m[18] = 1;
        return SKColorFilter.CreateColorMatrix(m);
    }

    private static SKImage Grain()
    {
        lock (GrainGate)
        {
            if (_grain != null) return _grain;
            var rnd = new Random(1234);
            using var bmp = new SKBitmap(256, 256, SKColorType.Rgba8888, SKAlphaType.Premul);
            for (var y = 0; y < 256; y++)
            for (var x = 0; x < 256; x++)
            {
                var v = (byte)Math.Clamp(128 + (rnd.NextDouble() + rnd.NextDouble() + rnd.NextDouble() - 1.5) * 120, 0, 255);
                bmp.SetPixel(x, y, new SKColor(v, v, v));
            }
            _grain = SKImage.FromBitmap(bmp);
            return _grain;
        }
    }

    // ------------------------------------------------------------------ scene pieces

    private static void DrawWall(SKCanvas c)
    {
        using var wall = new SKPaint();
        wall.Shader = SKShader.CreateLinearGradient(new SKPoint(0, 0), new SKPoint(0, HorizonY),
            [new SKColor(0x4A, 0x5D, 0x6E), new SKColor(0x7C, 0x8E, 0x96)], SKShaderTileMode.Clamp);
        c.DrawRect(-50, -50, DesignW + 100, HorizonY + 60, wall);

        // Wallpaper stripes.
        using var stripe = new SKPaint { Color = new SKColor(255, 255, 255, 18) };
        for (var x = -40f; x < DesignW + 40; x += 64) c.DrawRect(x, -50, 22, HorizonY + 60, stripe);

        // Poster with fine text (good for judging focus).
        using var frame = new SKPaint { Color = new SKColor(0x2B, 0x22, 0x1C), IsAntialias = true };
        using var paper = new SKPaint { Color = new SKColor(0xF1, 0xE6, 0xCF), IsAntialias = true };
        c.DrawRoundRect(170, 90, 250, 320, 6, 6, frame);
        c.DrawRect(182, 102, 226, 296, paper);
        using var ink = new SKPaint { Color = new SKColor(0xC2, 0x4B, 0x3A), IsAntialias = true };
        c.DrawCircle(295, 200, 58, ink);
        using var inkDark = new SKPaint { Color = new SKColor(0x22, 0x22, 0x22), IsAntialias = true };
        using var big = new SKFont(SKTypeface.FromFamilyName("Arial", SKFontStyle.Bold), 34);
        using var small = new SKFont(SKTypeface.Default, 11);
        c.DrawText("MROW", 295, 305, SKTextAlign.Center, big, inkDark);
        for (var i = 0; i < 6; i++)
            c.DrawText("frame by frame by frame by frame", 295, 330 + i * 12, SKTextAlign.Center, small, inkDark);

        // Clock.
        using var clockFace = new SKPaint { Color = new SKColor(0xEE, 0xEE, 0xE8), IsAntialias = true };
        using var clockRim = new SKPaint { Color = new SKColor(0x30, 0x30, 0x30), IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = 6 };
        c.DrawCircle(1010, 170, 62, clockFace);
        c.DrawCircle(1010, 170, 62, clockRim);
        using var hand = new SKPaint { Color = SKColors.Black, IsAntialias = true, StrokeWidth = 4, StrokeCap = SKStrokeCap.Round };
        for (var i = 0; i < 12; i++)
        {
            var a = i * Math.PI / 6;
            c.DrawLine(1010 + (float)Math.Sin(a) * 50, 170 - (float)Math.Cos(a) * 50, 1010 + (float)Math.Sin(a) * 56, 170 - (float)Math.Cos(a) * 56, hand);
        }
        var now = DateTime.Now;
        var ha = (now.Hour % 12 + now.Minute / 60.0) * Math.PI / 6;
        var ma = (now.Minute + now.Second / 60.0) * Math.PI / 30;
        c.DrawLine(1010, 170, 1010 + (float)Math.Sin(ha) * 30, 170 - (float)Math.Cos(ha) * 30, hand);
        c.DrawLine(1010, 170, 1010 + (float)Math.Sin(ma) * 46, 170 - (float)Math.Cos(ma) * 46, hand);
    }

    private static void DrawLamp(SKCanvas c)
    {
        // Glow on the wall.
        using var glow = new SKPaint();
        glow.Shader = SKShader.CreateRadialGradient(new SKPoint(760, 250), 330,
            [new SKColor(255, 214, 150, 120), new SKColor(255, 214, 150, 0)], SKShaderTileMode.Clamp);
        c.DrawCircle(760, 250, 330, glow);

        using var metal = new SKPaint { Color = new SKColor(0x3A, 0x3A, 0x3A), IsAntialias = true };
        c.DrawRect(752, 250, 16, 270, metal);
        c.DrawOval(760, 520, 70, 14, metal);
        using var shade = new SKPaint { Color = new SKColor(0xE8, 0xC2, 0x7A), IsAntialias = true };
        using var path = new SKPath();
        path.MoveTo(690, 255);
        path.LineTo(830, 255);
        path.LineTo(800, 170);
        path.LineTo(720, 170);
        path.Close();
        c.DrawPath(path, shade);
        using var bulb = new SKPaint { Color = new SKColor(255, 250, 230), IsAntialias = true };
        c.DrawOval(760, 262, 22, 10, bulb);
    }

    private static void DrawTable(SKCanvas c)
    {
        using var wood = new SKPaint();
        wood.Shader = SKShader.CreateLinearGradient(new SKPoint(0, HorizonY), new SKPoint(0, DesignH),
            [new SKColor(0x8A, 0x5A, 0x34), new SKColor(0x5E, 0x3A, 0x1F)], SKShaderTileMode.Clamp);
        c.DrawRect(-50, HorizonY, DesignW + 100, DesignH - HorizonY + 60, wood);

        // Planks converging to a vanishing point.
        using var seam = new SKPaint { Color = new SKColor(0x3C, 0x24, 0x12, 160), IsAntialias = true, StrokeWidth = 2 };
        var vp = new SKPoint(640, 120);
        for (var x = -900f; x <= 2200; x += 150)
        {
            var bottom = new SKPoint(x, DesignH + 60);
            var tt = (HorizonY - vp.Y) / (bottom.Y - vp.Y);
            c.DrawLine(vp.X + (bottom.X - vp.X) * tt, HorizonY, bottom.X, bottom.Y, seam);
        }
        using var edge = new SKPaint { Color = new SKColor(0x2E, 0x1C, 0x10), StrokeWidth = 4 };
        c.DrawLine(-50, HorizonY, DesignW + 50, HorizonY, edge);
    }

    private static void DrawChart(SKCanvas c)
    {
        // A little focus chart card leaning on the set.
        using var card = new SKPaint { Color = SKColors.White, IsAntialias = true };
        using var black = new SKPaint { Color = SKColors.Black, IsAntialias = true };
        c.DrawRect(930, 430, 150, 180, card);
        for (var y = 0; y < 4; y++)
        for (var x = 0; x < 6; x++)
            if ((x + y) % 2 == 0) c.DrawRect(945 + x * 20, 445 + y * 20, 20, 20, black);
        // Siemens star.
        c.DrawCircle(1005, 572, 31, card);
        using var star = new SKPath();
        for (var i = 0; i < 24; i += 2)
        {
            var a0 = i * Math.PI / 12;
            var a1 = (i + 1) * Math.PI / 12;
            star.MoveTo(1005, 572);
            star.LineTo(1005 + (float)Math.Cos(a0) * 30, 572 + (float)Math.Sin(a0) * 30);
            star.LineTo(1005 + (float)Math.Cos(a1) * 30, 572 + (float)Math.Sin(a1) * 30);
            star.Close();
        }
        c.DrawPath(star, black);
    }

    private static (float X, float Dir) CatPosition(double t) =>
        (560 + (float)(Math.Sin(t * 0.55) * 300), Math.Cos(t * 0.55) >= 0 ? 1f : -1f);

    private static void DrawCat(SKCanvas c, double t)
    {
        // The "actor": walks back and forth across the table with a little bob.
        var (x, dir) = CatPosition(t);
        var bob = (float)Math.Abs(Math.Sin(t * 3.2)) * 10;
        var groundY = 640f;

        using var shadow = new SKPaint { Color = new SKColor(0, 0, 0, 90), IsAntialias = true };
        shadow.MaskFilter = SKMaskFilter.CreateBlur(SKBlurStyle.Normal, 8);
        c.DrawOval(x, groundY + 4, 95 - bob, 16, shadow);

        using var fur = new SKPaint { Color = new SKColor(0xF0, 0x8A, 0x24), IsAntialias = true };
        using var furDark = new SKPaint { Color = new SKColor(0xC8, 0x62, 0x0E), IsAntialias = true };
        using var white = new SKPaint { Color = SKColors.White, IsAntialias = true };
        using var black = new SKPaint { Color = new SKColor(0x1A, 0x1A, 0x1A), IsAntialias = true };

        // Tail.
        using var tail = new SKPaint { Color = fur.Color, IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = 16, StrokeCap = SKStrokeCap.Round };
        using (var tp = new SKPath())
        {
            var wag = (float)Math.Sin(t * 4) * 20;
            tp.MoveTo(x - dir * 70, groundY - 60 - bob);
            tp.CubicTo(x - dir * 130, groundY - 80 - bob, x - dir * 120, groundY - 160 - bob + wag, x - dir * 150, groundY - 170 - bob + wag);
            c.DrawPath(tp, tail);
        }
        // Body.
        c.DrawOval(x, groundY - 60 - bob, 85, 55, fur);
        for (var i = -2; i <= 2; i++) c.DrawOval(x + i * 26, groundY - 100 - bob, 7, 14, furDark);
        // Legs.
        var step = (float)Math.Sin(t * 6.4) * 8;
        c.DrawRoundRect(x - 55 + step, groundY - 30 - bob, 20, 30 + bob, 8, 8, fur);
        c.DrawRoundRect(x + 35 - step, groundY - 30 - bob, 20, 30 + bob, 8, 8, fur);
        // Head.
        var hx = x + dir * 80;
        var hy = groundY - 125 - bob;
        using (var ear = new SKPath())
        {
            ear.MoveTo(hx - 40, hy - 20); ear.LineTo(hx - 30, hy - 75); ear.LineTo(hx - 5, hy - 35); ear.Close();
            ear.MoveTo(hx + 40, hy - 20); ear.LineTo(hx + 30, hy - 75); ear.LineTo(hx + 5, hy - 35); ear.Close();
            c.DrawPath(ear, fur);
        }
        c.DrawCircle(hx, hy, 48, fur);
        c.DrawOval(hx + dir * 10, hy + 18, 26, 18, white);
        // Eyes blink now and then.
        var blink = (t % 4.0) < 0.15;
        if (blink)
        {
            using var lid = new SKPaint { Color = black.Color, StrokeWidth = 4, IsAntialias = true };
            c.DrawLine(hx - 26 + dir * 8, hy - 8, hx - 10 + dir * 8, hy - 8, lid);
            c.DrawLine(hx + 10 + dir * 8, hy - 8, hx + 26 + dir * 8, hy - 8, lid);
        }
        else
        {
            c.DrawCircle(hx - 18 + dir * 8, hy - 8, 9, black);
            c.DrawCircle(hx + 18 + dir * 8, hy - 8, 9, black);
            c.DrawCircle(hx - 15 + dir * 8, hy - 11, 3, white);
            c.DrawCircle(hx + 21 + dir * 8, hy - 11, 3, white);
        }
        using var nose = new SKPaint { Color = new SKColor(0xE0, 0x6B, 0x7A), IsAntialias = true };
        c.DrawCircle(hx + dir * 12, hy + 8, 5, nose);
        using var whisker = new SKPaint { Color = new SKColor(0x30, 0x30, 0x30), StrokeWidth = 1.5f, IsAntialias = true };
        for (var i = -1; i <= 1; i++)
        {
            c.DrawLine(hx + dir * 30, hy + 14 + i * 6, hx + dir * 75, hy + 8 + i * 12, whisker);
            c.DrawLine(hx - dir * 5, hy + 14 + i * 6, hx - dir * 45, hy + 8 + i * 12, whisker);
        }
    }

    private static void DrawMug(SKCanvas c)
    {
        // Big, close foreground mug in the lower-left — defocused at the default focus.
        using var mug = new SKPaint { Color = new SKColor(0x2F, 0x6F, 0xB0), IsAntialias = true };
        using var rim = new SKPaint { Color = new SKColor(0x23, 0x55, 0x88), IsAntialias = true };
        using var handle = new SKPaint { Color = mug.Color, IsAntialias = true, Style = SKPaintStyle.Stroke, StrokeWidth = 22 };
        c.DrawRect(40, 640, 190, 240, mug);
        c.DrawOval(135, 640, 95, 22, rim);
        c.DrawOval(250, 740, 45, 55, handle);
        using var text = new SKPaint { Color = SKColors.White, IsAntialias = true };
        using var font = new SKFont(SKTypeface.FromFamilyName("Arial", SKFontStyle.Bold), 30);
        c.DrawText("=^.^=", 135, 760, SKTextAlign.Center, font, text);
    }
}
