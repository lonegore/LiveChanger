namespace LiveChanger;

// The sign-in flow may leave the player origin. Only player documents can
// load the audio processor or receive a shared PCM buffer.
internal sealed class MusicProvider(string key, string profile, Uri home, string[] origins)
{
    internal static readonly MusicProvider Yandex = new("yandex-music", "YandexMusic", YandexMusic.Home,
        ["https://music.yandex.ru", "https://music.yandex.com"]);
    internal static readonly MusicProvider Vk = new("vk-music", "VKMusic", new("https://vk.com/music"),
        ["https://vk.com", "https://vk.ru"]);
    internal static readonly MusicProvider SoundCloud = new("soundcloud", "SoundCloud", new("https://soundcloud.com/discover"),
        ["https://soundcloud.com"]);
    internal static readonly MusicProvider Spotify = new("spotify", "Spotify", new("https://open.spotify.com/"),
        ["https://open.spotify.com"]);
    internal static readonly Uri SpotifyLogin = new("https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F");

    internal static MusicProvider ForService(string? name) => name switch
    {
        "vk" => Vk,
        "spotify" => Spotify,
        "soundcloud" => SoundCloud,
        _ => Yandex
    };

    internal string Key => key;
    internal string Service => this == Yandex ? "yandex" : this == Vk ? "vk" : key;
    internal string Profile => profile;
    internal Uri Home => home;
    internal IReadOnlyList<string> Origins => origins;

    internal bool IsPlayer(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.UserInfo.Length == 0 &&
        origins.Contains(uri.GetLeftPart(UriPartial.Authority), StringComparer.Ordinal);

    internal bool Allows(string url) => this == Yandex ? YandexMusic.IsSite(url) :
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        (this == Spotify ? uri.IdnHost is "open.spotify.com" or "accounts.spotify.com" or "challenge.spotify.com" or "www.spotify.com" :
         this == SoundCloud ? uri.IdnHost is "soundcloud.com" or "www.soundcloud.com" or "secure.soundcloud.com" :
            uri.IdnHost is "vk.com" or "vk.ru" or "id.vk.com" or "id.vk.ru" or "login.vk.com" or "login.vk.ru"
                 or "oauth.vk.com" or "oauth.vk.ru");

    internal static bool IsSpotifyLogin(string url) => Spotify.Allows(url) &&
        new Uri(url).IdnHost is "accounts.spotify.com" or "challenge.spotify.com";

    internal static bool IsSpotifyForm(string url) => Spotify.Allows(url) &&
        new Uri(url) is { IdnHost: "accounts.spotify.com" } uri &&
        uri.AbsolutePath.TrimEnd('/').EndsWith("/login", StringComparison.Ordinal);

    // Keep the Spotify form in place before it redirects to an external identity provider.
    internal bool IsExternalSignIn(string url)
    {
        if (this != Spotify || !Uri.TryCreate(url, UriKind.Absolute, out var uri)) return false;
        if (uri.IdnHost == "accounts.google.com") return true;
        if (uri.IdnHost != "accounts.spotify.com") return false;
        string path = uri.AbsolutePath.TrimEnd('/');
        return path.EndsWith("/login/google", StringComparison.Ordinal) ||
            path.EndsWith("/login/apple", StringComparison.Ordinal) ||
            path.EndsWith("/login/facebook", StringComparison.Ordinal);
    }
}
