using System.Reflection;
using System.Text.Json;
using Windows.Media.Control;

namespace LiveChanger;

internal sealed partial class MainForm : Form, IMessageFilter
{
    internal const string AppName = "LiveChanger";
    private static readonly string AppVersion = typeof(MainForm).Assembly
        .GetCustomAttribute<AssemblyInformationalVersionAttribute>()!.InformationalVersion.Split('+')[0];

    private readonly System.Windows.Forms.Timer timer = new() { Interval = 200 };
    private readonly DiscordPresence discord = new();
    private CancellationTokenSource? discordSearch;
    private (long Key, string? Url) discordLink;
    private Endpoint[] endpoints = [];
    private AudioProcess[] processes = [];
    private MediaChoice[] sessions = [];
    private Endpoint? cable, output;
    private AppSettings settings = new();
    private AudioProcess? process;
    private ProcessingSource? pendingStart;
    private long nextSourceCheck;
    private bool checkingSource;
    private string? selectedSession;
    private bool manualSource;
    private bool byProcess;
    private bool keepQueue;
    private int speed;
    private EffectSettings effects;
    private AppSettings CurrentControls => settings with
    {
        SpeedPercent = speed, Reverb = effects.Reverb, Bass = effects.Bass,
        Equalizer = effects.Equalizer, EffectsBypassed = effects.Bypassed, Atmosphere = effects.Atmosphere, Vst = effects.Vst
    };
    private long saveControlsAt;
    private BufferLimitBehavior limit;
    private GlobalSystemMediaTransportControlsSessionManager? mediaManager;
    private AudioRun? audio;
    private bool starting, loadingSessions, mediaBusy, volumeGuardStarted, closeAfterStart;
    private Notice? error;

    private sealed record Notice(string Ru, string En);
    private sealed record MediaChoice(string Key, GlobalSystemMediaTransportControlsSession? Session, string Name);
    private sealed record Option(string Id, string Name, bool Embedded = false);

