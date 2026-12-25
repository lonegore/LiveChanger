using System.Buffers.Binary;
using System.Text.Json;

namespace LiveChanger;

internal readonly record struct OriginalOptions(bool Audio, bool Albums, bool Lyrics, bool Info);

internal sealed partial class OriginalIndex
{
    private static readonly Uri Source = new("https://raw.githubusercontent.com/fcensor-data/FkCensorData/main/list_v2.json");
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
    {
        MaxResponseContentBufferSize = 5_000_000,
        Timeout = TimeSpan.FromSeconds(10)
    };
    private Catalog? catalog;
    private long expires;
    private Task? loading;
    internal int? Count => catalog?.Audio.Count;
    internal DateTimeOffset? Updated { get; private set; }
    internal bool Failed { get; private set; }

    internal async Task UpdateAsync(bool refresh, CancellationToken token)
    {
        // A cancelled search must not interrupt a concurrent manual refresh.
        if (loading is not { IsCompleted: false } && (refresh || Environment.TickCount64 >= expires))
            loading = LoadAsync();
        if (loading != null) await loading.WaitAsync(token);
    }

    private async Task LoadAsync()
    {
        try
        {
            var data = await Client.GetByteArrayAsync(Source);
            catalog = await Task.Run(() => Read(data));
            Updated = DateTimeOffset.UtcNow;
            Failed = false;
            expires = Environment.TickCount64 + (long)TimeSpan.FromHours(6).TotalMilliseconds;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            Failed = true;
            expires = Environment.TickCount64 + 30_000;
        }
    }

    internal long[]? Match(MusicTrack[] tracks) =>
        catalog == null ? null : tracks.Select(t => t.Id).Where(catalog.Audio.ContainsKey).ToArray();

    private sealed record IndexFile(Entry[]? Sources);
    private sealed record Entry(Storage[]? TracksStorages, Dictionary<long, Correction>? Tracks,
        Dictionary<long, Correction>? Albums);
    private sealed record Storage(string? UrlTemplate, JsonElement TrackIds);
    private sealed record Metadata(string? Lyrics);
    private sealed record Song(long Id);
    private sealed record Correction(string? Title, MusicCredit[]? Artists, string? CoverUri,
        Song[][]? Volumes, string? ReleaseDate, Metadata? __fckCensor);
    private readonly record struct RecordingInfo(string Prefix, long? Version, int DurationMs);
    private sealed record Catalog(Dictionary<long, RecordingInfo> Audio, Dictionary<long, Correction> Tracks,
        Dictionary<long, Correction> Albums);

    private const string Root = "raw.githubusercontent.com/fcensor-data/FkCensorData";
    private const string Assets = Root + "/refs/heads/main/";
    private static Catalog Read(ReadOnlyMemory<byte> data)
    {
        var index = JsonSerializer.Deserialize<IndexFile>(data.Span, JsonSerializerOptions.Web);
        var catalog = new Catalog([], [], []);
        foreach (var source in index?.Sources ?? [])
        {
            if (source == null) continue;
            Merge(source.Tracks, catalog.Tracks);
            Merge(source.Albums, catalog.Albums);
            // Metadata can contain lyrics-only entries. Only validated audio
            // storage paths identify a playable recording.
            foreach (var storage in source.TracksStorages ?? [])
            {
                if (storage?.UrlTemplate is not { } path || !path.StartsWith(Root + "_", StringComparison.Ordinal) ||
                    !path.EndsWith("/refs/heads/main/tracks/%%", StringComparison.Ordinal)) continue;
                var number = path.AsSpan(Root.Length + 1, path.IndexOf('/', Root.Length) - Root.Length - 1);
                if (number.Length is < 1 or > 3 || number.ContainsAnyExceptInRange('0', '9')) continue;
                if (storage.TrackIds.ValueKind != JsonValueKind.Array) continue;
                string prefix = $"https://{Root}_{number}/refs/heads/main/tracks/";
                foreach (var entry in storage.TrackIds.EnumerateArray())
                {
                    var value = entry.ValueKind == JsonValueKind.Object && entry.TryGetProperty("id", out var id) ? id : entry;
                    if (value.ValueKind != JsonValueKind.Number || !value.TryGetInt64(out long key) || key <= 0) continue;
                    long? version = entry.ValueKind == JsonValueKind.Object && entry.TryGetProperty("v", out var v) &&
                        v.ValueKind == JsonValueKind.Number && v.TryGetInt64(out long stamp) ? stamp : null;
                    int duration = entry.ValueKind == JsonValueKind.Object && entry.TryGetProperty("durationMs", out var d) &&
                        d.ValueKind == JsonValueKind.Number && d.TryGetInt32(out int ms) && ms is > 0 and <= 86_400_000 ? ms : 0;
                    catalog.Audio[key] = new(prefix, version, duration);
                }
            }
        }
        return catalog.Audio.Count > 0 ? catalog : throw new JsonException();

        static void Merge(Dictionary<long, Correction>? items, Dictionary<long, Correction> target)
        {
            if (items == null) return;
            foreach (var (id, item) in items)
                if (item != null && item.Artists?.Any(a => a == null || string.IsNullOrWhiteSpace(a.Name)) != true)
                    target[id] = item;
        }
    }

    internal static OriginalIndex Parse(ReadOnlyMemory<byte> data) => new() { catalog = Read(data) };
    internal bool HasRecording(long id) => catalog?.Audio.ContainsKey(id) == true;
    internal Uri? Recording(long id)
    {
        if (catalog == null || !catalog.Audio.TryGetValue(id, out var item)) return null;
        return new Uri(item.Version is { } v ? $"{item.Prefix}{id}?v={v}" : $"{item.Prefix}{id}");
    }

