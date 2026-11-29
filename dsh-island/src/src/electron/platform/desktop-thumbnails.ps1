param([string]$Handles)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

public class IslandThumbnail {
    [StructLayout(LayoutKind.Sequential)]
    struct Rect { public int Left, Top, Right, Bottom; }

    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect rect);
    [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr window, out uint affinity);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
    [DllImport("user32.dll")] static extern IntPtr SendMessageTimeout(IntPtr window, uint msg, IntPtr w, IntPtr l, uint flags, uint ms, out IntPtr result);

    public static string Read(long handle) {
        // PrintWindow paints in device pixels. Make GetWindowRect return matching dimensions.
        var previous = SetThreadDpiAwarenessContext(new IntPtr(-4)); // PER_MONITOR_AWARE_V2
        if (previous == IntPtr.Zero) return null;
        try {
            return ReadWindow(new IntPtr(handle));
        } finally {
            SetThreadDpiAwarenessContext(previous);
        }
    }

    static string ReadWindow(IntPtr window) {
        uint affinity;
        Rect rect;
        IntPtr ignored;
        if (IsIconic(window) || !IsWindowVisible(window) ||
            !GetWindowDisplayAffinity(window, out affinity) || affinity != 0 ||
            SendMessageTimeout(window, 0, IntPtr.Zero, IntPtr.Zero, 2, 60, out ignored) == IntPtr.Zero ||
            !GetWindowRect(window, out rect)) return null;

        int width = rect.Right - rect.Left;
        int height = rect.Bottom - rect.Top;
        if (width < 24 || height < 24 || (long)width * height > 12000000) return null;
        using (var frame = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
            using (var graphics = Graphics.FromImage(frame)) {
                var dc = graphics.GetHdc();
                try {
                    // PW_RENDERFULLCONTENT matches the reference agent-desktop PrintWindow adapter.
                    if (!PrintWindow(window, dc, 2)) return null;
                } finally {
                    graphics.ReleaseHdc(dc);
                }
            }
            if (!GetWindowDisplayAffinity(window, out affinity) || affinity != 0) return null;

            double scale = Math.Min(1, Math.Min(320.0 / width, 184.0 / height));
            using (var thumb = new Bitmap(frame, Math.Max(1, (int)(width * scale)), Math.Max(1, (int)(height * scale)))) {
                if (!HasContent(thumb)) return null;
                using (var output = new MemoryStream())
                using (var quality = new EncoderParameters(1)) {
                    var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), codec => codec.FormatID == ImageFormat.Jpeg.Guid);
                    quality.Param[0] = new EncoderParameter(Encoder.Quality, 72L);
                    thumb.Save(output, jpeg, quality);
                    return Convert.ToBase64String(output.ToArray());
                }
            }
        }
    }

    static bool HasContent(Bitmap image) {
        int first = image.GetPixel(0, 0).ToArgb();
        for (int y = 4; y < image.Height; y += 8)
            for (int x = 4; x < image.Width; x += 8)
                if (image.GetPixel(x, y).ToArgb() != first) return true;
        return false;
    }
}
'@
foreach ($handle in $Handles.Split(',')) {
    try {
        $jpeg = [IslandThumbnail]::Read([long]$handle)
        if ($jpeg) { [Console]::WriteLine($handle + '|' + $jpeg) }
    } catch {
        # A disappearing or unresponsive window is left to the Electron capture path.
    }
}
