using System.Diagnostics;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text.Json;

namespace LiveChanger;

internal sealed record Release(string Version, Package? Package);
internal sealed record Package(Uri Url, long Size, string Digest);

internal static class ReleaseCatalog
{
#if BUNDLED_RUNTIME
    internal const string Edition = "Portable";
#else
    internal const string Edition = "Lite";
#endif
    internal const string Releases = "https://github.com/lonegore/LiveChanger/releases";
    private static readonly Uri Latest = new("https://api.github.com/repos/lonegore/LiveChanger/releases/latest");
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false })
    {
        DefaultRequestHeaders = { { "User-Agent", "LiveChanger" } },
        MaxResponseContentBufferSize = 1_000_000
    };

    private sealed record GitHubRelease(string TagName, bool Draft, bool Prerelease, Asset[] Assets);
    private sealed record Asset(string Name, long Size, string? Digest = null);
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.SnakeCaseLower,
        RespectRequiredConstructorParameters = true,
        RespectNullableAnnotations = true
    };

    internal static async Task<Release?> CheckAsync(string current, CancellationToken token)
    {
        byte[] data = await Client.GetByteArrayAsync(Latest, token).ConfigureAwait(false);
        return FindUpdate(data, current, Edition);
    }

    internal static Release? FindUpdate(ReadOnlySpan<byte> data, string current, string edition)
    {
        var release = JsonSerializer.Deserialize<GitHubRelease>(data, Json) ?? throw new JsonException();
        if (release.Draft || release.Prerelease) return null;
        if (!release.TagName.StartsWith('v') ||
            !Version.TryParse(release.TagName.AsSpan(1), out var next) || next.Build < 0 ||
            next.Revision >= 0 || release.TagName != $"v{next}")
            throw new InvalidDataException();
        var installed = Version.Parse(current.Split('-')[0]);
        if (next < installed || next == installed && !current.Contains('-')) return null;

        string name = $"LiveChanger-{next}-win-x64-{edition}.zip";
        var asset = release.Assets.FirstOrDefault(a => a?.Name == name);
        // A release without a verifiable package is still useful for manual download.
        if (asset is not { Size: > 0 and <= 200_000_000, Digest: { Length: 71 } digest } ||
            !digest.StartsWith("sha256:", StringComparison.Ordinal) || !digest[7..].All(char.IsAsciiHexDigit))
            return new(next.ToString(), null);
        return new(next.ToString(), new(new Uri($"{Releases}/download/v{next}/{name}"), asset.Size, digest[7..]));
    }

    internal static async Task DownloadAsync(Release release, string stage, IProgress<int> progress, CancellationToken token)
    {
        var package = release.Package ?? throw new InvalidDataException();
        using var response = await Client.GetAsync(package.Url, HttpCompletionOption.ResponseHeadersRead, token)
            .ConfigureAwait(false);
        response.EnsureSuccessStatusCode();
        using var source = await response.Content.ReadAsStreamAsync(token).ConfigureAwait(false);
        using var archive = new FileStream(Path.Combine(stage, "package.zip"), FileMode.CreateNew,
            FileAccess.ReadWrite, FileShare.None, 65536, FileOptions.Asynchronous | FileOptions.DeleteOnClose);
        byte[] buffer = new byte[65536];
        int previous = 0;
        while (true)
        {
            int count = await source.ReadAsync(buffer, token).ConfigureAwait(false);
            if (count == 0) break;
            if (archive.Position + count > package.Size) throw new InvalidDataException();
            await archive.WriteAsync(buffer.AsMemory(0, count), token).ConfigureAwait(false);
            int percent = (int)(archive.Position * 100 / package.Size);
            if (percent != previous) progress.Report(previous = percent);
        }
        VerifyAndExtract(archive, release, stage);
    }

    internal static void VerifyAndExtract(Stream archive, Release release, string stage)
    {
        archive.Position = 0;
        if (release.Package is not { } package || archive.Length != package.Size ||
            !Convert.ToHexString(SHA256.HashData(archive)).Equals(package.Digest, StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException();

        archive.Position = 0;
        using var zip = new ZipArchive(archive, ZipArchiveMode.Read, leaveOpen: true);
        // Never extract arbitrary paths, preferences or browser data from the ZIP.
        // Windows PowerShell's .NET Framework ZIP writer uses backslashes.
        var entry = zip.GetEntry("LiveChanger/LiveChanger.exe") ?? zip.GetEntry(@"LiveChanger\LiveChanger.exe");
        if (entry == null || entry.Length is <= 0 or > 300_000_000) throw new InvalidDataException();
        string path = Path.Combine(stage, "LiveChanger.exe");
        entry.ExtractToFile(path);
        var info = FileVersionInfo.GetVersionInfo(path);
        if (info.ProductName != MainForm.AppName || info.ProductVersion != release.Version)
            throw new InvalidDataException();
    }
}
