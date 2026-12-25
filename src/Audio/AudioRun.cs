using System.Diagnostics;
using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;
using NAudio.Wave;

namespace LiveChanger;

internal sealed class AudioRun : IDisposable
{
    private const int IoMilliseconds = 35;
    private readonly Endpoint target;
    private readonly Endpoint? input;
    private MMDevice? output, cable;
    private WasapiRecorder? capture;
    private WasapiPlayer? player, cableClock;
    private readonly Process? sourceProcess;
    private SourceVolume? sourceVolume;
    private Task volumeRefresh = Task.CompletedTask;
    private Exception? failure;
    private bool disposed;

    private AudioRun(Endpoint target, VarispeedQueue queue, Endpoint? input = null, Process? process = null)
    {
        this.target = target;
        this.input = input;
        sourceProcess = process;
        Queue = queue;
    }

    public AudioRetry Retry { get; } = new();
    public bool Uses(string id) => target.Id == id || input?.Id == id;
    public VarispeedQueue Queue { get; }
    public WebAudioInput? WebInput { get; private init; }
    public double OutputSeconds => (player?.CurrentLatency.TotalSeconds ?? 0) +
        (Queue.Vst?.Latency ?? 0) / (double)VarispeedQueue.SampleRate;
    public Exception? Failure => Volatile.Read(ref failure);
    public bool SourceExited => sourceProcess?.HasExited == true;
    public bool IsPaused { get; private set; }
    public bool VolumeConflict { get; private set; }
    public static bool CanTryProcessLoopback => OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041);

    public static AudioRun OpenWeb(Endpoint output, double speed, BufferLimitBehavior behavior, bool direct)
    {
        SincInterpolator.Prepare();
        var queue = new VarispeedQueue(direct);
        queue.Configure(direct ? 1 : speed, behavior);
        var run = new AudioRun(output, queue) { WebInput = new WebAudioInput(queue) };
        // Keep the browser routed to this mapping even if the device is offline.
        try { run.OpenPlayer(); run.StartPlayer(); }
        catch (Exception ex) { run.Disconnect(); run.RecordFailure(ex); }
        return run;
    }

    private void OpenPlayer()
    {
        using var enumerator = new MMDeviceEnumerator();
        output = enumerator.GetDevice(target.Id);
        player = CreatePlayer(output, (IWaveProvider?)WebInput ?? Queue);
        player.PlaybackStopped += StreamStopped;
    }

    private void StartPlayer()
    {
        WebInput?.DiscardPending();
        if (!IsPaused) player!.Play();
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
        var run = new AudioRun(output, queue, cable, process == null ? null : Process.GetProcessById(process.Id));
        try
        {
            if (run.sourceProcess is { } source)
            {
                if (source.StartTime != process!.Started)
                    throw new InvalidOperationException("Приложение было перезапущено. Обновите список.");
                _ = source.SafeHandle;
            }
            await run.ConnectCaptureAsync(requireSignal);
            return run;
        }
        catch
        {
            run.Dispose();
            throw;
        }
    }

    private async Task ConnectCaptureAsync(bool requireSignal)
    {
        if (input != null)
        {
            using var enumerator = new MMDeviceEnumerator();
            cable = enumerator.GetDevice(input.Id);
            // Maintain a timeline even when the routed applications are silent.
            cableClock = CreatePlayer(cable, new SilentProvider(Queue.WaveFormat));
            cableClock.PlaybackStopped += StreamStopped;
        }
        var recorder = await OpenCaptureAsync(sourceProcess?.Id, cable, floatCapture: sourceProcess != null);
        // Stop or a source switch can win the race with process loopback activation.
        if (disposed) { recorder.Dispose(); return; }
        capture = recorder;
        capture.RecordingStopped += StreamStopped;
        if (requireSignal) await VerifySignalAsync(capture);
        OpenPlayer();
        if (sourceProcess != null)
        {
            if (sourceProcess.HasExited)
                throw new InvalidOperationException("Источник закрылся. Обновите список приложений.");
            VolumeRecovery.Restore();
            sourceVolume = new SourceVolume(sourceProcess.Id);
            if (!sourceVolume.Refresh())
                throw new InvalidOperationException("Не найдена аудиосессия источника. Включите звук и обновите список.");
        }
        capture.DataAvailable += Captured;
        cableClock?.Play();
        try
        {
            if (!requireSignal) capture.StartRecording();
        }
        catch (COMException ex) when (sourceProcess != null) { throw ProcessLoopbackError(ex); }
        StartPlayer();
    }

    private void StreamStopped(object? sender, StoppedEventArgs e)
    {
        // A stopped event can already be posted to the UI when a stream is replaced.
        if (sender != null && (sender == player || sender == capture || sender == cableClock))
            RecordFailure(e.Exception);
    }

    public async Task ReconnectAsync()
    {
        if (disposed) return;
        try
        {
            Disconnect();
            if (VolumeConflict) return;
            Volatile.Write(ref failure, null);
            if (WebInput != null) { OpenPlayer(); StartPlayer(); }
            else await ConnectCaptureAsync(requireSignal: false);
        }
        catch (Exception ex)
        {
            Disconnect();
            RecordFailure(ex);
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
            player?.Stop();
        Queue.Reset(fadeOut: !IsPaused);
    }

    public void SetPaused(bool paused)
    {
        if (IsPaused == paused)
            return;
        if (paused)
            player?.Pause();
        else
            WebInput?.DiscardPending();
        Queue.PauseInput(paused);
        IsPaused = paused;
        if (!paused && Failure == null)
            player?.Play();
    }

    public void RefreshSourceVolume()
    {
        try { sourceVolume?.Refresh(); }
        catch (InvalidOperationException ex) { VolumeConflict = true; RecordFailure(ex); }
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

    internal void Disconnect()
    {
        static void Release(IDisposable? resource)
        {
            try { resource?.Dispose(); }
            catch (COMException ex) { Debug.WriteLine(ex); } // Invalidated device; still release the other clients.
        }

        var oldPlayer = player;
        var oldCapture = capture;
        var oldClock = cableClock;
        player = cableClock = null;
        capture = null;
        Release(oldPlayer);
        Release(oldCapture);
        Release(oldClock);
        Release(cable);
        Release(output);
        cable = output = null;
        volumeRefresh.GetAwaiter().GetResult();
        if (sourceVolume != null)
        {
            sourceVolume = null;
            VolumeRecovery.TryRestore();
        }
    }

    public void Dispose()
    {
        if (disposed)
            return;
        disposed = true;
        try { Disconnect(); }
        finally { sourceProcess?.Dispose(); }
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
