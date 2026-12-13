using System.Runtime.InteropServices;
using Windows.Media;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private readonly MediaHistory history = new();
    private GlobalSystemMediaTransportControlsSession? mediaSession;
    private GlobalSystemMediaTransportControlsSessionPlaybackInfo? playback;
    private TrackInfo? track;
    private MediaDisplay? liveDisplay, heardDisplay;
    private DateTimeOffset lastTimelineUpdate;
    private DateTimeOffset timelineBeforeTrack;
    private DateTimeOffset frozenAt;
    private double frozenPosition;
    private bool metadataPending, metadataReading;
    private bool pauseObserved;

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

    private void BindMedia()
    {
        if (loadingSessions)
            return;
        var selected = sessions.FirstOrDefault(item => item.Key == selectedSession)?.Session;
        if (!Equals(mediaSession, selected))
        {
            DetachMedia();
            if (audio is { IsPaused: true } current)
                current.SetPaused(false);
            mediaSession = selected;
            playback = null;
            track = null;
            liveDisplay = null;
            history.Clear();
            lastTimelineUpdate = timelineBeforeTrack = frozenAt = default;
            pauseObserved = false;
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
    }

    private void UnbindMedia()
    {
        if (mediaManager != null)
            mediaManager.SessionsChanged -= MediaSessionsChanged;
        DetachMedia();
    }

    private void PollMedia()
    {
        if (metadataPending && !metadataReading && mediaSession is { } session)
            _ = ReadTrackAsync(session);
        ObserveMedia();
        PaintMedia();
    }

    private async Task ReadTrackAsync(GlobalSystemMediaTransportControlsSession session)
    {
        metadataPending = false;
        metadataReading = true;
        var observedRun = audio;
        long observedFrame = observedRun?.Queue.Status.Written ?? 0;
        try
        {
            var info = await session.TryGetMediaPropertiesAsync();
            if (IsDisposed || !Equals(session, mediaSession) || info == null)
                return;
            if (track is { } old && old.Title == info.Title && old.Artist == info.Artist && old.Album == info.AlbumTitle)
                return;
            if (track != null)
                timelineBeforeTrack = lastTimelineUpdate;
            var current = new TrackInfo(info.Title, info.Artist, info.AlbumTitle);
            track = current;
            frozenAt = default;
            ObserveMedia(ReferenceEquals(audio, observedRun) ? observedFrame : null);
            PaintMedia();
            if (info.Thumbnail != null)
            {
                using var thumbnail = await info.Thumbnail.OpenReadAsync();
                if (thumbnail.Size is > 0 and <= 16_000_000 && !IsDisposed)
                {
                    using var stream = thumbnail.AsStreamForRead();
                    using var picture = Image.FromStream(stream);
                    current.Artwork = TrackArtwork.Encode(picture, session.SourceAppUserModelId);
                    PaintMedia();
                }
            }
        }
        catch (Exception ex) when (ex is ExternalException or InvalidOperationException or ArgumentException or IOException)
        {
            // Metadata and artwork are optional; the session may also have closed.
        }
        finally { metadataReading = false; }
    }

    private void ObserveMedia(long? frame = null)
    {
        if (mediaSession is not { } session)
            return;
        try
        {
            bool wasPlaying = playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            playback = session.GetPlaybackInfo();
            bool playing = playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
            if (!mediaBusy && audio is { IsPaused: true } current)
            {
                if (playback?.PlaybackStatus is GlobalSystemMediaTransportControlsSessionPlaybackStatus.Paused or
                    GlobalSystemMediaTransportControlsSessionPlaybackStatus.Stopped)
                    pauseObserved = true;
                if (pauseObserved && playing)
                {
                    current.SetPaused(false);
                    pauseObserved = false;
                }
            }

            if (track is { } currentTrack)
            {
                var timeline = session.GetTimelineProperties();
                double rate = playing ? playback?.PlaybackRate ?? 1 : 0;
                double duration = 0, position = 0;
                if (timeline != null && timeline.LastUpdatedTime > timelineBeforeTrack)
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

    private bool IsPlaying => playback?.PlaybackStatus == GlobalSystemMediaTransportControlsSessionPlaybackStatus.Playing;
    private bool CanControl => playback?.Controls != null && !mediaBusy && !loadingSessions;
    private bool CanPlay => CanControl && (playback!.Controls.IsPlayPauseToggleEnabled ||
        (IsPlaying ? playback.Controls.IsPauseEnabled : playback.Controls.IsPlayEnabled));
    private bool CanSeek => CanControl && playback!.Controls.IsPlaybackPositionEnabled &&
        heardDisplay?.Duration > 0 && liveDisplay?.Track == heardDisplay?.Track;

    private async Task PlayOrPause()
    {
        bool playing = IsPlaying;
        var controls = playback?.Controls;
        if (controls == null)
            return;
        await MediaCommand(playing ? new("Пауза", "Pause") : new("Воспроизведение", "Play"), session =>
            playing && controls.IsPauseEnabled ? session.TryPauseAsync().AsTask() :
            !playing && controls.IsPlayEnabled ? session.TryPlayAsync().AsTask() :
            session.TryTogglePlayPauseAsync().AsTask(), pause: playing);
    }

    private async Task SeekAsync(double progress)
    {
        if (mediaSession == null || heardDisplay is not { Duration: > 0 } item || liveDisplay?.Track != item.Track)
            return;
        double position = item.Duration * progress;
        await MediaCommand(new("Перемотка", "Seek"), s => s.TryChangePlaybackPositionAsync(
            ((s.GetTimelineProperties()?.StartTime ?? TimeSpan.Zero) + TimeSpan.FromSeconds(position)).Ticks).AsTask(), true);
    }

    private async Task MediaCommand(Notice name, Func<GlobalSystemMediaTransportControlsSession, Task<bool>> command,
        bool reposition = false, bool? pause = null)
    {
        if (mediaBusy || mediaSession is not { } session)
            return;
        var current = audio;
        bool clear = reposition && !keepQueue;
        error = null;
        mediaBusy = true;
        SendState();
        try
        {
            bool accepted = await command(session);
            if (IsDisposed || !Equals(session, mediaSession))
                return;
            if (!accepted)
            {
                error = new($"Плеер не принял команду «{name.Ru}».", $"The player did not accept “{name.En}”.");
                return;
            }
            if (current != null && ReferenceEquals(audio, current))
            {
                if (pause is { } shouldPause && byProcess)
                {
                    if (shouldPause)
                        pausedFrame = HeardFrame(current, current.Queue.Status);
                    current.SetPaused(shouldPause);
                    pauseObserved = false;
                }
                if (clear)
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

    private void JumpToLive()
    {
        audio?.JumpToLive();
        if (audio is { IsPaused: true } run)
            pausedFrame = run.Queue.Status.First;
        ObserveMedia();
        PaintMedia();
    }

    private AudioProcess? PlayerProcess
    {
        get
        {
            if (byProcess)
                return process;
            if (mediaSession is not { } session)
                return null;
            var matches = processes
                .Where(p => p.MatchesMediaSession(session.SourceAppUserModelId)).Take(2).ToArray();
            return matches.Length == 1 ? matches[0] : null;
        }
    }

}