    public MainForm()
    {
        try { settings = AppSettings.Load(); }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or JsonException)
        {
            error = new("Не удалось прочитать файл настроек. Используются исходные настройки.",
                "Could not read the settings file. Using defaults.");
        }
        byProcess = AudioRun.CanTryProcessLoopback && !settings.EntireComputer;
        pendingStart = settings.ResumeSource;
        // Select the configured player immediately, but load its site only on demand.
        provider = MusicProvider.ForService(settings.Appearance?.StartupService);
        if (byProcess && pendingStart?.Kind is not ("app" or "system"))
        {
            pendingStart = pendingStart?.Kind is "yandex-music" or "vk-music" or "soundcloud" or "spotify" ? new(MusicKey) : null;
            selectedSession = MusicKey;
            IncludeMusicPlayer();
        }
        speed = settings.SpeedPercent is >= 75 and <= 125 ? settings.SpeedPercent : 100;
        effects = new(settings.Reverb?.IsValid() == true ? settings.Reverb : new(),
            settings.Bass?.IsValid() == true ? settings.Bass : new(), settings.EffectsBypassed,
            settings.Equalizer?.IsValid() == true ? settings.Equalizer : new())
        {
            Atmosphere = settings.Atmosphere?.IsValid() == true ? settings.Atmosphere : new(),
            Vst = settings.Vst?.IsValid() == true ? settings.Vst : new()
        };
        settings = settings with
        {
            // Older versions saved an empty ID for the optional website output.
            OutputId = settings.OutputId == "" ? null : settings.OutputId,
            Hotkeys = settings.Hotkeys?.Validated() ?? new(),
            SoundPresets = (settings.SoundPresets ?? []).Where(p => p?.IsValid() == true).Take(48).ToArray(),
            MusicLikes = (settings.MusicLikes ?? []).Where(id => id > 0).Distinct().Take(20000).ToArray()
        };
        keepQueue = settings.KeepQueueOnSkip;
        limit = settings.PreserveFullBuffer ? BufferLimitBehavior.Preserve : BufferLimitBehavior.JumpToLive;
        BuildWindow();
        Shown += async (_, _) => await LoadInterfaceAsync();
        timer.Tick += (_, _) =>
        {
            vst.Tick();
            if (!minimized && IsHandleCreated)
                SetOccluded(!sizing && WindowOcclusion.IsCovered(Handle));
            if (saveControlsAt != 0 && Environment.TickCount64 >= saveControlsAt)
            {
                saveControlsAt = 0;
                SaveSettings(CurrentControls);
            }
            if (audio is { VolumeConflict: true, Failure: { } failure })
                Stop(new($"Аудиопоток остановлен: {failure.Message}", $"Audio stream stopped: {failure.Message}"));
            else if (audio?.SourceExited == true)
                Stop(new("Исходное приложение закрылось. Обновите список.", "The source app closed. Refresh the list."));
            else if (!starting) CheckAudio();
            if ((directMusic || bassPreview) && !IsSpotify && (!UiHidden || settings.DiscordPresence) && !readingMusicClock)
                _ = SyncMusicAsync();
            PollMusicTrack();
            PollMedia();
            if (settings.DiscordPresence) SyncDiscord();
            if (pendingStart != null) TryResumeProcessing();
            SyncDryOutput();
            if ((!UiHidden || pendingStart != null) && !checkingSource && Environment.TickCount64 >= nextSourceCheck &&
                PendingPlayer is { } pending)
                _ = FindPlayerAudioAsync(pending);
            SendState();
        };
        FormClosing += (_, e) =>
        {
            if (!starting)
                return;
            closeAfterStart = true;
            e.Cancel = true;
        };
        FormClosed += (_, _) =>
        {
            audioNotifications?.Dispose();
            discord.Clear();
            discordSearch?.Cancel();
            updateRequest?.Cancel();
            runtimeRequest?.Cancel();
            lyricRead?.Cancel();
            lyricSearch?.Cancel();
            searchRequest?.Cancel();
            queueCovers?.Cancel();
            ClearFavorites();
            CancelMore();
            likeLifetime.Cancel();
            likeLifetime.Dispose();
            CloseLibrary();
            CloseMusicSite();
            timer.Dispose();
            UnbindMedia();
            Stop();
            vstScan?.Cancel();
            vst.Dispose();
        };
    }

    private void SyncDiscord()
    {
        // Never publish arbitrary browser tabs or other Windows media sessions.
        if (!settings.DiscordPresence || !byProcess || !MusicSelected || !musicDetected)
        {
            discordSearch?.Cancel();
            discordLink = default;
            discord.Clear();
            return;
        }
        var rate = DisplayRate(audio?.Queue.Status);
        bool buffering = rate == 0 && IsPlaying && audio?.IsPaused != true && heardDisplay is { Duration: > 0 };
        // SendState skips artwork lookup while hidden. Keep it tied to the heard track.
        if (UiHidden && IsYandex && musicReady && heardDisplay?.Track.Site == provider)
            SyncCoverLookup(heardDisplay);
        var activity = !musicReady || buffering ? null :
            DiscordActivity.Create(heardDisplay, rate, provider, settings.Appearance?.Language == "en",
                DateTimeOffset.UtcNow.ToUnixTimeSeconds(), settings.DiscordShowService, settings.DiscordServiceHeader,
                settings.DiscordShowSpeed, settings.DiscordShowIcon,
                settings.OnlineArtwork && lookupTrack == heardDisplay?.Track ? catalogCover : null);
        if (activity is { Url: null } && IsYandex && (settings.DiscordShowService || settings.DiscordServiceHeader) &&
            heardDisplay is { Duration: > 0 } heard && !MusicTrack.IsStandalone(currentTrack) &&
            heard.Track.Title.Length <= 240 && heard.Track.Artist.Length is > 0 and <= 240)
        {
            if (discordLink.Key == activity.Key)
            {
                if (discordLink.Url != null) activity = activity with { Url = discordLink.Url };
            }
            else if (discord.Status is "project" or "linked" or "active")
            {
                discordSearch?.Cancel();
                discordLink = (activity.Key, null);
                discordSearch = new CancellationTokenSource();
                _ = FindDiscordLinkAsync(heard, discordSearch);
            }
        }
        else
        {
            discordSearch?.Cancel();
            discordLink = default;
        }
        discord.Follow(activity, Environment.TickCount64);
    }

    private async Task FindDiscordLinkAsync(MediaDisplay heard, CancellationTokenSource request)
    {
        try
        {
            // Give the site time to publish a direct link after a skip.
            await Task.Delay(400, request.Token);
            var song = heard.Track;
            var page = await YandexMusic.SearchAsync($"{song.Artist} {song.Title}", 0, request.Token);
            if (!request.IsCancellationRequested && heardDisplay?.Track == song && song.TrackUrl == null)
                discordLink = (song.Key, DiscordActivity.YandexLink(heard, page.Tracks));
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or IOException or OperationCanceledException) { }
        finally
        {
            if (discordSearch == request) discordSearch = null;
            request.Dispose();
        }
    }

    private void SaveSettings(AppSettings updated, bool closing = false)
    {
        if (!closing && settings == updated) return;
        settings = updated;
        try
        {
            settings.Save();
            if (closing) vst.Run(() => vst.Prune(updated));
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            error = new($"Не удалось сохранить настройки. Проверьте права на запись в папку {AppName}.",
                $"Could not save settings. Check write access to the {AppName} folder.");
        }
    }

    private void RefreshDevices()
    {
        if (settings.OutputId != null) output ??= new(settings.OutputId, settings.OutputId);
        try
        {
            var oldProcess = process;
            endpoints = AudioDevices.GetEndpoints();
            cable = AudioDevices.Selected(endpoints, settings.CableId, cable);
            output = AudioDevices.Selected(endpoints, settings.OutputId, output) ?? AudioDevices.GetDefaultOutput();
            processes = AudioDevices.GetAudioProcesses();
            process = processes.FirstOrDefault(p => p.Id == oldProcess?.Id && p.Started == oldProcess.Started);
        }
        catch (Exception ex)
        {
            error = new($"Список аудиоустройств недоступен: {ex.Message}", $"Audio devices unavailable: {ex.Message}");
        }
    }

    private static string ProcessKey(AudioProcess p) => $"{p.Id}:{p.Started.Ticks}";

    // Process IDs and Windows media-session keys are not stable across restarts.
    private ProcessingSource? SourceToResume()
    {
        if (audio == null && !directMusic) return pendingStart;
        if (!byProcess) return new("system");
        if (directMusic || audio?.WebInput != null || MusicSelected) return new(MusicKey);
        if (process == null || (string.IsNullOrEmpty(process.Executable) && string.IsNullOrEmpty(process.AppUserModelId)))
            return null;
        return new("app", process.Executable, process.AppUserModelId);
    }

    private void TryResumeProcessing()
    {
        if (pendingStart is not { } saved || !Idle || InstallingUpdate || loadingSessions || checkingSource || !pageReady) return;
        switch (saved.Kind)
        {
            case var key when key == MusicKey && byProcess && MusicSelected && musicReady && MusicAudioReady:
                break;
            case "system" when !byProcess && settings.EntireComputer:
                break;
            case "app" when byProcess && selectedSession == null && process == null:
                var matching = processes.Where(p => p.Id != musicBrowserId &&
                    (!string.IsNullOrEmpty(saved.Executable)
                        ? string.Equals(p.Executable, saved.Executable, StringComparison.OrdinalIgnoreCase)
                        : !string.IsNullOrEmpty(saved.AppId) && p.AppUserModelId == saved.AppId)).Take(2).ToArray();
                if (matching.Length != 1)
                {
                    if (Environment.TickCount64 >= nextSourceCheck) _ = FindPlayerAudioAsync(null);
                    return;
                }
                process = matching[0];
                selectedSession = MatchMediaSession();
                BindMedia();
                break;
            default:
                return;
        }
        // Consume once: a failed open must not keep retrying, or start a
        // different player after the user has changed their selection.
        pendingStart = null;
        if (CanStart && (DirectSelected && !IsSpotify || settings.OutputId == null || settings.OutputId == output?.Id))
            _ = ToggleAsync();
    }

    private bool MatchesPlayer(AudioProcess source, MediaChoice choice) =>
        choice.Key == MusicKey ? source.Id == musicBrowserId :
        source.Id != musicBrowserId && source.MatchesMediaSession(choice.Name);

    private string? MatchMediaSession()
    {
        if (!byProcess || process == null)
            return null;
        var matches = sessions.Where(item => MatchesPlayer(process, item)).Take(2).ToArray();
        return matches.Length == 1 ? matches[0].Key : null;
    }

    private AudioProcess? MatchProcess(MediaChoice session)
    {
        var matches = processes.Where(p => MatchesPlayer(p, session)).Take(2).ToArray();
        return matches.Length == 1 ? matches[0] : null;
    }

    private MediaChoice? PendingPlayer
    {
        get
        {
            if (!byProcess || !Idle || MusicSelected || manualSource || process != null || selectedSession == null)
                return null;
            var choice = sessions.FirstOrDefault(item => item.Key == selectedSession);
            return choice != null && !processes.Any(p => MatchesPlayer(p, choice)) ? choice : null;
        }
    }

    // Windows can expose playback controls before the player opens a local audio stream.
    // Opening that stream doesn't necessarily raise a media session change event.
    private async Task FindPlayerAudioAsync(MediaChoice? pending)
    {
        checkingSource = true;
        try
        {
            var available = await Task.Run(AudioDevices.GetAudioProcesses);
            if (IsDisposed || Disposing || !Idle ||
                (pending == null ? pendingStart?.Kind != "app" : PendingPlayer?.Key != pending.Key))
                return;
            processes = available;
            if (pending != null) process = MatchProcess(pending);
        }
        catch (Exception ex) when (ex is System.Runtime.InteropServices.COMException or System.ComponentModel.Win32Exception)
        {
            // Endpoints may disappear during enumeration. Retry on the next check.
        }
        finally
        {
            nextSourceCheck = Environment.TickCount64 + (IsPlaying ? 800 : 2000);
            checkingSource = false;
        }
    }

    private void SelectPlayer(string? key)
    {
        var choice = sessions.FirstOrDefault(item => item.Key == key);
        selectedSession = choice?.Key;
        manualSource = byProcess && key == "manual";
        if (byProcess)
        {
            if (choice != null || manualSource)
            {
                RefreshDevices();
                nextSourceCheck = Environment.TickCount64 + 800;
            }
            process = choice == null ? null : MatchProcess(choice);
        }
        BindMedia();
    }

    private long nextSessionKey;

    private async Task RefreshSessionsAsync()
    {
        if (loadingSessions)
            return;
        loadingSessions = true;
        try
        {
            if (mediaManager == null)
            {
                SendState();
                var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
                if (IsDisposed || Disposing)
                    return;
                mediaManager = manager;
                manager.SessionsChanged += MediaSessionsChanged;
            }

            var previous = sessions;
            sessions = mediaManager.GetSessions().Select(session => new MediaChoice(
                previous.FirstOrDefault(item => Equals(item.Session, session))?.Key ??
                    (++nextSessionKey).ToString(System.Globalization.CultureInfo.InvariantCulture),
                session, session.SourceAppUserModelId)).ToArray();
            IncludeMusicPlayer();
            if (!sessions.Any(item => item.Key == selectedSession))
            {
                // A new Windows session object can still belong to the same player.
                var replacements = sessions.Where(item => item.Name == boundPlayer).Take(2).ToArray();
                selectedSession = replacements.Length == 1 ? replacements[0].Key : MatchMediaSession();
            }
            if (byProcess && Idle && !manualSource && process == null &&
                sessions.FirstOrDefault(item => item.Key == selectedSession) is { } choice)
            {
                process = MatchProcess(choice);
            }
        }
        catch (Exception ex)
        {
            if (!IsDisposed)
                error = new($"Медиасессии Windows недоступны: {ex.Message}", $"Windows media sessions unavailable: {ex.Message}");
        }
        finally
        {
            loadingSessions = false;
            if (!IsDisposed)
                BindMedia(refresh: true);
            SendState();
        }
    }

    private bool Idle => audio == null && !directMusic && !starting;
    private bool SameEndpoint => !byProcess && cable != null && cable.Id == output?.Id;
    private bool InstallingUpdate => updatePhase == "downloading" || runtimePhase == "installing";
    private bool CanStart => Idle && !InstallingUpdate &&
        (byProcess && MusicSelected ? (DirectSelected && !IsSpotify || output != null && (!IsSpotify || AudioRun.CanTryProcessLoopback)) : output != null && !SameEndpoint &&
            (byProcess ? AudioRun.CanTryProcessLoopback && process != null : cable != null));

    private async Task<AudioRun?> OpenOutputAsync(bool direct, int browser)
    {
        if (output is not { } target) return null;
        var source = byProcess ? process : null;
        bool captureSite = byProcess && MusicSelected && IsSpotify;
        if (captureSite)
        {
            using var webProcess = System.Diagnostics.Process.GetProcessById(browser);
            source = new AudioProcess(browser, webProcess.StartTime, "Spotify", "", null, null);
        }
        else if (byProcess && (MusicSelected || (browser > 0 && source?.Id == browser)))
        {
            if (dryOutput is { } ready && dryDevice == target.Id && dryCapture == !direct)
            {
                ready.Queue.ConfigureEffects(effects);
                dryOutput = null;
                return ready;
            }
            if (dryOutput != null) ReleaseWebOutput();
            var run = AudioRun.OpenWeb(target, speed / 100.0, limit, direct);
            try
            {
                run.Queue.ConfigureEffects(effects);
                await PrepareWebOutputAsync(browser, run.WebInput!);
                return run;
            }
            catch
            {
                try { run.Dispose(); }
                finally { ReleaseWebOutput(); }
                throw;
            }
        }
        if (source != null && !volumeGuardStarted)
        {
            VolumeRecovery.StartGuard();
            volumeGuardStarted = true;
        }
        return await AudioRun.OpenAsync(source, byProcess ? null : cable, target, direct ? 1 : speed / 100.0, limit, captureSite);
    }

    private void UseSpotifyCapture()
    {
        directMusic = false;
        _ = SyncMusicAsync(0);
        audio?.Queue.Configure(speed / 100.0, limit);
        error = new("Spotify не принял скорость. Включён захват с эффектами, задержка может расти.",
            "Spotify did not accept the speed. Using capture with effects; delay may build up.");
    }

    private async Task ToggleAsync()
    {
        if (audio != null || directMusic)
        {
            Stop(keepOutput: true);
            return;
        }
        if (!CanStart) return;
        if (byProcess && MusicSelected && (!musicReady || !MusicAudioReady))
        {
            pendingStart = new(MusicKey);
            return;
        }
        bool direct = DirectSelected;
        int browser = musicBrowserId;
        var sitePlayer = direct && !IsYandex && dryOutput == null ? musicSite?.CoreWebView2 : null;
        var source = process;
        bool embedded = byProcess && MusicSelected;
        bool SourceChanged() => embedded ? !MusicSelected || browser != musicBrowserId : byProcess && source != process;
        starting = true;
        error = null;
        SendState();
        try
        {
            if (installingOutput is { IsCompleted: false } pending)
            {
                await pending;
                if (IsDisposed || closeAfterStart || SourceChanged()) return;
            }
            if (!MusicSelected && webOutputScript != null) ReleaseWebOutput();
            if (bassPreview)
            {
                bassPreview = false;
                await SyncMusicAsync(0);
                if (IsDisposed || closeAfterStart || SourceChanged()) return;
            }
            // Change the playing element before opening WASAPI and negotiating
            // the PCM bridge. The final sync below also picks up slider changes.
            if (sitePlayer != null && !IsSpotify)
            {
                await sitePlayer.ExecuteScriptAsync(FormattableString.Invariant($"window.liveChangerRate?.({speed})"));
                if (IsDisposed || closeAfterStart || SourceChanged()) return;
            }
            AudioRun? opened;
            try
            {
                opened = await OpenOutputAsync(direct, browser);
            }
            catch (Exception ex) when (direct && !IsSpotify)
            {
                // Older runtimes and unavailable devices can still play via the site.
                System.Diagnostics.Debug.WriteLine(ex);
                opened = null;
            }
            if (IsDisposed || closeAfterStart || SourceChanged())
            {
                try { opened?.Dispose(); }
                finally { ReleaseWebOutput(); }
                return;
            }
            if (opened != null)
            {
                audio = opened;
                audio.Queue.Vst = vst;
                if (audio.WebInput == null) audio.Queue.ConfigureEffects(effects);
                history.Clear();
                ObserveMedia(0);
            }
            if (direct)
            {
                directMusic = true;
                await SyncMusicAsync(speed, requirePlayer: true);
            }
            else ConfigureRate();
            if (audio != null || directMusic) SaveSettings(settings with { HasStarted = true });
        }
        catch (TimeoutException) when (embedded && IsSpotify)
        {
            if (!IsDisposed && !SourceChanged())
                error = new("Windows не передала звук Spotify. Воспроизведение продолжится без обработки.",
                    "Windows provided no Spotify audio. Playback will continue without processing.");
        }
        catch (Exception ex)
        {
            if (!IsDisposed && !SourceChanged())
                error = new($"Не удалось запустить звук: {ex.Message}", $"Could not start audio: {ex.Message}");
        }
        finally
        {
            if (sitePlayer != null && !directMusic && !IsDisposed && musicSite?.CoreWebView2 == sitePlayer)
                await SyncMusicAsync(0);
            starting = false;
            if (closeAfterStart)
                Close();
        }
    }

    private void ConfigureRate()
    {
        if (directMusic) _ = SyncMusicAsync(speed);
        else audio?.Queue.Configure(speed / 100.0, limit);
    }

    private void Stop(Notice? reason = null, bool keepOutput = false)
    {
        bool wasDirect = directMusic;
        if (directMusic)
        {
            directMusic = false;
            musicClock = null;
            _ = SyncMusicAsync(0);
        }
        var current = audio;
        audio = null;
        if (current != null) current.Queue.Vst = null;
        history.Clear();
        try
        {
            if (keepOutput && current?.WebInput != null && WantsWebOutput)
            {
                current.Queue.ConfigureEffects(effects with { Bypassed = true });
                if (!wasDirect)
                {
                    current.Queue.Configure(1, limit);
                    current.JumpToLive();
                    current.SetPaused(false);
                }
                dryOutput = current;
                dryDevice = output!.Id;
                dryCapture = !wasDirect;
            }
            else current?.Dispose();
        }
        catch (Exception ex)
        {
            reason = new($"Ошибка при завершении аудиосеанса: {ex.Message}", $"Error closing the audio session: {ex.Message}");
        }
        finally
        {
            if (dryOutput == null || !keepOutput) ReleaseWebOutput();
        }
        error = reason;
        PaintMedia();
    }

    private async Task HandleCommandAsync(string action, JsonElement value)
    {
        // Keep controls usable during a seek without overlapping player commands.
        // A manual reset and the seek's automatic reset share one FIFO flush.
        if (pendingSeek is { } seek)
        {
            if (action == "reset" && audio != null)
            {
                seek.ResetRequested = true;
                return;
            }
            if (action is "play" or "previous" or "next" or "shuffle" or "repeat")
            {
                seek.FollowUp = action;
                return;
            }
        }
        string? text = value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        int number = value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out int parsed) ? parsed : -1;
        if (pendingStart != null && action is "start" or "session" or "pickSession" or "process" or "mode" or "musicMode" or "cable" or "output")
        {
            pendingStart = null;
            if (action == "start") return;
        }
        switch (action)
        {
            case "vst" when value.ValueKind == JsonValueKind.Object:
                await VstCommandAsync(value);
                return;
            case "hotkeys":
                ConfigureHotkeys(value);
                return;
            case "musicSearch" when value.ValueKind == JsonValueKind.Object:
                await SearchMusicAsync(value);
                break;
            case "musicWave":
                await ToggleWaveAsync();
                break;
            case "musicBands":
                await ReadBandsAsync();
                break;
            case "musicWheel":
                wheelRequest?.Cancel();
                if (number >= 0) await ReadWheelAsync(number);
                break;
            case "musicRecommendation" when value.ValueKind == JsonValueKind.Object:
                await ChooseWaveAsync(value);
                break;
            case "musicFavorites":
                if (value.ValueKind == JsonValueKind.True) StartFavorites();
                else ClearFavorites();
                break;
            case "musicMore" when number == searchSerial:
                await MoreFavoritesAsync(number);
                break;
            case "musicLike" when value.ValueKind == JsonValueKind.Object:
                await MusicLikeAsync(value);
                break;
            case "musicControl" when value.ValueKind == JsonValueKind.Object:
                await MusicControlAsync(value);
                break;
            case "playerMusic" when value.ValueKind == JsonValueKind.Object:
                await MusicControlAsync(value, fromPlayer: true);
                break;
            case "musicOriginals":
                await UpdateOriginalsAsync(value.ValueKind == JsonValueKind.True);
                break;
            case "originalOptions" when value.ValueKind == JsonValueKind.Object:
                var options = value.Deserialize<OriginalOptions>(WebJson);
                if (options.Audio != settings.Originals.Audio) versionOverrides.Clear();
                SaveSettings(settings with { Originals = options });
                nextTrackCheck = nextDockCheck = 0;
                await UpdateOriginalsAsync(false);
                ReportTrack();
                break;
            case "musicVersion" when value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out long trackId):
                ToggleMusicVersion(trackId);
                break;
            case "originalLyrics":
                await ShowLyricsAsync();
                break;
            case "upNext" when number >= 0:
                await ReadUpNextAsync(number);
                break;
            case "queueAction" when value.ValueKind == JsonValueKind.Object:
                await ChangeUpNextAsync(value);
                break;
            case "syncLyrics" when value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out long song):
                await ReadSyncLyricsAsync(song);
                break;
            case "lyricCommand" when value.ValueKind == JsonValueKind.Object:
                await LyricCommandAsync(value);
                break;
            case "seekLyric" when value.ValueKind == JsonValueKind.Object:
                await SeekLyricAsync(value);
                break;
            case "lyricsVisible":
                await SetLyricsVisibleAsync(value.ValueKind == JsonValueKind.True);
                break;
            case "musicBadges":
                SaveSettings(settings with { ShowOriginalMatches = value.ValueKind == JsonValueKind.True });
                break;
            case "musicOpen" when number >= 0:
                OpenMusicTrack(number);
                break;
            case "musicCopy" when value.ValueKind == JsonValueKind.Object:
                CopyMusicLink(value);
                break;
            case "musicPlay" when value.ValueKind == JsonValueKind.Object:
                await PickMusicAsync(value);
                break;
            case "musicList":
                watchingMusic = value.ValueKind == JsonValueKind.True;
                if (watchingMusic && !checkedMusicSession && restoreMusicBy == 0)
                    restoreMusicBy = Environment.TickCount64 + 3500;
                break;
            case "musicBounds":
                SetMusicBounds(value);
                break;
            case "musicRim" when number is >= 0 and <= 0xffffff:
                if (musicRim == number) break;
                musicRim = number;
                if (musicReady) await UpdateMusicRimAsync();
                break;
            case "musicSite":
                await MusicSiteAsync(text, number);
                break;
            case "soundCloudConnection" when value.ValueKind == JsonValueKind.Object:
                var connection = value.Deserialize<SoundCloudConnection>(WebJson)?.Validated();
                if (connection != null)
                    SaveSettings(settings with { SoundCloud = connection });
                Send(new { type = "soundCloudSettings", connection });
                if (connection != null && provider == MusicProvider.SoundCloud && (musicSite != null || soundCloudFailed))
                    await ReconnectSoundCloudAsync(fallback: false);
                break;
            case "storage":
                await StorageAsync(text == "clear");
                return;
            case "clearCacheOnExit" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { ClearCacheOnExit = value.GetBoolean() });
                break;
            case "discordPresence" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { DiscordPresence = value.GetBoolean() });
                SyncDiscord();
                break;
            case "discordShowService" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { DiscordShowService = value.GetBoolean() });
                SyncDiscord();
                break;
            case "discordServiceHeader" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { DiscordServiceHeader = value.GetBoolean() });
                SyncDiscord();
                break;
            case "discordShowIcon" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { DiscordShowIcon = value.GetBoolean() });
                SyncDiscord();
                break;
            case "discordShowSpeed" when value.ValueKind is JsonValueKind.True or JsonValueKind.False:
                SaveSettings(settings with { DiscordShowSpeed = value.GetBoolean() });
                SyncDiscord();
                break;
            case "checkUpdate":
                if (text == "auto") _ = UpdateRuntimeAsync(install: false, automatic: true);
                await CheckUpdateAsync(automatic: text == "auto");
                break;
            case "checkRuntime":
                await UpdateRuntimeAsync(install: false);
                break;
            case "installRuntime":
                await UpdateRuntimeAsync(install: true);
                break;
            case "openRuntime":
                OpenBrowser(WebViewRuntime.Downloads);
                break;
            case "installUpdate":
                await InstallUpdateAsync();
                break;
            case "openRelease":
                OpenRelease();
                break;
            case "appearance" when value.ValueKind == JsonValueKind.Object:
                var language = settings.Appearance?.Language;
                var previousLyrics = CurrentLyrics;
                SaveSettings(settings with { Appearance = value.Deserialize<Appearance>(WebJson) });
                if (previousLyrics != CurrentLyrics)
                {
                    lyricRead?.Cancel();
                    lyricSearch?.Cancel();
                }
                if (language != settings.Appearance?.Language && musicSite?.CoreWebView2 is { } site)
                {
                    if (IsYandex) SetMusicLanguage(site);
                    else if (provider == MusicProvider.SoundCloud) SetSoundCloudLanguage(site);
                }
                break;
            case "retryAudio":
                if ((audio ?? dryOutput) is { Retry.Exhausted: true } failed)
                    failed.Retry.Wake(Environment.TickCount64);
                break;
            case "refreshDevices" when Idle:
                error = null;
                RefreshDevices();
                await RefreshSessionsAsync();
                break;
            case "onlineArtwork" when text is "auto" or "windows":
                SaveSettings(settings with { OnlineArtwork = text == "auto" });
                break;
            case "musicMode" when Idle && byProcess && MusicSelected && !IsSpotify && text is "direct" or "capture":
                error = null;
                SaveSettings(settings with { CaptureMusic = text == "capture" });
                SelectPlayer(MusicKey);
                break;
            case "mode" when Idle && text is "app" or "system":
                error = null;
                byProcess = text == "app";
                SaveSettings(settings with { EntireComputer = !byProcess });
                SelectPlayer(selectedSession);
                break;
            case "process" when Idle && byProcess:
                error = null;
                process = processes.FirstOrDefault(p => ProcessKey(p) == text);
                if (manualSource || selectedSession == null)
                {
                    manualSource = true;
                    selectedSession = MatchMediaSession();
                }
                BindMedia();
                break;
            case "output" when Idle:
                if (endpoints.FirstOrDefault(e => e.Id == text) is not { } selectedOutput) break;
                error = null;
                output = selectedOutput;
                webOutputFailed = false;
                SaveSettings(settings with { OutputId = selectedOutput.Id });
                break;
            case "cable" when Idle && !byProcess:
                error = null;
                cable = endpoints.FirstOrDefault(e => e.Id == text);
                SaveSettings(settings with { CableId = cable?.Id ?? "" });
                break;
            case "session" when !mediaBusy && !loadingSessions && (!byProcess || Idle):
                error = null;
                SelectPlayer(text);
                break;
            case "pickSession" when !mediaBusy && !loadingSessions && !starting:
                if (text == selectedSession || !(byProcess && text == "manual" || sessions.Any(s => s.Key == text)))
                    break;
                if (byProcess && text == MusicKey)
                {
                    await SwitchToMusicAsync();
                    break;
                }
                bool restart = byProcess && (audio != null || directMusic);
                error = null;
                if (restart)
                {
                    Stop();
                    if (error != null) break;
                }
                SelectPlayer(text);
                if (restart && CanStart)
                    await ToggleAsync();
                break;
            case "soundPresets" when value.ValueKind == JsonValueKind.Array && value.GetArrayLength() <= 48:
                if (value.Deserialize<SoundPreset[]>(WebJson) is { } presets && presets.All(p => p?.IsValid() == true))
                    SaveSettings(CurrentControls with { SoundPresets = presets });
                return;
            case "effects" or "adjustBass" when value.ValueKind == JsonValueKind.Object:
                if (value.Deserialize<EffectSettings>(WebJson) is { } updated && updated.IsValid() &&
                    (effects.Reverb != updated.Reverb || effects.Bass != updated.Bass ||
                     effects.Atmosphere != updated.Atmosphere || !effects.Vst.Same(updated.Vst) ||
                      effects.Bypassed != updated.Bypassed || effects.Equalizer.Enabled != updated.Equalizer.Enabled ||
                      effects.Equalizer.LevelHalfDb != updated.Equalizer.LevelHalfDb ||
                     !effects.Equalizer.HalfDb.AsSpan().SequenceEqual(updated.Equalizer.HalfDb)))
                {
                    bool preview = Idle && byProcess && MusicSelected && !IsSpotify && musicReady &&
                        updated.Bass.Enabled && !updated.Bypassed && (action == "adjustBass" || bassPreview);
                    bool updatePreview = preview != bassPreview || (preview && effects.Bass != updated.Bass);
                    if (!effects.Vst.Same(updated.Vst) || effects.Bypassed != updated.Bypassed)
                        ConfigureVst(updated);
                    effects = updated;
                    bassPreview = preview;
                    audio?.Queue.ConfigureEffects(effects);
                    if (directMusic && audio == null) _ = SyncMusicAsync(speed);
                    else if (updatePreview) _ = SyncMusicAsync(0);
                    saveControlsAt = Environment.TickCount64 + 400;
                }
                return;
            case "speed" when number is >= 75 and <= 125:
                speed = number;
                ConfigureRate();
                // Apply every input immediately, but write only after the slider settles.
                saveControlsAt = Environment.TickCount64 + 400;
                // The input already shows the new value; the regular state tick supplies meters.
                return;
            case "pauseBehavior" when text is "keep" or "compensate" or "reset":
                SaveSettings(settings with { PauseBehavior = text });
                break;
            case "trackBehavior" when text is "jump" or "keep":
                keepQueue = text == "keep";
                SaveSettings(settings with { KeepQueueOnSkip = keepQueue });
                break;
            case "limitBehavior" when text is "jump" or "keep":
                limit = text == "keep" ? BufferLimitBehavior.Preserve : BufferLimitBehavior.JumpToLive;
                SaveSettings(settings with { PreserveFullBuffer = text == "keep" });
                ConfigureRate();
                break;
            case "start":
                await ToggleAsync();
                break;
            case "reset" when audio != null && !directMusic && !mediaBusy:
                try { JumpToLive(); error = null; }
                catch (Exception ex) { Stop(new($"Сброс не удался: {ex.Message}", $"Reset failed: {ex.Message}")); }
                break;
            case "play" when CanPlay && (!holdingPause || IsPlaying):
                await PlayOrPause();
                break;
            case "previous" or "next" when MusicQueueSelected:
                int target = QueueTarget(action == "next" ? 1 : -1);
                if (CanAcceptMediaCommand && target >= 0 && target < musicQueue.Length)
                    await PlayMusicAsync(musicQueue, target);
                break;
            case "previous" when CanAcceptMediaCommand && WebPlayer is { Previous: true }:
            case "next" when CanAcceptMediaCommand && WebPlayer is { Next: true }:
                await RunMediaCommand(action == "next" ? new("Следующий трек", "Next track") :
                    new("Предыдущий трек", "Previous track"), () => WebPlayerCommandAsync(action), true);
                break;
            case "previous" when CanControl && playback!.Controls.IsPreviousEnabled:
                await MediaCommand(new("Предыдущий трек", "Previous track"), s => s.TrySkipPreviousAsync().AsTask(), true);
                break;
            case "next" when CanControl && playback!.Controls.IsNextEnabled:
                await MediaCommand(new("Следующий трек", "Next track"), s => s.TrySkipNextAsync().AsTask(), true);
                break;
            case "seek" when CanSeek && number is >= 0 and <= 10_000:
                await SeekAsync(number / 10_000.0);
                break;
            case "shuffle" when CanControl && playback!.Controls.IsShuffleEnabled:
                await ShuffleAsync();
                break;
            case "repeat" when CanControl && playback!.Controls.IsRepeatEnabled:
                await RepeatAsync();
                break;
            case "inspectVolume" when MusicSelected:
                if (dockState?.Volume == null) await PrepareMusicVolumeAsync();
                nextDockCheck = 0;
                PollMusicDock();
                break;
            case "inspectVolume":
                await InspectVolumeAsync();
                break;
            case "mutePlayer" when !MusicSelected:
                await TogglePlayerMuteAsync();
                break;
            case "volume" when number is >= 0 and <= 100:
                await SetPlayerVolumeAsync(number);
                break;
            case "openPlayer" when PlayerProcess is { } source:
                if (!PlayerVolume.ShowPlayer(source))
                    error = new("Не удалось открыть окно исходного плеера.", "Could not open the source player window.");
                break;
            case "minimize":
                WindowState = FormWindowState.Minimized;
                break;
            case "maximize":
                WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized;
                break;
            case "close":
                Close();
                break;
            case "dismiss":
                error = null;
                break;
        }
        SyncDryOutput();
        SendState();
    }

    private void SendState()
    {
        // Audio, mixer recovery and media history keep running while the UI sleeps.
        if (!pageReady || UiHidden || IsDisposed || Disposing)
            return;
        SyncVolumeSource();
        var display = heardDisplay;
        SyncCoverLookup(display);
        var playerImage = catalogCover is { } cover && display?.Track.CanUpgradeTo(cover.Edge) == true ?
            catalogCover : null;
        var current = audio;
        var meter = current?.Queue.Status;
        var peaks = current is { IsPaused: false } && !effects.Bypassed ? current.Queue.EffectPeaks : default;
        double? delay = current == null || directMusic ? null : meter!.Value.Seconds + current.OutputSeconds;
        string serviceRu = IsYandex ? "Яндекс Музыка" : VkMusic ? "VK Музыка" : provider.Profile;
        string serviceEn = IsYandex ? "Yandex Music" : VkMusic ? "VK Music" : provider.Profile;
        var diagnostic = current?.WebInput != null ? new Notice($"{serviceRu} · Вывод через LiveChanger", $"{serviceEn} · Output via LiveChanger") :
            bassPreview ? new($"{serviceRu} · Прослушивание баса на 1×", $"{serviceEn} · Bass preview at 1×") :
            dryOutput != null ? new($"{serviceRu} · Вывод через LiveChanger · 1×", $"{serviceEn} · Output via LiveChanger · 1×") :
            webOutputFailed && MusicSelected ? new("Вывод через сайт · Прямой вывод недоступен",
                "Web output · Direct output unavailable") :
            directMusic && IsSpotify ? new("Spotify · Скорость в плеере, эффекты через Windows", "Spotify · Player speed, effects via Windows") :
            directMusic ? new("Вывод через сайт · Звук окна может быть недоступен", "Web output · Window audio may be unavailable") :
            DirectSelected && !IsSpotify ? new($"{serviceRu} · Обработка выключена", $"{serviceEn} · Processing off") :
            starting ? new("Открытие WASAPI…", "Opening WASAPI…") :
            current == null && byProcess && MusicSelected && IsSpotify ?
                new("Spotify · Вывод через браузер · 1×", "Spotify · Browser output · 1×") :
            current == null ? new("Захват выключен", "Capture stopped") :
            byProcess ? new("Захват приложения включён, оригинал приглушён", "App capture active, original audio attenuated") :
            new("Захват выхода виртуального кабеля", "Capturing the virtual cable output");
        if (byProcess && (!MusicSelected || IsSpotify) && !AudioRun.CanTryProcessLoopback)
            diagnostic = new("Захват по процессу недоступен на этой сборке Windows.", "App capture is unavailable on this Windows build.");
        else if (SameEndpoint)
            diagnostic = new("Выберите разные устройства для захвата и вывода.", "Choose different devices for capture and output.");
        var retry = (current ?? dryOutput)?.Retry;
        if (retry?.Exhausted == true)
            diagnostic = new("Не удалось восстановить звук. Проверьте подключение выбранного устройства.",
                "Could not restore audio. Check that the selected device is connected.");
        else if (retry?.Pending == true)
            diagnostic = new("Восстановление звука…", "Reconnecting audio…");
        var choice = sessions.FirstOrDefault(item => item.Key == selectedSession);
        bool waitingForAudio = PendingPlayer != null;
        bool needsProcess = byProcess && !MusicSelected && (manualSource || (choice != null && !waitingForAudio &&
            (process == null || MatchProcess(choice) != process)));
        var controls = playback?.Controls;
        double pace = DisplayRate(meter);
        var buttons = TransportButtons();
        var music = MusicSelected ? dockState : null;
        bool musicReadyForControls = music != null && musicReady && !SwitchingMusic;
        bool canRate = musicReadyForControls && CanRateMusic;
        var state = new
        {
            type = "state",
            version = AppVersion,
            runtime = new
            {
                phase = runtimePhase,
                active = runtimeActive?.ToString(),
                installed = runtimeInstalled?.ToString(),
                latest = runtimeLatest?.ToString(),
                outdated = runtimeInstalled != null && runtimeLatest > runtimeInstalled,
                restart = runtimeInstalled > runtimeActive,
                certificateWarning
            },
            update = new
            {
                phase = updatePhase,
                edition = ReleaseCatalog.Edition,
                version = availableRelease?.Version,
                installable = availableRelease?.Package != null && UpdateInstaller.Supported,
                progress = updateProgress
            },
            onlineArtwork = settings.OnlineArtwork,
            clearCacheOnExit = settings.ClearCacheOnExit,
            discordPresence = settings.DiscordPresence,
            discordShowService = settings.DiscordShowService,
            discordServiceHeader = settings.DiscordServiceHeader,
            discordShowIcon = settings.DiscordShowIcon,
            discordShowSpeed = settings.DiscordShowSpeed,
            discordStatus = discord.Status,
            audio = new
            {
                byProcess,
                directSelected = DirectSelected && (current == null || directMusic),
                bassPreview,
                directMusic,
                idle = Idle,
                capturing = current != null,
                vst = vst.Status(current is { IsPaused: false }),
                starting,
                firstStart = !settings.HasStarted,
                resuming = pendingStart != null,
                waitingForPlayback = pendingStart?.Kind == MusicKey && MusicSelected && !MusicAudioReady && display != null,
                canStart = CanStart,
                canReset = current != null && !directMusic && CanAcceptMediaCommand,
                delay,
                queue = meter == null || directMusic ? (int?)null :
                    (int)Math.Clamp(Math.Round(meter.Value.Seconds * 100 / VarispeedQueue.CapacitySeconds), 0, 100),
                source = process == null ? null : ProcessKey(process),
                cable = cable?.Id,
                output = output?.Id,
                pauseBehavior = settings.PauseBehavior is "compensate" or "reset" ? settings.PauseBehavior : "keep",
                trackBehavior = keepQueue ? "keep" : "jump",
                limitBehavior = limit == BufferLimitBehavior.Preserve ? "keep" : "jump",
                diagnostic,
                retry = retry?.Exhausted == true,
                engine = meter?.State.ToString(),
                reverbPeak = current != null ? peaks.Reverb : directMusic ? musicReverbPeak : 0,
                bassPeak = current != null ? peaks.Bass : directMusic || bassPreview ? musicBassPeak : 0,
                musicEffectsFailed = (bassPreview || (directMusic && current == null)) && musicEffectsFailed,
                paused = current?.IsPaused == true,
                actual = directMusic ? speed / 100.0 : meter?.Rate,
                resets = meter?.LimitResets ?? 0
            },
            devices = new
            {
                service = provider.Service,
                processes = processes.Select(p => new Option(ProcessKey(p), p.ToString(), p.Id == musicBrowserId)),
                endpoints = endpoints.Select(e => new Option(e.Id, e.Name)),
                sessions = sessions.Select(s => new Option(s.Key, s.Name, s.Key == MusicKey)),
                session = selectedSession,
                manualSource,
                waitingForAudio,
                needsProcess,
                canSetSession = !loadingSessions && !mediaBusy && (!byProcess || Idle)
            },
            media = new
            {
                linked = mediaSession != null || display != null,
                waiting = current != null && display == null,
                title = display?.Track.Title,
                artist = display?.Track.Artist,
                artworkStatus = playerImage?.Source ?? display?.Track.ArtworkStatus.ToString(),
                searching = coverRequest != null,
                position = display?.Position ?? 0,
                duration = display?.Duration ?? 0,
                pace,
                playing = WebPlayer == null && musicReadyForControls && music!.Toggle && currentTrack != 0 && !holdingPause
                    ? trackPlaying : IsPlaying || holdingPause,
                canPlay = CanPlay || holdingPause,
                canSeek = CanSeek,
                seekBlocked = SeekBlockedReason,
                canPrevious = buttons.Previous,
                canNext = buttons.Next,
                embedded = MusicSelected,
                awaitingTrack = MusicSelected && !musicDetected && display == null,
                loadingPlayer = FirstSitePlay && dockPlayRequested,
                needsTrack = FirstSitePlay && WebPlayer?.NeedsTrack == true,
                service = MusicSelected ? provider.Service : null,
                lyricsKey = LyricKey,
                siteLyricsOpen = IsSpotify && music?.SiteLyricsOpen == true,
                canClickLyrics = CanClickLyrics,
                musicKey = music?.Key,
                loginRequired = music?.LoginRequired == true,
                queueIndex = MusicQueueSelected ? musicIndex : -1,
                queueSize = MusicQueueSelected ? musicQueue.Length : 0,
                like = canRate ? music!.Like : 0,
                dislike = canRate && IsYandex ? music!.Dislike : 0,
                siteTrack = canRate && !IsYandex ? music!.Identity : null,
                mix = canRate && !IsYandex && music!.Mix,
                canShuffle = MusicSelected ? musicReadyForControls && music!.Shuffle > 0 : CanControl && controls!.IsShuffleEnabled,
                canRepeat = MusicSelected ? musicReadyForControls && music!.Repeat > 0 : CanControl && controls!.IsRepeatEnabled,
                shuffle = MusicSelected ? music?.Shuffle >= 2 : playback?.IsShuffleActive == true,
                repeat = MusicSelected ? music?.Repeat >= 2 :
                    playback?.AutoRepeatMode is Windows.Media.MediaPlaybackAutoRepeatMode.List or Windows.Media.MediaPlaybackAutoRepeatMode.Track,
                repeatOne = music?.Repeat == 3
            },
            volume = new
            {
                phase = !MusicSelected ? volumePhase : music?.Volume != null ? "ready" :
                    music == null || preparingVolume ? "loading" : "unavailable",
                percent = !MusicSelected ? volumePercent : music?.Mute == 2 ? 0 : music?.Volume,
                muted = MusicSelected && music?.Mute == 2,
                canOpen = !MusicSelected && PlayerProcess != null
            },
            error
        };
        Send(state);
        PushArtwork(playerImage?.Image ?? display?.Track.Artwork);
    }
}
