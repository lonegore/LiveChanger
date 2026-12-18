using System.Diagnostics;
using System.Globalization;

namespace LiveChanger;

internal static class UpdateInstaller
{
    private const string Executable = "LiveChanger.exe";
    private const string Prefix = ".LiveChanger-update-";
    private const string Apply = "--apply-update";
    private const string Cleanup = "--finish-update";
    private const string Restart = "--restart-webview";
    private static string Stage(Guid id) => Path.Combine(AppContext.BaseDirectory, $"{Prefix}{id:N}");
    private static string Ready(Guid id) => $@"Local\LiveChanger.Update.{id:N}";

    internal static bool Supported =>
        string.Equals(Environment.ProcessPath, Path.Combine(AppContext.BaseDirectory, Executable), StringComparison.OrdinalIgnoreCase)
        && !File.Exists(Path.Combine(AppContext.BaseDirectory, "LiveChanger.dll"));

    internal static bool IsRestart(string[] args) => args is [Restart] or [Cleanup, _, _];

    internal static void RestartForRuntime()
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(Environment.GetCommandLineArgs()[0]);
        start.ArgumentList.Add(Restart);
        using var next = Process.Start(start) ?? throw new InvalidOperationException();
    }

    internal static async Task PrepareAsync(Release release, IProgress<int> progress, CancellationToken token)
    {
        var id = Guid.NewGuid();
        string stage = Stage(id);
        Directory.CreateDirectory(stage);
        try
        {
            await ReleaseCatalog.DownloadAsync(release, stage, progress, token).ConfigureAwait(false);
            token.ThrowIfCancellationRequested();
            // Start the verified build before closing the current one. This also checks
            // that a Lite update can actually load the installed Desktop Runtime.
            using var ready = new EventWaitHandle(false, EventResetMode.AutoReset, Ready(id));
            using var helper = Start(Path.Combine(stage, Executable), Apply, id);
            if (!ready.WaitOne(TimeSpan.FromSeconds(30))) throw new TimeoutException();
        }
        catch
        {
            RemoveStage(stage);
            throw;
        }
    }

    private static Process Start(string path, string action, Guid id) =>
        Process.Start(new ProcessStartInfo(path)
        {
            UseShellExecute = false,
            WorkingDirectory = Path.GetDirectoryName(path)!,
            ArgumentList = { action, id.ToString("N"), Environment.ProcessId.ToString(CultureInfo.InvariantCulture) }
        }) ?? throw new InvalidOperationException();

    // Both sides derive all file paths from their own directory, never from a URL
    // or an arbitrary path passed to the executable.
    internal static bool HandleStartup(string[] args)
    {
        if (args is not [Apply or Cleanup, var key, var pid] || !Guid.TryParseExact(key, "N", out var id) ||
            !int.TryParse(pid, CultureInfo.InvariantCulture, out int parentId) || parentId <= 0)
            return false;
        if (args[0] == Cleanup)
        {
            _ = Task.Run(() =>
            {
                using var helper = FindProcess(parentId);
                if (helper == null || helper.WaitForExit(30000)) RemoveStage(Stage(id));
            });
            return false;
        }

        var stage = new DirectoryInfo(AppContext.BaseDirectory);
        if (!Supported || stage.Name != Prefix + key || stage.Parent == null) return true;
        string target = Path.Combine(stage.Parent.FullName, Executable);
        try
        {
            using var parent = FindProcess(parentId);
            if (parent == null || !target.Equals(parent.MainModule?.FileName, StringComparison.OrdinalIgnoreCase) ||
                !EventWaitHandle.TryOpenExisting(Ready(id), out var ready)) return true;
            using (ready) ready.Set();
            if (!parent.WaitForExit(30000)) return true;
            ReplaceAndRestart(stage.FullName, target, id);
        }
        catch (Exception ex)
        {
            MessageBox.Show($"Не удалось обновить LiveChanger. / Update failed.\n{ex.Message}",
                MainForm.AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        return true;
    }

    private static Process? FindProcess(int id)
    {
        try { return Process.GetProcessById(id); }
        catch (ArgumentException) { return null; }
    }

    private static void ReplaceAndRestart(string stage, string target, Guid id)
    {
        string next = Path.Combine(stage, "next.exe");
        string backup = Path.Combine(stage, "previous.exe");
        File.Copy(Environment.ProcessPath!, next);
        // The volume recovery guard may still have the original image open.
        for (int attempt = 0; ; attempt++)
        {
            try
            {
                File.Replace(next, target, backup);
                break;
            }
            catch (Exception ex) when (attempt < 100 && ex is IOException or UnauthorizedAccessException)
            {
                Thread.Sleep(100);
            }
        }
        try { Start(target, Cleanup, id).Dispose(); }
        catch
        {
            File.Replace(backup, target, null);
            throw;
        }
    }

    private static void RemoveStage(string stage)
    {
        try
        {
            if ((File.GetAttributes(stage) & FileAttributes.ReparsePoint) != 0) return;
            File.Delete(Path.Combine(stage, Executable));
            File.Delete(Path.Combine(stage, "previous.exe"));
            Directory.Delete(stage);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { Debug.WriteLine(ex); }
    }
}
