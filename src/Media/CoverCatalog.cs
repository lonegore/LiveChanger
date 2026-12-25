using System.Buffers;
using System.Drawing.Imaging;
using System.Text;
using System.Text.Json;

namespace LiveChanger;

internal readonly record struct CoverQuery(string Artist, string Title, string Album, int Seconds,
    long YandexId = 0, string? YandexTitle = null, long YandexAlbumId = 0);
internal readonly record struct CatalogCover(string Source, string Image, int Edge, Uri Address);

internal static class CoverCatalog
{
    private static readonly HttpClient Client = CreateClient();
    private static readonly SearchValues<char> HexDigits = SearchValues.Create("0123456789abcdef");
    internal static HttpClient CreateClient(string? proxy = null) => new(new HttpClientHandler
    {
        Proxy = proxy == null ? null : new System.Net.WebProxy(proxy),
        AllowAutoRedirect = false,
        UseCookies = false,
        AutomaticDecompression = System.Net.DecompressionMethods.GZip | System.Net.DecompressionMethods.Deflate
    })
    {
        DefaultRequestHeaders = { { "User-Agent", "LiveChanger/1.0 (+https://github.com/lonegore/LiveChanger)" } },
        MaxResponseContentBufferSize = 3_000_000
    };

    internal static Uri? PlayerCoverUri(string? cover, bool thumbnail = false) =>
        cover is { Length: > 0 and < 320 } &&
        cover.All(c => char.IsAsciiLetterOrDigit(c) || c is '/' or '.' or '-' or '_') &&
        !cover.Contains("..", StringComparison.Ordinal)
            ? CoverUri($"avatars.yandex.net/get-music-content/{cover}/%%", true, thumbnail) : null;

    internal static Uri? SpotifyCoverUri(string? address, bool thumbnail = false)
    {
        const string prefix = "https://i.scdn.co/image/";
        if (address?.Length != prefix.Length + 40 || !address.StartsWith(prefix, StringComparison.Ordinal) ||
            address.AsSpan(prefix.Length).ContainsAnyExcept(HexDigits)) return null;
        if (thumbnail && address.StartsWith(prefix + "ab67616d0000b273", StringComparison.Ordinal))
            return new Uri(prefix + "ab67616d00004851" + address[^24..]);
        return new Uri(address);
    }

    internal static Uri? SoundCloudCoverUri(string? address) =>
        address is { Length: > 0 and < 400 } && Uri.TryCreate(address, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.IdnHost is "i1.sndcdn.com" or "i2.sndcdn.com" && uri.Query.Length == 0 && uri.Fragment.Length == 0 &&
        uri.AbsolutePath.StartsWith("/artworks-", StringComparison.Ordinal) &&
        uri.AbsolutePath.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) ? uri : null;

    internal static Uri? VkCoverUri(string? address) =>
        address is { Length: > 0 and < 1500 } && Uri.TryCreate(address, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        (uri.IdnHost.EndsWith(".userapi.com", StringComparison.Ordinal) ||
         uri.IdnHost.EndsWith(".vkuseraudio.net", StringComparison.Ordinal)) &&
        uri.AbsolutePath.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) ? uri : null;

