using System.Diagnostics;
using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace LiveChanger;

internal sealed class AudioRun : IDisposable
{
    private const int IoMilliseconds = 35;
    private readonly MMDevice output;
    private readonly MMDevice? cable;
    private readonly WasapiRecorder? capture;
    private readonly WasapiPlayer player;
    private readonly WasapiPlayer? cableClock;
    private readonly Process? sourceProcess;
    private readonly SourceVolume? sourceVolume;
    private Task volumeRefresh = Task.CompletedTask;
    private Exception? failure;
    private bool disposed;

    private AudioRun(MMDevice output, MMDevice? cable, WasapiRecorder? capture, WasapiPlayer player,
        WasapiPlayer? cableClock, Process? sourceProcess, SourceVolume? sourceVolume, VarispeedQueue queue)
    {
        this.output = output;
        this.cable = cable;
        this.capture = capture;
        this.player = player;
        this.cableClock = cableClock;
        this.sourceProcess = sourceProcess;
        this.sourceVolume = sourceVolume;
        Queue = queue;
        if (capture != null)
        {
            capture.DataAvailable += Captured;
            capture.RecordingStopped += (_, e) => RecordFailure(e.Exception);
        }
        player.PlaybackStopped += (_, e) => RecordFailure(e.Exception);
        if (cableClock != null)
            cableClock.PlaybackStopped += (_, e) => RecordFailure(e.Exception);
    }

