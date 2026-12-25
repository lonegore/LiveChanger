using System.Runtime.InteropServices;
using System.Text.Json;
using Windows.Media.Control;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private WebView2? musicSite;
    private Rectangle musicBounds;
    private Size stagedMusicSize;
    private int musicFrameSerial;
    private bool musicRimPending, musicFrameReady;
    private int musicRadius, clippedRadius;
    private int musicRim = 0x323138;
    private long trimMusicAt;
    private long nextGlowCheck;
    private bool readingGlow;
    private int[]? siteGlow;
    private Uri musicDestination = YandexMusic.Home;
    private bool musicReady;
    private ulong musicNavigation;
    private bool checkedMusicSession;
    private long restoreMusicBy, restoreMusicUntil;
    private MusicProvider provider = MusicProvider.Yandex;
    private bool IsYandex => provider == MusicProvider.Yandex;
    private bool VkMusic => provider == MusicProvider.Vk;
    private bool IsSpotify => provider == MusicProvider.Spotify;
    private bool KeepMusicActive => (IsSpotify || provider == MusicProvider.SoundCloud) &&
        dockState is { Playing: true } song && song.Key == provider.Service;
    private string MusicKey => provider.Key;
    private int musicBrowserId;
    private bool musicDetected;
    private readonly HashSet<string> otherWebPlayers = [];
    private bool MusicSelected => selectedSession == MusicKey && !manualSource;
    private bool DirectSelected => byProcess && MusicSelected && (IsSpotify || !settings.CaptureMusic);
    private bool MusicAudioReady => musicDetected && (!IsSpotify || musicSite?.CoreWebView2?.IsDocumentPlayingAudio == true);
    private bool bassPreview;
    private bool directMusic, readingMusicClock;
    private int musicRevision;
    private sealed record MusicSample(double[]? Clock, string? Title);
    private (double Position, double Duration, double Rate, long At, long? TrackKey, bool Identified)? musicClock;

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
    private bool queueFavorites, queuePlayRequested;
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
        if (!IsYandex || wavePending) return;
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
        if (!IsYandex) return;
        LeaveWave();
        var target = tracks[index];
        long id = target.Id;
        if (musicRequest?.Id == id) return;
        toggle = toggle && musicReady && musicRequest == null && currentTrack == id;
        if (!toggle || musicQueue.Length == 0 || startFavorites)
        {
            if (tracks != musicQueue)
            {
                omittedFavorites.Clear();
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

    private long coverWakeUntil;

    private void PollMusicTrack()
    {
        long now = Environment.TickCount64;
        if (coverWakeUntil != 0 && (now >= coverWakeUntil || UiHidden || !musicBounds.IsEmpty ||
            !MusicSelected || !settings.OnlineArtwork || track != lookupTrack ||
            track is not { PlayerCover: null, NeedsCoverUpgrade: true }))
        {
            coverWakeUntil = 0;
            LayoutMusicSite();
        }
        if (IsYandex && !minimized && !occluded && !musicBounds.IsEmpty && !readingGlow && now >= nextGlowCheck &&
            settings.Appearance?.SiteGlow != false && musicReady && musicSite?.CoreWebView2 is { } page)
        {
            nextGlowCheck = now + 650;
            _ = ReadSiteGlowAsync(page, musicNavigation);
        }
        if (soundCloudWakeUntil != 0 && now >= soundCloudWakeUntil)
        {
            soundCloudWakeUntil = 0;
            LayoutMusicSite();
        }
        if (trimMusicAt != 0 && now >= trimMusicAt)
        {
            trimMusicAt = 0;
            if (!KeepMusicActive && musicSite is { Visible: false } hidden) SetMemoryTarget(hidden, true);
        }
        if (wavePending) return;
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
        if (!IsYandex) return;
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
            originalState == 0 && ((!watchingMusic && !MusicSelected) || UiHidden)))) return;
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

    private static void InstallVkBannerFilter(CoreWebView2 core)
    {
        // Filter dedicated banner endpoints only. No broad interception of
        // VK traffic: music, artwork and sign-in use the normal browser path.
        foreach (var origin in MusicProvider.Vk.Origins)
            core.AddWebResourceRequestedFilter(origin + "/ads_rotate.php*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
        core.AddWebResourceRequestedFilter("https://ad.mail.ru/*", CoreWebView2WebResourceContext.All,
            CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            if (!MusicProvider.Vk.IsPlayer(core.Source) ||
                !Uri.TryCreate(e.Request.Uri, UriKind.Absolute, out var uri)) return;
            if (uri.IdnHost == "ad.mail.ru" ||
                (uri.AbsolutePath == "/ads_rotate.php" && MusicProvider.Vk.IsPlayer(e.Request.Uri)))
                e.Response = core.Environment.CreateWebResourceResponse(null, 204, "No Content", "Cache-Control: no-store");
        };
    }

    private static void InstallMusicProcessor(CoreWebView2 core, MusicProvider service)
    {
        const string path = "/.livechanger/audio.js";
        foreach (var origin in service.Origins)
            core.AddWebResourceRequestedFilter(origin + path, CoreWebView2WebResourceContext.Script,
                CoreWebView2WebResourceRequestSourceKinds.All);
        core.WebResourceRequested += (_, e) =>
        {
            if (!service.Origins.Any(origin => e.Request.Uri == origin + path)) return;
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
        if (IsSpotify && !provider.IsPlayer(core.Source)) return;
        int revision = percent.HasValue ? ++musicRevision : musicRevision;
        if (!percent.HasValue) readingMusicClock = true;
        try
        {
            string value = percent?.ToString(System.Globalization.CultureInfo.InvariantCulture) ?? "";
            string configure = "";
            if (percent.HasValue)
            {
                // The site controls tempo. Use its effects only when Windows
                // could not open the native output, never both processors.
                EffectSettings? desired = bassPreview ? new(new(), effects.Bass, false, new()) :
                    percent != 0 && DirectSelected && audio == null ? effects : null;
                if (sentEffects != desired)
                {
                    sentEffects = desired;
                    musicEffectsFailed = false;
                    musicBassPeak = musicReverbPeak = 0;
                    var siteEffects = desired == null ? null : desired with { Vst = new() };
                    configure = $"window.liveChangerEffects?.({JsonSerializer.Serialize(siteEffects, WebJson)});";
                }
            }
            var observed = track;
            string json = await core.ExecuteScriptAsync(
                $"{configure}({{clock:window.liveChangerRate?.({value}),title:navigator.mediaSession?.metadata?.title}})");
            if (revision != musicRevision || !(directMusic || bassPreview)) return;
            var sample = json.Length <= 4096 ? JsonSerializer.Deserialize<MusicSample>(json, WebJson) : null;
            if (IsSpotify)
            {
                // The dock samples the matched media element together with track metadata.
                if (sample?.Clock == null && percent.HasValue && (requirePlayer || core.IsDocumentPlayingAudio))
                    UseSpotifyCapture();
                return;
            }
            if (sample?.Clock == null && requirePlayer)
            {
                Stop(new("Включите трек во встроенном плеере и нажмите «Старт».",
                    "Play a track in the built-in player and click Start."));
                return;
            }
            if (directMusic && observed == track && sample?.Clock is [var position, var duration, var rate] &&
                duration is > 0 and <= 86400 && position >= 0 && position <= duration && rate is >= 0 and <= 1.25)
            {
                bool identified = !string.IsNullOrWhiteSpace(sample.Title);
                bool matches = !identified || string.Equals(sample.Title?.Trim(), observed?.Title.Trim(), StringComparison.OrdinalIgnoreCase);
                long now = Environment.TickCount64;
                var previous = musicClock;
                musicClock = (position, duration, rate, now, matches ? observed?.Key : null, identified);
                // Don't wait for the next Windows timeline update on a new song,
                // pause, seek or speed change. It may still describe the old song.
                if (matches && observed != null && !readingTitle && !metadataPending &&
                    (previous is not { } last || last.TrackKey != observed.Key || last.Rate != rate ||
                     last.Duration != duration || now - last.At >= 800 ||
                     Math.Abs(position - last.Position - (now - last.At) * last.Rate / 1000) > .08))
                {
                    ObserveMedia();
                    PaintMedia();
                    SendState();
                }
            }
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
                Stop(new("Не удалось изменить скорость встроенного плеера.", "Could not change the built-in player’s speed."));
            if (revision == musicRevision && bassPreview && percent.HasValue) musicEffectsFailed = true;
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
        int index = Array.FindIndex(sessions, s => s.Key == MusicKey);
        if (!musicDetected)
        {
            if (index < 0 && (MusicSelected || (musicReady && musicSite?.CoreWebView2 is { } core && provider.IsPlayer(core.Source))))
                sessions = [.. sessions, new(MusicKey, null, MusicKey)];
            return;
        }
        if (index >= 0 && sessions[index].Session == null)
        {
            sessions = sessions.Where(s => s.Key != MusicKey).ToArray();
            index = -1;
        }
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
        if (musicDetected) return;
        musicDetected = true;
        if (byProcess && Idle && !manualSource && selectedSession == null && process == null)
        {
            if (pendingStart is { Kind: not "system" } saved && saved.Kind != MusicKey)
                pendingStart = null;
            SelectMusicPlayer();
        }
        else
        {
            IncludeMusicPlayer();
            if (MusicSelected) BindMedia();
        }
        TryResumeProcessing();
        SendState();
    }

    private void SelectMusicPlayer()
    {
        manualSource = false;
        selectedSession = MusicKey;
        IncludeMusicPlayer();
        process = MatchProcess(sessions.First(s => s.Key == MusicKey));
        nextSourceCheck = 0;
        BindMedia();
    }

    private async Task SwitchToMusicAsync(CoreWebView2? playingSite = null)
    {
        var site = musicSite;
        var navigation = musicNavigation;
        var source = process;
        var player = mediaSession;
        var selection = selectedSession;
        var run = audio;
        bool Unchanged() => !IsDisposed && musicSite == site && navigation == musicNavigation &&
            byProcess && !starting && audio == run && process == source && selection == selectedSession &&
            Equals(player, mediaSession);

        mediaBusy = true;
        try
        {
            if (playingSite != null)
            {
                if (await playingSite.ExecuteScriptAsync("window.liveChangerPlaying?.()") != "true" || !Unchanged()) return;
                MusicStarted();
                if (MusicSelected) return;
            }
            bool paused = run == null;
            if (player != null && (source == null || source.MatchesMediaSession(player.SourceAppUserModelId)))
            {
                var info = player.GetPlaybackInfo();
                paused = info.PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                if (!paused && (info.Controls.IsPauseEnabled ? await player.TryPauseAsync() :
                    info.Controls.IsPlayPauseToggleEnabled && await player.TryTogglePlayPauseAsync()))
                {
                    // Acknowledging a command can precede the actual pause.
                    for (int i = 0; i <= 12 && Unchanged(); i++)
                    {
                        if (i != 0) await Task.Delay(60);
                        paused = player.GetPlaybackInfo().PlaybackStatus != GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
                        if (paused) break;
                    }
                }
            }
            if (!Unchanged()) return;
            if (playingSite != null && paused &&
                (await playingSite.ExecuteScriptAsync("window.liveChangerPlaying?.()") != "true" || !Unchanged())) return;
            if (!paused)
            {
                if (playingSite != null) await playingSite.ExecuteScriptAsync("window.liveChangerPlaying?.(true)");
                error = new("Не удалось поставить внешний плеер на паузу. Остановите его и повторите.",
                    "Could not pause the external player. Stop it and try again.");
                return;
            }
            error = null;
            if (run != null)
            {
                Stop();
                if (error != null) return;
                pendingStart = new(MusicKey);
            }
            else pendingStart = null;
            SelectMusicPlayer();
            TryResumeProcessing();
            SyncDryOutput();
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException)
        {
            if (Unchanged()) error = new("Не удалось переключить плеер.", "Could not switch players.");
        }
        finally
        {
            mediaBusy = false;
            SendState();
        }
    }

    private async Task ReadSiteGlowAsync(CoreWebView2 core, ulong navigation)
    {
        readingGlow = true;
        try
        {
            string json = await core.ExecuteScriptAsync("window.liveChangerGlow?.()");
            if (musicSite?.CoreWebView2 != core || musicNavigation != navigation || !musicReady ||
                minimized || occluded || musicBounds.IsEmpty || settings.Appearance?.SiteGlow == false || json.Length > 16) return;
            int[]? rgb = JsonSerializer.Deserialize<int[]>(json);
            if (rgb == null && siteGlow == null) return;
            if (rgb != null)
            {
                if (rgb.Length != 3 || rgb.Any(c => c is < 0 or > 255)) return;
                // Don't restart the theme transition on tiny variations in the glow.
                if (siteGlow != null && Math.Abs(siteGlow[0] - rgb[0]) < 10 &&
                    Math.Abs(siteGlow[1] - rgb[1]) < 10 && Math.Abs(siteGlow[2] - rgb[2]) < 10) return;
            }
            siteGlow = rgb;
            Send(new { type = "musicGlow", rgb });
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { }
        finally { readingGlow = false; }
    }

    private async Task UpdateMusicRimAsync()
    {
        if (!VkMusic || musicSite?.CoreWebView2 is not { } core) return;
        try { await core.ExecuteScriptAsync($"window.liveChangerRim?.('#{musicRim:x6}')"); }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
    }

    private void SetMusicBounds(JsonElement value)
    {
        bool leavingNarrowSite = !musicBounds.IsEmpty && musicBounds.Width < LogicalToDeviceUnits(1100);
        if (musicBounds.IsEmpty) nextGlowCheck = 0;
        musicBounds = value.ValueKind == JsonValueKind.Object ? value.Deserialize<Rectangle>(WebJson) : Rectangle.Empty;
        musicRimPending = !musicBounds.IsEmpty && value.TryGetProperty("preparing", out var pending) &&
            pending.ValueKind == JsonValueKind.True;
        if (!musicBounds.IsEmpty)
        {
            musicRadius = value.TryGetProperty("radius", out var r) && r.TryGetInt32(out int pixels) &&
                pixels is >= 6 and <= 104 ? pixels : LogicalToDeviceUnits(13);
            restoreMusicUntil = 0;
        }
        if (leavingNarrowSite && musicBounds.IsEmpty && dockState?.Volume == null)
            _ = PrepareMusicVolumeAsync();
        LayoutMusicSite();
    }

    private async Task PrepareMusicFrameAsync(CoreWebView2 core, int serial, Size size)
    {
        string script = FormattableString.Invariant(
            $"window.liveChangerPrepareFrame?.({serial},{size.Width},{size.Height})");
        long deadline = Environment.TickCount64 + 650;
        try
        {
            // Login pages have no Music bridge. Never block the tab on a
            // suspended renderer, navigation, or a stale popup animation.
            while (serial == musicFrameSerial && Environment.TickCount64 < deadline)
            {
                if (await core.ExecuteScriptAsync(script).WaitAsync(TimeSpan.FromMilliseconds(150)) != "false") break;
                await Task.Delay(16);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or TimeoutException) { }
        if (serial != musicFrameSerial || musicSite?.CoreWebView2 != core || IsDisposed) return;
        musicFrameReady = true;
        LayoutMusicSite();
    }

    private void LayoutMusicSite()
    {
        if (musicSite is not { } site) return;
        var bounds = minimized || occluded || readingQueue ? Rectangle.Empty : Rectangle.Intersect(ClientRectangle, musicBounds);
        if (bounds.Width <= 0 || bounds.Height <= 0)
        {
            if (!stagedMusicSize.IsEmpty)
            {
                musicFrameSerial++;
                stagedMusicSize = Size.Empty;
                musicFrameReady = false;
            }
            // WebView2 suspends rendering in a hidden view. Give the track
            // modal a desktop viewport outside the client area until it starts.
            bool preparing = soundCloudWakeUntil != 0 || (coverWakeUntil != 0 && !minimized) ||
                musicRequest != null || wavePending || controllingMusic || readingWheel ||
                preparingVolume || ((preparingMenu || readingQueue) && !minimized) ||
                (lyricsRequest != null && lyricsVisible && !UiHidden) || restoreMusicUntil != 0;
            if (preparing)
            {
                site.Region = null;
                Size size = soundCloudWakeUntil != 0 && !site.Size.IsEmpty ? site.Size :
                    LogicalToDeviceUnits(new Size(1100, 760));
                site.Bounds = new(-size.Width - 1, 0, size.Width, size.Height);
            }
            if (site.Visible != preparing)
            {
                site.Visible = preparing;
                // Rapid tab switches should not evict and reload the site renderer.
                if (!preparing && !minimized) trimMusicAt = Environment.TickCount64 + 2500;
                else SetMemoryTarget(site, minimized && !KeepMusicActive);
            }
            return;
        }
        // A hidden WebView can retain the 1100×760 Vibe menu or a blank
        // surface. Wake and resize it offscreen; reveal by moving only.
        if (musicReady && (musicRimPending || !musicFrameReady) && site.CoreWebView2 is { } core)
        {
            if (stagedMusicSize != bounds.Size)
            {
                stagedMusicSize = bounds.Size;
                musicFrameReady = false;
                if (site.Size != bounds.Size) site.Region = null;
                site.Bounds = new(-bounds.Width - 1, 0, bounds.Width, bounds.Height);
                site.Visible = true;
                trimMusicAt = 0;
                SetMemoryTarget(site, false);
                _ = PrepareMusicFrameAsync(core, ++musicFrameSerial, bounds.Size);
            }
            return;
        }
        if (site.Region == null || site.Size != bounds.Size || clippedRadius != musicRadius)
        {
            // Mirror the same pixel rows at every corner. GDI+ rounds arcs
            // differently at the bottom/right, exposing the native rectangle.
            // VK blends into a 3px tinted inset, Yandex into a 1px shadow.
            int radius = Math.Min(musicRadius, Math.Min(bounds.Width, bounds.Height) / 2);
            double outer = radius * ((VkMusic ? 14.5 : 13.5) / 13);
            var region = new Region(new Rectangle(Point.Empty, bounds.Size));
            for (int y = 0; y < radius; y++)
            {
                double dy = radius - y - .5;
                int cut = (int)Math.Round(radius - Math.Sqrt(outer * outer - dy * dy));
                if (cut <= 0) break;
                region.Exclude(new Rectangle(0, y, cut, 1));
                region.Exclude(new Rectangle(bounds.Width - cut, y, cut, 1));
                region.Exclude(new Rectangle(0, bounds.Height - 1 - y, cut, 1));
                region.Exclude(new Rectangle(bounds.Width - cut, bounds.Height - 1 - y, cut, 1));
            }
            site.Region = region;
            clippedRadius = musicRadius;
        }
        if (site.Bounds != bounds) site.Bounds = bounds;
        if (site.Visible != musicReady)
        {
            site.Visible = musicReady;
            if (trimMusicAt == 0) SetMemoryTarget(site, minimized);
        }
        trimMusicAt = 0;
    }

    private void CloseMusicSite()
    {
        queueRequest = 0;
        displayedQueue = null;
        queueCovers?.Cancel();
        lyricsRequest?.Cancel();
        lastLyrics = default;
        if (siteGlow != null) Send(new { type = "musicGlow", rgb = (int[]?)null });
        siteGlow = null;
        musicClock = null;
        trimMusicAt = 0;
        coverWakeUntil = 0;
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
        if (site != null && provider == MusicProvider.SoundCloud) CloseSoundCloudConnection(site);
        musicFrameSerial++;
        stagedMusicSize = Size.Empty;
        musicFrameReady = false;
        musicSite = null;
        mutedForCapture = false;
        musicReady = false;
        installingOutput = null;
        webOutputFailed = false;
        musicRevision++;
        bassPreview = false;
        sentEffects = null;
        if (directMusic || audio?.WebInput != null || (byProcess && MusicSelected && audio != null)) Stop();
        else ReleaseWebOutput();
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
        site?.Dispose();
    }

    private void MusicSiteFailed()
    {
        bool requested = musicRequest != null;
        bool waveRequested = wavePending;
        CloseMusicSite();
        if (waveRequested) ReportWave("page");
        ReportTrack(failed: requested);
        Send(new { type = "musicSite", host = "", failed = true });
        if (provider == MusicProvider.SoundCloud) ReportConnection("failed");
    }

    // WebViews sharing a browser process must keep the same environment options.
    private string? musicBrowserLanguage;
    private async Task<CoreWebView2Environment> MusicEnvironmentAsync(MusicProvider? service = null)
    {
        string folder = (service ?? MusicProvider.Yandex).Profile;
        browserIds[folder] = 0;
        await cacheCleanup;
        var options = new CoreWebView2EnvironmentOptions
        {
            AdditionalBrowserArguments = BrowserStorage.Arguments,
            Language = musicBrowserLanguage ??= settings.Appearance?.Language == "en" ? "en-US" : "ru-RU"
        };
        if (service == MusicProvider.SoundCloud)
        {
            // Native PCM output makes Chromium classify the site as silent.
            // Keep normal background throttling but avoid minute-long timer gaps.
            options.AdditionalBrowserArguments += " --disable-features=IntensiveWakeUpThrottling";
            if (soundCloudProxy != null)
                options.AdditionalBrowserArguments += $" --proxy-server={soundCloudProxy} --disable-quic";
        }
        return await CoreWebView2Environment.CreateAsync(
            userDataFolder: Path.Combine(AppSettings.DataDirectory, folder), options: options);
    }

    private void SetSoundCloudLanguage(CoreWebView2 core)
    {
        string language = settings.Appearance?.Language == "en" ? "en" : "ru";
        _ = core.ExecuteScriptAsync($"window.liveChangerLanguage?.('{language}')");
    }

    private void SetMusicLanguage(CoreWebView2 core)
    {
        // Music reads its own language preference on the next page load.
        // Only write this preference in the embedded profile, without navigating.
        try
        {
            var cookies = core.CookieManager;
            string language = settings.Appearance?.Language == "en" ? "en" : "ru";
            foreach (string host in new[] { ".music.yandex.ru", ".music.yandex.com" })
            {
                var preference = cookies.CreateCookie("funtech-lang", language, host, "/");
                preference.IsSecure = true;
                cookies.AddOrUpdateCookie(preference);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or NotImplementedException) { }
    }

    private void ConfigureMusicView(CoreWebView2 core, MusicProvider? service = null)
    {
        browserIds[(service ?? MusicProvider.Yandex).Profile] = (int)core.BrowserProcessId;
        if (service == null || service == MusicProvider.Yandex) SetMusicLanguage(core);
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
                musicSite?.CoreWebView2 == core && (dockPlayRequested || queuePlayRequested || wavePending || musicRequest is { Play: true }) &&
                service != null && service.IsPlayer(e.Uri)
                ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
    }

    private async Task MusicSiteAsync(string? action, int index, bool fallback = false)
    {
        checkedMusicSession = true;
        restoreMusicBy = 0;
        if (action == "close")
        {
            if (pendingStart?.Kind == MusicKey) pendingStart = null;
            CloseMusicSite();
            ReportTrack();
            return;
        }
        if (action is "vk" or "home" or "soundcloud" or "spotify")
        {
            var next = MusicProvider.ForService(action);
            if (provider != next)
            {
                // Closing the old WebView tears down its PCM mapping. Carry
                // only the processing request to the next service, including
                // a second switch before the first track has started.
                bool selected = MusicSelected;
                if (byProcess && (directMusic || audio?.WebInput != null ||
                    (selected && (starting || audio != null)) || pendingStart?.Kind == MusicKey))
                    pendingStart = new(next.Key);
                CloseMusicSite();
                provider = next;
                if (selected) SelectMusicPlayer();
                SendState();
            }
        }
        bool switchProfile = action == "spotifyProfile";
        if (switchProfile)
        {
            if (!IsSpotify || !musicReady || musicSite?.CoreWebView2 is not { } current ||
                !MusicProvider.IsSpotifyForm(current.Source) || (MusicSelected && (starting || audio != null))) return;
            bool selected = MusicSelected;
            CloseMusicSite();
            if (selected) SelectMusicPlayer();
            Send(new { type = "musicSiteOpening", service = "spotify" });
        }
        bool restartLogin = switchProfile || (IsSpotify && action == "spotifyLogin" && musicSite != null);
        if (!IsYandex && action != provider.Service && action != "reload" && !restartLogin) return;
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
        if (restartLogin) musicDestination = MusicProvider.SpotifyLogin;
        else if (action == "login") musicDestination = YandexMusic.Login;
        else if (action == "account") musicDestination = new Uri("https://id.yandex.ru/");
        else if (action is "home" or "vk" or "soundcloud" or "spotify") musicDestination = provider.Home;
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
                // Reloading a failed form could resubmit a password or verification code.
                if (restartLogin || (action == "reload" && IsSpotify && MusicProvider.IsSpotifyLogin(browser.Source)))
                    browser.Navigate(MusicProvider.SpotifyLogin.AbsoluteUri);
                else if (action == "reload" && provider.Allows(browser.Source)) browser.Reload();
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
            var service = provider;
            if (service == MusicProvider.SoundCloud)
            {
                await OpenSoundCloudConnectionAsync(site, fallback);
                if (musicSite != site) return;
            }
            var environment = await MusicEnvironmentAsync(service);
            if (musicSite != site) return;
            // A promoted profile keeps its WebView2 identity and all sign-in data in place.
            bool alternate = service == MusicProvider.Spotify && (settings.AlternateSpotifyProfile != switchProfile);
            if (service == MusicProvider.Spotify && alternate != settings.SpotifyMainIsNamed)
            {
                var options = environment.CreateCoreWebView2ControllerOptions();
                options.ProfileName = "SpotifyAlternate";
                await site.EnsureCoreWebView2Async(environment, options);
            }
            else await site.EnsureCoreWebView2Async(environment);
            if (musicSite != site) return;
            var core = site.CoreWebView2;
            foreach (var item in sessions.Where(IsWebPlayer)) otherWebPlayers.Add(item.Key);
            core.IsDocumentPlayingAudioChanged += (_, _) =>
            {
                if (musicSite != site || !core.IsDocumentPlayingAudio || !service.IsPlayer(core.Source)) return;
                if (IsSpotify && byProcess && !MusicSelected && !starting && !mediaBusy)
                    _ = SwitchToMusicAsync(core);
                else MusicStarted();
            };
            ConfigureMusicView(core, service);
            if (!IsSpotify)
            {
                core.Settings.IsWebMessageEnabled = true;
                core.WebMessageReceived += ReceiveWebOutput;
                InstallMusicProcessor(core, service);
            }
            if (VkMusic) InstallVkBannerFilter(core);
            else if (IsYandex) InstallOriginals(core);
            else if (automaticSoundCloud) WatchSoundCloudLoad(site, core);
            bool signingIn = false;
            int loginFailure = 0;
            void LoginHelp(string problem, int status = 0) => Send(new
            {
                type = "musicLoginHelp", problem, status, alternate,
                canSwitch = MusicProvider.IsSpotifyForm(core.Source) && !(MusicSelected && (starting || audio != null))
            });
            void LoginResponse(object? sender, CoreWebView2WebResourceResponseReceivedEventArgs e)
            {
                // Only classify failed Spotify form requests. Never read form data, headers or response bodies.
                if (musicSite != site || !signingIn || e.Response.StatusCode < 400 ||
                    e.Request.Method != "POST" || !MusicProvider.IsSpotifyLogin(e.Request.Uri)) return;
                loginFailure = e.Response.StatusCode;
                LoginHelp("http", loginFailure);
            }
            bool CanNavigate(string url)
            {
                if (service.IsExternalSignIn(url)) LoginHelp("external");
                else if (service.Allows(url)) return true;
                else if (signingIn) LoginHelp("blocked");
                return false;
            }
            core.NewWindowRequested += (_, e) =>
            {
                e.Handled = true;
                if (musicSite == site && e.IsUserInitiated && CanNavigate(e.Uri))
                {
                    musicNavigation = 0;
                    core.Navigate(e.Uri);
                }
            };
            core.NavigationStarting += (_, e) =>
            {
                if (musicSite != site || !CanNavigate(e.Uri))
                {
                    e.Cancel = true;
                    // A blocked redirect shares the ID of the initial navigation.
                    if (musicSite == site && IsSpotify && musicNavigation == e.NavigationId) musicNavigation = 0;
                }
                else
                {
                    if (service == MusicProvider.Spotify && !signingIn && MusicProvider.IsSpotifyLogin(e.Uri))
                    {
                        signingIn = true;
                        core.WebResourceResponseReceived += LoginResponse;
                    }
                    if (musicNavigation != e.NavigationId) loginFailure = 0;
                    musicNavigation = e.NavigationId;
                    if (service != MusicProvider.Yandex) dockState = null;
                    webOutputSerial = 0;
                    musicRevision++;
                    musicClock = null;
                    sentEffects = null;
                }
            };
            int proxyRetries = 0;
            core.NavigationCompleted += async (_, e) =>
            {
                if (musicSite != site || musicNavigation != e.NavigationId) return;
                if (!e.IsSuccess || !service.Allows(core.Source))
                {
                    var status = e.WebErrorStatus;
                    bool certificateError = status is CoreWebView2WebErrorStatus.CertificateCommonNameIsIncorrect
                        or CoreWebView2WebErrorStatus.CertificateExpired or CoreWebView2WebErrorStatus.CertificateRevoked
                        or CoreWebView2WebErrorStatus.ClientCertificateContainsErrors or CoreWebView2WebErrorStatus.CertificateIsInvalid;
                    if (certificateError) certificateWarning = true;
                    ulong navigation = e.NavigationId;
                    if (status != CoreWebView2WebErrorStatus.OperationCanceled)
                    {
                        // WebView2 also reports failure for a rendered HTTP error or a page
                        // that stopped loading during a redirect. Keep the same sign-in view.
                        if (signingIn)
                        {
                            int code = e.HttpStatusCode;
                            OnUi(() =>
                            {
                                if (musicSite != site || musicNavigation != navigation || !signingIn) return;
                                musicReady = true;
                                LayoutMusicSite();
                                if (service.Allows(core.Source))
                                    Send(new { type = "musicSite", host = new Uri(core.Source).IdnHost, failed = false });
                                LoginHelp(certificateError ? "certificate" : code >= 400 ? "http" : "navigation", code);
                            });
                            return;
                        }
                        // On first launch the local listener may be ready a few
                        // seconds before its outbound connection. WebView2 maps
                        // ERR_SOCKS_CONNECTION_FAILED to Unknown. Only retry
                        // the initial GET, never a login or a loaded player.
                        if (byeDpi != null && !musicReady && status == CoreWebView2WebErrorStatus.Unknown &&
                            e.HttpStatusCode == 0 && core.Source == MusicProvider.SoundCloud.Home.AbsoluteUri &&
                            proxyRetries < 2)
                        {
                            await Task.Delay(proxyRetries++ == 0 ? 1000 : 3000);
                            if (musicSite == site && musicNavigation == navigation && !musicReady)
                                await MusicSiteAsync("reload", -1);
                            return;
                        }
                        bool retry = service == MusicProvider.SoundCloud && automaticSoundCloud && !musicReady &&
                            e.HttpStatusCode == 0 && IsConnectionFailure(status);
                        OnUi(() =>
                        {
                            if (musicSite != site || musicNavigation != navigation) return;
                            if (retry) _ = ReconnectSoundCloudAsync(fallback: true);
                            else MusicSiteFailed();
                        });
                    }
                    return;
                }
                if (signingIn && !MusicProvider.IsSpotifyLogin(core.Source))
                {
                    core.WebResourceResponseReceived -= LoginResponse;
                    signingIn = false;
                }
                musicReady = true;
                if (byProcess && Idle && !manualSource && selectedSession == null && process == null &&
                    pendingStart?.Kind != "app" && service.IsPlayer(core.Source))
                    SelectMusicPlayer();
                else IncludeMusicPlayer();
                SendState();
                if (service == MusicProvider.SoundCloud)
                {
                    SetSoundCloudLanguage(core);
                    ReportConnection(byeDpi != null ? "builtin" : soundCloudProxy == null ? "direct" : "proxy");
                }
                if (!IsSpotify && webOutputScript == null) _ = core.ExecuteScriptAsync("window.liveChangerOutput?.(0)");
                nextGlowCheck = 0;
                _ = UpdateMusicRimAsync();
                if (directMusic) _ = SyncMusicAsync(speed);
                else if (bassPreview) _ = SyncMusicAsync(0);
                LayoutMusicSite();
                Send(new { type = "musicSite", host = new Uri(core.Source).IdnHost, failed = false });
                if (signingIn && MusicProvider.IsSpotifyForm(core.Source))
                {
                    // Spotify can also render a sign-in error inside a successful HTTP 200 page.
                    if (loginFailure != 0) LoginHelp("http", loginFailure);
                    else LoginHelp("profile");
                }
            };
            core.ProcessFailed += (_, e) =>
            {
                if (e.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    OnUi(() => { if (musicSite == site) MusicSiteFailed(); });
            };
            string adapter = "";
            if (service != MusicProvider.Yandex)
            {
                using var siteScript = new StreamReader(typeof(MainForm).Assembly.GetManifestResourceStream($"{service.Service}-site.js")!);
                adapter = siteScript.ReadToEnd();
            }
            // Spotify controls its own media pipeline. Effects run on Windows output only.
            if (!IsSpotify)
            {
                using var script = new StreamReader(typeof(MainForm).Assembly.GetManifestResourceStream("music-rate.js")!);
                var model = JsonSerializer.Serialize(new
                {
                    scenes = StereoAtmosphere.Presets, hz = EqualizerSettings.Frequencies.ToArray()
                }, WebJson);
                adapter = $"window.liveChangerModel={model};\n" + adapter + "\n" + script.ReadToEnd();
            }
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                $"if (window === top && {JsonSerializer.Serialize(service.Origins)}.includes(location.origin)) {{\n" +
                adapter + "\n}");
            if (musicSite != site) return;
            if (IsYandex) await InstallWheelAsync(core);
            if (musicSite != site) return;
            musicBrowserId = (int)core.BrowserProcessId;
            SyncDryOutput();
            if (installingOutput != null) await installingOutput;
            if (musicSite != site) return;
            if (switchProfile) SaveSettings(settings with { AlternateSpotifyProfile = alternate });
            core.Navigate(musicDestination.AbsoluteUri);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException or
            System.ComponentModel.Win32Exception or OperationCanceledException)
        {
            if (site == musicSite) MusicSiteFailed();
        }
    }
}
