using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record Recommendation(string Key, string Title, string Kind, long Id, string Cover);
    private Recommendation[] recommendations = [];
    private int wheelSerial;
    private CancellationTokenSource? wheelRequest;
    private bool readingWheel, readingBands;

    private static async Task InstallWheelAsync(CoreWebView2 core)
    {
        using var script = new StreamReader(typeof(MainForm).Assembly.GetManifestResourceStream("music-wheel.js")!);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(script.ReadToEnd());
    }

    private async Task ReadBandsAsync()
    {
        if (readingBands || !watchingMusic || !trackPlaying || WindowState == FormWindowState.Minimized ||
            musicSite?.CoreWebView2 is not { } core) return;
        readingBands = true;
        try
        {
            string json = await core.ExecuteScriptAsync("window.liveChangerBands?.()");
            if (watchingMusic && musicSite?.CoreWebView2 == core && json.Length <= 16 &&
                JsonSerializer.Deserialize<int[]>(json) is [>= 0 and <= 255, >= 0 and <= 255, >= 0 and <= 255] bands)
                Send(new { type = "musicBands", bands });
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { }
        finally { readingBands = false; }
    }

    private async Task ChooseWaveAsync(JsonElement value)
    {
        if (value.Deserialize<MusicPick>(WebJson) is not { Index: >= 0 } pick ||
            pick.Serial != wheelSerial || pick.Index >= recommendations.Length) return;
        var choice = recommendations[pick.Index];
        if (choice.Kind == "wave") await ToggleWaveAsync(choice.Key);
    }

    private async Task ReadWheelAsync(int serial)
    {
        if (!IsYandex) return;
        using var request = new CancellationTokenSource();
        wheelRequest = request;
        wheelSerial = serial;
        recommendations = [];
        var token = request.Token;
        WebView2? reader = null;
        try
        {
            CoreWebView2? core;
            if (musicSite == null || musicSite.CoreWebView2?.Source == YandexMusic.Home.AbsoluteUri)
            {
                readingWheel = true;
                LayoutMusicSite();
                if (musicSite == null)
                {
                    musicDestination = YandexMusic.Home;
                    await MusicSiteAsync("play", -1);
                }
                core = musicSite?.CoreWebView2;
            }
            else
            {
                // Browsing recommendations must not navigate away from a playing album.
                int width = LogicalToDeviceUnits(1240);
                reader = new WebView2 { AllowExternalDrop = false, TabStop = false,
                    Bounds = new(-width - 1, 0, width, LogicalToDeviceUnits(940)) };
                Controls.Add(reader);
                var environment = musicSite.CoreWebView2?.Environment ?? await MusicEnvironmentAsync();
                token.ThrowIfCancellationRequested();
                await reader.EnsureCoreWebView2Async(environment);
                token.ThrowIfCancellationRequested();
                core = reader.CoreWebView2;
                ConfigureMusicView(core);
                core.IsMuted = true;
                core.NewWindowRequested += (_, e) => e.Handled = true;
                core.NavigationStarting += (_, e) => e.Cancel = !YandexMusic.IsSite(e.Uri);
                await InstallWheelAsync(core);
                token.ThrowIfCancellationRequested();
                core.Navigate(YandexMusic.Home.AbsoluteUri);
            }
            long deadline = Environment.TickCount64 + 10000;
            while (core != null && Environment.TickCount64 < deadline)
            {
                await Task.Delay(170, token);
                string json = await core.ExecuteScriptAsync("window.liveChangerWheel?.()");
                token.ThrowIfCancellationRequested();
                if (json.Length > 96000) break;
                if (JsonSerializer.Deserialize<Recommendation[]>(json, WebJson) is not { Length: > 0 and <= 60 } rows) continue;
                recommendations = rows.Where(r => r is { Key.Length: > 0 and < 600, Title.Length: > 0 and <= 200,
                    Kind: "wave" or "album" or "artist" }).ToArray();
                break;
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException or OperationCanceledException or JsonException) { }
        finally
        {
            reader?.Dispose();
            if (wheelRequest == request)
            {
                readingWheel = false;
                LayoutMusicSite();
            }
        }
        try
        {
            if (token.IsCancellationRequested) return;
            Send(new { type = "musicWheel", serial, items = recommendations.Select(r => new { r.Title, r.Kind, r.Id }) });
            foreach (var group in recommendations.Select((r, index) => (r.Cover, index)).Chunk(5))
            {
                token.ThrowIfCancellationRequested();
                await Task.WhenAll(group.Select(async tile =>
                {
                    if (!Uri.TryCreate(tile.Cover, UriKind.Absolute, out var url) || url.Scheme != Uri.UriSchemeHttps ||
                        url.IdnHost != "avatars.mds.yandex.net" || !url.IsDefaultPort || url.UserInfo.Length != 0 ||
                        !url.AbsolutePath.StartsWith("/get-music-", StringComparison.Ordinal)) return;
                    string? image = await YandexMusic.ThumbnailAsync(url, token);
                    if (image != null && !token.IsCancellationRequested)
                        Send(new { type = "musicWheelCover", serial, tile.index, image });
                }));
            }
        }
        catch (OperationCanceledException) { }
        finally { if (wheelRequest == request) wheelRequest = null; }
    }
}
