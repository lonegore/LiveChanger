using System.Diagnostics;
using System.Runtime.InteropServices;
using Interop.UIAutomationClient;

namespace LiveChanger;

internal static class PlayerVolume
{
    private static readonly string[] Names =
        ["Volume", "Player volume", "Change volume", "Громкость", "Громкость плеера", "Изменить громкость"];

    public static Control? FindControl(AudioProcess process)
    {
        try
        {
            nint window = WindowOf(process);
            if (window == 0)
                return null;
            // The managed UIA wrapper uses the default focus policy. In Chromium
            // SetValue can then restore a minimized player and take keyboard focus.
            IUIAutomation2 client = new CUIAutomation8();
            client.AutoSetFocus = 0;
            if (client.AutoSetFocus != 0)
                return null;
            client.ConnectionTimeout = 800;
            client.TransactionTimeout = 1000;
            var root = client.ElementFromHandle(window);
            var sliders = root.FindAll(TreeScope.TreeScope_Descendants, client.CreatePropertyCondition(
                UIA_PropertyIds.UIA_ControlTypePropertyId, UIA_ControlTypeIds.UIA_SliderControlTypeId));
            Control? result = null;
            for (int i = 0; i < sliders.Length; i++)
            {
                var slider = sliders.GetElement(i);
                if (!Names.Contains(slider.CurrentName, StringComparer.OrdinalIgnoreCase) || slider.CurrentIsEnabled == 0 ||
                    slider.GetCurrentPattern(UIA_PatternIds.UIA_RangeValuePatternId) is not IUIAutomationRangeValuePattern range ||
                    range.CurrentIsReadOnly != 0)
                    continue;
                double minimum = range.CurrentMinimum, span = range.CurrentMaximum - minimum;
                if (!double.IsFinite(span) || span <= 0)
                    continue;
                if (result != null)
                    return null;
                result = new Control(client, range, minimum, span);
            }
            return result;
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or ArgumentException or InvalidCastException)
        {
            return null;
        }
    }

    public static bool ShowPlayer(AudioProcess process)
    {
        nint window = WindowOf(process);
        if (window != 0)
        {
            if (IsIconic(window))
                ShowWindowAsync(window, 9);
            return SetForegroundWindow(window);
        }
        return false;
    }

    internal sealed class Control(IUIAutomation2 client, IUIAutomationRangeValuePattern pattern, double minimum, double span)
    {
        public int Percent { get; private set; } = ToPercent(pattern.CurrentValue, minimum, span);

        private static int ToPercent(double value, double minimum, double span) =>
            (int)Math.Clamp(Math.Round(100 * (value - minimum) / span), 0, 100);

        public bool SetPercent(int percent)
        {
            try
            {
                if (client.AutoSetFocus != 0)
                    return false;
                pattern.SetValue(minimum + span * percent / 100);
                // Chromium can acknowledge before its accessibility tree is updated.
                for (int i = 0; i < 5; i++)
                {
                    if (i > 0) Thread.Sleep(35);
                    Percent = ToPercent(pattern.CurrentValue, minimum, span);
                    if (Percent == percent)
                        return true;
                }
                return false;
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException or ArgumentException)
            {
                return false;
            }
        }
    }

    private static nint WindowOf(AudioProcess source)
    {
        try
        {
            using var process = Process.GetProcessById(source.Id);
            return process.StartTime == source.Started ? process.MainWindowHandle : 0;
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or System.ComponentModel.Win32Exception)
        {
            return 0;
        }
    }

    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint window);
    [DllImport("user32.dll")] private static extern bool ShowWindowAsync(nint window, int command);
    [DllImport("user32.dll")] private static extern bool IsIconic(nint window);
}
