using System.Diagnostics;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private ByeDpi? byeDpi;
    private string? soundCloudProxy;
    private bool automaticSoundCloud;
    private bool soundCloudFailed;
    private Task soundCloudShutdown = Task.CompletedTask;
    private long soundCloudWakeUntil, nextSoundCloudWake;
    private bool SoundCloudPlaying => provider == MusicProvider.SoundCloud && dockState is { Key: "soundcloud", Playing: true };

    // A hidden WebView can defer the site's MediaSource refill. Give it a
    // brief offscreen frame window before the current range runs out. Never
    // press play, reload, seek or reset the audio queue to unstick a download.
    private void UpdateSoundCloudBuffer(bool wasPlaying, DockState state)
    {
        if (musicSite is not { } site) return;
        if (wasPlaying != state.Playing && (minimized || musicBounds.IsEmpty))
            SetMemoryTarget(site, !state.Playing);
        if (!state.NeedsBuffer || !state.Playing || (!minimized && !musicBounds.IsEmpty))
        {
            nextSoundCloudWake = 0;
            if (soundCloudWakeUntil == 0) return;
            soundCloudWakeUntil = 0;
        }
        else
        {
            long now = Environment.TickCount64;
            if (now < nextSoundCloudWake) return;
            soundCloudWakeUntil = now + 3000;
            nextSoundCloudWake = now + 12000;
        }
        LayoutMusicSite();
    }

    private void ReportConnection(string status)
    {
        soundCloudFailed = status == "failed";
        Send(new { type = "soundCloudStatus", status });
    }

    private async Task OpenSoundCloudConnectionAsync(WebView2 site, bool fallback)
    {
        var connection = settings.SoundCloud?.Validated() ?? throw new IOException("Invalid SoundCloud settings.");
        automaticSoundCloud = connection.Mode == "auto" && !fallback;
        ReportConnection(fallback ? "retry" : "connecting");
        await soundCloudShutdown;
        if (musicSite != site) return;
        if (fallback || connection.Mode == "builtin")
        {
            byeDpi = new ByeDpi();
            string endpoint = await byeDpi.StartAsync();
            if (musicSite == site) soundCloudProxy = endpoint;
        }
        else if (connection.Mode == "proxy") soundCloudProxy = connection.Proxy;
    }

    private void CloseSoundCloudConnection(WebView2 site)
    {
        soundCloudWakeUntil = nextSoundCloudWake = 0;
        byeDpi?.Dispose();
        byeDpi = null;
        soundCloudProxy = null;
        automaticSoundCloud = false;
        // The same profile keeps its login across connections. Its old browser
        // must exit before WebView2 accepts a different --proxy-server value.
        if (site.CoreWebView2 is { } core) soundCloudShutdown = WaitForBrowserAsync((int)core.BrowserProcessId);
        ReportConnection("closed");
    }

    private static async Task WaitForBrowserAsync(int id)
    {
        try
        {
            using var browser = Process.GetProcessById(id);
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(6));
            await browser.WaitForExitAsync(timeout.Token);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or
            OperationCanceledException or System.ComponentModel.Win32Exception) { }
    }

    private async Task ReconnectSoundCloudAsync(bool fallback)
    {
        if (provider != MusicProvider.SoundCloud) return;
        if (byProcess && (directMusic || audio?.WebInput != null || (starting && MusicSelected)))
            pendingStart = new(MusicKey);
        CloseMusicSite();
        await MusicSiteAsync("soundcloud", -1, fallback);
    }

    internal static bool IsConnectionFailure(CoreWebView2WebErrorStatus error) => error is
        CoreWebView2WebErrorStatus.ServerUnreachable or CoreWebView2WebErrorStatus.Timeout or
        CoreWebView2WebErrorStatus.ConnectionAborted or CoreWebView2WebErrorStatus.ConnectionReset or
        CoreWebView2WebErrorStatus.CannotConnect or CoreWebView2WebErrorStatus.HostNameNotResolved;

    private void WatchSoundCloudLoad(WebView2 site, CoreWebView2 core)
    {
        // Bound the initial wait for a response, not the time it takes to load
        // images and scripts. Never reload an active player or a sign-in page.
        ulong waiting = 0;
        core.ContentLoading += (_, e) => { if (waiting == e.NavigationId) waiting = 0; };
        core.NavigationStarting += async (_, e) =>
        {
            if (musicReady || !MusicProvider.SoundCloud.IsPlayer(e.Uri)) return;
            ulong navigation = waiting = e.NavigationId;
            await Task.Delay(TimeSpan.FromSeconds(12));
            if (musicSite == site && !musicReady && waiting == navigation && musicNavigation == navigation)
                await ReconnectSoundCloudAsync(fallback: true);
        };
    }
}
