using System.Diagnostics;
using System.IO.MemoryMappedFiles;
using System.Security.Cryptography;
using System.Text;

namespace LiveChanger;

// Commands are serialized off the UI thread. Only the audio callback uses the mapping.
internal sealed class VstHost : IDisposable
{
    internal static readonly string Root = Path.Combine(AppSettings.DataDirectory, "VST3");
    private static readonly Lazy<string> Executable = new(Extract);
    private const int Samples = 4096 * 2;
    private readonly Process child = new();
    private readonly float[] scratch = new float[Samples];
    private readonly MemoryMappedFile? file;
    private readonly MemoryMappedViewAccessor? view;
    private readonly EventWaitHandle? request, done;
    private readonly object gate = new();
    private float reduction;
    internal volatile bool Failed;
    internal volatile int Latency;
    internal volatile float Input, Output;
    internal int Id => child.Id;
    internal bool Dead => Failed || child.HasExited;

    private static string Extract()
    {
        const string name = "LiveChanger.VstHost.exe";
        using var resource = typeof(VstHost).Assembly.GetManifestResourceStream(name)!;
        var hash = SHA256.HashData(resource);
        string folder = Path.Combine(Root, Convert.ToHexString(hash)[..16]);
        Directory.CreateDirectory(folder);
        string path = Path.Combine(folder, name);
        if (File.Exists(path) && SHA256.HashData(File.ReadAllBytes(path)).AsSpan().SequenceEqual(hash))
            return path;
        resource.Position = 0;
        string temp = path + Guid.NewGuid().ToString("N");
        using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write)) resource.CopyTo(stream);
        File.Move(temp, path, true);
        return path;
    }

    internal VstHost(bool scan = false)
    {
        string name = scan ? "scan" : "LiveChanger" + Guid.NewGuid().ToString("N");
        try
        {
            if (!scan)
            {
                file = MemoryMappedFile.CreateNew(name, 8 + Samples * sizeof(float));
                view = file.CreateViewAccessor();
                request = new(false, EventResetMode.AutoReset, name + "in");
                done = new(false, EventResetMode.AutoReset, name + "out");
            }
            child.StartInfo = new(Executable.Value, name)
            {
                UseShellExecute = false, CreateNoWindow = true,
                WorkingDirectory = Path.GetDirectoryName(Executable.Value)!,
                RedirectStandardInput = true, RedirectStandardOutput = true,
                StandardInputEncoding = new UTF8Encoding(false), StandardOutputEncoding = Encoding.UTF8
            };
            child.Start();
            if (Send(null) != "ready") throw new IOException("VST3");
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    internal string Send(string? command, int timeout = 10000)
    {
        if (Failed) throw new IOException("VST3");
        using var limit = new CancellationTokenSource(timeout);
        using var registration = limit.Token.Register(Kill);
        if (command != null) child.StandardInput.WriteLine(command);
        while (child.StandardOutput.ReadLine() is { } line)
            if (line.StartsWith("LC:", StringComparison.Ordinal)) return line[3..];
        throw new EndOfStreamException();
    }

    internal void Render(Span<float> samples)
    {
        if (Failed || !Monitor.TryEnter(gate)) return;
        try
        {
            if (Failed) return;
            float input = 0, output = 0;
            while (!samples.IsEmpty)
            {
                var part = samples[..Math.Min(Samples, samples.Length)];
                part.CopyTo(scratch);
                view!.Write(0, part.Length / 2);
                view.WriteArray(8, scratch, 0, part.Length);
                request!.Set();
                // Never wait for another response after a missed deadline: it belongs to an old block.
                if (!done!.WaitOne(10)) { Failed = true; return; }
                Latency = Math.Clamp(view.ReadInt32(4), 0, 480000 * 16);
                view.ReadArray(8, scratch, 0, part.Length);
                for (int i = 0; i < part.Length; i += 2)
                {
                    float l = scratch[i], r = scratch[i + 1];
                    if (!float.IsFinite(l) || !float.IsFinite(r)) { Failed = true; return; }
                    input = Math.Max(input, Math.Max(Math.Abs(part[i]), Math.Abs(part[i + 1])));
                    float gain = StereoTone.Limit(l, r, ref reduction);
                    scratch[i] = l * gain;
                    scratch[i + 1] = r * gain;
                    output = Math.Max(output, Math.Max(Math.Abs(l), Math.Abs(r)) * gain);
                }
                scratch.AsSpan(0, part.Length).CopyTo(part);
                samples = samples[part.Length..];
            }
            Input = Math.Max(input, Input * .93f);
            Output = Math.Max(output, Output * .93f);
        }
        finally { Monitor.Exit(gate); }
    }

    internal void Kill()
    {
        try { child.Kill(); }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception) { }
    }

    public void Dispose()
    {
        bool failed = Failed;
        lock (gate)
        {
            Failed = true;
            view?.Dispose();
            file?.Dispose();
            request?.Dispose();
            done?.Dispose();
        }
        try
        {
            if (!failed && !child.HasExited)
            {
                child.StandardInput.WriteLine("quit");
                if (child.WaitForExit(900)) return;
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or IOException or System.ComponentModel.Win32Exception) { }
        finally
        {
            Kill();
            child.Dispose();
        }
    }
}
