using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private CancellationTokenSource? lyricsRequest;
    private bool lyricsVisible;
    private (long Id, string? Text) lastLyrics;
    private long lyricsSerial;
    private sealed record LyricView(string? Status, string[]? Rows, int? Active);
    private bool CanClickLyrics => IsYandex && CanRateMusic && heardDisplay != null && !readingQueue &&
        !minimized && musicBounds.IsEmpty && !mediaBusy && pendingSeek == null;
    private int lyricClick;

    private async Task SeekLyricAsync(JsonElement value)
    {
        if (!MusicSelected || heardDisplay is not { } heard || liveDisplay?.Track != heard.Track ||
            !value.TryGetProperty("id", out var id) || !id.TryGetInt64(out long key) || key != heard.Track.Key) return;
        if (value.TryGetProperty("time", out var time))
        {
            if (CanSeek && time.TryGetDouble(out double seconds) && seconds >= 0 && seconds < heard.Duration)
                await SeekAsync(seconds / heard.Duration);
            return;
        }
        // Cached lyrics have no timestamps outside Music. Let the site's own
        // line control seek, with the same FIFO policy as its progress bar.
        if (!value.TryGetProperty("row", out var row) || !row.TryGetInt32(out int index) || index is < 0 or >= 2000 ||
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
        if (!IsYandex || lyricsRequest == null) return;
        LayoutMusicSite();
        if (visible || musicSite?.CoreWebView2 is not { } core) return;
        // Dismiss only our temporary Vibe menu before the native view appears.
        // The fullscreen lyrics panel stays open across tab changes.
        try { await core.ExecuteScriptAsync("window.liveChangerCloseLyricsMenu?.()"); }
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

    // Music loads the timed text itself. Read only the current song's lyrics
    // response and its matching text file while the player asks for them.
    private async Task ReadSyncLyricsAsync(long id)
    {
        lyricsRequest?.Cancel();
        if (id <= 0)
        {
            // Only the explicit off switch closes a panel we opened. A gap
            // between two Windows metadata events merely stops the reader.
            if (id == 0 && IsYandex && musicSite?.CoreWebView2 is { } site)
            {
                try { await site.ExecuteScriptAsync("window.liveChangerLyrics?.(0)"); }
                catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            }
            return;
        }
        if (!musicReady || musicSite?.CoreWebView2 is not { } core ||
            heardDisplay is not { } heard || heard.Track.Key != id || !MusicSelected || MusicTrack.IsStandalone(currentTrack))
        {
            Send(new { type = "syncLyrics", id, status = "missing" });
            return;
        }

        using var request = new CancellationTokenSource();
        lyricsRequest = request;
        lyricsVisible = true;
        long serial = ++lyricsSerial;
        string? cached = lastLyrics.Id == id ? lastLyrics.Text : null;
        if (!IsYandex)
        {
            try
            {
                string? lyrics = cached ?? await LrcLib.ReadAsync(heard.Track.Title, heard.Track.Artist,
                    heard.Duration, request.Token);
                if (request.IsCancellationRequested || musicSite?.CoreWebView2 != core ||
                    !MusicSelected || heardDisplay?.Track != heard.Track) return;
                lastLyrics = (id, lyrics);
                Send(new { type = "syncLyrics", id, text = lyrics, status = lyrics == null ? "unavailable" : "ready" });
            }
            finally { if (lyricsRequest == request) lyricsRequest = null; }
            return;
        }
        if (cached != null) Send(new { type = "syncLyrics", id, text = cached });
        string title = JsonSerializer.Serialize(heard.Track.Title);
        var token = request.Token;
        var ready = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        TaskCompletionSource<Uri?>? resolving = null;
        async void OnResponse(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
        {
            TaskCompletionSource<Uri?>? descriptor = null;
            try
            {
                if (token.IsCancellationRequested || track != heard.Track || ready.Task.IsCompleted ||
                    !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var url) || url.Scheme != "https") return;
                if (IsLyricsResponse(url, currentTrack))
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
                if (descriptor != null && body.StartsWith('{'))
                {
                    using var json = JsonDocument.Parse(body);
                    var result = json.RootElement.TryGetProperty("result", out var entry) ? entry : json.RootElement;
                    if (result.TryGetProperty("downloadUrl", out var link) &&
                        Uri.TryCreate(link.GetString(), UriKind.Absolute, out var target) && target.Scheme == "https")
                        descriptor.TrySetResult(target);
                }
                else if (body.StartsWith('[') && body.Contains(':', StringComparison.Ordinal)) ready.TrySetResult(body);
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException or
                IOException or OperationCanceledException or NotSupportedException or NotImplementedException) { }
            finally { descriptor?.TrySetResult(null); }
        }

        string status = "missing";
        string? text = null;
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
            long deadline = Environment.TickCount64 + 7500;
            bool following = false;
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
                // Cached lyrics can be mirrored for a whole song. Only watch
                // network responses during the initial loading window.
                if (listening && Environment.TickCount64 >= deadline)
                {
                    core.WebResourceResponseReceived -= OnResponse;
                    listening = false;
                    resolving = null;
                }
                if (minimized || !lyricsVisible || !musicBounds.IsEmpty || readingQueue)
                {
                    lostAt = 0;
                    await Task.Delay(250, token);
                    continue;
                }
                // Duration and title arrive separately on fast skips. Never
                // pin a new song to the previous Windows timeline.
                double duration = heardDisplay.Value.Duration;
                string song = FormattableString.Invariant($"{{title:{title},duration:{duration}}}");
                string json = await core.ExecuteScriptAsync($"window.liveChangerLyrics?.({serial},{song})");
                if (token.IsCancellationRequested || heardDisplay?.Track != heard.Track) return;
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
                await Task.WhenAny(ready.Task, Task.Delay(100, token));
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
        if (!IsDisposed && !token.IsCancellationRequested && cached == null)
            Send(new { type = "syncLyrics", id, text, status });
    }
}
