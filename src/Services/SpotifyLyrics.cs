using System.Text.Json;
using System.Text.Json.Serialization;

namespace LiveChanger;

// Only the response already loaded by the current track's lyrics panel.
internal static class SpotifyLyrics
{
    internal static bool Matches(Uri uri, string? identity) =>
        uri.Scheme == "https" && uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        (uri.IdnHost is "spclient.wg.spotify.com" or "open.spotify.com" ||
         uri.IdnHost.EndsWith(".spclient.spotify.com", StringComparison.Ordinal)) &&
        uri.AbsolutePath.Split('/') is ["", "color-lyrics", "v2", "track", var id, ..] &&
        id.Length == 22 && id.All(char.IsAsciiLetterOrDigit) && identity == "/track/" + id;

    private sealed record Payload(Lyrics? Lyrics);
    private sealed record Lyrics(string? SyncType, Line?[]? Lines);
    private sealed record Line([property: JsonNumberHandling(JsonNumberHandling.AllowReadingFromString)] int? StartTimeMs,
        string? Words);

    internal static WordLine[]? Parse(string json, double duration)
    {
        if (json.Length is 0 or > 100_000 || duration is <= 0 or > 86400) return null;
        try
        {
            if (JsonSerializer.Deserialize<Payload>(json, JsonSerializerOptions.Web)?.Lyrics is not
                { SyncType: "LINE_SYNCED" or "SYLLABLE_SYNCED", Lines: { Length: > 0 and <= 2000 } rows }) return null;
            var result = new WordLine[rows.Length];
            int previous = -1;
            for (int i = 0; i < rows.Length; i++)
            {
                if (rows[i] is not { StartTimeMs: int ms, Words: { Length: <= 2000 } words } ||
                    ms < 0 || ms < previous || ms > (duration + 2) * 1000) return null;
                previous = ms;
                result[i] = new(ms / 1000d, words.Trim() is "" or "♪" ? "" : words.Trim(), []);
            }
            return result.Any(line => line.Text.Length > 0) ? result : null;
        }
        catch (JsonException) { return null; }
    }
}
