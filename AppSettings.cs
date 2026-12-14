using System.Text.Json;

namespace LiveChanger;

internal sealed record Appearance(string Language, string Theme, string Accent, bool Motion, bool Expanded,
    int[]? SpeedPresets = null, bool DetailedReverb = false);

internal sealed record AppSettings
{
    public static string DataDirectory { get; } = Path.Combine(AppContext.BaseDirectory, "Data");
    private static readonly string FileName = Path.Combine(AppContext.BaseDirectory, "LiveChanger.settings.json");
    private static readonly JsonSerializerOptions Format = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public Appearance? Appearance { get; init; }
    public int SpeedPercent { get; init; } = 100;
    public ReverbSettings Reverb { get; init; } = new();
    public string? OutputId { get; init; }
    public string? CableId { get; init; }
    public bool EntireComputer { get; init; }
    public string PauseBehavior { get; init; } = "keep";
    public bool KeepQueueOnSkip { get; init; }
    public bool PreserveFullBuffer { get; init; }
    public bool OnlineArtwork { get; init; } = true;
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
