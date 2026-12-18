using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private readonly Dictionary<string, int> browserIds = new() { [BrowserStorage.Interface] = 0 };
    private Task<bool> cacheCleanup = Task.FromResult(true);
    private bool checkingStorage, clearingStorage;
    private readonly HashSet<string> deferredCaches = [];

    private async Task StorageAsync(bool clear)
    {
        if (clearingStorage || checkingStorage && !clear) return;
        if (clear) clearingStorage = true;
        else checkingStorage = true;
        try
        {
            long freed = 0;
            bool incomplete = false;
            if (clear)
            {
                var before = await Task.Run(() => BrowserStorage.Measure(AppSettings.DataDirectory));
                if (IsDisposed || Disposing) return;
                freed = before.Sum(row => row.Cache);
                var busy = await BusyProfilesAsync(wait: false);
                deferredCaches.UnionWith(busy);
                cacheCleanup = Task.Run(() => BrowserStorage.Clean(AppSettings.DataDirectory, true, busy));
                // Ask WebView2 itself to evict live entries, including while music is playing.
                // Anything still in use is released after the browser exits.
                foreach (var view in new[] { web, musicSite, libraryView })
                {
                    if (IsDisposed || Disposing) return;
                    try
                    {
                        if (view?.CoreWebView2 is { } core)
                            await core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache |
                                CoreWebView2BrowsingDataKinds.CacheStorage);
                    }
                    catch (Exception ex) when (ex is COMException or InvalidOperationException or
                        NotImplementedException or OperationCanceledException) { /* Retry after browser exit. */ }
                }
                incomplete = !await cacheCleanup;
                if (incomplete) deferredCaches.UnionWith(before.Where(row => row.Cache > 0).Select(row => row.Folder));
            }
            var rows = await Task.Run(() => BrowserStorage.Measure(AppSettings.DataDirectory));
            if (!clear && clearingStorage) return;
            Send(new
            {
                type = "storage", rows, clear,
                freed = Math.Max(0, freed - rows.Sum(row => row.Cache)),
                pending = rows.Any(row => row.Cache > 0 && deferredCaches.Contains(row.Folder)),
                incomplete = incomplete || rows.Any(row => row.Incomplete)
            });
        }
        finally
        {
            if (clear) clearingStorage = false;
            else checkingStorage = false;
        }
    }

    private async Task<HashSet<string>> BusyProfilesAsync(bool wait)
    {
        // A zero PID reserves the folder while the WebView is being created.
        var exits = browserIds.Select(async pair =>
            (pair.Key, Closed: pair.Value > 0 && await WaitForBrowserAsync(pair.Value, wait).ConfigureAwait(false))).ToArray();
        var results = await Task.WhenAll(exits).ConfigureAwait(false);
        return results.Where(r => !r.Closed).Select(r => r.Key).ToHashSet();
    }

    private async Task FinishStorageAsync()
    {
        // The message loop stops before the last browser exits. Do not resume on the UI thread.
        bool clear = settings.ClearCacheOnExit || clearingStorage;
        var pending = deferredCaches.ToHashSet();
        var busy = await BusyProfilesAsync(wait: true).ConfigureAwait(false);
        await cacheCleanup.ConfigureAwait(false);
        await Task.Run(() => BrowserStorage.Clean(AppSettings.DataDirectory, clear, busy, pending)).ConfigureAwait(false);
    }
}
