using System.Reflection;
using System.Runtime.InteropServices;

namespace MrowBridge.Drivers.Canon;

/// <summary>
/// P/Invoke surface for Canon EDSDK (EDSDK.dll + EdsImage.dll, 64-bit, EDSDK 13.x).
/// Constants transcribed from EDSDKTypes.h / EDSDKErrors.h. Only what the bridge uses is declared.
///
/// Assumptions (cannot be verified here without the SDK):
///  - 64-bit EDSDK 13.x, where EdsDownload / EdsCreateMemoryStream take EdsUInt64 sizes and
///    EdsDirectoryItemInfo.size is EdsUInt64.
///  - Default (8-byte) struct packing, as in the SDK headers on Windows.
///  - EDSAPI = __stdcall, which on x64 is the single platform convention (Winapi).
/// </summary>
internal static class Eds
{
    public const string Dll = "EDSDK";

    // ------------------------------------------------------------------ DLL discovery

    private static string? _loadedFrom;
    private static bool _resolverInstalled;

    /// <summary>
    /// Finds EDSDK.dll: $MROW_EDSDK_DIR, bridge/vendor/EDSDK/Dll, bridge/vendor/EDSDK, next to the exe.
    /// Returns the directory or null. Also installs the DllImport resolver so [DllImport("EDSDK")] binds to it.
    /// </summary>
    public static string? Locate(out string searched)
    {
        var candidates = new List<string>();
        var env = Environment.GetEnvironmentVariable("MROW_EDSDK_DIR");
        if (!string.IsNullOrWhiteSpace(env))
        {
            candidates.Add(env);
            candidates.Add(Path.Combine(env, "Dll"));
        }
        var repoBridge = FindBridgeDir();
        if (repoBridge != null)
        {
            candidates.Add(Path.Combine(repoBridge, "vendor", "EDSDK", "Dll"));
            candidates.Add(Path.Combine(repoBridge, "vendor", "EDSDK"));
            // The SDK zip extracts to e.g. EDSDK_v13.x_Windows/EDSDK_64/Dll — accept that layout too.
            candidates.Add(Path.Combine(repoBridge, "vendor", "EDSDK", "EDSDK_64", "Dll"));
        }
        candidates.Add(AppContext.BaseDirectory);
        searched = string.Join("; ", candidates);
        return candidates.FirstOrDefault(d => File.Exists(Path.Combine(d, "EDSDK.dll")));
    }

