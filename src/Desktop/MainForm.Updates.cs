using System.Diagnostics;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private Release? availableRelease;
    private string updatePhase = "idle";
    private int updateProgress;
    private long nextUpdateCheck;
    private CancellationTokenSource? updateRequest;
    private CancellationTokenSource? runtimeRequest;
    private Version? runtimeActive, runtimeInstalled, runtimeLatest;
    private string runtimePhase = "idle";
    private long nextRuntimeCheck;
    private bool certificateWarning;

    private void ReadInstalledRuntime()
    {
        runtimeInstalled = runtimeActive;
        try
        {
            if (Version.TryParse(CoreWebView2Environment.GetAvailableBrowserVersionString().Split(' ')[0], out var version)
                && version > runtimeActive) runtimeInstalled = version;
        }
        catch (Exception ex) { Debug.WriteLine(ex); }
    }

    private async Task UpdateRuntimeAsync(bool install, bool automatic = false)
    {
        if (runtimeRequest != null || InstallingUpdate || automatic && Environment.TickCount64 < nextRuntimeCheck) return;
        ReadInstalledRuntime();
        bool restart = runtimeInstalled > runtimeActive;
        if (install && !restart && (runtimeLatest == null || runtimeInstalled == null ||
            runtimeInstalled >= runtimeLatest || runtimePhase == "offline")) return;
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(install ? 90 : 15));
        runtimeRequest = request;
        runtimePhase = install ? "installing" : "checking";
        SendState();
        try
        {
            if (install)
            {
                if (!restart) await WebViewRuntime.InstallAsync(request.Token);
                if (IsDisposed || Disposing) return;
                UpdateInstaller.RestartForRuntime();
                Close();
            }
            else
            {
                runtimeLatest = await WebViewRuntime.CheckAsync(request.Token);
                runtimePhase = "checked";
            }
            nextRuntimeCheck = Environment.TickCount64 + (long)TimeSpan.FromHours(6).TotalMilliseconds;
        }
        catch (Exception ex)
        {
            Debug.WriteLine(ex);
            runtimePhase = install ? ex is InvalidDataException ? "invalid" : "failed" : "offline";
            nextRuntimeCheck = Environment.TickCount64 + 60000;
        }
        finally
        {
            runtimeRequest = null;
            SendState();
        }
    }

    private async Task CheckUpdateAsync(bool automatic)
    {
        if (updateRequest != null || InstallingUpdate || automatic && Environment.TickCount64 < nextUpdateCheck) return;
        using var request = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        updateRequest = request;
        updatePhase = "checking";
        SendState();
        try
        {
            availableRelease = await ReleaseCatalog.CheckAsync(AppVersion, request.Token);
            updatePhase = availableRelease == null ? "current" : "available";
            nextUpdateCheck = Environment.TickCount64 + (long)TimeSpan.FromHours(6).TotalMilliseconds;
        }
        catch (Exception ex)
        {
            Debug.WriteLine(ex);
            updatePhase = "offline";
            nextUpdateCheck = Environment.TickCount64 + 60000;
        }
        finally { updateRequest = null; }
    }

    private async Task InstallUpdateAsync()
    {
        if (updateRequest != null || InstallingUpdate || !UpdateInstaller.Supported ||
            availableRelease is not { Package: not null } release) return;
        using var request = new CancellationTokenSource(TimeSpan.FromMinutes(10));
        updateRequest = request;
        updateProgress = 0;
        updatePhase = "downloading";
        SendState();
        try
        {
            var progress = new Progress<int>(value =>
            {
                if (updateRequest != request) return;
                updateProgress = value;
                SendState();
            });
            await UpdateInstaller.PrepareAsync(release, progress, request.Token);
            if (!IsDisposed && !Disposing) Close();
        }
        catch (Exception ex)
        {
            Debug.WriteLine(ex);
            updatePhase = ex is InvalidDataException ? "invalid" : "failed";
        }
        finally { updateRequest = null; }
    }

    private void OpenRelease()
    {
        string url = ReleaseCatalog.Releases + (availableRelease == null ? "/latest" : $"/tag/v{availableRelease.Version}");
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose(); }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            error = new($"Не удалось открыть браузер. Ссылка: {url}", $"Could not open browser. Link: {url}");
        }
    }
}