    public VarispeedQueue Queue { get; }
    public WebAudioInput? WebInput { get; private init; }
    public double OutputSeconds => player.CurrentLatency.TotalSeconds;
    public Exception? Failure => Volatile.Read(ref failure);
    public bool SourceExited => sourceProcess?.HasExited == true;
    public bool IsPaused { get; private set; }
    public static bool CanTryProcessLoopback => OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041);

    public static AudioRun OpenWeb(Endpoint output, double speed, BufferLimitBehavior behavior, bool direct)
    {
        SincInterpolator.Prepare();
        var queue = new VarispeedQueue(direct);
        queue.Configure(direct ? 1 : speed, behavior);
        var input = new WebAudioInput(queue);
        using var enumerator = new MMDeviceEnumerator();
        var device = enumerator.GetDevice(output.Id);
        WasapiPlayer? player = null;
        try
        {
            player = CreatePlayer(device, input);
            var run = new AudioRun(device, null, null, player, null, null, null, queue) { WebInput = input };
            player.Play();
            return run;
        }
        catch
        {
            player?.Dispose();
            device.Dispose();
            throw;
        }
    }

    public static async Task<AudioRun> OpenAsync(AudioProcess? process, Endpoint? cable, Endpoint output,
        double speed, BufferLimitBehavior behavior = BufferLimitBehavior.JumpToLive, bool requireSignal = false)
    {
        if ((process == null) == (cable == null))
            throw new ArgumentException("Выберите либо приложение, либо выход виртуального кабеля.");
        if (cable?.Id == output.Id)
            throw new ArgumentException("Источник и выход должны быть разными устройствами.");

        SincInterpolator.Prepare();
        var queue = new VarispeedQueue();
        queue.Configure(speed, behavior);
        using var enumerator = new MMDeviceEnumerator();
        MMDevice? outputDevice = null, cableDevice = null;
        WasapiRecorder? capture = null;
        WasapiPlayer? player = null, cableClock = null;
        Process? sourceProcess = null;
        SourceVolume? sourceVolume = null;
        try
        {
            outputDevice = enumerator.GetDevice(output.Id);
            if (process != null)
            {
                sourceProcess = Process.GetProcessById(process.Id);
                if (sourceProcess.StartTime != process.Started)
                    throw new InvalidOperationException("Приложение было перезапущено. Обновите список.");
                // Keep a handle to the selected process for its entire capture lifetime.
                _ = sourceProcess.SafeHandle;
            }
            else
            {
                cableDevice = enumerator.GetDevice(cable!.Id);
                // A zero-valued render stream keeps the loopback producing silence when all
                // of the routed applications stop rendering, preserving the input timeline.
                cableClock = CreatePlayer(cableDevice, new SilentProvider(queue.WaveFormat));
            }

            capture = await OpenCaptureAsync(process?.Id, cableDevice, floatCapture: process != null);
            // Windows can return silence for protected content. Check before attenuating the source.
            if (requireSignal) await VerifySignalAsync(capture);
            player = CreatePlayer(outputDevice, queue);
            if (sourceProcess != null)
            {
                if (sourceProcess.HasExited)
                    throw new InvalidOperationException("Источник закрылся. Обновите список приложений.");
                VolumeRecovery.Restore();
                sourceVolume = new SourceVolume(sourceProcess.Id);
                if (!sourceVolume.Refresh())
                    throw new InvalidOperationException("Не найдена аудиосессия источника. Включите звук и обновите список.");
            }
            var run = new AudioRun(outputDevice, cableDevice, capture, player, cableClock, sourceProcess, sourceVolume, queue);
            cableClock?.Play();
            try
            {
                if (!requireSignal) capture.StartRecording();
            }
            catch (COMException ex) when (process != null)
            {
                throw ProcessLoopbackError(ex);
            }
            player.Play();
            return run;
        }
        catch
        {
            try
            {
                player?.Dispose();
                capture?.Dispose();
                cableClock?.Dispose();
                sourceProcess?.Dispose();
                cableDevice?.Dispose();
                outputDevice?.Dispose();
            }
            finally
            {
                if (sourceVolume != null)
                    VolumeRecovery.TryRestore();
            }
            throw;
        }
    }

    internal static bool HasSignal(ReadOnlySpan<float> samples, AudioClientBufferFlags flags)
    {
        if ((flags & AudioClientBufferFlags.Silent) != 0) return false;
        foreach (float sample in samples)
            if (float.IsNormal(sample)) return true;
        return false;
    }

    private static async Task VerifySignalAsync(WasapiRecorder capture)
    {
        var signal = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void Check(ReadOnlySpan<byte> buffer, AudioClientBufferFlags flags, long position, long qpc)
        {
            if (HasSignal(MemoryMarshal.Cast<byte, float>(buffer), flags))
                signal.TrySetResult();
        }
        capture.DataAvailable += Check;
        try
        {
            capture.StartRecording();
            await signal.Task.WaitAsync(TimeSpan.FromSeconds(3));
        }
        finally { capture.DataAvailable -= Check; }
    }

    internal static async Task<WasapiRecorder> OpenCaptureAsync(int? processId, MMDevice? endpoint,
        bool floatCapture = false)
    {
        var builder = new WasapiRecorderBuilder()
            .WithBufferLength(IoMilliseconds)
            .WithMmcssThreadPriority("Audio")
            .WithFormat(floatCapture ? new WaveFormatExtensible(VarispeedQueue.SampleRate, 32, VarispeedQueue.Channels)
                : VarispeedQueue.CaptureFormat);
        if (processId == null)
            return builder.WithDevice(endpoint!).WithLoopbackCapture().Build();

        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041))
            throw new PlatformNotSupportedException("В этой версии Windows захват по процессу недоступен.");
        try
        {
            return await builder.WithProcessLoopback((uint)processId.Value).BuildAsync();
        }
        catch (COMException ex)
        {
            throw ProcessLoopbackError(ex);
        }
    }

    private static InvalidOperationException ProcessLoopbackError(COMException ex) =>
        new($"Не удалось открыть WASAPI Process Loopback на Windows {Environment.OSVersion.Version} " +
            $"(0x{ex.HResult:X8}). Проверьте, что процесс запущен; доступность API зависит от сборки и обновлений Windows.", ex);

    internal static WasapiPlayer CreatePlayer(MMDevice device, IWaveProvider provider)
    {
        var player = new WasapiPlayerBuilder().WithDevice(device).WithLatency(IoMilliseconds)
            .WithMmcssThreadPriority("Audio").Build();
        try
        {
            player.Init(provider);
            return player;
        }
        catch
        {
            player.Dispose();
            throw;
        }
    }

    public void JumpToLive()
    {
        // A running endpoint must drain continuously. Only a paused endpoint
        // needs a flush so its pending frames won't play upon resume.
        if (IsPaused)
            player.Stop();
        Queue.Reset(fadeOut: !IsPaused);
    }

    public void SetPaused(bool paused)
    {
        if (IsPaused == paused)
            return;
        if (paused)
            player.Pause();
        else
            WebInput?.DiscardPending();
        Queue.PauseInput(paused);
        IsPaused = paused;
        if (!paused && Failure == null)
            player.Play();
    }

    public void RefreshSourceVolume()
    {
        try { sourceVolume?.Refresh(); }
        catch (Exception ex) { RecordFailure(ex); }
    }

    // Called on the window thread. Enumerating all audio sessions and process
    // trees synchronously here would periodically stall interactive resizing.
    public void RequestVolumeRefresh()
    {
        if (!disposed && sourceVolume != null && volumeRefresh.IsCompleted && Failure == null)
            volumeRefresh = Task.Run(RefreshSourceVolume);
    }

    private void Captured(ReadOnlySpan<byte> buffer, AudioClientBufferFlags flags, long position, long qpc)
    {
        if (sourceProcess == null)
        {
            Queue.Append(MemoryMarshal.Cast<byte, short>(buffer));
            return;
        }

        var samples = MemoryMarshal.Cast<byte, float>(buffer);
        Queue.Append(samples, SourceVolume.CaptureGain(samples));
    }

    private void RecordFailure(Exception? error)
    {
        if (error != null)
            Interlocked.CompareExchange(ref failure, error, null);
    }

    public void Dispose()
    {
        if (disposed)
            return;
        disposed = true;
        try
        {
            player.Dispose();
            capture?.Dispose();
            cableClock?.Dispose();
            sourceProcess?.Dispose();
            cable?.Dispose();
            output.Dispose();
        }
        finally
        {
            // Finish any session updates before restoring the recorded levels.
            volumeRefresh.GetAwaiter().GetResult();
            sourceVolume?.Restore();
        }
    }

    private sealed class SilentProvider(WaveFormat format) : IWaveProvider
    {
        public WaveFormat WaveFormat => format;
        public int Read(Span<byte> buffer)
        {
            buffer.Clear();
            return buffer.Length;
        }
    }
}