    /// <summary>Walks up from the exe directory looking for the repo's bridge/ folder (dev layout).</summary>
    private static string? FindBridgeDir()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        for (var i = 0; i < 8 && dir != null; i++, dir = dir.Parent)
        {
            if (dir.Name.Equals("bridge", StringComparison.OrdinalIgnoreCase) && Directory.Exists(Path.Combine(dir.FullName, "MrowBridge")))
                return dir.FullName;
            var nested = Path.Combine(dir.FullName, "bridge");
            if (Directory.Exists(Path.Combine(nested, "MrowBridge"))) return nested;
        }
        return null;
    }

    /// <summary>Loads EdsImage.dll then EDSDK.dll from <paramref name="dir"/> and routes [DllImport("EDSDK")] there.</summary>
    public static void Load(string dir)
    {
        // Preload the dependency so the loader finds it even though dir is not on the DLL search path.
        var edsImage = Path.Combine(dir, "EdsImage.dll");
        if (File.Exists(edsImage)) NativeLibrary.Load(edsImage);
        var main = NativeLibrary.Load(Path.Combine(dir, "EDSDK.dll"));
        _loadedFrom = dir;
        if (!_resolverInstalled)
        {
            NativeLibrary.SetDllImportResolver(Assembly.GetExecutingAssembly(), (name, _, _) =>
                name == Dll && _loadedFrom != null ? main : IntPtr.Zero);
            _resolverInstalled = true;
        }
    }

    // ------------------------------------------------------------------ errors

    public const uint EDS_ERR_OK = 0x00000000;
    public const uint EDS_ERR_DEVICE_BUSY = 0x00000081;
    public const uint EDS_ERR_OBJECT_NOTREADY = 0x0000A102;
    public const uint EDS_ERR_PROPERTIES_UNAVAILABLE = 0x00000050;
    public const uint EDS_ERR_NOT_SUPPORTED = 0x00000007;
    public const uint EDS_ERR_COMM_DISCONNECTED = 0x000000C1;
    public const uint EDS_ERR_SESSION_NOT_OPEN = 0x00002003;
    public const uint EDS_ERR_TAKE_PICTURE_AF_NG = 0x00008D01;

    private static readonly Dictionary<uint, string> ErrorNames = new()
    {
        [0x00000000] = "EDS_ERR_OK",
        [0x00000001] = "EDS_ERR_UNIMPLEMENTED",
        [0x00000002] = "EDS_ERR_INTERNAL_ERROR",
        [0x00000003] = "EDS_ERR_MEM_ALLOC_FAILED",
        [0x00000004] = "EDS_ERR_MEM_FREE_FAILED",
        [0x00000005] = "EDS_ERR_OPERATION_CANCELLED",
        [0x00000006] = "EDS_ERR_INCOMPATIBLE_VERSION",
        [0x00000007] = "EDS_ERR_NOT_SUPPORTED",
        [0x00000008] = "EDS_ERR_UNEXPECTED_EXCEPTION",
        [0x00000009] = "EDS_ERR_PROTECTION_VIOLATION",
        [0x0000000A] = "EDS_ERR_MISSING_SUBCOMPONENT",
        [0x0000000B] = "EDS_ERR_SELECTION_UNAVAILABLE",
        [0x00000020] = "EDS_ERR_FILE_IO_ERROR",
        [0x00000021] = "EDS_ERR_FILE_TOO_MANY_OPEN",
        [0x00000022] = "EDS_ERR_FILE_NOT_FOUND",
        [0x00000023] = "EDS_ERR_FILE_OPEN_ERROR",
        [0x00000024] = "EDS_ERR_FILE_CLOSE_ERROR",
        [0x00000025] = "EDS_ERR_FILE_SEEK_ERROR",
        [0x00000026] = "EDS_ERR_FILE_TELL_ERROR",
        [0x00000027] = "EDS_ERR_FILE_READ_ERROR",
        [0x00000028] = "EDS_ERR_FILE_WRITE_ERROR",
        [0x00000029] = "EDS_ERR_FILE_PERMISSION_ERROR",
        [0x0000002A] = "EDS_ERR_FILE_DISK_FULL_ERROR",
        [0x0000002B] = "EDS_ERR_FILE_ALREADY_EXISTS",
        [0x0000002C] = "EDS_ERR_FILE_FORMAT_UNRECOGNIZED",
        [0x0000002D] = "EDS_ERR_FILE_DATA_CORRUPT",
        [0x0000002E] = "EDS_ERR_FILE_NAMING_NA",
        [0x00000040] = "EDS_ERR_DIR_NOT_FOUND",
        [0x00000041] = "EDS_ERR_DIR_IO_ERROR",
        [0x00000042] = "EDS_ERR_DIR_ENTRY_NOT_FOUND",
        [0x00000043] = "EDS_ERR_DIR_ENTRY_EXISTS",
        [0x00000044] = "EDS_ERR_DIR_NOT_EMPTY",
        [0x00000050] = "EDS_ERR_PROPERTIES_UNAVAILABLE",
        [0x00000051] = "EDS_ERR_PROPERTIES_MISMATCH",
        [0x00000053] = "EDS_ERR_PROPERTIES_NOT_LOADED",
        [0x00000060] = "EDS_ERR_INVALID_PARAMETER",
        [0x00000061] = "EDS_ERR_INVALID_HANDLE",
        [0x00000062] = "EDS_ERR_INVALID_POINTER",
        [0x00000063] = "EDS_ERR_INVALID_INDEX",
        [0x00000064] = "EDS_ERR_INVALID_LENGTH",
        [0x00000065] = "EDS_ERR_INVALID_FN_POINTER",
        [0x00000066] = "EDS_ERR_INVALID_SORT_FN",
        [0x00000080] = "EDS_ERR_DEVICE_NOT_FOUND",
        [0x00000081] = "EDS_ERR_DEVICE_BUSY",
        [0x00000082] = "EDS_ERR_DEVICE_INVALID",
        [0x00000083] = "EDS_ERR_DEVICE_EMERGENCY",
        [0x00000084] = "EDS_ERR_DEVICE_MEMORY_FULL",
        [0x00000085] = "EDS_ERR_DEVICE_INTERNAL_ERROR",
        [0x00000086] = "EDS_ERR_DEVICE_INVALID_PARAMETER",
        [0x00000087] = "EDS_ERR_DEVICE_NO_DISK",
        [0x00000088] = "EDS_ERR_DEVICE_DISK_ERROR",
        [0x00000089] = "EDS_ERR_DEVICE_CF_GATE_CHANGED",
        [0x0000008A] = "EDS_ERR_DEVICE_DIAL_CHANGED",
        [0x0000008B] = "EDS_ERR_DEVICE_NOT_INSTALLED",
        [0x0000008C] = "EDS_ERR_DEVICE_STAY_AWAKE",
        [0x0000008D] = "EDS_ERR_DEVICE_NOT_RELEASED",
        [0x000000A0] = "EDS_ERR_STREAM_IO_ERROR",
        [0x000000A1] = "EDS_ERR_STREAM_NOT_OPEN",
        [0x000000A2] = "EDS_ERR_STREAM_ALREADY_OPEN",
        [0x000000A3] = "EDS_ERR_STREAM_OPEN_ERROR",
        [0x000000A4] = "EDS_ERR_STREAM_CLOSE_ERROR",
        [0x000000A5] = "EDS_ERR_STREAM_SEEK_ERROR",
        [0x000000A6] = "EDS_ERR_STREAM_TELL_ERROR",
        [0x000000A7] = "EDS_ERR_STREAM_READ_ERROR",
        [0x000000A8] = "EDS_ERR_STREAM_WRITE_ERROR",
        [0x000000A9] = "EDS_ERR_STREAM_PERMISSION_ERROR",
        [0x000000AA] = "EDS_ERR_STREAM_COULDNT_BEGIN_THREAD",
        [0x000000AB] = "EDS_ERR_STREAM_BAD_OPTIONS",
        [0x000000AC] = "EDS_ERR_STREAM_END_OF_STREAM",
        [0x000000C0] = "EDS_ERR_COMM_PORT_IS_IN_USE",
        [0x000000C1] = "EDS_ERR_COMM_DISCONNECTED",
        [0x000000C2] = "EDS_ERR_COMM_DEVICE_INCOMPATIBLE",
        [0x000000C3] = "EDS_ERR_COMM_BUFFER_FULL",
        [0x000000C4] = "EDS_ERR_COMM_USB_BUS_ERR",
        [0x000000D0] = "EDS_ERR_USB_DEVICE_LOCK_ERROR",
        [0x000000D1] = "EDS_ERR_USB_DEVICE_UNLOCK_ERROR",
        [0x000000E0] = "EDS_ERR_STI_UNKNOWN_ERROR",
        [0x000000E1] = "EDS_ERR_STI_INTERNAL_ERROR",
        [0x000000E2] = "EDS_ERR_STI_DEVICE_CREATE_ERROR",
        [0x000000E3] = "EDS_ERR_STI_DEVICE_RELEASE_ERROR",
        [0x000000E4] = "EDS_ERR_DEVICE_NOT_LAUNCHED",
        [0x000000F0] = "EDS_ERR_ENUM_NA",
        [0x000000F1] = "EDS_ERR_INVALID_FN_CALL",
        [0x000000F2] = "EDS_ERR_HANDLE_NOT_FOUND",
        [0x000000F3] = "EDS_ERR_INVALID_ID",
        [0x000000F4] = "EDS_ERR_WAIT_TIMEOUT_ERROR",
        [0x00002003] = "EDS_ERR_SESSION_NOT_OPEN",
        [0x00002004] = "EDS_ERR_INVALID_TRANSACTIONID",
        [0x00002007] = "EDS_ERR_INCOMPLETE_TRANSFER",
        [0x00002008] = "EDS_ERR_INVALID_STRAGEID",
        [0x0000200A] = "EDS_ERR_DEVICEPROP_NOT_SUPPORTED",
        [0x0000200B] = "EDS_ERR_INVALID_OBJECTFORMATCODE",
        [0x00002011] = "EDS_ERR_SELF_TEST_FAILED",
        [0x00002012] = "EDS_ERR_PARTIAL_DELETION",
        [0x00002014] = "EDS_ERR_SPECIFICATION_BY_FORMAT_UNSUPPORTED",
        [0x00002015] = "EDS_ERR_NO_VALID_OBJECTINFO",
        [0x00002016] = "EDS_ERR_INVALID_CODE_FORMAT",
        [0x00002017] = "EDS_ERR_UNKNOWN_VENDOR_CODE",
        [0x00002018] = "EDS_ERR_CAPTURE_ALREADY_TERMINATED",
        [0x00002019] = "EDS_ERR_PTP_DEVICE_BUSY",
        [0x0000201A] = "EDS_ERR_INVALID_PARENTOBJECT",
        [0x0000201B] = "EDS_ERR_INVALID_DEVICEPROP_FORMAT",
        [0x0000201C] = "EDS_ERR_INVALID_DEVICEPROP_VALUE",
        [0x0000201E] = "EDS_ERR_SESSION_ALREADY_OPEN",
        [0x0000201F] = "EDS_ERR_TRANSACTION_CANCELLED",
        [0x00002020] = "EDS_ERR_SPECIFICATION_OF_DESTINATION_UNSUPPORTED",
        [0x00002021] = "EDS_ERR_NOT_CAMERA_SUPPORT_SDK_VERSION",
        [0x0000A001] = "EDS_ERR_UNKNOWN_COMMAND",
        [0x0000A005] = "EDS_ERR_OPERATION_REFUSED",
        [0x0000A006] = "EDS_ERR_LENS_COVER_CLOSE",
        [0x0000A101] = "EDS_ERR_LOW_BATTERY",
        [0x0000A102] = "EDS_ERR_OBJECT_NOTREADY",
        [0x0000A104] = "EDS_ERR_CANNOT_MAKE_OBJECT",
        [0x0000A106] = "EDS_ERR_MEMORYSTATUS_NOTREADY",
        [0x00008D01] = "EDS_ERR_TAKE_PICTURE_AF_NG",
        [0x00008D02] = "EDS_ERR_TAKE_PICTURE_RESERVED",
        [0x00008D03] = "EDS_ERR_TAKE_PICTURE_MIRROR_UP_NG",
        [0x00008D04] = "EDS_ERR_TAKE_PICTURE_SENSORCLEANING_NG",
        [0x00008D05] = "EDS_ERR_TAKE_PICTURE_SILENCE_NG",
        [0x00008D06] = "EDS_ERR_TAKE_PICTURE_NO_CARD_NG",
        [0x00008D07] = "EDS_ERR_TAKE_PICTURE_CARD_NG",
        [0x00008D08] = "EDS_ERR_TAKE_PICTURE_CARD_PROTECT_NG",
        [0x00008D09] = "EDS_ERR_TAKE_PICTURE_MOVIE_CROP_NG",
        [0x00008D0A] = "EDS_ERR_TAKE_PICTURE_STROBO_CHARGE_NG",
        [0x00008D0B] = "EDS_ERR_TAKE_PICTURE_NO_LENS_NG",
        [0x00008D0C] = "EDS_ERR_TAKE_PICTURE_SPECIAL_MOVIE_MODE_NG",
        [0x00008D0D] = "EDS_ERR_TAKE_PICTURE_LV_REL_PROHIBIT_MODE_NG",
    };

    private static readonly Dictionary<uint, string> FriendlyHints = new()
    {
        [0x00000081] = "camera is busy",
        [0x000000C1] = "camera disconnected",
        [0x00008D01] = "autofocus failed",
        [0x00008D06] = "no memory card",
        [0x00008D08] = "memory card is write-protected",
        [0x00008D0B] = "no lens attached",
        [0x0000A101] = "battery low",
        [0x0000A006] = "lens cover closed",
        [0x00000050] = "not available in the current camera mode",
        [0x00000087] = "no memory card",
    };

    public static string ErrorName(uint err) =>
        ErrorNames.TryGetValue(err, out var n) ? n : $"EDS_ERR_0x{err:X8}";

    public static string Describe(uint err, string what)
    {
        var hint = FriendlyHints.TryGetValue(err, out var h) ? $" — {h}" : "";
        return $"{what} failed: {ErrorName(err)} (0x{err:X8}){hint}";
    }

    /// <summary>Throws a <see cref="EdsException"/> with the error's symbolic name unless err == OK.</summary>
    public static void Check(uint err, string what)
    {
        if (err != EDS_ERR_OK) throw new EdsException(err, Describe(err, what));
    }

    // ------------------------------------------------------------------ property ids

    public const uint kEdsPropID_ProductName = 0x00000002;
    public const uint kEdsPropID_BodyIDEx = 0x00000015;
    public const uint kEdsPropID_BatteryLevel = 0x00000008;
    public const uint kEdsPropID_SaveTo = 0x0000000B;
    public const uint kEdsPropID_ImageQuality = 0x00000100;
    public const uint kEdsPropID_WhiteBalance = 0x00000106;
    public const uint kEdsPropID_ColorTemperature = 0x00000107;
    public const uint kEdsPropID_PictureStyle = 0x00000114;
    public const uint kEdsPropID_AEMode = 0x00000400;
    public const uint kEdsPropID_DriveMode = 0x00000401;
    public const uint kEdsPropID_ISOSpeed = 0x00000402;
    public const uint kEdsPropID_MeteringMode = 0x00000403;
    public const uint kEdsPropID_AFMode = 0x00000404;
    public const uint kEdsPropID_Av = 0x00000405;
    public const uint kEdsPropID_Tv = 0x00000406;
    public const uint kEdsPropID_ExposureCompensation = 0x00000407;
    public const uint kEdsPropID_AvailableShots = 0x0000040A;
    public const uint kEdsPropID_LensName = 0x0000040D;
    public const uint kEdsPropID_AEModeSelect = 0x00000436;

    public const uint kEdsPropID_Evf_OutputDevice = 0x00000500;
    public const uint kEdsPropID_Evf_Mode = 0x00000501;
    public const uint kEdsPropID_Evf_WhiteBalance = 0x00000502;
    public const uint kEdsPropID_Evf_ColorTemperature = 0x00000503;
    public const uint kEdsPropID_Evf_DepthOfFieldPreview = 0x00000504;
    public const uint kEdsPropID_Evf_Zoom = 0x00000507;
    public const uint kEdsPropID_Evf_ZoomPosition = 0x00000508;
    public const uint kEdsPropID_Evf_ImagePosition = 0x0000050B;
    public const uint kEdsPropID_Evf_AFMode = 0x0000050E;
    public const uint kEdsPropID_Evf_CoordinateSystem = 0x00000540;
    public const uint kEdsPropID_Evf_ZoomRect = 0x00000541;

    // Evf output device bits
    public const uint kEdsEvfOutputDevice_TFT = 1;
    public const uint kEdsEvfOutputDevice_PC = 2;

    // Evf zoom
    public const uint kEdsEvfZoom_Fit = 1;
    public const uint kEdsEvfZoom_x5 = 5;
    public const uint kEdsEvfZoom_x10 = 10;

    // SaveTo
    public const uint kEdsSaveTo_Camera = 1;
    public const uint kEdsSaveTo_Host = 2;
    public const uint kEdsSaveTo_Both = 3;

    // ------------------------------------------------------------------ commands

    public const uint kEdsCameraCommand_TakePicture = 0x00000000;
    public const uint kEdsCameraCommand_ExtendShutDownTimer = 0x00000001;
    public const uint kEdsCameraCommand_PressShutterButton = 0x00000004;
    public const uint kEdsCameraCommand_DoEvfAf = 0x00000102;
    public const uint kEdsCameraCommand_DriveLensEvf = 0x00000103;

    public const int kEdsCameraCommand_ShutterButton_OFF = 0x00000000;
    public const int kEdsCameraCommand_ShutterButton_Halfway = 0x00000001;
    public const int kEdsCameraCommand_ShutterButton_Completely = 0x00000003;
    public const int kEdsCameraCommand_ShutterButton_Halfway_NonAF = 0x00010001;
    public const int kEdsCameraCommand_ShutterButton_Completely_NonAF = 0x00010003;

    public const int kEdsCameraCommand_EvfAf_OFF = 0;
    public const int kEdsCameraCommand_EvfAf_ON = 1;

    public const int kEdsEvfDriveLens_Near1 = 0x00000001;
    public const int kEdsEvfDriveLens_Near2 = 0x00000002;
    public const int kEdsEvfDriveLens_Near3 = 0x00000003;
    public const int kEdsEvfDriveLens_Far1 = 0x00008001;
    public const int kEdsEvfDriveLens_Far2 = 0x00008002;
    public const int kEdsEvfDriveLens_Far3 = 0x00008003;

    // EdsSendStatusCommand
    public const uint kEdsCameraStatusCommand_UILock = 0x00000000;
    public const uint kEdsCameraStatusCommand_UIUnLock = 0x00000001;

    // ------------------------------------------------------------------ events

    public const uint kEdsPropertyEvent_All = 0x00000100;
    public const uint kEdsPropertyEvent_PropertyChanged = 0x00000101;
    public const uint kEdsPropertyEvent_PropertyDescChanged = 0x00000102;

    public const uint kEdsObjectEvent_All = 0x00000200;
    public const uint kEdsObjectEvent_DirItemCreated = 0x00000204;
    public const uint kEdsObjectEvent_DirItemRequestTransfer = 0x00000208;

    public const uint kEdsStateEvent_All = 0x00000300;
    public const uint kEdsStateEvent_Shutdown = 0x00000301;
    public const uint kEdsStateEvent_JobStatusChanged = 0x00000302;
    public const uint kEdsStateEvent_WillSoonShutDown = 0x00000303;
    public const uint kEdsStateEvent_ShutDownTimerUpdate = 0x00000304;
    public const uint kEdsStateEvent_CaptureError = 0x00000305;
    public const uint kEdsStateEvent_InternalError = 0x00000306;
    public const uint kEdsStateEvent_AfResult = 0x00000309;

    // ------------------------------------------------------------------ enums

    public enum EdsDataType : uint
    {
        Unknown = 0, Bool = 1, String = 2, Int8 = 3, UInt8 = 6, Int16 = 4, UInt16 = 7, Int32 = 8, UInt32 = 9,
        Int64 = 10, UInt64 = 11, Float = 12, Double = 13, ByteBlock = 14, Rational = 20, Point = 21, Rect = 22,
        Time = 23, Bool_Array = 30, Int8_Array = 31, Int16_Array = 32, Int32_Array = 33, UInt8_Array = 34,
        UInt16_Array = 35, UInt32_Array = 36, Rational_Array = 37, FocusInfo = 101, PictureStyleDesc = 102,
    }

    public const int EDS_MAX_NAME = 256;

    // ------------------------------------------------------------------ structs

    [StructLayout(LayoutKind.Sequential)]
    public struct EdsPoint { public int x; public int y; }

    [StructLayout(LayoutKind.Sequential)]
    public struct EdsSize { public int width; public int height; }

    [StructLayout(LayoutKind.Sequential)]
    public struct EdsRect { public EdsPoint point; public EdsSize size; }

    [StructLayout(LayoutKind.Sequential)]
    public struct EdsCapacity
    {
        public int numberOfFreeClusters;
        public int bytesPerSector;
        public int reset; // EdsBool
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public struct EdsDeviceInfo
    {
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = EDS_MAX_NAME)] public string szPortName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = EDS_MAX_NAME)] public string szDeviceDescription;
        public uint deviceSubType;
        public uint reserved;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Ansi)]
    public struct EdsDirectoryItemInfo
    {
        public ulong size;      // EdsUInt64 in EDSDK 13.x (64-bit)
        public int isFolder;    // EdsBool
        public uint groupID;
        public uint option;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = EDS_MAX_NAME)] public string szFileName;
        public uint format;
        public uint dateTime;
    }

    [StructLayout(LayoutKind.Sequential)]
    public unsafe struct EdsPropertyDesc
    {
        public int form;
        public int access;
        public int numElements;
        public fixed int propDesc[128];
    }

    // ------------------------------------------------------------------ callbacks

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    public delegate uint EdsCameraAddedHandler(IntPtr inContext);

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    public delegate uint EdsPropertyEventHandler(uint inEvent, uint inPropertyID, uint inParam, IntPtr inContext);

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    public delegate uint EdsObjectEventHandler(uint inEvent, IntPtr inRef, IntPtr inContext);

    [UnmanagedFunctionPointer(CallingConvention.Winapi)]
    public delegate uint EdsStateEventHandler(uint inEvent, uint inEventData, IntPtr inContext);

    // ------------------------------------------------------------------ functions

    [DllImport(Dll)] public static extern uint EdsInitializeSDK();
    [DllImport(Dll)] public static extern uint EdsTerminateSDK();
    [DllImport(Dll)] public static extern uint EdsRetain(IntPtr inRef);
    [DllImport(Dll)] public static extern uint EdsRelease(IntPtr inRef);

    [DllImport(Dll)] public static extern uint EdsGetChildCount(IntPtr inRef, out int outCount);
    [DllImport(Dll)] public static extern uint EdsGetChildAtIndex(IntPtr inRef, int inIndex, out IntPtr outRef);

    [DllImport(Dll)]
    public static extern uint EdsGetPropertySize(IntPtr inRef, uint inPropertyID, int inParam, out EdsDataType outDataType, out uint outSize);

    [DllImport(Dll)]
    public static extern uint EdsGetPropertyData(IntPtr inRef, uint inPropertyID, int inParam, uint inPropertySize, IntPtr outPropertyData);

    [DllImport(Dll)]
    public static extern uint EdsSetPropertyData(IntPtr inRef, uint inPropertyID, int inParam, uint inPropertySize, IntPtr inPropertyData);

    [DllImport(Dll)]
    public static extern uint EdsGetPropertyDesc(IntPtr inRef, uint inPropertyID, out EdsPropertyDesc outPropertyDesc);

    [DllImport(Dll)] public static extern uint EdsGetCameraList(out IntPtr outCameraListRef);
    [DllImport(Dll)] public static extern uint EdsGetDeviceInfo(IntPtr inCameraRef, out EdsDeviceInfo outDeviceInfo);
    [DllImport(Dll)] public static extern uint EdsOpenSession(IntPtr inCameraRef);
    [DllImport(Dll)] public static extern uint EdsCloseSession(IntPtr inCameraRef);
    [DllImport(Dll)] public static extern uint EdsSendCommand(IntPtr inCameraRef, uint inCommand, int inParam);
    [DllImport(Dll)] public static extern uint EdsSendStatusCommand(IntPtr inCameraRef, uint inStatusCommand, int inParam);
    [DllImport(Dll)] public static extern uint EdsSetCapacity(IntPtr inCameraRef, EdsCapacity inCapacity);

    [DllImport(Dll)] public static extern uint EdsGetDirectoryItemInfo(IntPtr inDirItemRef, out EdsDirectoryItemInfo outDirItemInfo);
    [DllImport(Dll)] public static extern uint EdsDownload(IntPtr inDirItemRef, ulong inReadSize, IntPtr outStream);
    [DllImport(Dll)] public static extern uint EdsDownloadComplete(IntPtr inDirItemRef);
    [DllImport(Dll)] public static extern uint EdsDownloadCancel(IntPtr inDirItemRef);

    [DllImport(Dll)] public static extern uint EdsCreateMemoryStream(ulong inBufferSize, out IntPtr outStream);
    [DllImport(Dll)] public static extern uint EdsGetPointer(IntPtr inStream, out IntPtr outPointer);
    [DllImport(Dll)] public static extern uint EdsGetLength(IntPtr inStream, out ulong outLength);

    [DllImport(Dll)] public static extern uint EdsCreateEvfImageRef(IntPtr inStreamRef, out IntPtr outEvfImageRef);
    [DllImport(Dll)] public static extern uint EdsDownloadEvfImage(IntPtr inCameraRef, IntPtr inEvfImageRef);

    [DllImport(Dll)] public static extern uint EdsSetCameraAddedHandler(EdsCameraAddedHandler? inCameraAddedHandler, IntPtr inContext);

    [DllImport(Dll)]
    public static extern uint EdsSetPropertyEventHandler(IntPtr inCameraRef, uint inEvent, EdsPropertyEventHandler? inPropertyEventHandler, IntPtr inContext);

    [DllImport(Dll)]
    public static extern uint EdsSetObjectEventHandler(IntPtr inCameraRef, uint inEvent, EdsObjectEventHandler? inObjectEventHandler, IntPtr inContext);

    [DllImport(Dll)]
    public static extern uint EdsSetCameraStateEventHandler(IntPtr inCameraRef, uint inEvent, EdsStateEventHandler? inStateEventHandler, IntPtr inContext);

    [DllImport(Dll)] public static extern uint EdsGetEvent();

    // ------------------------------------------------------------------ helpers

    public static void SafeRelease(ref IntPtr r)
    {
        if (r != IntPtr.Zero)
        {
            EdsRelease(r);
            r = IntPtr.Zero;
        }
    }
}

internal sealed class EdsException(uint code, string message) : Exception(message)
{
    public uint Code { get; } = code;
}
