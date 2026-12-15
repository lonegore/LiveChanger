using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private const string RecordingPath = "/.livechanger/original/";
    private static readonly HttpClient RecordingClient = new(new HttpClientHandler
    {
        AllowAutoRedirect = false, UseCookies = false
    })
    {
        MaxResponseContentBufferSize = 32_000_000,
        Timeout = TimeSpan.FromSeconds(15)
    };
    private sealed class RecordingDownload : IDisposable
    {
        private readonly CancellationTokenSource cancellation = new();
        internal long Id { get; }
        internal Task<byte[]> Bytes { get; }

        internal RecordingDownload(long id, Uri address)
        {
            Id = id;
            Bytes = FetchAsync(address, cancellation.Token);
        }

        private static async Task<byte[]> FetchAsync(Uri uri, CancellationToken token)
        {
            try { return await RecordingClient.GetByteArrayAsync(uri, token); }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException) { return []; }
        }

        public void Dispose()
        {
            cancellation.Cancel();
            cancellation.Dispose();
        }
    }

    private RecordingDownload? recording, preparedRecording;
    private int originalState;
    // Per-song choices last until exit or the next change of the global default.
    private readonly HashSet<long> versionOverrides = [];

    private bool UseOriginal(long id) => settings.Originals.Audio != versionOverrides.Contains(id);

    private bool CanSwitchVersion(long id) =>
        id > 0 && !MusicTrack.IsStandalone(id) && originals.Recording(id) != null;

    private void ToggleMusicVersion(long id)
    {
        if (!CanSwitchVersion(id) || (id != currentTrack && searchMatches?.Contains(id) != true)) return;
        if (!versionOverrides.Add(id)) versionOverrides.Remove(id);
        bool selected = UseOriginal(id);
        Send(new { type = "musicVersion", id, selected });
        if (id != currentTrack) return;

        // Keep the site's clock, queue and pause state. Only the mix changes.
        nextTrackCheck = 0;
        ReportTrack();
        PollMusicTrack();
    }

    private void ClearRecording()
    {
        recording?.Dispose();
        recording = null;
        PrepareRecording(0);
        originalState = 0;
    }

    // Overlap the download with the site's own loading. Only the imminent
    // queue successor may be held alongside the current track, never a list.
    private void PrepareRecording(long id)
    {
        if (id == recording?.Id || !UseOriginal(id) || MusicTrack.IsStandalone(id)) id = 0;
        if (id == (preparedRecording?.Id ?? 0)) return;
        preparedRecording?.Dispose();
        preparedRecording = id != 0 && originals.Recording(id) is { } address
            ? new RecordingDownload(id, address) : null;
    }

    private void SelectRecording(long id)
    {
        if (recording?.Id != id)
        {
            recording?.Dispose();
            recording = preparedRecording?.Id == id ? preparedRecording : null;
            if (recording != null) preparedRecording = null;
        }
        PrepareRecording(0);
    }

    private async Task ShowLyricsAsync()
    {
        var id = currentTrack;
        string? text = null;
        if (settings.Originals.Lyrics && originals.Lyrics(id) is { } uri)
        {
            try
            {
                var bytes = await RecordingClient.GetByteArrayAsync(uri);
                if (bytes.Length is > 0 and <= 200_000) text = System.Text.Encoding.UTF8.GetString(bytes);
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException) { }
        }
        if (!IsDisposed && id == currentTrack) Send(new { type = "musicLyrics", id, text });
    }

    // The playback view can request only the current recording. Retain one
    // compressed file in memory for seeks; never forward browser cookies.
    private void InstallOriginals(CoreWebView2 core)
    {
        foreach (var origin in new[] { "https://music.yandex.ru", "https://music.yandex.com" })
            core.AddWebResourceRequestedFilter(origin + RecordingPath + "*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += async (_, e) =>
        {
            var uri = new Uri(e.Request.Uri);
            if (!uri.AbsolutePath.StartsWith(RecordingPath, StringComparison.Ordinal)) return;
            var wait = e.GetDeferral();
            try
            {
                var id = musicRequest?.Id ?? currentTrack;
                if (e.Request.Method != "GET" || id <= 0 || !YandexMusic.IsSite(e.Request.Uri) ||
                    uri.AbsolutePath != $"{RecordingPath}{id}" || musicSite?.CoreWebView2 != core ||
                    !(MusicTrack.IsStandalone(id) ? settings.Originals.Albums : UseOriginal(id)) ||
                    originals.Recording(id) is not { } address)
                {
                    e.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
                    return;
                }
                if (recording?.Id != id) SelectRecording(id);
                if (recording == null || recording.Bytes is { IsCompletedSuccessfully: true, Result.Length: 0 })
                {
                    recording?.Dispose();
                    recording = new RecordingDownload(id, address);
                }
                string range = e.Request.Headers.Contains("Range") ? e.Request.Headers.GetHeader("Range") : "";
                var download = recording;
                var bytes = await download.Bytes;
                if (download != recording || bytes.Length < 4096 || OriginalIndex.RecordingType(bytes) is not { } contentType)
                    throw new HttpRequestException();
                int start = 0, end = bytes.Length - 1;
                if (System.Net.Http.Headers.RangeHeaderValue.TryParse(range, out var parsed) &&
                    parsed.Ranges.FirstOrDefault() is { From: long offset } part)
                {
                    if (offset > end || part.To < offset) throw new HttpRequestException();
                    start = (int)offset;
                    if (part.To is long last) end = (int)Math.Min(end, last);
                }
                var body = new MemoryStream(bytes, start, end - start + 1, writable: false);
                string headers = $"Content-Type: {contentType}\r\nCache-Control: no-store\r\nAccept-Ranges: bytes\r\nContent-Length: {body.Length}";
                if (range.Length > 0) headers += $"\r\nContent-Range: bytes {start}-{end}/{bytes.Length}";
                e.Response = core.Environment.CreateWebResourceResponse(body, range.Length > 0 ? 206 : 200,
                    range.Length > 0 ? "Partial Content" : "OK", headers);
            }
            catch (Exception ex) when (ex is HttpRequestException or OperationCanceledException or COMException or InvalidOperationException)
            {
                if (musicSite?.CoreWebView2 == core)
                    e.Response = core.Environment.CreateWebResourceResponse(null, 503, "Unavailable", "");
            }
            finally
            {
                // Dispose completes the deferral. Navigation may have already
                // torn down the view while the recording was downloading.
                try { wait.Dispose(); }
                catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            }
        };
    }
}
