using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32.SafeHandles;

namespace LiveChanger;

// One loopback listener per SoundCloud WebView. A Windows job also tears down
// the listener if LiveChanger exits without running FormClosed.
internal sealed class ByeDpi : IDisposable
{
    private const string Digest = "EB53CEEEB981CC6735AC24BB1E51E725280B86630E80FDF19DDC4EE4A5B54EF4";
    private readonly SafeFileHandle job = CreateJobObjectW(0, 0);
    private Process? child;

    private static FileStream OpenHelper()
    {
        string directory = Path.Combine(AppSettings.DataDirectory, "ByeDPI", "0.17.3");
        Directory.CreateDirectory(directory);
        string path = Path.Combine(directory, "ciadpi.exe");
        if (!File.Exists(path))
        {
            string staging = Path.Combine(directory, Path.GetRandomFileName());
            try
            {
                using var resource = typeof(ByeDpi).Assembly.GetManifestResourceStream("ciadpi.exe")!;
                using (var file = new FileStream(staging, FileMode.CreateNew, FileAccess.Write))
                    resource.CopyTo(file);
                File.Move(staging, path);
            }
            finally { File.Delete(staging); }
        }
        var executable = File.OpenRead(path);
        try
        {
            if (Convert.ToHexString(SHA256.HashData(executable)) != Digest)
                throw new IOException("Unexpected ByeDPI executable.");
            return executable;
        }
        catch
        {
            executable.Dispose();
            throw;
        }
    }

    internal async Task<string> StartAsync()
    {
        using var executable = await Task.Run(OpenHelper);
        if (job.IsClosed) throw new OperationCanceledException();
        var limits = new ExtendedLimitInformation { LimitFlags = 0x2000 }; // KILL_ON_JOB_CLOSE
        if (job.IsInvalid || !SetInformationJobObject(job, 9, in limits, Marshal.SizeOf<ExtendedLimitInformation>()))
            throw new Win32Exception();

        int port;
        using (var reservation = new TcpListener(IPAddress.Loopback, 0))
        {
            reservation.Start();
            port = ((IPEndPoint)reservation.LocalEndpoint).Port;
        }
        var start = new ProcessStartInfo(executable.Name)
        {
            UseShellExecute = false, CreateNoWindow = true,
            WorkingDirectory = Path.GetDirectoryName(executable.Name)!,
            ArgumentList =
            {
                "--ip", "127.0.0.1", "--port", port.ToString(CultureInfo.InvariantCulture), "--no-udp",
                "--split", "1+s", "--disorder", "3+s", "--auto=torst,ssl_err", "--tlsrec", "1+s"
            }
        };
        child = Process.Start(start) ?? throw new IOException("Could not start ByeDPI.");
        if (!AssignProcessToJobObject(job, child.SafeHandle))
        {
            var failure = new Win32Exception();
            child.Kill();
            throw failure;
        }
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
        while (!job.IsClosed && !child.HasExited)
        {
            try
            {
                using var socket = new TcpClient();
                await socket.ConnectAsync(IPAddress.Loopback, port, timeout.Token);
                if (job.IsClosed || child.HasExited) break;
                return FormattableString.Invariant($"socks5://127.0.0.1:{port}");
            }
            catch (SocketException) { await Task.Delay(50, timeout.Token); }
        }
        throw new IOException("ByeDPI stopped before accepting connections.");
    }

    public void Dispose()
    {
        job.Dispose();
        child?.Dispose();
    }

    // JOBOBJECT_EXTENDED_LIMIT_INFORMATION on Windows x64.
    [StructLayout(LayoutKind.Explicit, Size = 144)]
    private struct ExtendedLimitInformation
    {
        [FieldOffset(16)] internal uint LimitFlags;
    }

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateJobObjectW(nint attributes, nint name);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int type, in ExtendedLimitInformation info, int size);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);
}
