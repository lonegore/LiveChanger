namespace LiveChanger;

// The sign-in flow may leave the player origin. Only player documents can
// load the audio processor or receive a shared PCM buffer.
internal sealed class MusicProvider(string key, string profile, Uri home, string[] origins)
{
    internal static readonly MusicProvider Yandex = new("yandex-music", "YandexMusic", YandexMusic.Home,
        ["https://music.yandex.ru", "https://music.yandex.com"]);
    internal static readonly MusicProvider Vk = new("vk-music", "VKMusic", new("https://vk.com/music"),
        ["https://vk.com", "https://vk.ru"]);

    internal string Key => key;
    internal string Profile => profile;
    internal Uri Home => home;
    internal IReadOnlyList<string> Origins => origins;

    internal bool IsPlayer(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.UserInfo.Length == 0 &&
        origins.Contains(uri.GetLeftPart(UriPartial.Authority), StringComparer.Ordinal);

    internal bool Allows(string url) => this == Yandex ? YandexMusic.IsSite(url) :
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps &&
        uri.IsDefaultPort && uri.UserInfo.Length == 0 &&
        uri.IdnHost is "vk.com" or "vk.ru" or "id.vk.com" or "id.vk.ru" or "login.vk.com" or "login.vk.ru"
            or "oauth.vk.com" or "oauth.vk.ru";
}
