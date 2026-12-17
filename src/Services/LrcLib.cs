using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace LiveChanger;

internal sealed record LyricSong(string Title, string Artist, string Album, double Duration)
{
    internal bool Searchable => Title.Length is > 0 and <= 240 && Artist.Length is > 0 and <= 240 &&
        !string.IsNullOrWhiteSpace(Title) && !string.IsNullOrWhiteSpace(Artist);
}

internal sealed record LyricText(long Id, string? Text, string? Plain, WordLine[]? Lines)
{
    internal bool HasWords => Lines?.Any(line => line.Words.Length > 0) == true || LrcLib.HasWordTags(Text);
}
internal sealed record LyricCandidate(long Id, string TrackName, string ArtistName, string? AlbumName,
    double Duration, bool HasSyncedLyrics, bool HasWordSync, bool HasPlainLyrics);

internal static partial class LrcLib
{
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
    {
        BaseAddress = new("https://lrclib.net/api/"),
        Timeout = TimeSpan.FromSeconds(8),
        MaxResponseContentBufferSize = 2_000_000,
        DefaultRequestHeaders = { { "User-Agent", $"LiveChanger/{Application.ProductVersion.Split('+')[0]} (https://github.com/lonegore/LiveChanger)" } }
    };
    private static readonly SemaphoreSlim Gate = new(1, 1);
    private static long nextRequest;

    internal sealed record Entry(long Id, string? TrackName, string? ArtistName, string? AlbumName,
        double Duration, bool Instrumental = false, bool HasSyncedLyrics = false, bool HasWordSync = false,
        bool HasPlainLyrics = false, string? SyncedLyrics = null, string? PlainLyrics = null, string? Lyricsfile = null)
    {
        internal bool Valid => !Instrumental && Id > 0 && Duration is > 0 and <= 3600 &&
            TrackName is { Length: > 0 and <= 500 } && ArtistName is { Length: > 0 and <= 500 } && AlbumName?.Length is not > 500;
        internal bool Synced => HasWordSync || HasSyncedLyrics || !string.IsNullOrWhiteSpace(SyncedLyrics);
        internal bool HasPlain => HasPlainLyrics || !string.IsNullOrWhiteSpace(PlainLyrics);
        internal LyricCandidate Summary => new(Id, TrackName!, ArtistName!, AlbumName, Duration, Synced, HasWordSync, HasPlain);

        internal LyricText? Read(bool plain)
        {
            if (!Valid) return null;
            var lines = HasWordSync ? WordLyrics.Parse(Lyricsfile, Duration) : null;
            if (lines != null) return new(Id, null, null, lines);
            if (IsLrc(SyncedLyrics)) return new(Id, SyncedLyrics, null, null);
            return plain && PlainLyrics is { Length: > 0 and <= 100_000 } && !string.IsNullOrWhiteSpace(PlainLyrics)
                ? new(Id, null, PlainLyrics, null) : null;
        }
    }

    [GeneratedRegex(@"\[\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?\]\s*[^\s\[]", RegexOptions.NonBacktracking)]
    private static partial Regex Timestamp();
    internal static bool IsLrc(string? text) => text is { Length: > 0 and <= 100_000 } && Timestamp().IsMatch(text);

    [GeneratedRegex(@"<\d{1,3}:[0-5]\d(?:[.:]\d{1,3})?>", RegexOptions.NonBacktracking)]
    private static partial Regex WordTag();
    internal static bool HasWordTags(string? text) => text != null && WordTag().IsMatch(text);

    [GeneratedRegex(@"[^\p{L}\p{M}\p{Nd}]+")]
    private static partial Regex Separators();
    internal static string Normalize(string? name) =>
        Separators().Replace((name ?? "").Normalize(NormalizationForm.FormKC).ToLowerInvariant(), " ").Trim();