    // The catalog uses extensionless files, including fragmented AAC/MP4.
    // Inspect the complete recording, never an arbitrary byte-range slice.
    internal static string? RecordingType(ReadOnlySpan<byte> file)
    {
        if (file.StartsWith("ID3"u8) || (file.Length >= 2 && file[0] == 255 && (file[1] & 224) == 224))
            return "audio/mpeg";
        if (file.Length < 16 || !file[4..8].SequenceEqual("ftyp"u8)) return null;
        while (file.Length >= 8)
        {
            int length = BinaryPrimitives.ReadInt32BigEndian(file);
            if (length < 8 || length > file.Length) return null;
            if (file[4..8].SequenceEqual("moov"u8))
            {
                var header = file[8..length];
                return header.IndexOf("soun"u8) >= 0 && header.IndexOf("mp4a"u8) >= 0 && header.IndexOf("vide"u8) < 0
                    ? "audio/mp4" : null;
            }
            file = file[length..];
        }
        return null;
    }

    internal bool VirtualAlbum(long id) => id >= 2_000_000_000 && catalog?.Albums.ContainsKey(id) == true;

    internal Uri? Lyrics(long id)
    {
        string path = $"{Assets}lyrics/{id}.lrc";
        string? value = catalog?.Tracks.GetValueOrDefault(id)?.__fckCensor?.Lyrics;
        return value?.Split('?')[0] == path ? new Uri("https://" + path) : null;
    }

    private static Uri? Cover(long id, string? path) =>
        path == $"{Assets}covers/{id}.png" ? new Uri("https://" + path) :
        CoverCatalog.CoverUri(path ?? "", yandex: true, thumbnail: true);

    internal MusicTrack Correct(MusicTrack track, bool info)
    {
        if (catalog == null || (!info && !track.Standalone)) return track;
        var item = catalog.Tracks.GetValueOrDefault(track.Id);
        var album = catalog.Albums.GetValueOrDefault(track.AlbumId);
        if (item == null && album == null) return track;
        var artists = item?.Artists is { Length: > 0 } credits ? credits : track.Artists;
        return track with
        {
            Title = item?.Title ?? track.Title, Album = album?.Title ?? track.Album,
            Artists = artists, Artist = artists.Length == 0 ? track.Artist : string.Join(", ", artists.Select(a => a.Name)),
            Thumbnail = Cover(track.Id, item?.CoverUri) ?? Cover(track.AlbumId, album?.CoverUri) ?? track.Thumbnail
        };
    }

    private static MusicTile Tile(long id, Correction album) =>
        new(id, album.Title!, int.TryParse(album.ReleaseDate?.Split('-')[0], out int year) ? year : null, Cover(id, album.CoverUri));

    internal async Task<MusicPage> PageAsync(MusicPage? page, string? section, long id, OriginalOptions options, CancellationToken token)
    {
        var data = catalog;
        if (data != null && section == "album" && data.Albums.TryGetValue(id, out var album))
        {
            if (page == null && options.Albums && album.Title != null)
                page = new([], 0, 1, new(Tile(id, album), album.Artists ?? [], 0, null, [], []));
            if (page?.Profile is { } profile)
            {
                var header = profile.Header;
                if (options.Info) header = header with { Name = album.Title ?? header.Name, Cover = Cover(id, album.CoverUri) ?? header.Cover };
                var tracks = page.Tracks;
                if (options.Albums && album.Volumes != null)
                {
                    var order = album.Volumes.OfType<Song[]>().SelectMany(disc => disc).OfType<Song>()
                        .Select(t => t.Id).Where(key => key > 0).Distinct().Take(500).ToArray();
                    var known = tracks.DistinctBy(t => t.Id).ToDictionary(t => t.Id);
                    foreach (var batch in order.Where(key => !known.ContainsKey(key) && !MusicTrack.IsStandalone(key)).Chunk(20))
                    {
                        try
                        {
                            foreach (var row in (await YandexMusic.TracksAsync(batch, batch.Length, token)).Tracks)
                                known[row.Id] = row with { Album = header.Name, AlbumId = id };
                        }
                        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException)
                        { token.ThrowIfCancellationRequested(); }
                    }
                    foreach (long key in order.Where(key => !known.ContainsKey(key) && data.Audio.ContainsKey(key)))
                        if (data.Tracks.GetValueOrDefault(key)?.Title is { } name)
                            known[key] = new(key, name, "", header.Name, data.Audio[key].DurationMs, id, header.Cover)
                                { Artists = profile.Artists };
                    tracks = order.Concat(tracks.Select(t => t.Id)).Distinct().Where(known.ContainsKey).Select(key => known[key]).ToArray();
                }
                page = new(tracks, tracks.Length, Math.Max(1, tracks.Length), profile with { Header = header, Tracks = tracks.Length });
            }
        }
        if (page == null) throw new JsonException();
        if (data != null && section == "artist" && page.Profile is { } artist && options.Albums)
        {
            var extra = data.Albums.Where(a => a.Value.Title != null && a.Value.Artists?.Any(c => c.Id == id) == true)
                .Select(a => Tile(a.Key, a.Value));
            var albums = artist.Albums.Concat(extra).DistinctBy(a => a.Id).OrderByDescending(a => a.Year).ToArray();
            page = page with { Profile = artist with { Albums = albums } };
        }
        return page with { Tracks = page.Tracks.Select(t => Correct(t, options.Info)).ToArray() };
    }
}
