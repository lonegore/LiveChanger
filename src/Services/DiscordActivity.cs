using System.Text;
using System.Text.RegularExpressions;

namespace LiveChanger;

internal sealed partial record DiscordActivity(long Key, string Title, string Artist, string Service,
    string? Image, string? Url, bool English, long Start, long End, bool Paused, bool ShowService,
    bool ServiceHeader, string? Icon, int SpeedPercent)
{
    [GeneratedRegex(@"\A/track/[a-zA-Z0-9]{22}\z")]
    private static partial Regex SpotifyPath();
    [GeneratedRegex(@"\A/[a-zA-Z0-9_-]+/[a-zA-Z0-9_-]+\z")]
    private static partial Regex SoundCloudPath();
    [GeneratedRegex(@"\A-?[0-9]{1,15}_[0-9]{1,15}\z")]
    private static partial Regex VkId();

    // Build public links only. Site URLs can contain private share keys.
    internal static string? Link(string service, string? identity, long id) => service switch
    {
        "yandex" when id > 0 && !MusicTrack.IsStandalone(id) => $"https://music.yandex.ru/track/{id}",
        "spotify" when identity != null && SpotifyPath().IsMatch(identity) => "https://open.spotify.com" + identity,
        "soundcloud" when identity is { Length: <= 220 } && SoundCloudPath().IsMatch(identity) =>
            "https://soundcloud.com" + identity,
        "vk" when identity != null && VkId().IsMatch(identity) => "https://vk.com/audio" + identity,
        _ => null
    };

    // My Vibe often shows only plain text. Never assume the first search hit is the recording.
    internal static string? YandexLink(MediaDisplay heard, MusicTrack[] results)
    {
        var song = heard.Track;
        var cover = CoverCatalog.PlayerCoverUri(song.PlayerCover, thumbnail: true);
        MusicTrack? match = null;
        foreach (var row in results)
        {
            if (row.Id <= 0 || row.Standalone || row.DurationMs <= 0 || heard.Duration <= 0 ||
                Math.Abs(row.DurationMs / 1000d - heard.Duration) > 2 ||
                !row.Artist.Trim().Equals(song.Artist.Trim(), StringComparison.OrdinalIgnoreCase) ||
                !row.Title.Trim().Equals(song.Title.Trim(), StringComparison.OrdinalIgnoreCase) ||
                (cover != null && row.Thumbnail != null && row.Thumbnail != cover)) continue;
            if (match != null) return null;
            match = row;
        }
        return match?.Link.AbsoluteUri;
    }

    internal static DiscordActivity? Create(MediaDisplay? display, double rate, MusicProvider provider,
        bool english, long now, bool showService = true, bool serviceHeader = false, bool showSpeed = false,
        bool showIcon = true, CatalogCover? catalogCover = null)
    {
        if (display is not { } song || song.Track.Site != provider || rate is not (0 or >= 0.1 and <= 4) ||
            !double.IsFinite(song.Position) || song.Position < 0 || song.Duration is not (>= 0 and <= 86400) ||
            (song.Duration > 0 && song.Position >= song.Duration) ||
            string.IsNullOrWhiteSpace(song.Track.Title)) return null;

        var track = song.Track;
        var cover = track.PlayerCover;
        var (service, image, icon) = provider.Service switch
        {
            "spotify" => ("Spotify", CoverCatalog.SpotifyCoverUri(cover),
                "https://open.spotifycdn.com/cdn/images/icons/Spotify_MWP_192.ebf939fd.png"),
            "soundcloud" => ("SoundCloud", CoverCatalog.SoundCloudCoverUri(cover),
                "https://a-v2.sndcdn.com/assets/images/sc-icons/ios-a62dfc8fe7.png"),
            "vk" => (english ? "VK Music" : "VK Музыка", CoverCatalog.VkCoverUri(cover),
                "https://vk.com/images/icons/pwa/apple/default.png"),
            _ => (english ? "Yandex Music" : "Яндекс Музыка", CoverCatalog.PlayerCoverUri(cover),
                "https://music.yandex.ru/apple-touch-icon.png")
        };
        // Yandex can omit the artwork entirely. Reuse the validated download the player displays.
        if (provider == MusicProvider.Yandex && catalogCover is { Source: "Yandex" or "Deezer" } found)
            image = found.Address;
        string? artwork = image is { Query.Length: 0, Fragment.Length: 0, AbsoluteUri.Length: <= 256 }
            ? image.AbsoluteUri : null;
        // Discord advances at wall-clock speed. Scale both bounds to preserve the heard fraction.
        bool timed = rate > 0 && song.Duration > 0;
        long start = timed ? now - (long)Math.Round(song.Position / rate) : 0;
        long end = timed ? now + (long)Math.Ceiling((song.Duration - song.Position) / rate) : 0;
        return new(track.Key, track.Title, track.Artist, service, artwork,
            showService || serviceHeader ? track.TrackUrl : null, english, start, end, rate == 0 && song.Duration > 0, showService,
            serviceHeader, serviceHeader && showIcon ? icon : null, showSpeed ? (int)Math.Round(rate * 100) : 0);
    }

    internal bool SameAs(DiscordActivity? last) => last != null && last.Key == Key &&
        last.Service == Service && last.ShowService == ShowService && last.ServiceHeader == ServiceHeader && last.Icon == Icon &&
        last.English == English && last.Image == Image && last.Url == Url &&
        last.Paused == Paused && last.SpeedPercent == SpeedPercent &&
        Math.Abs(last.Start - Start) <= 2 && Math.Abs(last.End - End) <= 2;

    private static string Label(string value, int limit = 128)
    {
        var result = new StringBuilder();
        foreach (var rune in value.Trim().EnumerateRunes())
        {
            if (result.Length + rune.Utf16SequenceLength > limit) break;
            result.Append(Rune.IsControl(rune) ? " " : rune.ToString());
        }
        return result.ToString();
    }

    internal object Payload(bool textOnly = false)
    {
        var caption = ShowService ? Service : null;
        var artist = string.IsNullOrWhiteSpace(Artist) ? null : Artist;
        var state = artist ?? caption;
        if (SpeedPercent > 0)
        {
            var speed = FormattableString.Invariant($"×{SpeedPercent / 100d:0.##}");
            if (!English) speed = speed.Replace('.', ',');
            state = state == null ? speed : $"{Label(state, 128 - 3 - speed.Length)} · {speed}";
        }
        else if (state != null) state = Label(state);
        var picture = Image ?? Icon;
        var project = new { label = English ? "LiveChanger on GitHub" : "LiveChanger на GitHub", url = "https://github.com/lonegore/LiveChanger" };
        var buttons = Url == null ? new[] { project } :
            new[] { new { label = English ? "Open track" : "Открыть трек", url = Url }, project };
        return new
        {
            type = 2,
            name = !textOnly && ServiceHeader ? Service : null,
            details = Label(Paused ? "⏸ " + Title : Title),
            state,
            timestamps = End == 0 ? null : new { start = Start, end = End },
            assets = textOnly || picture == null ? null : new
            {
                large_image = picture, large_text = artist == null ? null : caption,
                small_image = Image == null ? null : Icon
            },
            buttons = textOnly ? null : buttons
        };
    }
}
