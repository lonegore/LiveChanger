using System.Security.Cryptography;
using System.Text.Json;

namespace LiveChanger;

internal sealed record LyricChoice(long Id = 0, string? Local = null, int Offset = 0);

internal sealed class LyricsStore(string root)
{
    private readonly string cache = Path.Combine(root, "LyricsCache");
    private readonly string choices = Path.Combine(root, "Lyrics");
    private readonly Lock gate = new();
    private const int MaxFile = 1_000_000;
    private static readonly System.Buffers.SearchValues<char> Hex = System.Buffers.SearchValues.Create("0123456789abcdef");

    internal static string Key(string service, LyricSong song, long selected = 0)
    {
        var identity = JsonSerializer.SerializeToUtf8Bytes(new { service, song.Artist, song.Title, song.Album,
            Seconds = Math.Round(song.Duration), selected });
        return Convert.ToHexStringLower(SHA256.HashData(identity));
    }

    private static T? Read<T>(string directory, string key) where T : class
    {
        try
        {
            var file = new FileInfo(Path.Combine(directory, key + ".json"));
            if (file.Exists && file.Length <= MaxFile && !file.Attributes.HasFlag(FileAttributes.ReparsePoint))
                return JsonSerializer.Deserialize<T>(File.ReadAllBytes(file.FullName));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException) { }
        return null;
    }

    private static void Write(string directory, string key, object value)
    {
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(value);
        if (bytes.Length > MaxFile) throw new IOException("Lyrics file too large.");
        Directory.CreateDirectory(directory);
        string path = Path.Combine(directory, key + ".json"), temporary = path + "." + Path.GetRandomFileName();
        try
        {
            File.WriteAllBytes(temporary, bytes);
            File.Move(temporary, path, true);
        }
        finally { File.Delete(temporary); }
    }

    internal LyricChoice Choice(string key)
    {
        lock (gate)
        {
            var saved = Read<LyricChoice>(choices, key);
            return saved is { Id: >= 0, Offset: >= -300 and <= 300 } && (saved.Local == null || LrcLib.IsLrc(saved.Local))
                ? saved : new();
        }
    }

    internal void Save(string key, LyricChoice choice)
    {
        lock (gate)
        {
            if (choice == new LyricChoice())
            {
                if (Directory.Exists(choices)) File.Delete(Path.Combine(choices, key + ".json"));
            }
            else Write(choices, key, choice);
        }
    }

    internal LyricText? Cached(string key, long selected, bool plain)
    {
        lock (gate)
        {
            var saved = Read<LyricText>(cache, key);
            if (saved == null || saved.Id <= 0 || selected != 0 && selected != saved.Id) return null;
            if (saved.Plain != null) return plain && saved.Plain.Length <= 100_000 ? saved : null;
            if (saved.Lines == null) return LrcLib.IsLrc(saved.Text) ? saved : null;
            return saved.Lines.Length is > 0 and <= 2000 && saved.Lines.All(l => l is { Text: not null, Words: not null }
                && l.Words.All(w => w != null)) ? saved : null;
        }
    }

    internal void Cache(string key, LyricText text)
    {
        lock (gate)
        {
            try
            {
                Write(cache, key, text);
                Trim(false);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
    }

    internal long Trim(bool clear)
    {
        lock (gate)
        {
            var folder = new DirectoryInfo(cache);
            if (!folder.Exists || folder.Attributes.HasFlag(FileAttributes.ReparsePoint)) return 0;
            long bytes = 0;
            int count = 0;
            foreach (var file in folder.EnumerateFiles("*.json").OrderByDescending(f => f.LastWriteTimeUtc))
            {
                if (file.Name.Length != 69 || file.Name.AsSpan(0, 64).ContainsAnyExcept(Hex) ||
                    file.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                if (clear || ++count > 150 || bytes + file.Length > 12 * 1024 * 1024) file.Delete();
                else bytes += file.Length;
            }
            return bytes;
        }
    }
}
