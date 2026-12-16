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
    private bool dryCapture, webOutputFailed;
    private Task? installingOutput;

    private bool WantsWebOutput => byProcess && output != null &&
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
        if (!Idle || musicSite?.CoreWebView2 is not { } core || musicBrowserId == 0) return;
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
                if (dryOutput.Failure is { } failure) throw failure;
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

    // This WebView has no UI command channel. Only the current music document
    // can request a fresh, empty PCM mapping for a new AudioContext.
    private void ReceiveWebOutput(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (webOutputScript == null || sender is not CoreWebView2 core || musicSite?.CoreWebView2 != core ||
            !provider.IsPlayer(e.Source) ||
            e.Source != core.Source || e.WebMessageAsJson is not { Length: > 2 and <= 48 } json || json[0] != '"') return;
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
            webOutputReady?.TrySetResult(true);
            if (dryOutput != null) MusicStarted();
            return;
        }
        else if (command != "error") return;
        if (webOutputReady != null) webOutputReady.TrySetResult(false);
        else if (dryOutput != null || Idle) DryOutputFailed(new InvalidOperationException("Web audio stream interrupted."));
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
