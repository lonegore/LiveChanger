using System.Runtime.InteropServices;
using System.Text.Json;

namespace LiveChanger;

internal sealed record HotkeySettings(bool Enabled = false, Dictionary<string, int>? Bindings = null)
{
    // Same packing as WM_HOTKEY: low word = modifiers, high word = virtual key.
    private static int CtrlAlt(Keys key) => ((int)key << 16) | 3;
    internal static readonly Dictionary<string, int> Defaults = new()
    {
        ["play"] = CtrlAlt(Keys.Space), ["previous"] = CtrlAlt(Keys.Left), ["next"] = CtrlAlt(Keys.Right),
        ["volumeDown"] = CtrlAlt(Keys.Down), ["volumeUp"] = CtrlAlt(Keys.Up), ["mute"] = CtrlAlt(Keys.M),
        ["like"] = CtrlAlt(Keys.L),
        ["slower"] = CtrlAlt(Keys.OemMinus), ["faster"] = CtrlAlt(Keys.Oemplus), ["normal"] = CtrlAlt(Keys.D0),
        ["preset1"] = CtrlAlt(Keys.D1), ["preset2"] = CtrlAlt(Keys.D2), ["preset3"] = CtrlAlt(Keys.D3),
        ["start"] = CtrlAlt(Keys.S), ["reset"] = CtrlAlt(Keys.R)
    };

    internal HotkeySettings? Validated()
    {
        if (Bindings == null) return this;
        if (Bindings.Count != Defaults.Count) return null;
        HashSet<int> assigned = [];
        foreach (var (name, code) in Bindings)
        {
            if (!Defaults.ContainsKey(name)) return null;
            if (code == 0) continue;
            int modifiers = code & 0xffff, key = code >> 16;
            bool function = key is >= 112 and <= 122 or >= 124 and <= 135; // F12 is reserved by Windows.
            if (!assigned.Add(code) || modifiers > 7 || (!function && ((modifiers & 3) == 0 ||
                key is not (32 or >= 33 and <= 40 or 45 or >= 48 and <= 57 or >= 65 and <= 90 or
                    >= 96 and <= 107 or >= 109 and <= 111 or >= 186 and <= 192 or >= 219 and <= 222))))
                return null;
        }
        return this;
    }
}

internal sealed partial class MainForm
{
    private readonly Dictionary<int, (string Action, int Code)> registeredHotkeys = [];

    private void UnregisterHotkeys()
    {
        foreach (int id in registeredHotkeys.Keys) _ = UnregisterHotKey(Handle, id);
        registeredHotkeys.Clear();
    }

    private void RegisterHotkeys()
    {
        UnregisterHotkeys();
        var (enabled, saved) = settings.Hotkeys;
        var bindings = saved ?? HotkeySettings.Defaults;
        List<string> conflicts = [];
        if (enabled)
        {
            int id = 0;
            foreach (var name in HotkeySettings.Defaults.Keys)
            {
                int code = bindings[name];
                if (code == 0) continue;
                const int noRepeat = 0x4000;
                if (RegisterHotKey(Handle, ++id, (code & 7) | noRepeat, code >> 16))
                    registeredHotkeys.Add(id, (name, code));
                else conflicts.Add(name);
            }
        }
        Send(new { type = "hotkeys", enabled, bindings, defaults = HotkeySettings.Defaults, conflicts });
    }

    private void ConfigureHotkeys(JsonElement value)
    {
        // Let the recorder receive even combinations already assigned to LiveChanger.
        if (value.ValueKind == JsonValueKind.String && value.GetString() == "record")
        {
            UnregisterHotkeys();
            return;
        }
        if (value.ValueKind == JsonValueKind.Object && value.Deserialize<HotkeySettings>(WebJson)?.Validated() is { } updated)
            SaveSettings(CurrentControls with { Hotkeys = updated });
        RegisterHotkeys();
    }

    private void HandleHotkey(int id, int code)
    {
        if (!pageReady || !registeredHotkeys.TryGetValue(id, out var binding) || binding.Code != code) return;
        OnUi(async () =>
        {
            if (!registeredHotkeys.TryGetValue(id, out var current) || current != binding) return;
            try { await RunHotkeyAsync(binding.Action); }
            catch (Exception ex)
            {
                error = new($"Ошибка: {ex.Message}", $"Error: {ex.Message}");
                SendState();
            }
        });
    }

    private async Task RunHotkeyAsync(string action)
    {
        if (action is "play" or "previous" or "next" or "start" or "reset")
        {
            await HandleCommandAsync(action, default);
            return;
        }
        if (action is "slower" or "faster" or "normal" or "preset1" or "preset2" or "preset3")
        {
            int target = action switch
            {
                "slower" => speed - 1,
                "faster" => speed + 1,
                "normal" => 100,
                _ => PresetSpeed(action[^1] - '1')
            };
            if (target is < 75 or > 125 || target == speed) return;
            await HandleCommandAsync("speed", JsonSerializer.SerializeToElement(target));
            Send(new { type = "hotkeySpeed", speed });
            return;
        }

        int step = action == "volumeUp" ? 1 : -1;
        if (!MusicSelected)
        {
            if (action == "like") return;
            if (action == "mute") await TogglePlayerMuteAsync();
            else
            {
                SyncVolumeSource();
                var source = volumeSource;
                await InspectVolumeAsync();
                if (!MusicSelected && source == volumeSource && volumePercent is { } level)
                    await SetPlayerVolumeAsync(Math.Clamp(level + step, 0, 100));
            }
            return;
        }

        // Dock polling sleeps when minimized. Read the site on demand, especially before changing a like.
        if (!musicReady || musicSite?.CoreWebView2 is not { } core || !await ReadMusicDockAsync(core)) return;
        if (action != "like" && dockState?.Volume == null) await PrepareMusicVolumeAsync();
        if (!MusicSelected || musicSite?.CoreWebView2 != core || dockState is not { } song) return;
        double? amount = null;
        if (action == "like")
        {
            if (heardDisplay == null || !CanRateMusic || song.Like is not (1 or 2) || song.LoginRequired) return;
        }
        else if (action != "mute")
        {
            if (song.Volume is not { } volume || (song.Mute == 2 && step < 0)) return;
            if (song.Mute == 2) volume = 0;
            double increment = IsYandex && (volume < 1 || (volume == 1 && step < 0)) ? 0.1 : 1;
            amount = Math.Clamp(volume + step * increment, 0, 100);
            action = "volume";
        }
        await MusicControlAsync(JsonSerializer.SerializeToElement(new
        {
            action, key = song.Key, amount, title = heardDisplay?.Track.Title, artist = heardDisplay?.Track.Artist,
            identity = song.Identity, liked = song.Like != 2
        }), fromPlayer: true);
        SendState();
    }

    private int PresetSpeed(int index) =>
        settings.Appearance?.SpeedPresets is { } presets && index < presets.Length && presets[index] is >= 75 and <= 125
            ? presets[index] : 90 + index * 10;

    [DllImport("user32.dll")] private static extern bool RegisterHotKey(nint hwnd, int id, int modifiers, int key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(nint hwnd, int id);
}
