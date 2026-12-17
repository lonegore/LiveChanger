using System.Text.Json;
using System.Text.Json.Serialization;

namespace LiveChanger;

internal sealed record MusicCredit(long Id, string Name);
internal sealed record MusicTile(long Id, string Name, int? Year, [property: JsonIgnore] Uri? Cover);
internal sealed record MusicProfile(MusicTile Header, MusicCredit[] Artists, int Tracks, long? Likes,
    MusicTile[] Albums, MusicTile[] Similar);
internal sealed record MusicTrack(long Id, string Title, string Artist, string Album, int DurationMs,
    long AlbumId, [property: JsonIgnore] Uri? Thumbnail)
{
    public MusicCredit[] Artists { get; init; } = [];
    public bool? Liked { get; init; }
    internal static bool IsStandalone(long id) => id >= 600_000_000_000_000;
    public bool Standalone => IsStandalone(Id);
    internal Uri Link => new(AlbumId > 0 ? $"https://music.yandex.ru/album/{AlbumId}/track/{Id}"
        : $"https://music.yandex.ru/track/{Id}");
}

internal sealed record MusicPage(MusicTrack[] Tracks, int Total, int PerPage, MusicProfile? Profile = null);

internal static class YandexMusic
{
    internal static readonly Uri Home = new("https://music.yandex.ru/");
    internal static readonly Uri Login = new("https://passport.yandex.ru/auth?retpath=https%3A%2F%2Fmusic.yandex.ru%2F");

    // Between songs WebView2 can briefly publish the page title as a track.
    internal static bool IsPageTitle(string title, string? artist)
    {
        if (!string.IsNullOrWhiteSpace(artist)) return false;
        var text = title.AsSpan().Trim();
        return IsBrand(text, "Яндекс Музыка") || IsBrand(text, "Yandex Music");

        static bool IsBrand(ReadOnlySpan<char> value, string brand) =>
            value.StartsWith(brand, StringComparison.OrdinalIgnoreCase) &&
            (value.Length == brand.Length || value[brand.Length..].TrimStart() is ['—' or '–' or '-' or ':' or '|', ..]);
    }

