using System.Text.Json;

namespace LiveChanger;

internal sealed record Appearance(string Language, string Theme, string Accent, bool Motion, bool Expanded,
    int[]? SpeedPresets = null, bool DetailedReverb = false, bool DetailedBass = false,
    bool ServicesCollapsed = false, bool SiteGlow = true, string StartupTab = "player", bool LyricsEnabled = false,
    bool LyricsAutoLayout = true, string StartupService = "yandex", bool SoundCloudLyrics = false, bool VkLyrics = false,
    GlassSettings? Glass = null, string AnimationRate = "display", int CustomFps = 90,
    bool WindowsLyrics = false, Dictionary<string, LyricOptions>? LyricSources = null, bool SpotifyLyrics = false,
    string MarblePattern = "onyx", int BismuthDensity = 100, string BismuthPalette = "natural",
    string[]? BismuthColors = null, double BismuthBlur = 1.1)
{
    internal LyricOptions LyricsFor(string service) => LyricSources?.GetValueOrDefault(service) ??
        new(Online: service == "vk" && VkLyrics || service == "soundcloud" && SoundCloudLyrics);
}

internal sealed record LyricOptions(string Source = "auto", bool Online = false, bool Enhanced = true,
    bool Plain = false, bool? PreferWords = null)
{
    internal bool AllowLookup => Online && Source is "auto" or "lrclib";
    internal bool UpgradeOriginal => Online && Source == "auto" && PreferWords == true;
}

internal sealed record GlassSettings(bool Enabled, int Transparency, int Refraction, int Blur, int Shine,
    int Aberration, bool Marble, double Ior = 1.5, bool LensesOnly = false,
    bool LiquidLyrics = false, bool LyricDrops = false, bool LyricShine = true, int LyricHighlights = 25,
    double LyricReturnDelay = 1, int LyricReturnSpeed = 80);

internal sealed record EffectSettings(ReverbSettings Reverb, BassSettings Bass, bool Bypassed, EqualizerSettings Equalizer)
{
    public AtmosphereSettings Atmosphere { get; init; } = new();
    public VstChain Vst { get; init; } = new();
    public bool IsValid() => Reverb?.IsValid() == true && Bass?.IsValid() == true &&
        Equalizer?.IsValid() == true && Atmosphere?.IsValid() == true && Vst?.IsValid() == true;
}

internal sealed record SoundPreset(string Name, EffectSettings Effects)
{
    public bool IsValid() => !string.IsNullOrWhiteSpace(Name) && Name.Length <= 48 &&
        Effects?.IsValid() == true;
}

internal sealed record ProcessingSource(string Kind, string? Executable = null, string? AppId = null);

internal sealed record AppSettings
{
    public static string DataDirectory { get; } = Path.Combine(AppContext.BaseDirectory, "Data");
    private static readonly string FileName = Path.Combine(AppContext.BaseDirectory, "LiveChanger.settings.json");
    private static readonly JsonSerializerOptions Format = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public Appearance? Appearance { get; init; }
    public SoundCloudConnection SoundCloud { get; init; } = new();
    public bool AlternateSpotifyProfile { get; init; }
    public bool SpotifyMainIsNamed { get; init; }
    public HotkeySettings Hotkeys { get; init; } = new();
    public int SpeedPercent { get; init; } = 100;
    public ReverbSettings Reverb { get; init; } = new();
    public BassSettings Bass { get; init; } = new();
    public EqualizerSettings Equalizer { get; init; } = new();
    public AtmosphereSettings Atmosphere { get; init; } = new();
    public SoundPreset[] SoundPresets { get; init; } = [];
    public VstChain Vst { get; init; } = new();
    public bool EffectsBypassed { get; init; }
    public string? OutputId { get; init; }
    public string? CableId { get; init; }
    public bool EntireComputer { get; init; }
    public bool CaptureMusic { get; init; }
    public bool HasStarted { get; init; }
    public ProcessingSource? ResumeSource { get; init; }
    public long[] MusicLikes { get; init; } = [];
    public bool ShowOriginalMatches { get; init; } = true;
    public OriginalOptions Originals { get; init; }
    public string PauseBehavior { get; init; } = "keep";
    public bool KeepQueueOnSkip { get; init; }
    public bool PreserveFullBuffer { get; init; }
    public bool OnlineArtwork { get; init; } = true;
    public bool ClearCacheOnExit { get; init; }
    public bool DiscordPresence { get; init; }
    public bool DiscordShowService { get; init; } = true;
    public bool DiscordServiceHeader { get; init; }
    public bool DiscordShowIcon { get; init; } = true;
    public bool DiscordShowSpeed { get; init; }
    public int WindowWidth { get; init; }
    public int WindowHeight { get; init; }
    public bool Maximized { get; init; }

    public static AppSettings Load()
    {
        if (!File.Exists(FileName)) return new();
        return JsonSerializer.Deserialize<AppSettings>(File.ReadAllText(FileName), Format)
            ?? throw new JsonException();
    }

    public void Save()
    {
        // A crash during a write must not truncate the last valid configuration.
        string temporary = FileName + ".tmp";
        File.WriteAllText(temporary, JsonSerializer.Serialize(this, Format));
        File.Move(temporary, FileName, overwrite: true);
    }
}
