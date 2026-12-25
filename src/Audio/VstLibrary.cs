using System.Text.Json;

namespace LiveChanger;

internal sealed record VstSlot(Guid Id, Guid Key, string Name, bool Enabled = true, bool Unloaded = false);

internal sealed record VstChain
{
    public bool Enabled { get; init; }
    public VstSlot[] Slots { get; init; } = [];
    internal bool IsValid() => Slots is { Length: <= 16 } &&
        Slots.All(s => s != null && s.Id != Guid.Empty && s.Key != Guid.Empty && s.Name is { Length: > 0 and <= 256 }) &&
        Slots.DistinctBy(s => s.Id).Count() == Slots.Length;
    internal bool Same(VstChain other) => Enabled == other.Enabled && Slots.AsSpan().SequenceEqual(other.Slots);
}

internal sealed record VstPlugin(Guid Key, string ClassId, string Path, string Name, string Vendor, bool Favorite = false);

internal sealed class VstLibrary
{
    private static readonly string FileName = Path.Combine(VstHost.Root, "library.json");
    public List<string> Folders { get; init; } = [];
    public List<string> Excluded { get; init; } = [];
    public List<VstPlugin> Plugins { get; init; } = [];
    internal static readonly string[] Standard =
    [
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonProgramFiles), "VST3"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Steinberg", "VstPlugins"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "VstPlugins"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Steinberg", "VstPlugins")
    ];
    internal IEnumerable<string> ScanFolders => Standard.Except(Excluded, StringComparer.OrdinalIgnoreCase)
        .Union(Folders, StringComparer.OrdinalIgnoreCase);

    internal void AddFolder(string path)
    {
        Excluded.RemoveAll(p => p.Equals(path, StringComparison.OrdinalIgnoreCase));
        if (!ScanFolders.Contains(path, StringComparer.OrdinalIgnoreCase)) Folders.Add(path);
    }

    internal void RemoveFolder(string path)
    {
        Folders.RemoveAll(p => p.Equals(path, StringComparison.OrdinalIgnoreCase));
        if (ScanFolders.Contains(path, StringComparer.OrdinalIgnoreCase)) Excluded.Add(path);
    }

    internal static bool Module(string? path) => path != null && Path.IsPathFullyQualified(path) &&
        path.EndsWith(".vst3", StringComparison.OrdinalIgnoreCase) && !path.Any(char.IsControl) &&
        !path.StartsWith(@"\\", StringComparison.Ordinal);

    internal static VstLibrary Read()
    {
        if (!File.Exists(FileName)) return new();
        var catalog = JsonSerializer.Deserialize<VstLibrary>(File.ReadAllText(FileName));
        if (catalog?.Plugins == null || catalog.Folders == null || catalog.Excluded == null ||
            catalog.Plugins.Any(p => p == null || !Module(p.Path) || !Guid.TryParseExact(p.ClassId, "N", out _) ||
                p.Name is not { Length: > 0 and <= 256 } || p.Vendor == null) ||
            catalog.Folders.Concat(catalog.Excluded).Any(f => string.IsNullOrEmpty(f) || !Path.IsPathFullyQualified(f))) throw new JsonException();
        catalog.Excluded.RemoveAll(p => !Standard.Contains(p, StringComparer.OrdinalIgnoreCase));
        return catalog;
    }

    internal static void Write(string path, string value)
    {
        Directory.CreateDirectory(VstHost.Root);
        File.WriteAllText(path + ".tmp", value);
        File.Move(path + ".tmp", path, true);
    }

    internal void Save() => Write(FileName, JsonSerializer.Serialize(this));

    internal static IEnumerable<string> Find(string folder)
    {
        if (!Directory.Exists(folder)) yield break;
        var options = new EnumerationOptions { IgnoreInaccessible = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var path in Directory.EnumerateFileSystemEntries(folder, "*", options))
        {
            if (Module(path)) yield return path;
            else if (Directory.Exists(path))
                foreach (var child in Find(path)) yield return child;
        }
    }

    internal List<VstPlugin> Scan(string path, CancellationToken token)
    {
        if (!Module(path) || !Path.Exists(path)) return [];
        using var scanner = new VstHost(scan: true);
        using var cancel = token.Register(scanner.Kill);
        var fields = scanner.Send($"scan\t-\t{path}", 15000).Split('\t');
        List<VstPlugin> result = [];
        if (fields[0] != "scan") return result;
        for (int i = 1; i + 2 < fields.Length; i += 3)
        {
            if (!Guid.TryParseExact(fields[i], "N", out _) || fields[i + 1].Length is 0 or > 256) continue;
            int index = Plugins.FindIndex(p => p.ClassId == fields[i] && p.Path.Equals(path, StringComparison.OrdinalIgnoreCase));
            var old = index < 0 ? null : Plugins[index];
            var item = new VstPlugin(old?.Key ?? Guid.NewGuid(), fields[i], path, fields[i + 1], fields[i + 2], old?.Favorite ?? false);
            if (index >= 0) Plugins[index] = item;
            else Plugins.Add(item);
            result.Add(item);
        }
        return result;
    }
}