    internal static bool IsSite(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.IdnHost is "music.yandex.ru" or "passport.yandex.ru" or "id.yandex.ru" or "oauth.yandex.ru"
            or "music.yandex.com" or "passport.yandex.com" or "id.yandex.com" or "oauth.yandex.com"
            // Passport prepares the session and posts it to the sync host before returning to Music.
            or "sso.passport.yandex.ru" or "sso.ya.ru";

    private static readonly HttpClient Client = new(new HttpClientHandler
    {
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate
    })
    {
        DefaultRequestHeaders = { { "User-Agent", "LiveChanger (+https://github.com/lonegore/LiveChanger)" } },
        MaxResponseContentBufferSize = 3_000_000,
        Timeout = TimeSpan.FromSeconds(10)
    };

    private sealed record Search(Result? Result);
    private sealed record ChartResponse(ChartResult? Result);
    private sealed record ChartResult(Chart? Chart);
    private sealed record Chart(ChartRow?[]? Tracks);
    private sealed record ChartRow(Track? Track);
    private sealed record Recordings(Track?[]? Result);
    private sealed record Result(string? Text, TrackList? Tracks);
    private sealed record TrackList(int Total, int PerPage, Track?[]? Results);
    private sealed record Track(long Id, string? Title, string? Version, Artist?[]? Artists,
        Album?[]? Albums, int DurationMs, string? CoverUri);
    private sealed record Artist(string? Name, long Id, Photo? Cover, string? OgImage, Counts? Counts, long? LikesCount);
    private sealed record Photo(string? Uri);
    private sealed record Counts(int Tracks);
    private sealed record Album(long Id, string? Title, string? CoverUri);
    private sealed record AlbumResponse(ReleaseData? Result);
    private sealed record ReleaseData(long Id, string? Title, string? CoverUri, int? Year, long? LikesCount,
        Artist?[]? Artists, Track?[][]? Volumes, string? ReleaseDate);
    private sealed record ArtistResponse(Performer? Result);
    private sealed record Performer(Artist? Artist, Track?[]? PopularTracks, ReleaseData[]? Albums, Artist[]? SimilarArtists);
    private sealed record ArtistTracks(Discography? Result);
    private sealed record Discography(Track?[]? Tracks, Pager? Pager);
    private sealed record Pager(int Total);

    private static MusicCredit[] Credits(Artist?[]? artists) =>
        (artists ?? []).OfType<Artist>().Where(a => !string.IsNullOrWhiteSpace(a.Name))
            .Select(a => new MusicCredit(a.Id, a.Name!)).ToArray();

    private static Uri? Cover(string? path) => CoverCatalog.CoverUri(path ?? "", yandex: true, thumbnail: true);
    private static MusicTile Tile(Artist artist) => new(artist.Id, artist.Name!, null, Cover(artist.Cover?.Uri ?? artist.OgImage));
    private static MusicTile Tile(ReleaseData album) => new(album.Id, album.Title!, album.Year, Cover(album.CoverUri));
    private static MusicTile Header(MusicTile tile) => tile.Cover?.AbsolutePath.EndsWith("/100x100", StringComparison.Ordinal) == true
        ? tile with { Cover = new Uri(tile.Cover, "300x300") } : tile;

    internal static async Task<MusicPage> ProfileAsync(string source, long id, int page, CancellationToken token)
    {
        var path = source switch
        {
            "album" => $"albums/{id}/with-tracks",
            "artist" => $"artists/{id}",
            _ => $"artists/{id}/tracks?page={page}&page-size={PageSize}"
        };
        var data = await Client.GetByteArrayAsync(new Uri($"https://api.music.yandex.net/{path}"), token).ConfigureAwait(false);
        if (source == "album") return ParseAlbum(data);
        if (source == "artist") return ParseArtist(data);
        var list = JsonSerializer.Deserialize<ArtistTracks>(data, JsonSerializerOptions.Web)?.Result;
        if (list?.Tracks == null || list.Pager == null) throw new JsonException();
        return BuildPage(list.Tracks, list.Pager.Total, PageSize);
    }

    internal static MusicPage ParseAlbum(ReadOnlySpan<byte> data)
    {
        var album = JsonSerializer.Deserialize<AlbumResponse>(data, JsonSerializerOptions.Web)?.Result;
        if (album is not { Id: > 0, Title.Length: > 0, Volumes: { } discs }) throw new JsonException();
        var tracks = discs.SelectMany(disc => disc).ToArray();
        var page = BuildPage(tracks, tracks.Length, Math.Max(1, tracks.Length), album);
        return page with { Profile = new(Header(Tile(album)), Credits(album.Artists), page.Tracks.Length, album.LikesCount, [], []) };
    }

    internal static MusicPage ParseArtist(ReadOnlySpan<byte> data)
    {
        var info = JsonSerializer.Deserialize<ArtistResponse>(data, JsonSerializerOptions.Web)?.Result;
        if (info?.Artist is not { Id: > 0, Name.Length: > 0 } artist) throw new JsonException();
        var tracks = info.PopularTracks ?? [];
        var albums = (info.Albums ?? []).Where(a => a is { Id: > 0, Title.Length: > 0 })
            .OrderByDescending(a => a.ReleaseDate, StringComparer.Ordinal).DistinctBy(a => a.Id).Select(Tile).ToArray();
        var similar = (info.SimilarArtists ?? []).Where(a => a is { Id: > 0, Name.Length: > 0 }).Select(Tile).ToArray();
        return BuildPage(tracks, tracks.Length, Math.Max(1, tracks.Length)) with
        {
            Profile = new(Header(Tile(artist)), [], artist.Counts?.Tracks ?? tracks.Length, artist.LikesCount, albums, similar)
        };
    }

    internal static async Task<MusicPage> SearchAsync(string query, int page, CancellationToken token)
    {
        var uri = new Uri($"https://api.music.yandex.net/search?type=track&page={page}&text={Uri.EscapeDataString(query)}");
        return Parse(await Client.GetByteArrayAsync(uri, token).ConfigureAwait(false));
    }

    internal const int PageSize = 20;

    internal static async Task<MusicPage> ChartAsync(int page, CancellationToken token)
    {
        var uri = new Uri("https://api.music.yandex.net/landing3/chart/world");
        return ParseChart(await Client.GetByteArrayAsync(uri, token).ConfigureAwait(false), page);
    }

    internal static MusicPage ParseChart(ReadOnlySpan<byte> json, int page)
    {
        var chart = JsonSerializer.Deserialize<ChartResponse>(json, JsonSerializerOptions.Web)?.Result?.Chart;
        var entries = chart?.Tracks ?? throw new JsonException();
        return BuildPage(entries.Skip(page * PageSize).Select(entry => entry?.Track), entries.Length, PageSize);
    }

    internal static async Task<MusicPage> TracksAsync(long[] ids, int total, CancellationToken token)
    {
        if (ids.Length == 0) return new([], total, PageSize);
        var uri = new Uri($"https://api.music.yandex.net/tracks?track-ids={string.Join(',', ids)}");
        var data = await Client.GetByteArrayAsync(uri, token).ConfigureAwait(false);
        var tracks = JsonSerializer.Deserialize<Recordings>(data, JsonSerializerOptions.Web)?.Result ?? throw new JsonException();
        return BuildPage(ids.Select(id => tracks.FirstOrDefault(track => track?.Id == id)), total, PageSize);
    }

    internal static MusicPage Parse(ReadOnlySpan<byte> json)
    {
        var result = JsonSerializer.Deserialize<Search>(json, JsonSerializerOptions.Web)?.Result ?? throw new JsonException();
        if (result.Tracks == null && result.Text != null) return new([], 0, 20);
        if (result.Tracks is not { Results: { } rows, PerPage: > 0, Total: >= 0 } list) throw new JsonException();
        return BuildPage(rows, list.Total, list.PerPage);
    }

    private static MusicPage BuildPage(IEnumerable<Track?> rows, int total, int perPage, ReleaseData? release = null)
    {
        var tracks = new List<MusicTrack>();
        var ids = new HashSet<long>();
        foreach (var row in rows.Take(release == null ? PageSize : perPage))
        {
            if (row == null || row.Id <= 0 || string.IsNullOrWhiteSpace(row.Title) || !ids.Add(row.Id)) continue;
            var album = row.Albums?.FirstOrDefault();
            string title = string.IsNullOrWhiteSpace(row.Version) ? row.Title : $"{row.Title} ({row.Version})";
            var credits = Credits(row.Artists);
            string artist = string.Join(", ", credits.Select(a => a.Name));
            var cover = Cover(row.CoverUri ?? release?.CoverUri ?? album?.CoverUri);
            tracks.Add(new(row.Id, title, artist, release?.Title ?? album?.Title ?? "", row.DurationMs,
                release?.Id ?? album?.Id ?? 0, cover) { Artists = credits });
        }
        return new([.. tracks], total, perPage);
    }

    internal static async Task<string?> ThumbnailAsync(Uri uri, CancellationToken token, HttpClient? client = null)
    {
        try
        {
            byte[] data = await (client ?? Client).GetByteArrayAsync(uri, token).ConfigureAwait(false);
            if (data is [0xff, 0xd8, 0xff, ..] && data.Length <= 128_000)
                return "data:image/jpeg;base64," + Convert.ToBase64String(data);
            if (data is [137, 80, 78, 71, 13, 10, 26, 10, ..] && data.Length <= 2_500_000)
                return "data:image/png;base64," + Convert.ToBase64String(data);
        }
        catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException)
        {
            token.ThrowIfCancellationRequested();
        }
        return null;
    }
}
