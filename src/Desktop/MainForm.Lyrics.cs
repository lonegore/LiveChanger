using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private CancellationTokenSource? lyricsRequest;
    private bool lyricsVisible;
    private (long Id, LyricText? Value) lastLyrics;
    private long lyricsSerial;
    private sealed record LyricView(string? Status, string[]? Rows, int? Active);
    private bool CanClickLyrics => (IsYandex || IsSpotify) && CanRateMusic && heardDisplay != null && !readingQueue &&
        !minimized && musicBounds.IsEmpty && !mediaBusy && pendingSeek == null;
    private int lyricClick;

    private async Task SeekLyricAsync(JsonElement value)
    {
        if (heardDisplay is not { } heard || liveDisplay?.Track != heard.Track ||
            !value.TryGetProperty("id", out var id) || !id.TryGetInt64(out long key) || key != heard.Track.Key) return;
        if (value.TryGetProperty("time", out var time))
        {
            if (CanSeek && time.TryGetDouble(out double seconds) && seconds >= 0 && seconds < heard.Duration)
                await SeekAsync(seconds / heard.Duration);
            return;
        }
        // Cached lyrics have no timestamps outside Music. Let the site's own
        // line control seek, with the same FIFO policy as its progress bar.
        if (!MusicSelected || !value.TryGetProperty("row", out var row) || !row.TryGetInt32(out int index) || index is < 0 or >= 2000 ||
            musicSite?.CoreWebView2 is not { } core || !CanClickLyrics) return;
        int click = ++lyricClick;
        long serial = lyricsSerial;
        var captured = audio;
        try
        {
            for (int i = 0; i < 6; i++)
            {
                if (click != lyricClick || serial != lyricsSerial || lyricsRequest is not { IsCancellationRequested: false } ||
                    !lyricsVisible || !CanClickLyrics || heardDisplay?.Track != heard.Track || musicSite?.CoreWebView2 != core) return;
                string result = await core.ExecuteScriptAsync($"window.liveChangerSeekLyric?.({serial},{index},{i})");
                if (result == "true")
                {
                    if (!keepQueue && captured != null && audio == captured && MusicSelected &&
                        heardDisplay?.Track == heard.Track) JumpToLive();
                    nextDockCheck = 0;
                    return;
                }
                if (result != "null") return;
                await Task.Delay(40);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
    }

    private async Task SetLyricsVisibleAsync(bool visible)
    {
        lyricsVisible = visible;
        if (lyricsRequest == null) return;
        LayoutMusicSite();
        if (visible || musicSite?.CoreWebView2 is not { } core) return;
        // Leave manually opened site panels alone.
        try { await core.ExecuteScriptAsync(IsSpotify ? "window.liveChangerLyrics?.(0)" : "window.liveChangerCloseLyricsMenu?.()"); }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
    }

    private static bool IsLyricsResponse(Uri url, long trackId)
    {
        if (url.IdnHost is not ("api.music.yandex.ru" or "api.music.yandex.net" or
            "api.music.yandex.com" or "music.yandex.ru" or "music.yandex.com")) return false;
        // My Vibe has no track link. In that case the first numeric ID
        // comes from the current player's own synced-lyrics request.
        return url.AbsolutePath.TrimEnd('/').Split('/') is [.., "tracks", var song, "lyrics"] &&
            long.TryParse(song, out long number) && number > 0 && (trackId == 0 || trackId == number);
    }

    private readonly LyricsStore lyricsStore = new(AppSettings.DataDirectory);
    private CancellationTokenSource? lyricRead, lyricSearch;
    private string LyricService => MusicSelected ? provider.Service : "windows";
    private LyricOptions CurrentLyrics => settings.Appearance?.LyricsFor(LyricService) ?? new();
    private long? LyricKey => heardDisplay is { } heard &&
        (MusicSelected ? IsYandex || heard.Duration > 0 : selectedSession != null && mediaSession != null && heard.Duration > 0)
        ? heard.Track.Key : null;

    private static LyricSong Song(MediaDisplay display) =>
        new(display.Track.Title, display.Track.Artist, display.Track.Album, display.Duration);

    private async Task ReadSyncLyricsAsync(long id)
    {
        lyricRead?.Cancel();
        lyricSearch?.Cancel();
        if (id <= 0)
        {
            // Only the explicit off switch closes a panel we opened. A gap
            // between two Windows metadata events merely stops the reader.
            if (id == 0 && MusicSelected && (IsYandex || IsSpotify) && musicSite?.CoreWebView2 is { } site)
            {
                try { await site.ExecuteScriptAsync("window.liveChangerLyrics?.(0)"); }
                catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            }
            return;
        }
        if (heardDisplay is not { } heard || LyricKey != id) return;
        using var request = new CancellationTokenSource();
        lyricRead = request;
        lyricsVisible = true;
        var token = request.Token;
        var service = LyricService;
        var options = CurrentLyrics;
        var song = Song(heard);
        bool Current() => !IsDisposed && !token.IsCancellationRequested && LyricKey == id && LyricService == service;
        try
        {
            string key = LyricsStore.Key(service, song);
            var choice = await Task.Run(() => lyricsStore.Choice(key), token);
            if (!Current()) return;
            Send(new { type = "lyricChoice", id, choice.Offset, chosen = choice.Id != 0 || choice.Local != null });
            if (choice.Local != null)
            {
                Send(new { type = "syncLyrics", id, text = choice.Local, source = "local" });
                return;
            }
            string status = "unavailable";
            bool selected = choice.Id > 0 && options.AllowLookup;
            bool cached = false;
            string cacheKey = selected ? LyricsStore.Key(service, song, choice.Id) : key;
            async Task<LyricText?> LookupAsync(bool wordsOnly)
            {
                var saved = await Task.Run(() => lyricsStore.Cached(cacheKey, choice.Id, options.Plain), token);
                if (saved != null && (!wordsOnly || saved.HasWords))
                {
                    cached = true;
                    return saved;
                }
                await Task.Delay(350, token);
                if (!Current()) return null;
                try
                {
                    return selected ? await LrcLib.ReadByIdAsync(choice.Id, options.Plain, token)
                        : await LrcLib.FindAsync(song, options, token, wordsOnly);
                }
                catch (Exception ex) when (wordsOnly && ex is HttpRequestException or JsonException or OperationCanceledException)
                {
                    // A failed optional lookup must never displace the original.
                    return null;
                }
            }
            Task<LyricText?>? words = null;
            Task<LyricText?> FindWords() => words ??= LookupAsync(true);
            if (!selected && options.Source != "lrclib" && (service == "spotify" ||
                service == "yandex" && !MusicTrack.IsStandalone(currentTrack)))
            {
                status = musicReady && musicSite?.CoreWebView2 is { } site
                    ? await ReadSiteLyricsAsync(heard, site, request, options.UpgradeOriginal ? FindWords : null) : "missing";
                if (!Current() || status == "ready" && (!options.UpgradeOriginal || lastLyrics.Value?.HasWords == true)) return;
            }
            if (options.AllowLookup)
            {
                bool upgrade = status == "ready" || words != null;
                var found = await (upgrade ? FindWords() : LookupAsync(false));
                if (!Current() || upgrade && found == null) return;
                if (found != null)
                {
                    Send(new { type = "syncLyrics", id, found.Text, found.Plain, found.Lines, source = "lrclib", cached, upgrade });
                    if (!cached) await Task.Run(() => lyricsStore.Cache(cacheKey, found), token);
                    return;
                }
                status = "unavailable";
            }
            Send(new { type = "syncLyrics", id, status });
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            if (Current()) Send(new { type = "syncLyrics", id, status = "offline" });
        }
        finally { if (lyricRead == request) lyricRead = null; }
    }

    private long resultTrack;
    private LyricCandidate[] lyricResults = [];

    private async Task LyricCommandAsync(JsonElement value)
    {
        string? op = value.GetProperty("op").GetString();
        if (op is "cache" or "clear")
        {
            long bytes;
            try { bytes = await Task.Run(() => lyricsStore.Trim(op == "clear")); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { bytes = -1; }
            Send(new { type = "lyricCache", bytes });
            return;
        }
        if (heardDisplay is not { } heard || !value.GetProperty("id").TryGetInt64(out long id) || LyricKey != id) return;
        var song = Song(heard);
        string service = LyricService, key = LyricsStore.Key(service, song);
        if (op == "offset")
        {
            if (!value.GetProperty("offset").TryGetInt32(out int offset) || offset is < -300 or > 300) return;
            try { lyricsStore.Save(key, lyricsStore.Choice(key) with { Offset = offset }); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                Send(new { type = "lyricResults", id, error = "save" });
            }
            return;
        }
        lyricSearch?.Cancel();
        using var request = new CancellationTokenSource();
        lyricSearch = request;
        var token = request.Token;
        bool Current() => !IsDisposed && !token.IsCancellationRequested && LyricKey == id && service == LyricService;
        try
        {
            var options = CurrentLyrics;
            LyricChoice choice;
            switch (op)
            {
                case "search" when options.AllowLookup:
                    string? query = value.GetProperty("query").GetString()?.Trim();
                    if (query?.Length > 240) return;
                    var entries = await LrcLib.SearchAsync(song, query, token);
                    if (!Current()) return;
                    resultTrack = id;
                    lyricResults = entries.Where(e => e.Synced || options.Plain && e.HasPlain)
                        .OrderByDescending(e => LrcLib.Matches(song, e)).ThenBy(e => Math.Abs(e.Duration - song.Duration))
                        .Select(e => e.Summary).ToArray();
                    Send(new { type = "lyricResults", id, results = lyricResults });
                    return;
                case "select" when options.AllowLookup && resultTrack == id:
                    long selected = value.GetProperty("selected").GetInt64();
                    var expected = lyricResults.FirstOrDefault(e => e.Id == selected);
                    if (expected == null) return;
                    var entry = await LrcLib.ByIdAsync(selected, token);
                    if (!Current()) return;
                    if (entry == null || entry.TrackName != expected.TrackName || entry.ArtistName != expected.ArtistName ||
                        await Task.Run(() => entry.Read(options.Plain), token) is not { } text)
                    {
                        Send(new { type = "lyricResults", id, error = "missing" });
                        return;
                    }
                    choice = new(selected);
                    await Task.Run(() => lyricsStore.Cache(LyricsStore.Key(service, song, selected), text), token);
                    break;
                case "local":
                    string? local = value.GetProperty("text").GetString();
                    if (!LrcLib.IsLrc(local)) return;
                    choice = new(Local: local);
                    break;
                case "reset":
                    choice = new();
                    break;
                default: return;
            }
            if (!Current()) return;
            lyricRead?.Cancel();
            await Task.Run(() => lyricsStore.Save(key, choice), token);
            if (Current()) Send(new { type = "lyricResults", id, reload = true });
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException or
            IOException or UnauthorizedAccessException)
        {
            if (Current()) Send(new { type = "lyricResults", id, error = ex is IOException or UnauthorizedAccessException
                ? "save" : "offline" });
        }
        finally { if (lyricSearch == request) lyricSearch = null; }
    }

    // Music loads the timed text itself. Read only the current song's lyrics
    // response and its matching text file while the player asks for them.
    private async Task<string> ReadSiteLyricsAsync(MediaDisplay heard, CoreWebView2 core, CancellationTokenSource request,
        Func<Task<LyricText?>>? findWords)
    {
        long id = heard.Track.Key;
        bool spotify = IsSpotify;
        string? identity = spotify ? dockState?.Identity : null;
        if (spotify && (!provider.IsPlayer(core.Source) || track != heard.Track || dockState?.LoginRequired != false ||
            identity?.StartsWith("/episode/", StringComparison.Ordinal) == true)) return "missing";
        var cached = lastLyrics.Id == id ? lastLyrics.Value : null;
        if (cached != null)
        {
            Send(new { type = "syncLyrics", id, cached.Text, cached.Lines });
            if (spotify) return "ready";
        }
        lyricsRequest = request;
        long serial = ++lyricsSerial;
        string title = JsonSerializer.Serialize(heard.Track.Title);
        var token = request.Token;
        var ready = new TaskCompletionSource<LyricText>(TaskCreationOptions.RunContinuationsAsynchronously);
        TaskCompletionSource<Uri?>? resolving = null;
        async void OnResponse(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
        {
            TaskCompletionSource<Uri?>? descriptor = null;
            try
            {
                if (token.IsCancellationRequested || track != heard.Track || ready.Task.IsCompleted ||
                    !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var url) || url.Scheme != "https") return;
                if (spotify)
                {
                    if (e.Response.StatusCode != 200 || !SpotifyLyrics.Matches(url, identity)) return;
                }
                else if (IsLyricsResponse(url, currentTrack))
                {
                    if (e.Response.StatusCode != 200) return;
                    descriptor = resolving = new(TaskCreationOptions.RunContinuationsAsynchronously);
                }
                // A cached text file may arrive while WebView2 is still copying
                // its descriptor. Only read the file named by that response.
                else if (resolving == null || url != await resolving.Task.WaitAsync(token) ||
                    token.IsCancellationRequested || e.Response.StatusCode != 200) return;
                using var stream = await e.Response.GetContentAsync();
                if (stream == null || token.IsCancellationRequested) return;
                // WebView2's COM stream only supports reads at buffer offset zero.
                using var reader = new StreamReader(stream, Encoding.UTF8);
                var chars = new char[4096];
                var content = new StringBuilder();
                int length;
                while ((length = await reader.ReadAsync(chars.AsMemory(), token)) > 0)
                {
                    if (content.Length + length > 100_000) return;
                    content.Append(chars, 0, length);
                }
                if (content.Length == 0 || token.IsCancellationRequested) return;
                string body = content.ToString().TrimStart('\uFEFF', ' ', '\n', '\r');
                if (spotify)
                {
                    if (track == heard.Track && SpotifyLyrics.Parse(body, heard.Duration) is { } lines)
                        ready.TrySetResult(new(0, null, null, lines));
                }
                else if (descriptor != null && body.StartsWith('{'))
                {
                    using var json = JsonDocument.Parse(body);
                    var result = json.RootElement.TryGetProperty("result", out var entry) ? entry : json.RootElement;
                    if (result.TryGetProperty("downloadUrl", out var link) &&
                        Uri.TryCreate(link.GetString(), UriKind.Absolute, out var target) && target.Scheme == "https")
                        descriptor.TrySetResult(target);
                }
                else if (body.StartsWith('[') && LrcLib.IsLrc(body)) ready.TrySetResult(new(0, body, null, null));
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException or
                IOException or OperationCanceledException or NotSupportedException or NotImplementedException) { }
            finally { descriptor?.TrySetResult(null); }
        }

        string status = "missing";
        LyricText? text = null;
        var navigation = musicNavigation;
        bool listening = false;
        try
        {
            LayoutMusicSite();
            if (cached == null)
            {
                core.WebResourceResponseReceived += OnResponse;
                listening = true;
            }
            long deadline = Environment.TickCount64 + (spotify ? 3500 : 7500);
            bool following = false;
            Task<LyricText?>? wordLookup = null;
            long lostAt = 0;
            while (musicReady && musicSite?.CoreWebView2 == core &&
                   musicNavigation == navigation && !token.IsCancellationRequested &&
                   (following || Environment.TickCount64 < deadline))
            {
                if (ready.Task.IsCompletedSuccessfully)
                {
                    text = await ready.Task;
                    lastLyrics = (id, text);
                    break;
                }
                if (heardDisplay?.Track != heard.Track || !MusicSelected) break;
                // Keep following the site's active row until a timed replacement is ready.
                if (wordLookup is { IsCompletedSuccessfully: true, Result: not null }) break;
                // Cached lyrics can be mirrored for a whole song. Only watch
                // network responses during the initial loading window.
                if (listening && Environment.TickCount64 >= deadline)
                {
                    core.WebResourceResponseReceived -= OnResponse;
                    listening = false;
                    resolving = null;
                }
                if (minimized || !lyricsVisible || !musicBounds.IsEmpty || readingQueue || spotify && (preparingMenu || controllingMusic))
                {
                    lostAt = 0;
                    await Task.Delay(250, token);
                    continue;
                }
                // Duration and title arrive separately on fast skips. Never
                // pin a new song to the previous Windows timeline.
                double duration = heardDisplay.Value.Duration;
                string song = spotify ? JsonSerializer.Serialize(new { title = heard.Track.Title, artist = heard.Track.Artist, identity })
                    : FormattableString.Invariant($"{{title:{title},duration:{duration}}}");
                string json = await core.ExecuteScriptAsync($"window.liveChangerLyrics?.({serial},{song})");
                if (token.IsCancellationRequested || heardDisplay?.Track != heard.Track) break;
                if (cached != null && json != "null") break;
                bool present = false;
                if (json.Length is > 4 and <= 400000 &&
                    JsonSerializer.Deserialize<LyricView>(json, WebJson) is { } view)
                {
                    if (view.Status is "preview" or "missing" or "unavailable")
                    {
                        status = view.Status;
                        break;
                    }
                    present = view.Status == "following";
                    if (view.Active is >= -1 and < 2000 && (following || view.Rows is { Length: > 0 and <= 2000 }))
                    {
                        following = present = true;
                        Send(new { type = "syncLyrics", id, view.Rows, view.Active });
                        wordLookup ??= findWords?.Invoke();
                    }
                }
                // A remount may briefly remove the scroller. A missing one
                // must not keep an old set of lines alive for the whole song.
                if (present) lostAt = 0;
                else if (following)
                {
                    if (lostAt == 0) lostAt = Environment.TickCount64;
                    else if (Environment.TickCount64 - lostAt >= 700) break;
                }
                await Task.WhenAny(ready.Task, Task.Delay(spotify && following ? 180 : 100, token));
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or OperationCanceledException or JsonException) { }
        finally
        {
            resolving?.TrySetResult(null);
            try
            {
                if (listening) core.WebResourceResponseReceived -= OnResponse;
                if (musicSite?.CoreWebView2 == core && navigation == musicNavigation)
                {
                    string timed = text != null || cached != null ? "true" : "false";
                    await core.ExecuteScriptAsync($"window.liveChangerLyrics?.({serial},null,{timed})");
                }
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            if (lyricsRequest == request)
            {
                lyricsRequest = null;
                if (!IsDisposed) LayoutMusicSite();
            }
        }
        if (cached != null) return "ready";
        if (text == null) return status;
        if (!IsDisposed && !token.IsCancellationRequested && heardDisplay?.Track == heard.Track)
            Send(new { type = "syncLyrics", id, text.Text, text.Lines });
        return "ready";
    }
}
