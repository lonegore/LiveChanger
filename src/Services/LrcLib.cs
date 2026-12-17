using System.Text.Json;

namespace LiveChanger;

internal static class LrcLib
{
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false, AllowAutoRedirect = false })
    {
        Timeout = TimeSpan.FromSeconds(8),
        MaxResponseContentBufferSize = 256_000,
        DefaultRequestHeaders = { { "User-Agent", "LiveChanger/1.4 (https://github.com/lonegore/LiveChanger)" } }
    };

    private sealed record Entry(string? TrackName, string? ArtistName, double Duration, string? SyncedLyrics);

    internal static async Task<string?> ReadAsync(string title, string artist, double duration, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(title) || string.IsNullOrWhiteSpace(artist) ||
            title.Length > 240 || artist.Length > 240 || !double.IsFinite(duration) || duration <= 0) return null;
        var uri = new Uri($"https://lrclib.net/api/get?artist_name={Uri.EscapeDataString(artist)}" +
            $"&track_name={Uri.EscapeDataString(title)}&duration={(int)Math.Round(duration)}");
        try
        {
            // Avoid requests for tracks skipped while the listener is browsing.
            await Task.Delay(350, token);
            byte[] data = await Client.GetByteArrayAsync(uri, token);
            var entry = JsonSerializer.Deserialize<Entry>(data, JsonSerializerOptions.Web);
            if (entry?.SyncedLyrics is { Length: > 0 and <= 100_000 } text &&
                Math.Abs(entry.Duration - duration) <= 2 &&
                string.Equals(title, entry.TrackName, StringComparison.OrdinalIgnoreCase) &&
                string.Equals(artist, entry.ArtistName, StringComparison.OrdinalIgnoreCase)) return text;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException) { }
        return null;
    }
}
