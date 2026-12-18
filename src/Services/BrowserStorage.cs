namespace LiveChanger;

internal static class BrowserStorage
{
    internal const string Interface = "WebView2";
    internal const long Budget = 100L * 1024 * 1024;
    // Chromium budgets HTTP and generated code separately. Leave room for index files.
    internal static readonly string Arguments = $"--disk-cache-size={Budget * 44 / 100}";
    private static readonly string[] Folders = [MusicProvider.Yandex.Profile, MusicProvider.Spotify.Profile,
        MusicProvider.SoundCloud.Profile, MusicProvider.Vk.Profile, Interface];
    private static readonly EnumerationOptions Scan = new()
    {
        RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint,
        IgnoreInaccessible = false, MaxRecursionDepth = 32
    };

    internal sealed record Usage(string Folder, long Total, long Cache, bool Incomplete);
    private sealed record Bucket(DirectoryInfo Directory, long Size, DateTime Modified);

    private static bool Plain(DirectoryInfo directory) =>
        directory.Exists && !directory.Attributes.HasFlag(FileAttributes.ReparsePoint);

    // Keep service worker registrations and scripts, IndexedDB, local storage and cookies.
    private static IEnumerable<Bucket> Caches(DirectoryInfo root)
    {
        var browser = new DirectoryInfo(Path.Combine(root.FullName, "EBWebView"));
        if (!Plain(browser)) yield break;
        foreach (var profile in browser.EnumerateDirectories())
        {
            if (!Plain(profile) || !(profile.Name == "Default" || root.Name == MusicProvider.Spotify.Profile &&
                profile.Name.Equals("WV2Profile_spotifyalternate", StringComparison.OrdinalIgnoreCase))) continue;
            foreach (var directory in profile.EnumerateDirectories())
            {
                if (!Plain(directory)) continue;
                var cache = directory;
                if (directory.Name == "Service Worker")
                {
                    cache = new DirectoryInfo(Path.Combine(directory.FullName, "CacheStorage"));
                    if (!Plain(cache)) continue;
                }
                else if (directory.Name is not ("Cache" or "Code Cache")) continue;
                long size = 0;
                var modified = cache.LastWriteTimeUtc;
                foreach (var file in cache.EnumerateFiles("*", Scan))
                {
                    size += file.Length;
                    if (file.LastWriteTimeUtc > modified) modified = file.LastWriteTimeUtc;
                }
                yield return new(cache, size, modified);
            }
        }
    }

    internal static Usage[] Measure(string data) => Folders.Select(folder =>
    {
        var root = new DirectoryInfo(Path.Combine(data, folder));
        long total = 0, cache = 0;
        try
        {
            if (Plain(new(data)) && Plain(root))
            {
                foreach (var file in root.EnumerateFiles("*", Scan)) total += file.Length;
                cache = Caches(root).Sum(bucket => bucket.Size);
            }
            return new Usage(folder, Math.Max(total, cache), cache, false);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return new Usage(folder, total, cache, true);
        }
    }).ToArray();

    // Only after browser exit. Chromium owns each index; never prune individual files.
    internal static bool Clean(string data, bool clear, IReadOnlySet<string> busy, IReadOnlySet<string>? pending = null)
    {
        if (!Plain(new(data))) return false;
        bool complete = true;
        var expired = DateTime.UtcNow.AddDays(-30);
        foreach (string folder in Folders)
        {
            if (busy.Contains(folder)) continue;
            var root = new DirectoryInfo(Path.Combine(data, folder));
            if (!Plain(root)) continue;
            try
            {
                // Discard individually oversized caches first, preserving smaller hot caches.
                var buckets = Caches(root).OrderByDescending(b => b.Size > Budget)
                    .ThenBy(b => b.Modified).ToList();
                long remaining = buckets.Sum(b => b.Size);
                foreach (var bucket in buckets)
                {
                    if (!clear && pending?.Contains(folder) != true && bucket.Modified >= expired && remaining <= Budget) break;
                    try
                    {
                        bucket.Directory.Delete(recursive: true);
                        remaining -= bucket.Size;
                    }
                    catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
                    {
                        complete = false;
                        if (!clear && pending?.Contains(folder) != true) break;
                    }
                }
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { complete = false; }
        }
        return complete;
    }
}
