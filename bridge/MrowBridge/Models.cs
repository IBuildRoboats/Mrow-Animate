using System.Text.Json;
using System.Text.Json.Serialization;

namespace MrowBridge;

// Wire DTOs. Must match src/shared/camera.ts exactly (serialized camelCase).

public sealed class CameraCaps
{
    public bool LiveView { get; set; }
    public int[] LiveViewZoom { get; set; } = [1];
    public bool FocusDrive { get; set; }
    public bool Capture { get; set; }
    public bool Settings { get; set; }
    /// <summary>autoFocus can take a point: the driver moves the live view AF frame there first.</summary>
    public bool FocusPoint { get; set; }
}

public sealed class CameraInfo
{
    public string Id { get; set; } = "";
    /// <summary>'canon-edsdk' | 'simulated' | 'webcam' | 'gphoto2' | 'nikon' | 'sony'</summary>
    public string Driver { get; set; } = "";
    public string Name { get; set; } = "";
    public string Port { get; set; } = "";
    public CameraCaps Caps { get; set; } = new();
}

public static class PropertyGroups
{
    public const string Exposure = "exposure";
    public const string Image = "image";
    public const string Focus = "focus";
    public const string Drive = "drive";
    public const string Other = "other";
}

/// <summary>Well-known property ids (PROP in camera.ts).</summary>
public static class PropIds
{
    public const string Iso = "iso";
    public const string Aperture = "aperture";
    public const string Shutter = "shutter";
    public const string WhiteBalance = "whiteBalance";
    public const string ColorTemp = "colorTemp";
    public const string Quality = "imageQuality";
    public const string PictureStyle = "pictureStyle";
    public const string ExposureComp = "exposureComp";
    public const string DriveMode = "driveMode";
    public const string AfMode = "afMode";
    public const string MeteringMode = "meteringMode";
    // Bridge extras (not in PROP, shown under "More settings").
    public const string AeMode = "aeMode";
    public const string BatteryLevel = "batteryLevel";
    public const string AvailableShots = "availableShots";
}

public sealed record PropertyOption(string Value, string Label);

public sealed class CameraProperty
{
    public string Id { get; set; } = "";
    public string Label { get; set; } = "";
    public string Group { get; set; } = PropertyGroups.Other;
    public string Value { get; set; } = "";
    public List<PropertyOption> Options { get; set; } = [];
    public bool Readonly { get; set; }

    public CameraProperty Clone() => new()
    {
        Id = Id, Label = Label, Group = Group, Value = Value, Options = [.. Options], Readonly = Readonly
    };
}

public sealed record NormRect(double X, double Y, double W, double H);

public sealed class LiveViewFrameHeader
{
    public int W { get; set; }
    public int H { get; set; }
    public int Zoom { get; set; } = 1;
    public NormRect? ZoomRect { get; set; }
}

public sealed class CaptureRequest
{
    public string Dir { get; set; } = "";
    public string BaseName { get; set; } = "";
    public string PreviewPath { get; set; } = "";
    public string ThumbPath { get; set; } = "";
}

public sealed class CaptureResult
{
    public string File { get; set; } = "";
    public string PreviewPath { get; set; } = "";
    public string ThumbPath { get; set; } = "";
    public int Width { get; set; }
    public int Height { get; set; }
    public Dictionary<string, string> Settings { get; set; } = [];
}

public sealed record NormPoint(double X, double Y);

public static class Json
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };
}

/// <summary>An error whose message is safe and meaningful to show to the user.</summary>
public sealed class BridgeException(string message, Exception? inner = null) : Exception(message, inner);