    [GeneratedRegex(@"\s*(?:[,;&]|\b(?:feat(?:uring)?|ft)\.?\s+)\s*", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex Collaborators();
    private static string Artist(string? name) =>
        string.Join('|', Collaborators().Split(name ?? "").Select(Normalize).Where(s => s.Length > 0));

    // Keep every version qualifier and every credited artist in automatic matches.
    internal static bool Matches(LyricSong song, Entry item) => item.Valid && Math.Abs(item.Duration - song.Duration) <= 2 &&
        Normalize(song.Title) is { Length: > 0 } title && title == Normalize(item.TrackName) &&
        Artist(song.Artist) is { Length: > 0 } artist && artist == Artist(item.ArtistName);

    internal static Entry? Best(LyricSong song, IEnumerable<Entry> results, bool plain)
    {
        var album = Normalize(song.Album);
        var matches = results.Where(e => Matches(song, e) && (e.Synced || plain && e.HasPlain))
            .DistinctBy(e => e.Id).GroupBy(e => (e.Synced, album.Length > 0 && Normalize(e.AlbumName) == album,
                e.HasWordSync, -Math.Abs(e.Duration - song.Duration))).MaxBy(g => g.Key);
        if (matches == null || matches.Select(e => Normalize(e.AlbumName)).Distinct().Skip(1).Any()) return null;
        return matches.First();
    }

    private static async Task<T?> GetAsync<T>(string path, CancellationToken token) where T : class
    {
        await Gate.WaitAsync(token).ConfigureAwait(false);
        try
        {
            long wait = nextRequest - Environment.TickCount64;
            if (wait > 1500) throw new HttpRequestException("LRCLIB cooldown");
            if (wait > 0) await Task.Delay((int)wait, token).ConfigureAwait(false);
            nextRequest = Environment.TickCount64 + 750;
            using var response = await Client.GetAsync(path, token).ConfigureAwait(false);
            if (response.StatusCode == HttpStatusCode.NotFound) return null;
            if (response.StatusCode is HttpStatusCode.TooManyRequests or HttpStatusCode.ServiceUnavailable)
            {
                var retry = response.Headers.RetryAfter;
                var delay = retry?.Delta ?? retry?.Date - DateTimeOffset.UtcNow ?? TimeSpan.FromSeconds(15);
                nextRequest = Environment.TickCount64 + (long)Math.Clamp(delay.TotalMilliseconds, 1000, 86_400_000) +
                    Random.Shared.Next(100, 500);
            }
            response.EnsureSuccessStatusCode();
            if (response.Content.Headers.ContentType?.MediaType != "application/json") throw new JsonException();
            return JsonSerializer.Deserialize<T>(await response.Content.ReadAsByteArrayAsync(token).ConfigureAwait(false),
                JsonSerializerOptions.Web);
        }
        finally { Gate.Release(); }
    }

    private static string Query(LyricSong song) =>
        $"artist_name={Uri.EscapeDataString(song.Artist)}&track_name={Uri.EscapeDataString(song.Title)}";

    internal static async Task<Entry[]> SearchAsync(LyricSong song, string? query, CancellationToken token)
    {
        if (!song.Searchable && string.IsNullOrWhiteSpace(query)) return [];
        string args = string.IsNullOrWhiteSpace(query) ? Query(song) : $"q={Uri.EscapeDataString(query)}";
        Entry?[]? hits;
        try { hits = await GetAsync<Entry?[]>("v2/search?" + args, token).ConfigureAwait(false); }
        catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.BadRequest or HttpStatusCode.InternalServerError)
        {
            hits = null;
        }
        hits ??= await GetAsync<Entry?[]>("search?" + args, token).ConfigureAwait(false);
        return (hits ?? []).OfType<Entry>().Where(e => e.Valid && (e.Synced || e.HasPlain)).Take(20).ToArray();
    }

    internal static async Task<Entry?> ByIdAsync(long id, CancellationToken token)
    {
        var entry = await GetAsync<Entry>("get/" + id.ToString(CultureInfo.InvariantCulture), token).ConfigureAwait(false);
        return entry?.Id == id && entry.Valid ? entry : null;
    }

    internal static async Task<LyricText?> ReadByIdAsync(long id, bool plain, CancellationToken token) =>
        (await ByIdAsync(id, token).ConfigureAwait(false))?.Read(plain);

    internal static async Task<LyricText?> FindAsync(LyricSong song, LyricOptions options, CancellationToken token,
        bool wordsOnly = false)
    {
        if (!options.AllowLookup || !song.Searchable || song.Duration is not (>= 1 and <= 3600)) return null;
        string album = song.Album.Length is > 0 and <= 240 ? "&album_name=" + Uri.EscapeDataString(song.Album) : "";
        var direct = await GetAsync<Entry>($"get?{Query(song)}&duration={(int)Math.Round(song.Duration)}{album}", token)
            .ConfigureAwait(false);
        var fallback = direct != null && Matches(song, direct) ? direct.Read(options.Plain) : null;
        if (fallback?.HasWords == true) return fallback;
        if (wordsOnly) fallback = null;
        if (!options.Enhanced) return fallback;
        try
        {
            var hits = await SearchAsync(song, null, token).ConfigureAwait(false);
            var best = Best(song, wordsOnly ? hits.Where(e => e.HasWordSync) : hits, options.Plain);
            if (best == null || best.Id == direct?.Id || fallback?.Text != null && !best.HasWordSync) return fallback;
            var entry = best.SyncedLyrics != null ? best : await ByIdAsync(best.Id, token).ConfigureAwait(false);
            if (entry != null && Matches(song, entry) && entry.Read(options.Plain) is { } result &&
                (!wordsOnly || result.HasWords) && (result.Plain == null || fallback == null)) return result;
        }
        catch (Exception ex) when (fallback != null && ex is HttpRequestException or JsonException or TaskCanceledException)
        {
            token.ThrowIfCancellationRequested();
        }
        return fallback;
    }
}
