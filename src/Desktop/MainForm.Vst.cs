using System.Diagnostics;
using System.Text.Json;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private readonly VstRack vst = new();
    private VstLibrary library = new();
    private CancellationTokenSource? vstScan;

    private void StartVst()
    {
        vst.Remember(CurrentControls);
        vst.Notify = message => OnUi(() => Send(message, repeat: true));
        try { library = VstLibrary.Read(); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            error = new("Не удалось прочитать библиотеку VST3.", "Could not read the VST3 library.");
        }
        SendLibrary();
        if (effects.Vst.Slots.Length > 0) ConfigureVst(effects);
    }

    private void ConfigureVst(EffectSettings state, bool retry = false)
    {
        var plugins = library.Plugins.ToArray();
        vst.Run(() => vst.Configure(state.Vst, state.Bypassed, plugins, retry));
    }

    private void SendLibrary(int skipped = 0, Guid[]? added = null, int? found = null) =>
        Send(new { type = "vstLibrary", library.Plugins, folders = library.ScanFolders,
            canRestore = library.Excluded.Count > 0, skipped, added, found });

    private async Task VstCommandAsync(JsonElement value)
    {
        string? command = value.GetProperty("command").GetString();
        Guid id = value.TryGetProperty("id", out var item) && item.TryGetGuid(out var key) ? key : Guid.Empty;
        switch (command)
        {
            case "open" when vstScan == null:
                using (var dialog = new OpenFileDialog { Filter = "VST3 (*.vst3)|*.vst3", Multiselect = true, RestoreDirectory = true })
                    if (dialog.ShowDialog(this) == DialogResult.OK)
                        await ScanVstAsync(dialog.FileNames.Where(VstLibrary.Module).Take(16).ToArray());
                break;
            case "folder" when vstScan == null:
                using (var dialog = new FolderBrowserDialog { ShowNewFolderButton = false })
                    if (dialog.ShowDialog(this) == DialogResult.OK)
                    {
                        if (VstLibrary.Module(dialog.SelectedPath)) await ScanVstAsync([dialog.SelectedPath]);
                        else
                        {
                            library.AddFolder(dialog.SelectedPath);
                            library.Save();
                            SendLibrary();
                        }
                    }
                break;
            case "scan": await ScanVstAsync(); break;
            case "cancel": vstScan?.Cancel(); break;
            case "forget" when vstScan == null:
                library.RemoveFolder(value.GetProperty("folder").GetString()!);
                library.Save();
                SendLibrary();
                break;
            case "defaults" when vstScan == null:
                library.Excluded.Clear();
                library.Save();
                SendLibrary();
                break;
            case "star" when vstScan == null:
                int index = library.Plugins.FindIndex(p => p.Key == id);
                if (index >= 0)
                {
                    var plugin = library.Plugins[index];
                    library.Plugins[index] = plugin with { Favorite = !plugin.Favorite };
                    library.Save();
                    SendLibrary();
                }
                break;
            case "show":
                var match = library.Plugins.Find(p => p.Key == id);
                if (match != null && Path.Exists(match.Path))
                    Process.Start(new ProcessStartInfo("explorer.exe", $"/select,\"{match.Path}\"") { UseShellExecute = false })?.Dispose();
                break;
            case "copy":
                Guid copy = value.GetProperty("to").GetGuid();
                await vst.Run(() => vst.Copy(id, copy));
                break;
            case "retry": ConfigureVst(effects, true); break;
            case "editor" or "params": await vst.Run(() => vst.Edit(id, command == "params")); break;
            case "set":
                uint parameter = value.GetProperty("parameter").GetUInt32();
                double amount = value.GetProperty("amount").GetDouble();
                await vst.Run(() => vst.Set(id, parameter, amount));
                break;
        }
    }

    private async Task ScanVstAsync(string[]? files = null)
    {
        if (vstScan != null) return;
        var paths = files ?? library.ScanFolders.ToArray();
        if (paths.Length == 0) return;
        bool english = settings.Appearance?.Language == "en";
        string target = string.Join('\n', paths);
        string warning = english
            ? "Scanning runs plug-in code with your Windows permissions. Only continue if you trust the source."
            : "При сканировании код плагинов выполняется с вашими правами Windows. Продолжайте, только если доверяете источнику.";
        if (MessageBox.Show(this, warning + "\n\n" + target, "VST3", MessageBoxButtons.OKCancel,
            MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) != DialogResult.OK) return;
        using var cancel = new CancellationTokenSource();
        vstScan = cancel;
        int skipped = 0, total = 0;
        List<Guid> added = [];
        var copy = new VstLibrary { Folders = [.. library.Folders], Excluded = [.. library.Excluded], Plugins = [.. library.Plugins] };
        Send(new { type = "vstScan", path = "" });
        try
        {
            await Task.Run(() =>
            {
                IEnumerable<string> modules = files ?? paths.SelectMany(VstLibrary.Find);
                foreach (string path in modules.Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    if (cancel.IsCancellationRequested) break;
                    OnUi(() => Send(new { type = "vstScan", path = Path.GetFileName(path) }));
                    try
                    {
                        var found = copy.Scan(path, cancel.Token);
                        total += found.Count;
                        if (found.Count == 0) skipped++;
                        else if (files != null) added.AddRange(found.Select(p => p.Key));
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or
                        InvalidOperationException or System.ComponentModel.Win32Exception) { skipped++; }
                }
                if (!cancel.IsCancellationRequested) copy.Save();
            });
            if (!cancel.IsCancellationRequested)
            {
                library = copy;
                if (effects.Vst.Slots.Length != 0) ConfigureVst(effects);
            }
        }
        finally
        {
            vstScan = null;
            if (!IsDisposed) SendLibrary(skipped, cancel.IsCancellationRequested ? [] : added.ToArray(),
                files == null && !cancel.IsCancellationRequested && library == copy ? total : null);
        }
    }
}
