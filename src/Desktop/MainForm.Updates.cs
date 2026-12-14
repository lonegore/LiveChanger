using System.Diagnostics;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private Release? availableRelease;
    private string updatePhase = "idle";
    private int updateProgress;
    private long nextUpdateCheck;
    private CancellationTokenSource? updateRequest;

    private async Task CheckUpdateAsync(bool automatic)
    {
        if (updateRequest != null || automatic && Environment.TickCount64 < nextUpdateCheck) return;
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
        if (!Idle || updateRequest != null || !UpdateInstaller.Supported ||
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
