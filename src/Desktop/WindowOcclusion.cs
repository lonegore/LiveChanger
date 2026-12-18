using System.Runtime.InteropServices;

namespace LiveChanger;

internal static class WindowOcclusion
{
    internal static bool IsCovered(nint window)
    {
        const int frameBounds = 9, cloaked = 14; // DWMWA_EXTENDED_FRAME_BOUNDS, DWMWA_CLOAKED
        if (DwmGetWindowAttribute(window, cloaked, out int hidden, sizeof(int)) == 0 && hidden != 0) return true;
        if (DwmGetWindowAttribute(window, frameBounds, out Rect bounds, 16) != 0) return false;
        var target = bounds.Area;
        if (target.Width <= 0 || target.Height <= 0) return false;

        Span<Rectangle> covers = stackalloc Rectangle[32];
        int count = 0;
        // Walk only windows above ours. Bound the walk in case the Z order changes underneath us.
        for (int i = 0; i < 256; i++)
        {
            window = GetWindow(window, 3); // GW_HWNDPREV
            if (window == 0) break;
            const int visible = 0x10000000, minimized = 0x20000000;
            if ((GetWindowLongW(window, -16) & (visible | minimized)) != visible) continue;
            if (DwmGetWindowAttribute(window, frameBounds, out Rect frame, 16) != 0 ||
                !frame.Area.IntersectsWith(target)) continue;

            // Ignore click-through overlays, per-pixel transparency and shaped windows.
            const int transparent = 0x20, layered = 0x80000;
            int style = GetWindowLongW(window, -20);
            if ((style & transparent) != 0 || ((style & layered) != 0 &&
                (!GetLayeredWindowAttributes(window, out _, out byte alpha, out int flags) || flags != 2 || alpha != 255)))
                continue;
            if (DwmGetWindowAttribute(window, cloaked, out int otherHidden, sizeof(int)) != 0 || otherHidden != 0 ||
                GetWindowRgnBox(window, out _) != 0) continue;
            if (frame.Area.Contains(target)) return true;
            if (count < covers.Length) covers[count++] = frame.Area;
        }
        return count >= 2 && FullyCovered(target, covers[..count]);
    }

    internal static bool FullyCovered(Rectangle target, ReadOnlySpan<Rectangle> covers)
    {
        using var remaining = new Region(target);
        foreach (var cover in covers) remaining.Exclude(cover);
        return !remaining.IsVisible(target);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Rect
    {
        public int Left, Top, Right, Bottom;
        public readonly Rectangle Area => Rectangle.FromLTRB(Left, Top, Right, Bottom);
    }

    [DllImport("user32.dll")] private static extern nint GetWindow(nint window, int command);
    [DllImport("user32.dll")] private static extern int GetWindowLongW(nint window, int index);
    [DllImport("user32.dll")] private static extern int GetWindowRgnBox(nint window, out Rect bounds);
    [DllImport("user32.dll")] private static extern bool GetLayeredWindowAttributes(nint window, out int key, out byte alpha, out int flags);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(nint window, int attribute, out Rect value, int size);
    [DllImport("dwmapi.dll")] private static extern int DwmGetWindowAttribute(nint window, int attribute, out int value, int size);
}
