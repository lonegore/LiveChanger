using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private WebView2? musicSite;
    private Rectangle musicBounds;
    private Uri musicDestination = YandexMusic.Home;
    private bool musicReady;
    private ulong musicNavigation;
    private bool checkedMusicSession;
    private long restoreMusicBy, restoreMusicUntil;
    private const string MusicKey = "yandex-music";
    private int musicBrowserId;
    private bool musicDetected;
    private readonly HashSet<string> otherWebPlayers = [];
    private bool MusicSelected => selectedSession == MusicKey && !manualSource;
    private bool DirectSelected => byProcess && MusicSelected && !settings.CaptureMusic;
    private bool directMusic, readingMusicClock;
    private int musicRevision;
    private (double Position, double Duration, double Rate, long At)? musicClock;

    private sealed class MusicRequest(long id, bool play, bool fromSearch)
    {
        internal long Id { get; } = id;
        internal bool Play { get; } = play;
        internal bool FromSearch { get; } = fromSearch;
        internal long Deadline { get; } = Environment.TickCount64 + 18000;
        internal long FastPollUntil { get; } = Environment.TickCount64 + 2500;
        internal bool PollScheduled { get; set; }
        internal bool Clicked { get; set; }
        internal long ReloadAt { get; set; }
        internal AudioRun? ResetOnSwitch { get; init; }
    }

    // Search replaces its results array, never the active playback order.
    private MusicTrack[] musicQueue = [];
    private bool queueFavorites;
    private int musicIndex;
    private bool MusicQueueSelected => MusicSelected && musicQueue.Length > 0;
    private MusicRequest? musicRequest;
    private bool watchingMusic, readingTrack;
    private long nextTrackCheck, currentTrack;
    private bool trackPlaying;
    private bool waveActive, wavePending;
    private bool WavePlaying => waveActive && trackPlaying;
    private int waveRevision;

    private bool SwitchingMusic => musicRequest is { FromSearch: true } || (wavePending && !waveActive);

    private void ReportWave(string? error = null) =>
        Send(new { type = "musicWave", playing = WavePlaying, pending = wavePending, switching = wavePending && !waveActive, error });

    private void LeaveWave()
    {
        if (!wavePending && !waveActive) return;
        waveRevision++;
        wavePending = waveActive = false;
        LayoutMusicSite();
        ReportWave();
    }

    private async Task ToggleWaveAsync(string? choice = null)
    {
        if (wavePending) return;
        restoreMusicUntil = 0;
        int revision = ++waveRevision;
        bool start = choice != null || !WavePlaying;
        string option = JsonSerializer.Serialize(choice);
        wavePending = true;
        musicRequest = null;
        PrepareRecording(0);
        ReportTrack();
        ReportWave();
        LayoutMusicSite();
        string? failure = "page";
        try
        {
            long deadline = Environment.TickCount64 + 12000;
            bool routed = musicReady && musicSite?.CoreWebView2 is { } player &&
                await player.ExecuteScriptAsync("window.liveChangerWave?.('open')") == "true";
            if (revision != waveRevision) return;
            if (!routed)
            {
                musicReady = false;
                musicDestination = YandexMusic.Home;
                await MusicSiteAsync("play", -1);
            }
            long missingSince = 0;
            while (revision == waveRevision && Environment.TickCount64 < deadline)
            {
                await Task.Delay(150);
                if (revision != waveRevision) return;
                if (!musicReady || musicSite?.CoreWebView2 is not { } core) continue;
                if (new Uri(core.Source).IdnHost is not ("music.yandex.ru" or "music.yandex.com"))
                {
                    failure = "login";
                    return;
                }
                string state = await core.ExecuteScriptAsync(
                    $"window.liveChangerWave?.('click', {(start ? "true" : "false")}, {(core.IsDocumentPlayingAudio ? "true" : "false")}, {option})");
                if (revision != waveRevision) return;
                if (state == "\"login\"")
                {
                    failure = "login";
                    return;
                }
                if (state == "\"missing\"")
                {
                    if (missingSince == 0) missingSince = Environment.TickCount64;
                    failure = choice == null ? "control" : "changed";
                    if (Environment.TickCount64 - missingSince > 5000) return;
                    continue;
                }
                missingSince = 0;
                if (state is "\"clicked\"" or "\"starting\"" or "\"waiting\"")
                    failure = start ? "audio" : "pause";
                if (state != (start ? "\"playing\"" : "\"paused\"")) continue;
                musicQueue = [];
                waveActive = true;
                trackPlaying = start;
                ReportTrack();
                failure = null;
                return;
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
        finally
        {
            if (revision == waveRevision)
            {
                wavePending = false;
                LayoutMusicSite();
                ReportWave(failure);
            }
        }
    }

    private void ReportTrack(bool failed = false)
    {
        // A pause/resume acknowledgment doesn't unload the current song.
        Send(new { type = "musicTrack", id = currentTrack, playing = trackPlaying,
            pending = musicRequest is { FromSearch: true } request ? request.Id : (long?)null,
            favorites = queueFavorites && musicQueue.Length > 0, failed, originalState,
            canSwitch = CanSwitchVersion(currentTrack), selected = UseOriginal(currentTrack),
            lyrics = settings.Originals.Lyrics && originals.Lyrics(currentTrack) != null });
    }

    private async Task PlayMusicAsync(MusicTrack[] tracks, int index, bool toggle = false, bool automatic = false,
        bool startFavorites = false)
    {
        LeaveWave();
        var target = tracks[index];
        long id = target.Id;
        if (musicRequest?.Id == id) return;
        toggle = toggle && musicReady && musicRequest == null && currentTrack == id;
        if (!toggle || musicQueue.Length == 0 || startFavorites)
        {
            if (tracks != musicQueue)
            {
                queueFavorites = searchFavorites;
                orderedQueue = null;
                queueRepeat = 0;
            }
            musicQueue = tracks;
            musicIndex = index;
            // Starting Favorites on the same song switches queues without pausing it.
            if (startFavorites && toggle && trackPlaying)
            {
                ReportTrack();
                return;
            }
        }
        var request = musicRequest = new(id, !toggle || !trackPlaying, !toggle)
        {
            ResetOnSwitch = !toggle && !automatic && !keepQueue && byProcess && MusicQueueSelected ? audio : null
        };
        nextTrackCheck = 0;
        if (!toggle)
        {
            PrepareRecording(id);
            currentTrack = 0;
            trackPlaying = false;
            musicDestination = target.Standalone ? YandexMusic.Home : target.Link;
        }
        ReportTrack();
        LayoutMusicSite();
        if (!toggle)
        {
            // A second selection can supersede an in-page navigation while
            // the previous track is still playing. Keep the same document.
            if (musicReady && musicSite?.CoreWebView2 is { } core)
            {
                try
                {
                    if (target.Standalone && new Uri(core.Source).IdnHost is "music.yandex.ru" or "music.yandex.com")
                    {
                        PollMusicTrack();
                        return;
                    }
                    string path = JsonSerializer.Serialize(musicDestination.AbsolutePath);
                    string routed = await core.ExecuteScriptAsync($"window.liveChangerRoute?.({path})");
                    if (musicRequest != request) return;
                    if (routed == "true")
                    {
                        request.ReloadAt = Environment.TickCount64 + 3500;
                        PollMusicTrack();
                        return;
                    }
                }
                catch (Exception ex) when (ex is COMException or InvalidOperationException)
                {
                    // Fall back to loading the track URL in a fresh document.
                }
            }
            if (musicRequest != request) return;
            musicReady = false;
            await MusicSiteAsync("play", -1);
        }
        PollMusicTrack();
    }

    private void PollMusicTrack()
    {
        if (wavePending) return;
        long now = Environment.TickCount64;
        // The first list opens a collection reader. Let it finish starting up
        // before restoring the player, with a bound for slow collections.
        if (restoreMusicBy != 0 && watchingMusic &&
            (now >= restoreMusicBy || (libraryView == null && searchRequest == null) || libraryView is { Visible: false }))
        {
            restoreMusicBy = 0;
            if (musicSite == null)
            {
                musicDestination = YandexMusic.Home;
                restoreMusicUntil = now + 15000;
                _ = MusicSiteAsync("restore", -1);
            }
        }
        PollMusicDock();
        if (restoreMusicUntil != 0 && ((now >= restoreMusicUntil && !readingDock) || musicRequest != null ||
            dockState is { Title.Length: > 0, Toggle: true }))
        {
            restoreMusicUntil = 0;
            // A fresh profile with no saved track doesn't need an entire
            // idle home page. Never dispose a paused song or an explicit visit.
            if (musicRequest == null && musicBounds.IsEmpty && !readingWheel && !controllingMusic &&
                !musicDetected && !MusicSelected && !trackPlaying && currentTrack == 0 &&
                dockState is not { Title.Length: > 0 } && musicSite?.CoreWebView2 is { IsDocumentPlayingAudio: false })
            {
                CloseMusicSite();
                Send(new { type = "musicSiteClosed" });
                return;
            }
            LayoutMusicSite();
        }
        if (musicRequest is { } pending && now >= pending.Deadline)
        {
            PrepareRecording(0);
            if (pending.FromSearch) musicQueue = [];
            musicRequest = null;
            LayoutMusicSite();
            ReportTrack(failed: true);
            return;
        }
        if (!musicReady || readingTrack || musicSite?.CoreWebView2 is not { } core) return;
        if (musicRequest is { Clicked: false, ReloadAt: > 0 } route && now >= route.ReloadAt)
        {
            route.ReloadAt = 0;
            musicReady = false;
            _ = MusicSiteAsync("play", -1);
            return;
        }
        if (musicRequest == null && (now < nextTrackCheck || (musicQueue.Length == 0 && !UseOriginal(currentTrack) &&
            originalState == 0 && ((!watchingMusic && !MusicSelected) || minimized)))) return;
        nextTrackCheck = now + (musicQueue.Length > 0 ? 150 : 500);
        _ = ReadMusicTrackAsync(core, musicRequest);
    }

    private async Task ReadMusicTrackAsync(CoreWebView2 core, MusicRequest? request)
    {
        int revision = waveRevision;
        readingTrack = true;
        try
        {
            string command = request is { Clicked: false }
                ? JsonSerializer.Serialize(new { request.Id, request.Play, request.FromSearch }, WebJson)
                : waveActive && core.IsDocumentPlayingAudio ? "{waveAudio:true}" : "";
            long nextRecording = 0;
            if (request == null && trackPlaying && musicBounds.IsEmpty && !waveActive && queueRepeat != 2 &&
                musicQueue.Length > 1 && musicQueue[musicIndex].Id == currentTrack && QueueTarget(1) is >= 0 and var nextIndex &&
                musicQueue[nextIndex] is { Standalone: false } upcoming)
            {
                command = JsonSerializer.Serialize(new { upcoming = upcoming.Link.AbsolutePath });
                nextRecording = upcoming.Id;
            }
            if (request is { Clicked: false } && MusicTrack.IsStandalone(request.Id) && musicQueue.Length > 0)
                command = JsonSerializer.Serialize(new { request.Id, request.Play, standalone = musicQueue[musicIndex] }, WebJson);
            if (settings.Originals.Audio && originals.Count == null) await originals.UpdateAsync(false, CancellationToken.None);
            long candidate = request?.Id ?? currentTrack;
            long replacement = UseOriginal(candidate) && CanSwitchVersion(candidate) ? candidate : 0;
            string json = await core.ExecuteScriptAsync($"window.liveChangerTrack?.({(command.Length == 0 ? "undefined" : command)}, {replacement})");
            if (wavePending || waveRevision != revision || request != musicRequest || musicSite?.CoreWebView2 != core || !musicReady ||
                json.Length > 100 || JsonSerializer.Deserialize<long[]>(json, WebJson) is not [>= 0 and var id, var playing, var clicked, var ended, var vibe, var state, var nearEnd])
                return;
            if (request == null && ended == 0)
                PrepareRecording(nearEnd == 1 && id == currentTrack ? nextRecording : 0);
            bool wasPlayingWave = WavePlaying;
            if (request == null && vibe == 1 && !waveActive)
            {
                waveActive = true;
                musicQueue = [];
            }
            if (request != null)
            {
                if (state < 0 && MusicTrack.IsStandalone(request.Id))
                {
                    musicRequest = null;
                    LayoutMusicSite();
                    ReportTrack(failed: true);
                    return;
                }
                if (clicked == 1)
                {
                    request.Clicked = true;
                    return;
                }
                if (id != request.Id || request.Play != (playing == 1)) return;
                musicRequest = null;
                LayoutMusicSite();
                if (request.ResetOnSwitch != null && request.ResetOnSwitch == audio && MusicQueueSelected)
                    JumpToLive();
            }
            else if (musicQueue.Length > 0 && ended == musicQueue[musicIndex].Id &&
                     (queueRepeat != 0 || QueueTarget(1) >= 0))
            {
                int next = queueRepeat == 2 || musicQueue.Length == 1 ? musicIndex : QueueTarget(1);
                if (next == musicIndex) trackPlaying = false;
                await PlayMusicAsync(musicQueue, next, toggle: next == musicIndex, automatic: true);
                return;
            }
            else if (currentTrack == id && trackPlaying == (playing == 1) && wasPlayingWave == WavePlaying && originalState == state) return;
            else if (musicQueue.Length > 0 && id != 0 && id != musicQueue[musicIndex].Id && playing == 1)
                musicQueue = []; // The listener took over from the website or system controls.
            bool changedTrack = currentTrack != id;
            // Reuse the same compressed recording if the listener switches back.
            if (changedTrack) SelectRecording(id);
            originalState = (int)state;
            currentTrack = id;
            trackPlaying = playing == 1;
            if (wasPlayingWave != WavePlaying) ReportWave();
            ReportTrack();
            if (changedTrack)
            {
                nextDockCheck = 0;
                PollMusicDock();
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException)
        {
            // Navigation can interrupt an in-flight sample. Retry on the next tick.
        }
        finally
        {
            readingTrack = false;
            // A natural advance originates inside this read. Don't add a full
            // 200 ms timer tick before pressing Play on the prepared track.
            if (musicRequest is { } pending && musicReady && musicSite?.CoreWebView2 == core)
            {
                if (request != pending) PollMusicTrack();
                else if (!pending.PollScheduled && pending.FromSearch && Environment.TickCount64 < pending.FastPollUntil)
                {
                    pending.PollScheduled = true;
                    await Task.Delay(45);
                    pending.PollScheduled = false;
                    if (musicRequest == pending && musicSite?.CoreWebView2 == core) PollMusicTrack();
                }
            }
        }
    }

    private double musicReverbPeak, musicBassPeak;
    private bool musicEffectsFailed;
    private EffectSettings? sentEffects;

    private static void InstallMusicProcessor(CoreWebView2 core)
    {
        const string path = "/.livechanger/audio.js";
        foreach (var origin in new[] { "https://music.yandex.ru", "https://music.yandex.com" })
            core.AddWebResourceRequestedFilter(origin + path, CoreWebView2WebResourceContext.Script,
                CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            if (e.Request.Uri is not ("https://music.yandex.ru" + path or "https://music.yandex.com" + path)) return;
            var script = typeof(MainForm).Assembly.GetManifestResourceStream("music-dsp.js")!;
            e.Response = core.Environment.CreateWebResourceResponse(script, 200, "OK",
                "Content-Type: application/javascript\r\nCache-Control: no-store");
        };
    }

    // Speed changes and transport samples are ordered by the browser. Ignore
    // late replies after a slider move, stop, navigation or source switch.
    private async Task SyncMusicAsync(int? percent = null, bool requirePlayer = false)
    {
        if (musicSite?.CoreWebView2 is not { } core) return;
        int revision = percent.HasValue ? ++musicRevision : musicRevision;
        if (!percent.HasValue) readingMusicClock = true;
        try
        {
            string value = percent?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "";
            string configure = "";
            if (percent.HasValue && (percent == 0 || sentEffects != effects))
            {
                sentEffects = percent == 0 ? null : effects;
                musicEffectsFailed = false;
                musicBassPeak = musicReverbPeak = 0;
                configure = $"window.liveChangerEffects?.({JsonSerializer.Serialize(sentEffects, WebJson)});";
            }
            string json = await core.ExecuteScriptAsync($"{configure}window.liveChangerRate?.({value})");
            if (revision != musicRevision || !directMusic) return;
            if (json == "null" && requirePlayer)
            {
                Stop(new("Включите трек в Яндекс Музыке или выберите «Захват с эффектами» в настройках звука.",
                    "Play a track in Yandex Music or choose “Capture with effects” in Audio settings."));
                return;
            }
            if (json.Length <= 128 && JsonSerializer.Deserialize<double[]>(json) is [var position, var duration, var rate] &&
                duration is > 0 and <= 86400 && position >= 0 && position <= duration && rate is >= 0 and <= 1.25)
                musicClock = (position, duration, rate, Environment.TickCount64);
            if (!percent.HasValue && sentEffects is { Bypassed: false })
            {
                string levels = await core.ExecuteScriptAsync("window.liveChangerLevels?.()");
                if (revision == musicRevision && levels.Length < 100 &&
                    JsonSerializer.Deserialize<double[]>(levels) is [var reverb, var bass])
                {
                    musicEffectsFailed = reverb < 0;
                    musicReverbPeak = Math.Clamp(reverb, 0, 1);
                    musicBassPeak = Math.Clamp(bass, 0, 1);
                }
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException)
        {
            if (revision == musicRevision && directMusic && percent.HasValue)
                Stop(new("Не удалось изменить скорость Яндекс Музыки.", "Could not change Yandex Music playback speed."));
        }
        finally
        {
            if (!percent.HasValue) readingMusicClock = false;
        }
    }

    private static bool IsWebPlayer(MediaChoice choice) =>
        string.Equals(Path.GetFileNameWithoutExtension(choice.Name), "msedgewebview2", StringComparison.OrdinalIgnoreCase);

    // Audio belongs to the dedicated browser process tree. Windows transport
    // sessions, in contrast, only advertise the shared msedgewebview2.exe name.
    private void IncludeMusicPlayer()
    {
        if (!musicDetected) return;
        int index = Array.FindIndex(sessions, s => s.Key == MusicKey);
        if (index < 0)
        {
            var candidates = sessions.Where(s => IsWebPlayer(s) && !otherWebPlayers.Contains(s.Key)).Take(2).ToArray();
            if (candidates.Length == 1)
                index = Array.IndexOf(sessions, candidates[0]);
        }
        // A missing or ambiguous transport session must not block audio capture.
        if (index < 0)
            sessions = [.. sessions, new(MusicKey, null, MusicKey)];
        else
        {
            if (selectedSession == sessions[index].Key) selectedSession = MusicKey;
            sessions[index] = new(MusicKey, sessions[index].Session, MusicKey);
            // Do not adopt a concurrent browser's controls during a track change.
            foreach (var item in sessions.Where(IsWebPlayer)) otherWebPlayers.Add(item.Key);
        }
    }

    private void MusicStarted()
    {
        int browser = musicBrowserId;
        if (browser > 0) _ = Task.Run(() => AudioDevices.NameMusicSession(browser));
        if (musicDetected) return;
        musicDetected = true;
        IncludeMusicPlayer();
        if (byProcess && Idle && !manualSource && selectedSession == null && process == null)
        {
            selectedSession = MusicKey;
            process = MatchProcess(sessions.First(s => s.Key == MusicKey));
            nextSourceCheck = 0;
            BindMedia();
        }
        SendState();
    }

    private void SetMusicBounds(JsonElement value)
    {
        musicBounds = value.ValueKind == JsonValueKind.Object ? value.Deserialize<Rectangle>(WebJson) : Rectangle.Empty;
        if (!musicBounds.IsEmpty) restoreMusicUntil = 0;
        LayoutMusicSite();
    }

    private void LayoutMusicSite()
    {
        if (musicSite is not { } site) return;
        var bounds = Rectangle.Intersect(ClientRectangle, musicBounds);
        if (bounds.Width <= 0 || bounds.Height <= 0)
        {
            // WebView2 suspends rendering in a hidden view. Give the track
            // modal a desktop viewport outside the client area until it starts.
            bool preparing = musicRequest != null || wavePending || controllingMusic || readingWheel ||
                restoreMusicUntil != 0;
            if (preparing)
            {
                int width = LogicalToDeviceUnits(1100);
                site.Bounds = new(-width - 1, 0, width, LogicalToDeviceUnits(760));
            }
            if (site.Visible != preparing)
            {
                site.Visible = preparing;
                SetMemoryTarget(site, minimized || !preparing);
            }
            return;
        }
        site.Bounds = bounds;
        site.Visible = musicReady;
        SetMemoryTarget(site, minimized);
    }

    private void CloseMusicSite()
    {
        restoreMusicBy = restoreMusicUntil = 0;
        ClearRecording();
        wheelRequest?.Cancel();
        LeaveWave();
        if (dockState != null)
        {
            dockState = null;
            Send(new { type = "musicDock" });
        }
        musicQueue = [];
        musicRequest = null;
        currentTrack = 0;
        trackPlaying = false;
        var site = musicSite;
        if (site == null) return;
        musicSite = null;
        musicReady = false;
        musicRevision++;
        if (directMusic) Stop();
        if (process?.Id == musicBrowserId)
        {
            if (byProcess && audio != null) Stop();
            process = null;
        }
        processes = processes.Where(p => p.Id != musicBrowserId).ToArray();
        sessions = sessions.Where(s => s.Key != MusicKey).ToArray();
        if (selectedSession == MusicKey)
        {
            selectedSession = null;
            BindMedia();
        }
        musicBrowserId = 0;
        musicDetected = false;
        otherWebPlayers.Clear();
        site.Dispose();
    }

    private void MusicSiteFailed()
    {
        bool requested = musicRequest != null;
        bool waveRequested = wavePending;
        CloseMusicSite();
        if (waveRequested) ReportWave("page");
        ReportTrack(failed: requested);
        Send(new { type = "musicSite", host = "", failed = true });
    }

    private Task<CoreWebView2Environment> MusicEnvironmentAsync()
    {
        var options = new CoreWebView2EnvironmentOptions
        {
            Language = settings.Appearance?.Language == "en" ? "en-US" : "ru-RU"
        };
        return CoreWebView2Environment.CreateAsync(
            userDataFolder: Path.Combine(AppSettings.DataDirectory, "YandexMusic"), options: options);
    }

    private void ConfigureMusicView(CoreWebView2 core)
    {
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreBrowserAcceleratorKeysEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.Settings.IsGeneralAutofillEnabled = false;
        core.Settings.IsStatusBarEnabled = false;
        core.DownloadStarting += (_, e) => e.Cancel = true;
        core.LaunchingExternalUriScheme += (_, e) => e.Cancel = true;
        core.PermissionRequested += (_, e) =>
        {
            // The click happened in our UI, in a different WebView. Limit
            // autoplay to a pending Play command in the playback view.
            e.SavesInProfile = false;
            e.State = e.PermissionKind == CoreWebView2PermissionKind.Autoplay &&
                musicSite?.CoreWebView2 == core && (dockPlayRequested || wavePending || musicRequest is { Play: true }) &&
                YandexMusic.IsSite(e.Uri) && new Uri(e.Uri).IdnHost is "music.yandex.ru" or "music.yandex.com"
                ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
    }

    private async Task MusicSiteAsync(string? action, int index)
    {
        checkedMusicSession = true;
        restoreMusicBy = 0;
        if (action == "close")
        {
            CloseMusicSite();
            ReportTrack();
            return;
        }
        if (action != "restore") restoreMusicUntil = 0;
        if (action is not ("play" or "restore"))
        {
            LeaveWave();
            musicQueue = [];
            musicRequest = null;
            currentTrack = 0;
            trackPlaying = false;
            ReportTrack();
        }
        if (action == "login") musicDestination = YandexMusic.Login;
        else if (action == "account") musicDestination = new Uri("https://id.yandex.ru/");
        else if (action == "home") musicDestination = YandexMusic.Home;
        else if (index >= 0 && index < searchTracks.Length) musicDestination = searchTracks[index].Link;
        else if (action is not ("reload" or "play" or "restore")) return;

        var site = musicSite;
        try
        {
            if (site != null)
            {
                // While the profile starts, only the most recent destination matters.
                if (musicBrowserId == 0 || site.CoreWebView2 is not { } browser) return;
                // WebView2 can report ConnectionAborted for the old page before
                // NavigationStarting fires for the user's new selection.
                musicNavigation = 0;
                if (action == "reload" && YandexMusic.IsSite(browser.Source)) browser.Reload();
                else browser.Navigate(musicDestination.AbsoluteUri);
                return;
            }

            // Separate browser process and cookie store. The website has no access to
            // the local UI's command channel, resources or initialization scripts.
            site = new WebView2
            {
                AllowExternalDrop = false, DefaultBackgroundColor = web.DefaultBackgroundColor, Visible = false, TabStop = false
            };
            musicSite = site;
            Controls.Add(site);
            site.BringToFront();
            LayoutMusicSite();
            var environment = await MusicEnvironmentAsync();
            if (musicSite != site) return;
            await site.EnsureCoreWebView2Async(environment);
            if (musicSite != site) return;
            var core = site.CoreWebView2;
            foreach (var item in sessions.Where(IsWebPlayer)) otherWebPlayers.Add(item.Key);
            core.IsDocumentPlayingAudioChanged += (_, _) =>
            {
                if (musicSite == site && core.IsDocumentPlayingAudio &&
                    Uri.TryCreate(core.Source, UriKind.Absolute, out var uri) && uri.IdnHost is "music.yandex.ru" or "music.yandex.com")
                    MusicStarted();
            };
            ConfigureMusicView(core);
            InstallMusicProcessor(core);
            InstallOriginals(core);
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (musicSite == site && e.IsUserInitiated && YandexMusic.IsSite(e.Uri))
                {
                    musicNavigation = 0;
                    core.Navigate(e.Uri);
                }
            };
            core.NavigationStarting += (_, e) =>
            {
                if (musicSite != site || !YandexMusic.IsSite(e.Uri)) e.Cancel = true;
                else
                {
                    musicNavigation = e.NavigationId;
                    musicRevision++;
                    musicClock = null;
                    sentEffects = null;
                }
            };
            core.NavigationCompleted += (_, e) =>
            {
                if (musicSite != site || musicNavigation != e.NavigationId) return;
                if (!e.IsSuccess || !YandexMusic.IsSite(core.Source))
                {
                    if (e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                        OnUi(() => { if (musicSite == site && musicNavigation == e.NavigationId) MusicSiteFailed(); });
                    return;
                }
                musicReady = true;
                if (directMusic) _ = SyncMusicAsync(speed);
                LayoutMusicSite();
                Send(new { type = "musicSite", host = new Uri(core.Source).IdnHost, failed = false });
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    OnUi(() => { if (musicSite == site) MusicSiteFailed(); });
            };
            using var script = new StreamReader(typeof(MainForm).Assembly.GetManifestResourceStream("music-rate.js")!);
            var model = JsonSerializer.Serialize(new
            {
                scenes = StereoAtmosphere.Presets, hz = EqualizerSettings.Frequencies.ToArray()
            }, WebJson);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                $"if (window === top && ['https://music.yandex.ru','https://music.yandex.com'].includes(location.origin)) window.liveChangerModel={model};\n" +
                script.ReadToEnd());
            if (musicSite != site) return;
            await InstallWheelAsync(core);
            if (musicSite != site) return;
            musicBrowserId = (int)core.BrowserProcessId;
            core.Navigate(musicDestination.AbsoluteUri);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException)
        {
            if (site == musicSite) MusicSiteFailed();
        }
    }
}
