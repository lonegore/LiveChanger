using System.Runtime.InteropServices;
using Windows.Media;
using Windows.Media.Control;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private readonly MediaHistory history = new();
    private string? boundPlayer;
    private long missingUntil;
    private GlobalSystemMediaTransportControlsSession? mediaSession;
    private GlobalSystemMediaTransportControlsSessionPlaybackInfo? playback;
    private TrackInfo? track;
    private MediaDisplay? liveDisplay, heardDisplay;
    private DateTimeOffset lastTimelineUpdate;
    private DateTimeOffset timelineBeforeTrack;
    private DateTimeOffset frozenAt;
    private double frozenPosition;
    private bool metadataPending, metadataReading, readingTitle;
    private static readonly int[] MetadataRetryDelays = [400, 1000, 2500, 5000];
    private int metadataRetries;
    private long metadataRetryAt = long.MaxValue;
    private bool pauseObserved;
    private SeekBurst? pendingSeek;
    private TrackInfo? lookupTrack;
    private string? lookupPlayerCover;
    private (long TrackId, long AlbumId, string? Title) lookupYandex;
    private bool lookupMissingDuration;
    private CancellationTokenSource? coverRequest;
    private CatalogCover? catalogCover;

    private bool NeedsPublicCover(TrackInfo song) => settings.DiscordPresence && MusicSelected &&
        song.Site == MusicProvider.Yandex && IsYandex && song.PlayerCover == null;

    // Follow the track the listener hears, even when the source has moved on.
    private void SyncCoverLookup(MediaDisplay? display)
    {
        var target = settings.OnlineArtwork ? display?.Track : null;
        // The site can publish artwork after the title. A catalog search
        // in that gap can pin a larger cover from a different release.
        if (MusicSelected && (provider == MusicProvider.SoundCloud || IsSpotify) && target?.PlayerCover == null)
            target = null;
        if (target == null || (!target.NeedsCoverUpgrade && !NeedsPublicCover(target)) || string.IsNullOrWhiteSpace(target.Artist) ||
            string.IsNullOrWhiteSpace(target.Title) || target.Artist.Length > 200 || target.Title.Length > 300)
            target = null;
        if (catalogCover is { } cover && (target == null || (!target.CanUpgradeTo(cover.Edge) && !NeedsPublicCover(target))))
            catalogCover = null;
        var playerCover = target?.PlayerCover;
        var yandex = playerCover == null && target?.Site == MusicProvider.Yandex ?
            (target.YandexTrackId, target.YandexAlbumId, target.YandexTitle ?? target.Title) : default;
        bool sameSource = lookupTrack == target && lookupPlayerCover == playerCover && lookupYandex == yandex;
        if (sameSource && (!lookupMissingDuration || display is not { Duration: > 0 })) return;
        coverRequest?.Cancel();
        coverRequest = null;
        bool confirmed = target == lookupTrack && playerCover != null &&
            catalogCover is { Source: "Yandex" } found && found.Address == CoverCatalog.PlayerCoverUri(playerCover);
        if (!sameSource && !confirmed) catalogCover = null;
        lookupTrack = target;
        lookupPlayerCover = playerCover;
        lookupYandex = yandex;
        lookupMissingDuration = false;
        if (target == null || confirmed) return;

        coverRequest = new CancellationTokenSource();
        _ = FindCoverAsync(target, playerCover, coverRequest, retry: sameSource);
    }

    private async Task FindCoverAsync(TrackInfo target, string? playerCover, CancellationTokenSource request, bool retry)
    {
        try
        {
            // Debounce rapid skips and let Windows supply the duration and thumbnail first.
            await Task.Delay(150, request.Token);
            if (!retry && playerCover == null && target.YandexTrackId == 0)
            {
                if (target == track && target.PlayerCover == null && (target.NeedsCoverUpgrade || NeedsPublicCover(target)) &&
                    MusicSelected && IsYandex && musicReady && !UiHidden && musicBounds.IsEmpty &&
                    musicSite is { Visible: false })
                {
                    // Hidden Music can defer mounting the album image until its next paint.
                    coverWakeUntil = Environment.TickCount64 + 900;
                    nextDockCheck = 0;
                    LayoutMusicSite();
                }
                await Task.Delay(450, request.Token);
            }
            if (heardDisplay is not { } heard || heard.Track != target ||
                (!target.NeedsCoverUpgrade && !NeedsPublicCover(target))) return;
            var query = new CoverQuery(target.Artist.Trim(), target.Title.Trim(), target.Album,
                (int)Math.Round(heard.Duration), target.YandexTrackId, lookupYandex.Title, target.YandexAlbumId);
            // A late clock can resolve an otherwise ambiguous version without a site link.
            lookupMissingDuration = heard.Duration == 0 && playerCover == null && query.YandexId == 0 &&
                MusicSelected && IsYandex;
            string? proxy = soundCloudProxy;
            var result = await Task.Run(() => CoverCatalog.FindAsync(query, request.Token, playerCover, proxy), request.Token);
            if (request == coverRequest && heardDisplay?.Track == target && !IsDisposed &&
                result is { } image && (target.CanUpgradeTo(image.Edge) || NeedsPublicCover(target)) &&
                image.Edge >= (catalogCover?.Edge ?? 0))
                catalogCover = result;
        }
        catch (OperationCanceledException) { }
        finally
        {
            if (request == coverRequest) coverRequest = null;
            request.Dispose();
        }
    }

    private Task ShuffleAsync()
    {
        bool enable = playback?.IsShuffleActive != true;
        return MediaCommand(new("Перемешивание", "Shuffle"), s => s.TryChangeShuffleActiveAsync(enable).AsTask());
    }

    private Task RepeatAsync()
    {
        var repeatMode = playback?.AutoRepeatMode switch
        {
            MediaPlaybackAutoRepeatMode.List => MediaPlaybackAutoRepeatMode.Track,
            MediaPlaybackAutoRepeatMode.Track => MediaPlaybackAutoRepeatMode.None,
            _ => MediaPlaybackAutoRepeatMode.List
        };
        return MediaCommand(new("Повтор", "Repeat"), s => s.TryChangeAutoRepeatModeAsync(repeatMode).AsTask());
    }

    private void MediaSessionsChanged(GlobalSystemMediaTransportControlsSessionManager sender, SessionsChangedEventArgs args) =>
        OnUi(async () => await RefreshSessionsAsync());

    private void MediaPropertiesChanged(GlobalSystemMediaTransportControlsSession sender, MediaPropertiesChangedEventArgs args) =>
        OnUi(() =>
        {
            if (Equals(sender, mediaSession))
            {
                metadataPending = true;
                PollMedia();
            }
        });

    private void MediaPlaybackChanged(GlobalSystemMediaTransportControlsSession sender, PlaybackInfoChangedEventArgs args) =>
        OnUi(() =>
        {
            if (Equals(sender, mediaSession))
                ObserveMedia();
        });

    private void OnUi(Action action)
    {
        try
        {
            if (IsHandleCreated && !IsDisposed)
                BeginInvoke(() => { if (!IsDisposed) action(); });
        }
        catch (InvalidOperationException) { /* The window is closing. */ }
    }

    private void MarkMetadataGap(long frame)
    {
        if (missingUntil == 0)
        {
            missingUntil = Environment.TickCount64 + MediaHistory.GraceMilliseconds;
            // Thumbnail retries for the previous song may already be exhausted.
            metadataRetries = 0;
        }
        if (audio != null) history.MarkMissing(frame);
        track = null;
        liveDisplay = null;
    }

    private void BindMedia(bool refresh = false)
    {
        if (bassPreview && !(byProcess && MusicSelected))
        {
            bassPreview = false;
            _ = SyncMusicAsync(0);
        }
        if (loadingSessions)
            return;
        var choice = sessions.FirstOrDefault(item => item.Key == selectedSession);
        var selected = IsSpotify && MusicSelected ? null : choice?.Session;
        if (!Equals(mediaSession, selected) || (selected == null && boundPlayer != choice?.Name) || (!refresh && choice == null))
        {
            bool reconnect = refresh && boundPlayer != null && (choice == null || choice.Name == boundPlayer);
            DetachMedia();
            if (reconnect)
                MarkMetadataGap(audio?.Queue.Status.Written ?? 0);
            else
            {
                if (audio is { IsPaused: true } current)
                    current.SetPaused(false);
                boundPlayer = choice?.Name;
                lastPauseAvailable = lastPreviousAvailable = lastNextAvailable = 0;
                track = null;
                liveDisplay = null;
                missingUntil = 0;
                history.Clear();
                pauseObserved = false;
            }
            mediaSession = selected;
            playback = null;
            lastTimelineUpdate = timelineBeforeTrack = frozenAt = default;
            if (selected != null)
            {
                selected.MediaPropertiesChanged += MediaPropertiesChanged;
                selected.PlaybackInfoChanged += MediaPlaybackChanged;
                metadataPending = true;
                PollMedia();
            }
        }
        PaintMedia();
    }

    private void DetachMedia()
    {
        if (mediaSession is { } current)
        {
            current.MediaPropertiesChanged -= MediaPropertiesChanged;
            current.PlaybackInfoChanged -= MediaPlaybackChanged;
        }
        mediaSession = null;
        metadataPending = false;
        metadataRetries = 0;
        metadataRetryAt = long.MaxValue;
    }

    private void UnbindMedia()
    {
        SyncCoverLookup(null);
        if (mediaManager != null)
            mediaManager.SessionsChanged -= MediaSessionsChanged;
        DetachMedia();
    }

    private void PollMedia()
    {
        if (!metadataReading && mediaSession is { } session &&
            (metadataPending || Environment.TickCount64 >= metadataRetryAt))
            _ = ReadTrackAsync(session);
        ObserveMedia();
        PaintMedia();
    }

    private async Task ReadTrackAsync(GlobalSystemMediaTransportControlsSession session)
    {
        bool notified = metadataPending;
        metadataPending = false;
        metadataReading = readingTitle = true;
        metadataRetryAt = long.MaxValue;
        var observedRun = audio;
        long observedFrame = observedRun?.Queue.Status.Written ?? 0;
        bool retry = true;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
            var info = await session.TryGetMediaPropertiesAsync().AsTask(timeout.Token);
            readingTitle = false;
            if (IsDisposed || !Equals(session, mediaSession))
                return;
            long? frame = ReferenceEquals(audio, observedRun) ? observedFrame : null;
            if (info == null || string.IsNullOrWhiteSpace(info.Title) ||
                (MusicSelected && IsYandex && YandexMusic.IsPageTitle(info.Title, info.Artist)))
            {
                MarkMetadataGap(frame ?? audio?.Queue.Status.Written ?? 0);
                return;
            }
            missingUntil = 0;
            var current = TrackInfo.Resolve(track, info.Title, info.Artist, info.AlbumTitle);
            if (track != current)
            {
                if (track != null)
                    timelineBeforeTrack = lastTimelineUpdate;
                track = current;
                if (directMusic && !minimized && !readingMusicClock) _ = SyncMusicAsync();
                metadataRetries = 0;
                frozenAt = default;
                ObserveMedia(frame);
                PaintMedia();
            }
            if (current.Artwork == null || notified || current.HasSmallArtwork)
                await current.LoadArtworkAsync(info.Thumbnail, session.SourceAppUserModelId);
            retry = current.Artwork == null ? current.ArtworkStatus != ArtworkStatus.TooLarge :
                current.HasSmallArtwork && metadataRetries < 2;
            if (retry && current.Artwork == null && metadataRetries is 1 or 3 && current == track && Equals(session, mediaSession))
                _ = current.RecoverArtworkAsync(session.SourceAppUserModelId);
        }
        catch (Exception ex) when (ex is ExternalException or InvalidOperationException or ArgumentException
            or IOException or UnauthorizedAccessException or OperationCanceledException)
        {
            // Metadata and artwork are optional; the session may also have closed.
        }
        finally
        {
            metadataReading = readingTitle = false;
            // Some players publish the image later without a second notification.
            if (retry && !IsDisposed && Equals(session, mediaSession) && metadataRetries < MetadataRetryDelays.Length)
                metadataRetryAt = Environment.TickCount64 + MetadataRetryDelays[metadataRetries++];
        }
    }

    // A site may have no dedicated Windows media session. Its own clock
    // still uses the same frame-based history during capture.
    private DockState? WebPlayer => mediaSession == null && MusicSelected && musicReady ? dockState : null;

    private void ReadWebTrack(DockState song)
    {
        // A site can restore a track before creating its audio element.
        var (position, duration, rate) = song.Clock is [var p, var d, var r] ? (p, d, r) : (0, 0, 0);
        if (string.IsNullOrWhiteSpace(song.Title) || duration is < 0 or > 86400 ||
            (duration == 0 && musicDetected) || position < 0 || position > duration || rate is < 0 or > 1.25)
        {
            if (track != null) MarkMetadataGap(audio?.Queue.Status.Written ?? 0);
            return;
        }
        missingUntil = 0;
        // A temporary cover-based key must not restart lyrics when Spotify remounts the link.
        string? identity = IsSpotify && song.Identity?.StartsWith('/') == true ? song.Identity : null;
        track = TrackInfo.Resolve(track, song.Title, song.Artist, "", identity);
        musicClock = (position, duration, rate, Environment.TickCount64, track.Key, true);
        ObserveMedia();
        PaintMedia();
    }

    private void ObserveMedia(long? frame = null)
    {
        if (mediaSession is not { } session)
        {
            if (WebPlayer is not { } song || track == null || musicClock is not { } sample ||
                sample.TrackKey != track.Key) return;
            if (audio is { IsPaused: true } paused)
            {
                if (!song.Playing) pauseObserved = true;
                else if (pauseObserved && !mediaBusy)
                {
                    paused.SetPaused(false);
                    pauseObserved = false;
                }
            }
            double elapsed = Math.Min(1, (Environment.TickCount64 - sample.At) / 1000.0);
            double position = Math.Min(sample.Duration, sample.Position + elapsed * sample.Rate);
            liveDisplay = new MediaDisplay(track, position, sample.Duration, sample.Rate);
            if (audio is { IsPaused: false } run)
                // Word timing needs finer corrections than Windows' coarse session clock.
                history.Add(frame ?? run.Queue.Status.Written, track, position, sample.Duration, sample.Rate,
                    tolerance: IsSpotify ? 0.04 : 0.3);
            return;
        }
        try
        {
            bool wasPlaying = playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            playback = session.GetPlaybackInfo();
            bool playing = playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            if (audio is { IsPaused: true } current)
            {
                if (playback?.PlaybackStatus is GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused or
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus.Stopped)
                    pauseObserved = true;
                if (!mediaBusy && pauseObserved && playing)
                {
                    current.SetPaused(false);
                    pauseObserved = false;
                }
            }

            // Windows can already report the next timeline while the title
            // notification is being resolved. Don't tag it with the old song.
            if (!readingTitle && !metadataPending && track is { } currentTrack)
            {
                var timeline = session.GetTimelineProperties();
                double rate = playing ? playback?.PlaybackRate ?? 1 : 0;
                double duration = 0, position = 0;
                // GSMTC may continue extrapolating at 1x after a browser rate
                // change. Use the actual media clock when it matches this track.
                if (directMusic && musicClock is { } clock && clock.TrackKey == currentTrack.Key &&
                    Environment.TickCount64 - clock.At < 800 &&
                    (clock.Identified || timeline == null || timeline.EndTime <= timeline.StartTime ||
                        Math.Abs((timeline.EndTime - timeline.StartTime).TotalSeconds - clock.Duration) < 1))
                {
                    rate = clock.Rate;
                    duration = clock.Duration;
                    position = Math.Min(duration, clock.Position + (Environment.TickCount64 - clock.At) * rate / 1000);
                }
                else if (timeline != null && timeline.LastUpdatedTime > timelineBeforeTrack &&
                    timeline.EndTime > timeline.StartTime)
                {
                    if (timeline.LastUpdatedTime != lastTimelineUpdate)
                        frozenAt = default;
                    else if (!playing && wasPlaying && liveDisplay is { } last && last.Track == currentTrack)
                    {
                        frozenAt = timeline.LastUpdatedTime;
                        frozenPosition = last.Position;
                    }
                    lastTimelineUpdate = timeline.LastUpdatedTime;
                    duration = Math.Max(0, (timeline.EndTime - timeline.StartTime).TotalSeconds);
                    double age = (DateTimeOffset.UtcNow - timeline.LastUpdatedTime).TotalSeconds;
                    double sourcePosition = !playing && frozenAt == lastTimelineUpdate ? frozenPosition :
                        (timeline.Position - timeline.StartTime).TotalSeconds + Math.Max(0, age) * rate;
                    position = Math.Clamp(sourcePosition, 0, duration > 0 ? duration : double.MaxValue);
                }
                else if (liveDisplay is { Duration: > 0 } previous && previous.Track == currentTrack)
                    return; // A transient empty timeline must not overwrite a known duration.
                else
                    rate = 0;
                liveDisplay = new MediaDisplay(currentTrack, position, duration, rate);
                if (audio is { IsPaused: false } run)
                    history.Add(frame ?? run.Queue.Status.Written, currentTrack, position, duration, rate);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException)
        {
            playback = null;
        }
    }

    private void PaintMedia()
    {
        if (audio is not { } run)
        {
            if (liveDisplay != null || Environment.TickCount64 >= missingUntil)
                heardDisplay = liveDisplay;
            return;
        }
        var meter = run.Queue.Status;
        double heardFrame = run.IsPaused ? pausedFrame : HeardFrame(run, meter);
        heardDisplay = history.At(heardFrame);
    }

    private double DisplayRate(QueueStatus? meter)
    {
        double mediaRate = heardDisplay?.Rate ?? 0;
        if (!double.IsFinite(mediaRate))
            return 0;
        if (meter is not { } queue)
            return mediaRate;
        return audio?.IsPaused == true || queue.State is QueueState.Starting or QueueState.Refilling
            ? 0 : mediaRate * queue.Rate;
    }

    private static double HeardFrame(AudioRun run, QueueStatus meter) => Math.Max(meter.First,
        meter.Cursor - run.OutputSeconds * VarispeedQueue.SampleRate * Math.Max(0.75, meter.Rate));

    private double pausedFrame;

    private bool IsPlaying => WebPlayer?.Playing ??
        playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
    private bool CanAcceptMediaCommand => !mediaBusy || pendingSeek != null;
    private bool CanControl => playback?.Controls != null && CanAcceptMediaCommand && !loadingSessions;
    private bool FirstSitePlay => MusicSelected && !musicDetected && mediaSession == null;
    private bool CanPlay => FirstSitePlay || WebPlayer != null
        ? !loadingSessions && CanAcceptMediaCommand && !controllingMusic && !wavePending && musicRequest == null &&
          (FirstSitePlay || WebPlayer?.Toggle == true) :
        CanControl && (playback!.Controls.IsPlayPauseToggleEnabled ||
        (IsPlaying ? playback.Controls.IsPauseEnabled : playback.Controls.IsPlayEnabled));
    private bool CanSeek => SeekBlockedReason == null;
    private string? SeekBlockedReason =>
        heardDisplay == null ? "empty" :
        liveDisplay == null ? "waiting" :
        liveDisplay.Value.Track != heardDisplay.Value.Track ? "queued" :
        !CanAcceptMediaCommand || loadingSessions || (WebPlayer == null && !CanControl) ? "waiting" :
        !(WebPlayer?.Seek ?? playback!.Controls.IsPlaybackPositionEnabled) ? "unsupported" :
        heardDisplay.Value.Duration <= 0 ? "duration" : null;

    private long lastPauseAvailable, lastPreviousAvailable, lastNextAvailable;
    private bool holdingPause;

    // GSMTC can drop individual controls or the entire timeline for a few
    // notifications between songs. Hold each button independently; commands
    // and seeking still require live capabilities, even during the grace period.
    private (bool Previous, bool Next) TransportButtons()
    {
        long now = Environment.TickCount64;
        bool changingTrack = readingTitle || metadataPending || liveDisplay?.Track != heardDisplay?.Track;
        int grace = changingTrack ? MediaHistory.GraceMilliseconds : 500;
        bool buffered = audio is { IsPaused: false } && heardDisplay != null && CanAcceptMediaCommand;
        bool Show(bool available, ref long lastAvailable)
        {
            if (!buffered || available)
                lastAvailable = buffered && available ? now : 0;
            else if (lastAvailable != 0 && now - lastAvailable < grace)
                return true;
            else
                lastAvailable = 0;
            return available;
        }
        bool pause = IsPlaying && CanPlay;
        holdingPause = Show(pause, ref lastPauseAvailable) && !pause;
        if (MusicQueueSelected)
            return (CanAcceptMediaCommand && QueueTarget(-1) >= 0, CanAcceptMediaCommand && QueueTarget(1) >= 0);
        if (WebPlayer is { } song)
            return (CanAcceptMediaCommand && song.Previous, CanAcceptMediaCommand && song.Next);
        return (Show(CanControl && playback!.Controls.IsPreviousEnabled, ref lastPreviousAvailable),
            Show(CanControl && playback!.Controls.IsNextEnabled, ref lastNextAvailable));
    }

    private async Task<bool> WebPlayerCommandAsync(string action, double seconds = 0)
    {
        if (WebPlayer is not { } song || musicSite?.CoreWebView2 is not { } core) return false;
        var navigation = musicNavigation;
        double amount = IsYandex && action == "seek" && liveDisplay is { Duration: > 0 } item
            ? Math.Clamp(seconds / item.Duration, 0, 1) * 10000 : seconds;
        string result = await core.ExecuteScriptAsync(TransportScript(song, action, amount));
        if (musicSite?.CoreWebView2 != core || musicNavigation != navigation || WebPlayer == null) return false;
        nextDockCheck = 0;
        if (!readingDock) await ReadMusicDockAsync(core);
        return result == "\"clicked\"";
    }

    private async Task PlayOrPause()
    {
        bool playing = IsPlaying;
        Notice name = playing ? new("Пауза", "Pause") : new("Воспроизведение", "Play");
        if (FirstSitePlay && !playing)
        {
            await StartSitePlayerAsync();
            return;
        }
        if (WebPlayer != null)
        {
            await RunMediaCommand(name, () => WebPlayerCommandAsync(playing ? "pause" : "play"), pause: playing);
            return;
        }
        var controls = playback?.Controls;
        if (controls == null)
            return;
        await MediaCommand(name, session =>
            playing && controls.IsPauseEnabled ? session.TryPauseAsync().AsTask() :
            !playing && controls.IsPlayEnabled ? session.TryPlayAsync().AsTask() :
            session.TryTogglePlayPauseAsync().AsTask(), pause: playing);
    }

    private async Task PauseAudioAsync(AudioRun current, GlobalSystemMediaTransportControlsSession? session,
        string behavior)
    {
        // Freeze at the frame reaching the speakers, including device latency.
        // The source can already be on the next track, even at the same speed.
        pausedFrame = HeardFrame(current, current.Queue.Status);
        current.SetPaused(true);
        pauseObserved = false;
        if (behavior == "reset")
        {
            JumpToLive();
            return;
        }
        if (behavior != "compensate") return;

        ObserveMedia();
        PaintMedia();
        if (heardDisplay is not { Duration: > 0 } heard || liveDisplay?.Track != heard.Track ||
            track != heard.Track || metadataPending || readingTitle ||
            !(WebPlayer?.Seek ?? playback?.Controls.IsPlaybackPositionEnabled == true))
            return;

        // A normal seek obeys the separate skip policy. Here the queue must
        // remain intact until this player accepts the compensating seek.
        var timeline = session?.GetTimelineProperties();
        var target = (timeline?.StartTime ?? TimeSpan.Zero) + TimeSpan.FromSeconds(heard.Position);
        if (session != null && (timeline == null || timeline.EndTime <= timeline.StartTime || target > timeline.EndTime)) return;
        SendState();
        bool accepted = session == null ? await WebPlayerCommandAsync("seek", heard.Position) :
            await session.TryChangePlaybackPositionAsync(SeekTicks(target));
        if (!accepted ||
            IsDisposed || !Equals(session, mediaSession) || !ReferenceEquals(current, audio) ||
            !current.IsPaused || track != heard.Track)
            return;

        JumpToLive(heard);
    }

    // Yandex Music's Media Session handler ignores seekTime == 0.
    private long SeekTicks(TimeSpan target) =>
        MusicSelected && IsYandex && target == TimeSpan.Zero ? TimeSpan.TicksPerMillisecond : target.Ticks;

    private async Task SeekAsync(double progress)
    {
        var player = mediaSession;
        var site = musicSite;
        if ((player == null && WebPlayer == null) || heardDisplay is not { Duration: > 0 } item || liveDisplay?.Track != item.Track)
            return;
        var target = TimeSpan.FromSeconds(item.Duration * progress);
        if (pendingSeek != null)
        {
            pendingSeek.Request(target);
            return;
        }
        // The entire burst is one media command and at most one FIFO reset.
        var burst = pendingSeek = new SeekBurst();
        burst.Request(target);
        try
        {
            await RunMediaCommand(new("Перемотка", "Seek"), () => burst.SendAsync(async position =>
            {
                if (IsDisposed || !Equals(player, mediaSession) || liveDisplay?.Track != item.Track ||
                    heardDisplay?.Track != item.Track)
                    return false;
                var start = player?.GetTimelineProperties()?.StartTime ?? TimeSpan.Zero;
                var queue = audio?.Queue;
                queue?.SetSeeking(true);
                try
                {
                    return player == null ? await WebPlayerCommandAsync("seek", position.TotalSeconds) :
                        await player.TryChangePlaybackPositionAsync(SeekTicks(start + position));
                }
                finally { queue?.SetSeeking(false); }
            }), reposition: true);
        }
        finally
        {
            pendingSeek = null;
        }
        if (!IsDisposed && Equals(player, mediaSession) && (player != null || (site == musicSite && WebPlayer != null)) &&
            burst.FollowUp is { } action)
            await HandleCommandAsync(action, default);
    }

    private Task MediaCommand(Notice name, Func<GlobalSystemMediaTransportControlsSession, Task<bool>> command,
        bool reposition = false, bool? pause = null) => mediaSession is { } session
        ? RunMediaCommand(name, () => command(session), reposition, pause) : Task.CompletedTask;

    private async Task RunMediaCommand(Notice name, Func<Task<bool>> command,
        bool reposition = false, bool? pause = null)
    {
        var session = mediaSession;
        var site = musicSite;
        var navigation = musicNavigation;
        if (mediaBusy || (session == null && WebPlayer == null))
            return;
        var current = audio;
        bool clear = reposition && !keepQueue;
        string pauseBehavior = settings.PauseBehavior;
        error = null;
        mediaBusy = true;
        SendState();
        try
        {
            bool accepted = await command();
            if (IsDisposed || !Equals(session, mediaSession) ||
                (session == null && (site != musicSite || navigation != musicNavigation || WebPlayer == null)))
                return;
            if (!accepted)
                error = new($"Плеер не принял команду «{name.Ru}».", $"The player did not accept “{name.En}”.");
            if (current != null && ReferenceEquals(audio, current))
            {
                if (accepted && pause is { } shouldPause && byProcess && !directMusic)
                {
                    if (shouldPause)
                        await PauseAudioAsync(current, session, pauseBehavior);
                    else
                    {
                        current.SetPaused(false);
                        pauseObserved = false;
                    }
                }
                if ((accepted && clear) || pendingSeek?.ResetRequested == true)
                    JumpToLive();
            }
        }
        catch (Exception ex)
        {
            if (!IsDisposed)
                error = new($"«{name.Ru}»: {ex.Message}", $"“{name.En}”: {ex.Message}");
        }
        finally
        {
            mediaBusy = false;
            if (!IsDisposed)
                PollMedia();
        }
    }

    private void JumpToLive(MediaDisplay? compensated = null)
    {
        // Direct playback has no backlog to skip. Let its short output buffer
        // drain normally across seeks instead of inserting another startup gap.
        if (directMusic) return;
        audio?.JumpToLive();
        if (audio is { IsPaused: true } run)
        {
            long first = run.Queue.Status.First;
            pausedFrame = first;
            // Windows can still report the old position while paused. Pin the
            // new queue origin until playback supplies fresh observations.
            if (compensated is { } item)
                history.Add(first, item.Track, item.Position, item.Duration, 0);
        }
        ObserveMedia();
        PaintMedia();
    }

    private AudioProcess? PlayerProcess
    {
        get
        {
            if (MusicSelected) return null;
            if (byProcess)
                return process;
            return sessions.FirstOrDefault(s => s.Key == selectedSession) is { } choice
                ? MatchProcess(choice) : null;
        }
    }

}
