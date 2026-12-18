using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text.RegularExpressions;

namespace LiveChanger;

internal static partial class WebViewRuntime
{
    internal const string Downloads = "https://developer.microsoft.com/en-us/microsoft-edge/webview2/";
    private const string Bootstrapper = "https://go.microsoft.com/fwlink/p/?LinkId=2124703";
    private static readonly HttpClient Client = new(new HttpClientHandler { UseCookies = false })
    {
        MaxResponseContentBufferSize = 8 * 1024 * 1024,
        DefaultRequestHeaders = { { "User-Agent", "LiveChanger" } }
    };

    [GeneratedRegex(@"Microsoft\.WebView2\.FixedVersionRuntime\.([0-9]{1,4}(?:\.[0-9]{1,6}){3})\.x64\.cab\b")]
    private static partial Regex RuntimeName();

    // The product version of the Evergreen installer itself is the updater version.
    internal static Version Latest(string downloads) =>
        RuntimeName().Matches(downloads).Select(match => Version.Parse(match.Groups[1].Value)).Max()
            ?? throw new InvalidDataException();

    internal static async Task<Version> CheckAsync(CancellationToken token) =>
        Latest(await Client.GetStringAsync(Downloads, token).ConfigureAwait(false));

    internal static async Task InstallAsync(CancellationToken token)
    {
        byte[] bytes = await Client.GetByteArrayAsync(Bootstrapper, token).ConfigureAwait(false);
        string folder = Directory.CreateTempSubdirectory("LiveChanger-WebView2-").FullName;
        string file = Path.Combine(folder, "MicrosoftEdgeWebview2Setup.exe");
        try
        {
            await File.WriteAllBytesAsync(file, bytes, token).ConfigureAwait(false);
            using var locked = File.OpenRead(file);
            if (!TrustedInstaller(file)) throw new InvalidDataException();
            token.ThrowIfCancellationRequested();
            using var setup = Process.Start(new ProcessStartInfo(file, "/silent /install") { UseShellExecute = true })
                ?? throw new InvalidOperationException();
            await setup.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            if (setup.ExitCode != 0) throw new InvalidOperationException();
        }
        finally
        {
            try { File.Delete(file); Directory.Delete(folder); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { Debug.WriteLine(ex); }
        }
    }

    internal static bool TrustedInstaller(string path)
    {
        var policy = new Guid("00AAC56B-CD44-11D0-8CC2-00C04FC295EE"); // WINTRUST_ACTION_GENERIC_VERIFY_V2
        var file = new TrustFile { Size = Marshal.SizeOf<TrustFile>(), Path = path };
        var data = new TrustData
        {
            Size = Marshal.SizeOf<TrustData>(), Ui = 2, Choice = 1, Action = 1, File = Marshal.AllocHGlobal(file.Size)
        };
        try
        {
            Marshal.StructureToPtr(file, data.File, false);
            if (WinVerifyTrust(-1, ref policy, ref data) != 0) return false;
            // Read the leaf from the exact chain Windows verified, including on multi-signed files.
            nint provider = WTHelperProvDataFromStateData(data.State);
            if (provider == 0) return false;
            nint signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
            if (signer == 0) return false;
            nint leaf = WTHelperGetProvCertFromChain(signer, 0);
            if (leaf == 0) return false;
            var context = Marshal.PtrToStructure<ProviderCertificate>(leaf).Context;
            if (context == 0) return false;
            using var cert = new X509Certificate2(context);
            return cert.Subject.StartsWith("CN=Microsoft Corporation, O=Microsoft Corporation,", StringComparison.Ordinal)
                && FileVersionInfo.GetVersionInfo(path).OriginalFilename == "MicrosoftEdgeUpdateSetup.exe";
        }
        finally
        {
            if (data.State != 0)
            {
                data.Action = 2;
                _ = WinVerifyTrust(-1, ref policy, ref data);
            }
            Marshal.DestroyStructure<TrustFile>(data.File);
            Marshal.FreeHGlobal(data.File);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct TrustFile
    {
        public int Size;
        public string Path;
        public nint Handle, Subject;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct TrustData
    {
        public int Size;
        public nint Policy, Callback;
        public int Ui, Revocation, Choice;
        public nint File;
        public int Action;
        public nint State, Url;
        public int Flags, Context;
        public nint Signature;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern int WinVerifyTrust(nint window, ref Guid policy, ref TrustData data);

    [StructLayout(LayoutKind.Sequential)]
    private struct ProviderCertificate
    {
        public int Size;
        public nint Context;
    }

    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern nint WTHelperProvDataFromStateData(nint state);
    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern nint WTHelperGetProvSignerFromChain(nint provider, int index, int counterSigner, int counterIndex);
    [DllImport("wintrust.dll", ExactSpelling = true)]
    private static extern nint WTHelperGetProvCertFromChain(nint signer, int index);
}
