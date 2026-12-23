using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private string? webOutputScript;
    private int webOutputId, webOutputSerial;
    private WebAudioInput? webInput;
    private CoreWebView2SharedBuffer? webBuffer;
    private TaskCompletionSource<bool>? webOutputReady;
    // Keep ownership separate from 'audio': a dry route is not a running
    // processing session and must never be saved as one on exit.
    private AudioRun? dryOutput;
    private string? dryDevice;
    private bool dryCapture, webOutputFailed, mutedForCapture;
    private Task? installingOutput;
    private AudioNotifications? audioNotifications;

    private void AudioRestarted()
    {
        audioNotifications?.WatchDevices();
        (audio ?? dryOutput)?.Retry.Wake(Environment.TickCount64);
        if (Idle && webOutputFailed) webOutputFailed = false;
    }

    private void DeviceChanged(string id, bool available)
    {
        var run = audio ?? dryOutput;
        if (run == null || !run.Uses(id) || (!available && run.Retry.Exhausted)) return;
        run.Retry.Wake(Environment.TickCount64);
    }

    private void CheckAudio()
    {
        if ((audio ?? dryOutput) is not { } run || run.Retry.Exhausted) return;
        bool failed = run.Failure != null || run.WebInput?.Interrupted == true;
        if (!failed && !run.Retry.Pending)
        {
            run.RequestVolumeRefresh();
            return;
        }
        if (run.Retry.TryBegin(Environment.TickCount64, failed))
            _ = RecoverAudioAsync(run);
        else if (run.Retry.Exhausted)
            run.Disconnect(); // A late failure can leave capture and volume attenuation active.
    }

    private async Task RecoverAudioAsync(AudioRun run)
    {
        try
        {
            await run.ReconnectAsync();
            if (run.Failure != null || run.WebInput is not { } input || webInput != input) return;
            // Only check the worklet after a disruption. Its frame counter advances
            // through digital silence and mute, independently of the output level.
            int id = webOutputId;
            if (!input.Interrupted)
            {
                var before = input.WrittenFrames;
                await Task.Delay(500);
                if (!input.Interrupted && (before != input.WrittenFrames || !IsPlaying || run.IsPaused)) return;
            }
            if (webInput != input || id != webOutputId || musicSite?.CoreWebView2 is not { } core) return;
            input.Interrupted = true;
            await core.ExecuteScriptAsync(FormattableString.Invariant($"window.liveChangerOutput?.({id}, true)"))
                .WaitAsync(TimeSpan.FromSeconds(2));
            await Task.Delay(1000);
            if (webInput == input && id == webOutputId && IsPlaying && !run.IsPaused && input.WrittenFrames == 0)
                input.Interrupted = true;
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or TimeoutException)
        {
            System.Diagnostics.Debug.WriteLine(ex);
        }
        finally
        {
            run.Retry.Complete(Environment.TickCount64, run.Failure == null && run.WebInput?.Interrupted != true);
        }
    }

    private bool WantsWebOutput => !IsSpotify && byProcess && output != null &&
        (MusicSelected || (!manualSource && selectedSession == null && process == null));

    private void OpenDryOutput()
    {
        var target = output!;
        var next = AudioRun.OpenWeb(target, 1, limit, direct: !settings.CaptureMusic);
        var previous = dryOutput;
        dryOutput = next;
        dryDevice = target.Id;
        dryCapture = settings.CaptureMusic;
        webInput = next.WebInput!;
        if (webBuffer != null)
        {
            previous?.WebInput?.Attach(IntPtr.Zero);
            webInput.Attach(webBuffer.Buffer, fromLive: true);
        }
        previous?.Dispose();
    }

    // Arm the document before playback, but don't open a device on a login
    // page or for an unused service. The first PCM request opens WASAPI.
    private void SyncDryOutput()
    {
        if (musicSite?.CoreWebView2 is not { } core || musicBrowserId == 0) return;
        // Keep the browser silent until the previous player has yielded and
        // the new route is ready. Never undo a pre-existing WebView mute.
        bool external = byProcess && !MusicSelected && (selectedSession != null || process != null || manualSource);
        if (external && !core.IsMuted)
        {
            mutedForCapture = core.IsMuted = true;
            if (musicDetected) _ = core.ExecuteScriptAsync("window.liveChangerPlaying?.(true)");
        }
        else if (mutedForCapture && !external && (IsSpotify || !byProcess || output == null || webOutputFailed ||
                 (directMusic && audio == null) || webBuffer != null))
            mutedForCapture = core.IsMuted = false;
        if (!Idle) return;
        if (!WantsWebOutput)
        {
            if (webOutputScript != null || dryOutput != null) ReleaseWebOutput();
            webOutputFailed = false;
            return;
        }
        if (webOutputFailed || installingOutput is { IsCompleted: false }) return;
        if (webOutputScript == null)
            installingOutput = ArmWebOutputAsync(core);
        else if (dryOutput != null)
        {
            try
            {
                if (dryDevice != output!.Id || dryCapture != settings.CaptureMusic) OpenDryOutput();
            }
            catch (Exception ex) { DryOutputFailed(ex); }
        }
    }

    private void DryOutputFailed(Exception ex)
    {
        System.Diagnostics.Debug.WriteLine(ex);
        webOutputFailed = true;
        ReleaseWebOutput();
    }

    private async Task ArmWebOutputAsync(CoreWebView2 core)
    {
        try
        {
            await InstallWebOutputAsync(core);
            if (musicSite?.CoreWebView2 != core) return;
            if (Idle && !WantsWebOutput) { ReleaseWebOutput(); return; }
            if (!musicReady || !provider.IsPlayer(core.Source)) return;
            int id = webOutputId;
            if (await core.ExecuteScriptAsync(FormattableString.Invariant($"window.liveChangerOutput?.({id})")) == "false" &&
                musicSite?.CoreWebView2 == core && id == webOutputId)
                throw new InvalidOperationException("Web audio route unavailable.");
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or NotImplementedException)
        {
            if (musicSite?.CoreWebView2 == core) DryOutputFailed(ex);
        }
    }

    private async Task InstallWebOutputAsync(CoreWebView2 core)
    {
        string id = (++webOutputId).ToString(CultureInfo.InvariantCulture);
        var script = await core.AddScriptToExecuteOnDocumentCreatedAsync(
            $"if (window === top && {JsonSerializer.Serialize(provider.Origins)}.includes(location.origin)) " +
            $"window.liveChangerOutput?.({id});");
        if (musicSite?.CoreWebView2 != core) throw new InvalidOperationException("Music site closed.");
        webOutputScript = script;
        webOutputSerial = 0;
    }

    private async Task PrepareWebOutputAsync(int browser, WebAudioInput input)
    {
        const string unavailable = "Не удалось подключить аудиопоток встроенного плеера.";
        if (musicBrowserId != browser || musicSite?.CoreWebView2 is not { } core || !provider.IsPlayer(core.Source))
            throw new InvalidOperationException(unavailable);
        if (webOutputScript == null) await InstallWebOutputAsync(core);
        string id = webOutputId.ToString(CultureInfo.InvariantCulture);
        webInput = input;
        var ready = webOutputReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
        if (await core.ExecuteScriptAsync($"window.liveChangerOutput?.({id})") != "true" ||
            !await ready.Task.WaitAsync(TimeSpan.FromSeconds(3)) || musicSite?.CoreWebView2 != core)
            throw new InvalidOperationException(unavailable);
        webOutputReady = null;
    }

    // Only the current music document can signal playback or request a PCM mapping.
    private void ReceiveWebOutput(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (sender is not CoreWebView2 core || musicSite?.CoreWebView2 != core ||
            !provider.IsPlayer(e.Source) ||
            e.Source != core.Source || e.WebMessageAsJson is not { Length: > 2 and <= 48 } json || json[0] != '"') return;
        if (json == "\"playing\"")
        {
            if (byProcess && !MusicSelected && !starting && !mediaBusy)
                _ = SwitchToMusicAsync(core);
            return;
        }
        if (webOutputScript == null) return;
        var parts = JsonSerializer.Deserialize<string>(json)?.Split(':');
        if (parts is not [var id, var count, var command] || id != webOutputId.ToString(CultureInfo.InvariantCulture) ||
            !int.TryParse(count, NumberStyles.None, CultureInfo.InvariantCulture, out int serial) ||
            (serial != 0 && serial < webOutputSerial)) return;
        if (command == "buffer" && serial > webOutputSerial)
        {
            if (webInput == null)
            {
                if (!WantsWebOutput || audio != null || directMusic) { ReleaseWebOutput(); return; }
                try { OpenDryOutput(); }
                catch (Exception ex) { DryOutputFailed(ex); return; }
            }
            try
            {
                var buffer = core.Environment.CreateSharedBuffer(WebAudioInput.Bytes);
                webInput!.Attach(buffer.Buffer);
                webBuffer?.Dispose();
                webBuffer = buffer;
                webOutputSerial = serial;
                core.PostSharedBufferToScript(buffer, CoreWebView2SharedBufferAccess.ReadWrite,
                    JsonSerializer.Serialize(id + ":" + count));
                return;
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException or NotImplementedException)
            {
                System.Diagnostics.Debug.WriteLine(ex);
            }
        }
        else if (command == "ready" && serial == webOutputSerial && serial != 0)
        {
            if (webInput != null) webInput.Interrupted = false;
            webOutputReady?.TrySetResult(true);
            if (dryOutput != null) MusicStarted();
            return;
        }
        else if (command != "error") return;
        if (webOutputReady != null) webOutputReady.TrySetResult(false);
        else if (webInput != null) webInput.Interrupted = true;
        else if (Idle) DryOutputFailed(new InvalidOperationException("Web audio stream interrupted."));
        else Stop(new("Поток встроенного плеера прерван.", "Built-in player audio stream interrupted."));
    }

    private void ReleaseWebOutput()
    {
        webOutputReady?.TrySetResult(false);
        webOutputReady = null;
        webInput?.Attach(IntPtr.Zero);
        webInput = null;
        webBuffer?.Dispose();
        webBuffer = null;
        var previous = dryOutput;
        dryOutput = null;
        try { previous?.Dispose(); }
        catch (Exception ex) { System.Diagnostics.Debug.WriteLine(ex); }
        if (webOutputScript is not { } script) return;
        webOutputScript = null;
        if (musicSite?.CoreWebView2 is not { } core) return;
        try
        {
            core.RemoveScriptToExecuteOnDocumentCreated(script);
            _ = core.ExecuteScriptAsync("window.liveChangerOutput?.(0)");
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException)
        {
            System.Diagnostics.Debug.WriteLine(ex);
        }
    }
}
