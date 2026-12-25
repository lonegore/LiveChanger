using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private const string LocalOrigin = "https://livechanger.local";
    private const string Page = LocalOrigin + "/index.html";
    private const int Grip = 7;
    private const int TopGrip = 3;
    private const int ThickFrame = 0x00040000;
    private static readonly JsonSerializerOptions WebJson = new(JsonSerializerDefaults.Web);
    private readonly WebView2 web = new() { DefaultBackgroundColor = Color.FromArgb(16, 16, 17), AllowExternalDrop = true };
    private bool pageReady, nativeDrag, maximized, minimized, occluded, restorePending, sizing;
    private bool UiHidden => minimized || occluded;
    private int dragEdge, dragFrame;
    private Point dragOrigin;
    private Rectangle dragBounds, requestedBounds, drawingBounds;
    private string? sentArtwork, lastState;

    private void BuildWindow()
    {
        Text = AppName;
        using var icon = typeof(MainForm).Assembly.GetManifestResourceStream("LiveChanger.ico")!;
        var windowIcon = new Icon(icon, SystemInformation.IconSize);
        Icon = windowIcon;
        Disposed += (_, _) => windowIcon.Dispose();
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.Dpi;
        BackColor = web.DefaultBackgroundColor;
        ClientSize = new Size(674, 560);
        Controls.Add(web);
    }

    protected override void OnLoad(EventArgs e)
    {
        base.OnLoad(e);
        // The native frame and monitor DPI are known now. Persist logical
        // units so that portable settings can move between different screens.
        if (settings.WindowWidth <= 0 || settings.WindowHeight <= 0) return;
        var area = Screen.FromControl(this).WorkingArea;
        int Restore(int value, int minimum, int maximum) =>
            Math.Clamp(LogicalToDeviceUnits(Math.Min(value, maximum)), Math.Min(minimum, maximum), maximum);
        Size = new Size(Restore(settings.WindowWidth, MinimumSize.Width, area.Width),
            Restore(settings.WindowHeight, MinimumSize.Height, area.Height));
        if (StartPosition == FormStartPosition.CenterScreen)
            Location = new Point(area.Left + (area.Width - Width) / 2, area.Top + (area.Height - Height) / 2);
        if (settings.Maximized) WindowState = FormWindowState.Maximized;
    }

    internal Task BrowserShutdown { get; private set; } = Task.CompletedTask;

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (e.Cancel) return;
        BrowserShutdown = FinishStorageAsync();
        var normal = WindowState == FormWindowState.Normal ? Size : RestoreBounds.Size;
        var updated = CurrentControls with { ResumeSource = SourceToResume() };
        SaveSettings(normal.Width <= 0 || normal.Height <= 0 ? updated : updated with
        {
            WindowWidth = (int)Math.Round(normal.Width * 96d / DeviceDpi),
            WindowHeight = (int)Math.Round(normal.Height * 96d / DeviceDpi),
            Maximized = maximized
        }, closing: true);
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var parameters = base.CreateParams;
            parameters.Style |= ThickFrame | 0x00030000 | 0x00080000; // WS_THICKFRAME | both sizing boxes | WS_SYSMENU
            parameters.ClassStyle &= ~3; // Avoid invalidating the entire window for every edge movement.
            return parameters;
        }
    }

    protected override void SetBoundsCore(int x, int y, int width, int height, BoundsSpecified specified)
    {
        // On Windows 10 WinForms converts the restored client size to an outer
        // size a second time. Windows has already restored the correct bounds.
        if (restorePending && WindowState == FormWindowState.Normal && (specified & BoundsSpecified.Size) != 0)
        {
            restorePending = false;
            width = ClientSize.Width;
            height = ClientSize.Height;
        }
        base.SetBoundsCore(x, y, width, height, specified);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        Application.AddMessageFilter(this);
        if (pageReady) RegisterHotkeys();
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000))
        {
            int round = 2; // DWMWCP_ROUND
            _ = DwmSetWindowAttribute(Handle, 33, in round, sizeof(int)); // DWMWA_WINDOW_CORNER_PREFERENCE
        }
    }

    protected override void OnHandleDestroyed(EventArgs e)
    {
        Application.RemoveMessageFilter(this);
        UnregisterHotkeys();
        base.OnHandleDestroyed(e);
    }

    protected override void OnLayout(LayoutEventArgs levent)
    {
        base.OnLayout(levent);
        if (web.Parent != this || WindowState == FormWindowState.Minimized || sizing)
            return;
        web.Bounds = ClientRectangle;
        if (pageReady) SendViewport(ClientSize);
        var minimum = new Size(LogicalToDeviceUnits(600), LogicalToDeviceUnits(470));
        if (MinimumSize != minimum)
            MinimumSize = minimum;
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        bool hidden = WindowState == FormWindowState.Minimized;
        if (minimized == hidden && (hidden || maximized == (WindowState == FormWindowState.Maximized)))
            return;
        bool wasMinimized = minimized;
        minimized = hidden;
        if (hidden) occluded = false;
        if (!hidden)
            maximized = WindowState == FormWindowState.Maximized;
        if (!pageReady || IsDisposed || Disposing) return;
        if (wasMinimized != minimized) LayoutMusicSite();
        SendWindowState();
        if (wasMinimized) RefreshVisibleState();
    }

    protected override void OnActivated(EventArgs e)
    {
        base.OnActivated(e);
        if (occluded) SetOccluded(false);
    }

    private void SetOccluded(bool covered)
    {
        if (occluded == covered || !pageReady || IsDisposed || Disposing) return;
        occluded = covered;
        LayoutMusicSite();
        SendWindowState();
        if (!covered) RefreshVisibleState();
    }

    private void RefreshVisibleState()
    {
        nextDockCheck = nextTrackCheck = 0;
        PollMusicTrack();
        SendState();
    }

    private void SendWindowState()
    {
        // Stop drawing without suspending the page, its audio or the media clock.
        Send(new { type = "window", nativeDrag, maximized, minimized = UiHidden });
        SetMemoryTarget(web, UiHidden);
        if (musicSite != null) SetMemoryTarget(musicSite, !KeepMusicActive && (minimized || !musicSite.Visible));
    }

    private static void SetMemoryTarget(WebView2 view, bool low)
    {
        if (view.CoreWebView2 is not { } core) return;
        try
        {
            core.MemoryUsageTargetLevel = low
                ? CoreWebView2MemoryUsageTargetLevel.Low : CoreWebView2MemoryUsageTargetLevel.Normal;
        }
        catch (Exception ex) when (ex is NotImplementedException or COMException)
        {
            // Older WebView2 runtimes still benefit from stopping the frame clock.
        }
    }

    // WebView2 captures the mouse on caption right-down and opens its own
    // system menu on client right-up, bypassing the form's WM_NCRBUTTONUP.
    bool IMessageFilter.PreFilterMessage(ref Message m) =>
        m.Msg is 0xA4 or 0xA5 or 0xA6 && m.WParam == 2 && // WM_NCRBUTTON*, HTCAPTION
        web.IsHandleCreated && IsChild(web.Handle, m.HWnd);

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == 0x218 && m.WParam == 18) // WM_POWERBROADCAST / PBT_APMRESUMEAUTOMATIC
            AudioRestarted();
        if (m.Msg == 0x0312) // WM_HOTKEY
        {
            HandleHotkey((int)m.WParam, (int)m.LParam);
            return;
        }
        const int calculateFrame = 0x83;
        const int hitTest = 0x84;
        const int left = 10, right = 11, top = 12, bottom = 15;
        // Some runtimes forward the message directly to the host.
        if (m.Msg == 0xA5 && m.WParam == 2) // HTCAPTION
        {
            m.Result = 0;
            return;
        }
        if (m.Msg == 0xA1 && (int)m.WParam is >= 10 and <= 17 && pageReady && WindowState == FormWindowState.Normal)
        {
            BeginEdgeDrag((int)m.WParam - 9);
            return;
        }
        if (m.Msg == 0x112 && ((int)m.WParam & 0xfff0) == 0xf000 && pageReady) // SC_SIZE
            SizeForDrag(ClientSize);
        if (m.Msg == 0x214 && pageReady) // WM_SIZING
        {
            var rect = Marshal.PtrToStructure<NativeRect>(m.LParam);
            SizeForDrag(new Size(rect.Right - rect.Left, rect.Bottom - rect.Top));
        }
        if (m.Msg == 0x232 && sizing) // WM_EXITSIZEMOVE
            EndDrag();
        // The entire frame is client area. DefWindowProc would repaint a classic
        // white/grey sizing border here on activation, even over the client.
        if (m.Msg is 0x85 or 0xAE or 0xAF) // WM_NCPAINT, WM_NCUAHDRAWCAPTION/FRAME
        {
            m.Result = 0;
            return;
        }
        if (m.Msg == 0x86) // WM_NCACTIVATE
        {
            m.Result = 1;
            return;
        }
        if (m.Msg == 0x24 && IsHandleCreated) // WM_GETMINMAXINFO
        {
            base.WndProc(ref m);
            var monitor = Screen.FromHandle(Handle);
            var area = monitor.WorkingArea;
            var info = Marshal.PtrToStructure<MinMaxInfo>(m.LParam);
            info.MaxPosition = new Point(area.Left - monitor.Bounds.Left, area.Top - monitor.Bounds.Top);
            info.MaxSize = new Point(area.Width, area.Height);
            Marshal.StructureToPtr(info, m.LParam, false);
            return;
        }
        if (m.Msg == calculateFrame)
        {
            // Keep the native sizing style; draw the client across the entire window.
            m.Result = 0;
            return;
        }
        if (m.Msg == hitTest && WindowState == FormWindowState.Normal)
        {
            var point = PointToClient(new Point(unchecked((short)(long)m.LParam), unchecked((short)((long)m.LParam >> 16))));
            int grip = LogicalToDeviceUnits(Grip);
            int horizontal = point.X < grip ? left : point.X >= ClientSize.Width - grip ? right : 0;
            int topGrip = horizontal == 0 ? LogicalToDeviceUnits(TopGrip) : grip;
            int vertical = point.Y < topGrip ? top : point.Y >= ClientSize.Height - grip ? bottom : 0;
            if (horizontal != 0 || vertical != 0)
            {
                m.Result = horizontal != 0 && vertical != 0
                    ? vertical + (horizontal == left ? 1 : 2) : horizontal + vertical;
                return;
            }
        }
        base.WndProc(ref m);
        if (sizing && m.Msg == 0x112 && ((int)m.WParam & 0xfff0) == 0xf000)
            EndDrag(); // The sizing command may have been cancelled before entering the loop.
        if (sizing && dragEdge == 0 && m.Msg == 0x47) // WM_WINDOWPOSCHANGED
            _ = RedrawWindow(Handle, 0, 0, 0x0185); // invalidate, erase and update all children now
        if (m.Msg == 0x47 && !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)) // WM_WINDOWPOSCHANGED
            restorePending = WindowState != FormWindowState.Normal;
    }

    // Let the renderer lay out the next size before exposing it on the desktop.
    // Bounds always derive from the original screen coordinates, even on left/top drags.
    private void BeginEdgeDrag(int edge)
    {
        if (sizing || GetAsyncKeyState(SystemInformation.MouseButtonsSwapped ? 2 : 1) >= 0)
            return;
        dragOrigin = Cursor.Position;
        dragBounds = requestedBounds = Bounds;
        Capture = true;
        if (!Capture) return;
        dragEdge = edge;
        Cursor = edge switch
        {
            1 or 2 => Cursors.SizeWE,
            3 or 6 => Cursors.SizeNS,
            4 or 8 => Cursors.SizeNWSE,
            _ => Cursors.SizeNESW
        };
        SizeForDrag(ClientSize);
    }

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        if (dragEdge != 0) UpdateEdgeDrag(Cursor.Position);
    }

    private void UpdateEdgeDrag(Point cursor)
    {
        int dx = cursor.X - dragOrigin.X, dy = cursor.Y - dragOrigin.Y;
        bool left = dragEdge is 1 or 4 or 7, top = dragEdge is 3 or 4 or 5;
        int width = Math.Max(MinimumSize.Width, dragBounds.Width + (left ? -dx : dragEdge is 2 or 5 or 8 ? dx : 0));
        int height = Math.Max(MinimumSize.Height, dragBounds.Height + (top ? -dy : dragEdge >= 6 ? dy : 0));
        var target = new Rectangle(left ? dragBounds.Right - width : dragBounds.Left,
            top ? dragBounds.Bottom - height : dragBounds.Top, width, height);
        if (target == requestedBounds) return;
        requestedBounds = target;
        if (drawingBounds.IsEmpty) DrawLatestBounds();
    }

    // At most one layout in flight. A fast mouse can deliver many positions per
    // display frame; avoid replaying intermediate sizes or clipping a newer layout.
    private void DrawLatestBounds()
    {
        drawingBounds = requestedBounds;
        SizeForDrag(drawingBounds.Size, ++dragFrame);
    }

    private void PresentDragFrame(int frame)
    {
        if (dragEdge == 0 || frame != dragFrame || drawingBounds.IsEmpty) return;
        Bounds = drawingBounds;
        var presented = drawingBounds;
        drawingBounds = Rectangle.Empty;
        if (dragEdge != 0 && requestedBounds != presented) DrawLatestBounds();
    }

    protected override void OnMouseUp(MouseEventArgs e)
    {
        if (dragEdge != 0 && e.Button == MouseButtons.Left)
        {
            UpdateEdgeDrag(Cursor.Position);
            FinishEdgeDrag();
        }
        base.OnMouseUp(e);
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        base.OnMouseCaptureChanged(e);
        if (dragEdge != 0 && !Capture) FinishEdgeDrag();
    }

    private void FinishEdgeDrag()
    {
        dragEdge = 0;
        drawingBounds = Rectangle.Empty;
        Capture = false;
        Cursor = Cursors.Default;
        if (WindowState == FormWindowState.Normal) Bounds = requestedBounds;
        EndDrag();
    }

    // WebView2 presents its resized surface asynchronously. Keep a small margin
    // ahead of the pointer during a drag so the frame reveals actual backdrop
    // rather than the unpainted right and bottom of a new swap chain.
    private void SizeForDrag(Size next, int frame = 0)
    {
        int margin = LogicalToDeviceUnits(320);
        next = new Size(Math.Max(next.Width, MinimumSize.Width), Math.Max(next.Height, MinimumSize.Height));
        int Reserve(int current, int requested) =>
            !sizing || current < requested + margin / 3 ? requested + margin : current;
        var buffer = new Size(Reserve(web.Width, next.Width), Reserve(web.Height, next.Height));
        sizing = true;
        if (web.Size != buffer)
            web.Size = buffer;
        SendViewport(next, frame);
    }

    private void EndDrag()
    {
        sizing = false;
        web.Bounds = ClientRectangle;
        SendViewport(ClientSize);
    }

    // Keep layout pinned to the client even between drag messages. WebView2 can
    // present the larger backing surface before or after processing a message.
    private void SendViewport(Size size, int frame = 0)
    {
        if (size.Width <= 0 || size.Height <= 0) return;
        Send(new { type = "viewport", size.Width, size.Height, sizing, frame });
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct NativeRect { public int Left, Top, Right, Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize;
    }

    private async Task LoadInterfaceAsync()
    {
        try
        {
            string data = Path.Combine(AppSettings.DataDirectory, BrowserStorage.Interface);
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: data,
                options: new CoreWebView2EnvironmentOptions { AdditionalBrowserArguments = BrowserStorage.Arguments });
            if (IsDisposed || Disposing)
                return;
            await web.EnsureCoreWebView2Async(environment);
            if (IsDisposed || Disposing) return;
            _ = Version.TryParse(environment.BrowserVersionString.Split(' ')[0], out runtimeActive);
            ReadInstalledRuntime();
            environment.NewBrowserVersionAvailable += (_, _) => OnUi(() =>
            {
                ReadInstalledRuntime();
                SendState();
            });
            var core = web.CoreWebView2;
            browserIds[BrowserStorage.Interface] = (int)core.BrowserProcessId;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.AreHostObjectsAllowed = false;
            try
            {
                core.Settings.IsNonClientRegionSupportEnabled = true;
                nativeDrag = true;
            }
            catch (Exception ex) when (ex is NotImplementedException or COMException)
            {
                // Older runtimes use the host's caption drag message.
            }
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, e) => ServeResource(environment, e);
            core.NavigationStarting += (_, e) => e.Cancel = e.Uri != Page;
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (e.IsUserInitiated && e.Uri is "https://github.com/lonegore" or "https://www.spotify.com/password-reset")
                    OpenBrowser(e.Uri);
            };
            core.DownloadStarting += (_, e) => e.Cancel = true;
            core.WebMessageReceived += ReceiveMessage;
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    OnUi(() => InterfaceFailed($"Не удалось продолжить работу интерфейса. Запустите {AppName} снова."));
            };
            core.NavigationCompleted += async (_, e) =>
            {
                if (!e.IsSuccess)
                {
                    OnUi(() => InterfaceFailed($"Не удалось открыть интерфейс: {e.WebErrorStatus}."));
                    return;
                }
                await Task.Delay(TimeSpan.FromSeconds(10));
                if (!pageReady && !IsDisposed && !Disposing)
                    InterfaceFailed($"Интерфейс {AppName} не загрузился. Перезапустите приложение или обновите WebView2 Runtime.");
            };
            string appearance = JsonSerializer.Serialize(settings.Appearance, WebJson);
            string connection = JsonSerializer.Serialize(settings.SoundCloud?.Validated() ?? new(), WebJson);
            string effect = JsonSerializer.Serialize(effects, WebJson);
            string presets = JsonSerializer.Serialize(settings.SoundPresets, WebJson);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                $"window.savedAppearance = {appearance}; window.savedSpeed = {speed}; window.savedEffects = {effect};" +
                $"window.savedSoundPresets = {presets}; window.savedSoundCloud = {connection};");
            if (IsDisposed || Disposing) return;
            core.Navigate(Page);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            InterfaceFailed($"Для запуска {AppName} установите Microsoft Edge WebView2 Runtime (Evergreen).");
        }
        catch (Exception ex)
        {
            InterfaceFailed($"Не удалось открыть интерфейс: {ex.Message}");
        }
    }

    private void InterfaceFailed(string message)
    {
        if (IsDisposed || Disposing)
            return;
        pageReady = false;
        Stop();
        MessageBox.Show(this, message, AppName, MessageBoxButtons.OK, MessageBoxIcon.Error);
        Close();
    }

    private static void ServeResource(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs e)
    {
        string? path = e.Request.Uri.StartsWith(LocalOrigin + "/", StringComparison.Ordinal)
            ? e.Request.Uri[(LocalOrigin.Length + 1)..] : null;
        string? contentType = Path.GetExtension(path) switch
        {
            ".html" => "text/html; charset=utf-8",
            ".js" => "text/javascript; charset=utf-8",
            ".css" => "text/css; charset=utf-8",
            ".svg" => "image/svg+xml",
            ".png" => "image/png",
            ".woff2" => "font/woff2",
            _ => null
        };
        var stream = contentType == null || path!.Contains('/') || e.Request.Method != "GET" ? null :
            typeof(MainForm).Assembly.GetManifestResourceStream("Web/" + path);
        const string csp = "Content-Security-Policy: default-src 'none'; script-src 'self'; " +
            "style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
        e.Response = stream == null
            ? environment.CreateWebResourceResponse(null, 404, "Not Found", "")
            : environment.CreateWebResourceResponse(stream, 200, "OK",
                $"Content-Type: {contentType}\r\nCache-Control: no-store\r\n{csp}");
        // The WebView owns the response stream while serving it.
    }

    private void ReceiveMessage(object? sender, CoreWebView2WebMessageReceivedEventArgs e)
    {
        if (e.Source != Page)
            return;
        using var document = JsonDocument.Parse(e.WebMessageAsJson);
        var root = document.RootElement;
        if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("action", out var action) ||
            action.ValueKind != JsonValueKind.String)
            return;
        string command = action.GetString()!;
        string[] drops = command == "vstDrop" && e.AdditionalObjects != null
            ? e.AdditionalObjects.OfType<CoreWebView2File>().Select(f => f.Path).Where(VstLibrary.Module).Take(16).ToArray() : [];
        var value = root.TryGetProperty("value", out var element) ? element.Clone() : default;
        OnUi(async () =>
        {
            try
            {
                if (command == "ready" && !pageReady)
                {
                    pageReady = true;
                    StartVst();
                    RegisterHotkeys();
                    SendViewport(ClientSize);
                    SendWindowState();
                    RefreshDevices();
                    audioNotifications = new(() => OnUi(AudioRestarted), DeviceChanged);
                    timer.Start();
                    await RefreshSessionsAsync();
                }
                else if (command == "drag" && !sizing && GetAsyncKeyState(SystemInformation.MouseButtonsSwapped ? 2 : 1) < 0)
                {
                    var cursor = Cursor.Position;
                    ReleaseCapture();
                    SendMessage(Handle, 0xA1, 2, (cursor.Y << 16) | (cursor.X & 0xffff)); // WM_NCLBUTTONDOWN, HTCAPTION
                }
                else if (command == "resize" && WindowState == FormWindowState.Normal &&
                    value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int edge) && edge is >= 1 and <= 8)
                {
                    BeginEdgeDrag(edge);
                }
                else if (command == "present" && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int frame))
                    PresentDragFrame(frame);
                else if (pageReady && drops.Length > 0)
                    await ScanVstAsync(drops);
                else if (pageReady)
                    await HandleCommandAsync(command, value);
            }
            catch (Exception ex)
            {
                error = new($"Ошибка: {ex.Message}", $"Error: {ex.Message}");
                SendState();
            }
        });
    }

    private void Send<T>(T message, bool repeat = false)
    {
        string json = JsonSerializer.Serialize(message, WebJson);
        if ((!repeat && lastState == json) || IsDisposed || Disposing)
            return;
        try
        {
            web.CoreWebView2.PostWebMessageAsJson(json);
            lastState = json;
        }
        catch (InvalidOperationException) { /* The WebView is closing or restarting. */ }
    }

    private void PushArtwork(string? artwork)
    {
        if (ReferenceEquals(artwork, sentArtwork))
            return;
        Send(new { type = "artwork", artwork });
        sentArtwork = artwork;
    }

    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern bool IsChild(nint parent, nint child);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);
    [DllImport("user32.dll")] private static extern bool RedrawWindow(nint hwnd, nint rect, nint region, uint flags);
    [DllImport("user32.dll")] private static extern nint SendMessage(nint hwnd, int message, nint wParam, nint lParam);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(nint hwnd, uint attribute, in int value, uint size);
}
