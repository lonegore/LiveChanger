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

    private async Task PrepareWebOutputAsync(int browser, WebAudioInput input)
    {
        const string unavailable = "Не удалось подключить аудиопоток Яндекс Музыки.";
        if (musicBrowserId != browser || musicSite?.CoreWebView2 is not { } core)
            throw new InvalidOperationException(unavailable);
        string id = (++webOutputId).ToString(CultureInfo.InvariantCulture);
        var script = await core.AddScriptToExecuteOnDocumentCreatedAsync(
            $"if (window === top && ['https://music.yandex.ru','https://music.yandex.com'].includes(location.origin)) " +
            $"window.liveChangerOutput?.({id});");
        if (musicSite?.CoreWebView2 != core) throw new InvalidOperationException(unavailable);
        webOutputScript = script;
        webOutputSerial = 0;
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
        if (webInput == null || sender is not CoreWebView2 core || musicSite?.CoreWebView2 != core ||
            !Uri.TryCreate(e.Source, UriKind.Absolute, out var uri) ||
            uri.GetLeftPart(UriPartial.Authority) is not ("https://music.yandex.ru" or "https://music.yandex.com") ||
            e.Source != core.Source || e.WebMessageAsJson is not { Length: > 2 and <= 48 } json || json[0] != '"') return;
        var parts = JsonSerializer.Deserialize<string>(json)?.Split(':');
        if (parts is not [var id, var count, var command] || id != webOutputId.ToString(CultureInfo.InvariantCulture) ||
            !int.TryParse(count, NumberStyles.None, CultureInfo.InvariantCulture, out int serial) ||
            (serial != 0 && serial < webOutputSerial)) return;
        if (command == "buffer" && serial > webOutputSerial)
        {
            try
            {
                var buffer = core.Environment.CreateSharedBuffer(WebAudioInput.Bytes);
                webInput.Attach(buffer.Buffer);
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
            return;
        }
        else if (command != "error") return;
        if (webOutputReady != null) webOutputReady.TrySetResult(false);
        else Stop(new("Поток Яндекс Музыки прерван.", "Yandex Music audio stream interrupted."));
    }

    private void ReleaseWebOutput()
    {
        webOutputReady?.TrySetResult(false);
        webOutputReady = null;
        webInput?.Attach(IntPtr.Zero);
        webInput = null;
        webBuffer?.Dispose();
        webBuffer = null;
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