    public static async Task<CatalogCover?> FindAsync(CoverQuery query, CancellationToken token, string? playerCover = null,
        string? soundCloudProxy = null)
    {
        var spotify = SpotifyCoverUri(playerCover);
        if ((spotify ?? SoundCloudCoverUri(playerCover)) is { } artwork)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            using var routed = spotify != null || soundCloudProxy == null ? null : CreateClient(soundCloudProxy);
            return await DownloadAsync(artwork, spotify == null ? "SoundCloud" : "Spotify", timeout.Token, routed);
        }
        var vk = VkCoverUri(playerCover);
        var exact = vk ?? PlayerCoverUri(playerCover);
        if (exact != null)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(4));
            var image = await DownloadAsync(exact, vk == null ? "Yandex" : "VK", timeout.Token);
            token.ThrowIfCancellationRequested();
            if (image != null) return image;
        }
        string text = Uri.EscapeDataString($"{query.Artist} {query.Title}");
        (string? Url, bool Yandex, bool ById)[] sources =
        [
            (query.YandexId > 0 ? $"https://api.music.yandex.net/tracks/{query.YandexId}" : null, true, true),
            ($"https://api.music.yandex.net/search?type=track&page=0&text={text}", true, false),
            ($"https://api.deezer.com/search?limit=15&q={text}", false, false)
        ];
        foreach (var (url, yandex, byId) in sources)
        {
            if (url == null) continue;
            token.ThrowIfCancellationRequested();
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
            timeout.CancelAfter(TimeSpan.FromSeconds(6));
            try
            {
                byte[] json = await Client.GetByteArrayAsync(new Uri(url), timeout.Token);
                using var results = JsonDocument.Parse(json);
                var match = Match(results.RootElement, query, yandex, byId, out bool ambiguous);
                if (ambiguous) return null;
                if (match == null || match == exact) continue;
                var image = await DownloadAsync(match, yandex ? "Yandex" : "Deezer", timeout.Token);
                if (image != null) return image;
            }
            catch (Exception ex) when (ex is HttpRequestException or JsonException or IOException or
                ArgumentException or InvalidOperationException or OperationCanceledException)
            {
                token.ThrowIfCancellationRequested();
            }
        }
        return null;
    }

    private static async Task<CatalogCover?> DownloadAsync(Uri uri, string source, CancellationToken token, HttpClient? client = null)
    {
        try
        {
            byte[] bytes = await (client ?? Client).GetByteArrayAsync(uri, token);
            using var stream = new MemoryStream(bytes, writable: false);
            using var picture = Image.FromStream(stream);
            if (picture.Width != picture.Height || picture.Width < (source is "SoundCloud" or "VK" or "Spotify" ? 250 : 600) ||
                picture.Width > 2048) return null;
            string? type = picture.RawFormat.Equals(ImageFormat.Jpeg) ? "jpeg" :
                picture.RawFormat.Equals(ImageFormat.Png) ? "png" : null;
            if (type == null) return null;
            return new CatalogCover(source, $"data:image/{type};base64," + Convert.ToBase64String(bytes), picture.Width, uri);
        }
        catch (Exception ex) when (ex is HttpRequestException or IOException or ArgumentException or
            InvalidOperationException or System.Runtime.InteropServices.ExternalException or
            OperationCanceledException or OutOfMemoryException)
        {
            // GDI+ can also report malformed images as OutOfMemoryException.
            return null;
        }
    }

    private static string Key(string value)
    {
        var key = new StringBuilder();
        foreach (char c in value.ToLowerInvariant())
            if (char.IsLetterOrDigit(c)) key.Append(c == 'ё' ? 'е' : c);
        return key.ToString();
    }

    private static JsonElement Field(JsonElement item, string name) =>
        item.ValueKind == JsonValueKind.Object && item.TryGetProperty(name, out var value) ? value : default;

    private static string Text(JsonElement item, string name) =>
        Field(item, name) is { ValueKind: JsonValueKind.String } value ? value.GetString()! : "";

    internal static Uri? CoverUri(string address, bool yandex, bool thumbnail = false)
    {
        if (yandex)
            address = "https://" + address.Replace("%%", thumbnail ? "100x100" : "1000x1000", StringComparison.Ordinal);
        if (!Uri.TryCreate(address, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps ||
            !uri.IsDefaultPort || uri.UserInfo.Length != 0) return null;
        if (yandex)
            return uri.Host == "avatars.yandex.net" && uri.AbsolutePath.StartsWith("/get-music-content/", StringComparison.Ordinal)
                ? uri : null;
        return uri.Host is "cdn-images.dzcdn.net" or "e-cdns-images.dzcdn.net" &&
            uri.AbsolutePath.StartsWith("/images/cover/", StringComparison.Ordinal) ? uri : null;
    }

    internal static Uri? Match(JsonElement root, CoverQuery query, bool yandex, bool byId = false) =>
        Match(root, query, yandex, byId, out _);

    internal static Uri? Match(JsonElement root, CoverQuery query, bool yandex, bool byId, out bool ambiguous)
    {
        ambiguous = false;
        var rows = byId ? Field(root, "result") :
            yandex ? Field(Field(Field(root, "result"), "tracks"), "results") : Field(root, "data");
        if (rows.ValueKind != JsonValueKind.Array) return null;
        string artist = Key(query.Artist), title = Key(query.Title), album = Key(query.Album);
        if (artist.Length == 0 || title.Length == 0) return null;
        Uri? best = null;
        string siteTitle = Key(query.YandexTitle ?? "");
        bool extended = siteTitle.Length > 0 && siteTitle != title;
        if (!yandex && (extended || query.YandexId > 0)) return null;
        bool identified = yandex && query.YandexId > 0;
        Uri? inferred = null;
        int bestScore = -1;
        foreach (var row in rows.EnumerateArray())
        {
            if ((byId || identified) && (!identified ||
                !long.TryParse(Field(row, "id").ToString(), out long id) || id != query.YandexId)) continue;
            string name = Key(Text(row, "title"));
            string version = Key(Text(row, yandex ? "version" : "title_version"));
            bool featured = version.StartsWith("feat", StringComparison.Ordinal);
            // Validate the full site title against separate catalog fields. The
            // version can be arbitrary text, including localized credits.
            if (extended && (version.Length == 0 || name != title || name + version != siteTitle)) continue;
            if (name != title && name + version != title &&
                (yandex || !featured || Key(Text(row, "title_short")) != title)) continue;

            var artists = Field(row, "artists");
            string[] names = yandex && artists.ValueKind == JsonValueKind.Array
                ? artists.EnumerateArray().Select(a => Key(Text(a, "name"))).ToArray()
                : [Key(Text(Field(row, "artist"), "name"))];
            bool allArtists = artist == string.Concat(names);
            if (names.Length == 0 || (artist != names[0] && !allArtists)) continue;

            var duration = Field(row, yandex ? "durationMs" : "duration");
            double seconds = duration.ValueKind == JsonValueKind.Number ? duration.GetDouble() / (yandex ? 1000 : 1) : 0;
            if (query.Seconds > 0 && seconds > 0 && Math.Abs(seconds - query.Seconds) > 4) continue;
            bool sameRecording = yandex && allArtists && query.Seconds > 0 && seconds > 0 &&
                Math.Abs(seconds - query.Seconds) <= 2;
            if (extended && (!allArtists || (!identified && !sameRecording))) continue;
            // When even the website omits the version, require all artists,
            // a close duration and one unambiguous artwork across editions.
            bool omitted = !identified && !extended && name == title && version is not ("" or "explicit" or "original");
            if (omitted && (!featured || siteTitle.Length > 0))
            {
                if (!sameRecording) continue;
                // External players have no corroborating Yandex credits.
                if (siteTitle.Length == 0 && (!version.StartsWith("prodby", StringComparison.Ordinal) ||
                    version.Contains("remix", StringComparison.Ordinal) || version.Contains("live", StringComparison.Ordinal)))
                    continue;
            }

            var albums = Field(row, "albums");
            var release = yandex && albums.ValueKind == JsonValueKind.Array
                ? albums.EnumerateArray().FirstOrDefault() : Field(row, "album");
            // A recording may appear on several albums. The track's default
            // artwork can differ from the edition linked by the web player.
            if (identified && query.YandexAlbumId > 0 && albums.ValueKind == JsonValueKind.Array)
            {
                var linked = albums.EnumerateArray().FirstOrDefault(a =>
                    long.TryParse(Field(a, "id").ToString(), out long albumId) && albumId == query.YandexAlbumId);
                if (CoverUri(Text(linked, "coverUri"), true) is { } linkedCover) return linkedCover;
            }
            string releaseTitle = Key(Text(release, "title"));
            int score = album.Length > 0 && (album == releaseTitle || album == releaseTitle + "single") ? 4 : 0;
            if (seconds > 0 && Math.Abs(seconds - query.Seconds) < 2) score += 2;
            if (allArtists) score++;
            if (!omitted && score <= bestScore) continue;
            string address = yandex ? Text(row, "coverUri") : Text(release, "cover_xl");
            if (yandex && address.Length == 0) address = Text(release, "coverUri");
            var candidate = CoverUri(address, yandex);
            if (candidate == null) continue;
            if (omitted || (extended && !identified))
            {
                if (inferred != null && inferred != candidate)
                {
                    ambiguous = true;
                    return null;
                }
                inferred = candidate;
                continue;
            }
            bestScore = score;
            best = candidate;
        }
        if (inferred != null && best != null && best != inferred)
        {
            ambiguous = true;
            return null;
        }
        return best ?? inferred;
    }
}
