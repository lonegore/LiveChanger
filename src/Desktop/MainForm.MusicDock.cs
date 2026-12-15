using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record DockState(string Key, string Title, string Artist, string? Cover, string? Source,
        int Mute, int Like, int Dislike, bool Previous, bool Next, bool Toggle, bool Seed,
        bool Playing, bool Queue, int? Volume = null, bool Seek = false, int Shuffle = 0, int Repeat = 0,
        double[]? Clock = null, long TrackId = 0, long AlbumId = 0, MusicCredit[]? Artists = null);

    private DockState? dockState;
    private long nextDockCheck;
    private bool readingDock, controllingMusic, dockPlayRequested;
    private MusicTrack[]? orderedQueue;
    private int queueRepeat;

    private int QueueTarget(int step)
    {
        int next = musicIndex + step;
        if (queueRepeat == 1 && musicQueue.Length > 1) return (next + musicQueue.Length) % musicQueue.Length;
        return next >= 0 && next < musicQueue.Length ? next : -1;
    }

    private void ShuffleQueue()
    {
        var current = musicQueue[musicIndex];
        if (orderedQueue == null)
        {
            orderedQueue = musicQueue;
            musicQueue = [.. orderedQueue];
            (musicQueue[0], musicQueue[musicIndex]) = (current, musicQueue[0]);
            Random.Shared.Shuffle(musicQueue.AsSpan(1));
            musicIndex = 0;
        }
        else
        {
            musicQueue = orderedQueue;
            orderedQueue = null;
            musicIndex = Array.IndexOf(musicQueue, current);
        }
    }

    private void PollMusicDock()
    {
        // A tab switch during startup must not make a saved, paused song
        // look like an empty session when the restore deadline expires.
        if (restoreMusicUntil == 0 && ((!watchingMusic && !MusicSelected) || minimized)) return;
        if (!musicReady || readingDock || musicRequest != null || wavePending ||
            musicSite?.CoreWebView2 is not { } core || Environment.TickCount64 < nextDockCheck) return;
        nextDockCheck = Environment.TickCount64 + 450;
        _ = ReadMusicDockAsync(core);
    }

    private async Task ReadMusicDockAsync(CoreWebView2 core)
    {
        readingDock = true;
        try
        {
            string json = await core.ExecuteScriptAsync("window.liveChangerDock?.()");
            if (musicSite?.CoreWebView2 != core || !musicReady || musicRequest != null || wavePending ||
                json.Length > 12000 || JsonSerializer.Deserialize<DockState>(json, WebJson) is not
                    { Key.Length: <= 2000, Title.Length: <= 240, Artist.Length: <= 240 } state ||
                YandexMusic.IsPageTitle(state.Title, state.Artist)) return;
            bool queued = musicQueue.Length > 0;
            var track = queued && musicQueue[musicIndex].Id == state.TrackId ? musicQueue[musicIndex] : null;
            Uri? customCover = null;
            if (settings.Originals.Info || track?.Standalone == true)
            {
                var corrected = originals.Correct(new MusicTrack(state.TrackId, state.Title, state.Artist, "", 0,
                    state.AlbumId, null) { Artists = state.Artists ?? [] }, settings.Originals.Info);
                customCover = corrected.Thumbnail;
                state = state with { Title = corrected.Title, Artist = corrected.Artist, Artists = corrected.Artists,
                    Cover = customCover?.AbsoluteUri ?? state.Cover };
            }
            var artists = state.Artists is { Length: > 0 } ? state.Artists : track?.Artists;
            // Reuse unchanged credits: a fresh array on every poll would
            // continually replace the buttons under the pointer.
            if (artists != null && dockState?.Artists is { } previous && artists.SequenceEqual(previous))
                artists = previous;
            var clock = state.Clock;
            state = state with
            {
                Clock = null,
                AlbumId = state.AlbumId > 0 ? state.AlbumId : track?.AlbumId ?? 0,
                Artists = artists,
                Volume = state.Volume is >= 0 and <= 100 ? state.Volume : null,
                Queue = queued,
                Previous = queued ? QueueTarget(-1) >= 0 : state.Previous,
                Next = queued ? QueueTarget(1) >= 0 : state.Next,
                Shuffle = !queued ? state.Shuffle : musicQueue.Length < 2 ? 0 : orderedQueue == null ? 1 : 2,
                Repeat = queued ? queueRepeat + 1 : state.Repeat,
                Playing = trackPlaying
            };
            bool coverChanged = dockState?.Cover != state.Cover;
            if (dockState != state)
            {
                dockState = state;
                Send(new { type = "musicDock", song = state });
            }
            if (watchingMusic && clock is [>= 0 and var position, > 0 and <= 86400 and var duration, >= 0 and <= 1.25 and var rate] &&
                position <= duration)
                Send(new { type = "musicClock", state.Key, position, duration, rate });
            else if (watchingMusic) Send(new { type = "musicClock", state.Key, duration = 0 });
            if (coverChanged && customCover != null) _ = DockCoverAsync(customCover.AbsoluteUri, customCover);
            else if (coverChanged && state.Cover is { Length: > 0 and < 320 } cover &&
                cover.All(c => char.IsAsciiLetterOrDigit(c) || c is '/' or '.' or '-' or '_') &&
                !cover.Contains("..", StringComparison.Ordinal))
                _ = DockCoverAsync(cover);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { }
        finally { readingDock = false; }
    }

    private async Task DockCoverAsync(string cover, Uri? original = null)
    {
        var uri = original ?? CoverCatalog.CoverUri($"avatars.yandex.net/get-music-content/{cover}/%%", true, true);
        if (uri == null) return;
        string? image = await YandexMusic.ThumbnailAsync(uri, CancellationToken.None);
        if (image != null && !IsDisposed && dockState?.Cover == cover)
            Send(new { type = "musicDockCover", cover, image });
    }

    // The main player may still be showing the previous song in the capture FIFO.
    private bool CanRateMusic => MusicSelected && liveDisplay?.Track == heardDisplay?.Track &&
        !readingTitle && !metadataPending && !SwitchingMusic;

    private async Task MusicControlAsync(JsonElement value, bool fromPlayer = false)
    {
        if (!value.TryGetProperty("action", out var action) || action.ValueKind != JsonValueKind.String ||
            !value.TryGetProperty("key", out var key) || key.ValueKind != JsonValueKind.String ||
            dockState is not { } song || song.Key != key.GetString() || wavePending ||
            musicRequest != null || !musicReady || musicSite?.CoreWebView2 is not { } core) return;
        string? command = action.GetString();
        if (fromPlayer && (!MusicSelected || command is not ("like" or "dislike" or "volume" or "mute" or "shuffle" or "repeat") ||
            (command is "like" or "dislike" && !CanRateMusic))) return;
        if (command is "volume" or "seek")
        {
            if (!value.TryGetProperty("amount", out var amount) || amount.ValueKind != JsonValueKind.Number ||
                !amount.TryGetInt32(out int level) || level < 0 || level > (command == "volume" ? 100 : 10000)) return;
            var captured = audio;
            try
            {
                string result = await core.ExecuteScriptAsync(
                    $"window.liveChangerDock?.('{command}',{JsonSerializer.Serialize(song.Key)},{level})");
                if (musicSite?.CoreWebView2 != core || dockState?.Key != song.Key || musicRequest != null) return;
                if (result != "\"clicked\"") Send(new { type = "musicNotice" });
                else if (command == "seek" && !keepQueue && byProcess && !manualSource && selectedSession == MusicKey &&
                         captured != null && captured == audio) JumpToLive();
                nextDockCheck = 0;
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            return;
        }
        if (controllingMusic || command is not ("toggle" or "previous" or "next" or "mute" or "like" or "dislike" or
            "reset" or "seed" or "shuffle" or "repeat")) return;
        if (musicQueue.Length > 0 && command is "shuffle" or "repeat")
        {
            if (command == "repeat") queueRepeat = (queueRepeat + 1) % 3;
            else if (musicQueue.Length > 1) ShuffleQueue();
            nextDockCheck = 0;
            PollMusicDock();
            return;
        }
        if (musicQueue.Length > 0 && command is "previous" or "next" or "toggle")
        {
            int target = QueueTarget(command == "previous" ? -1 : command == "next" ? 1 : 0);
            if (target >= 0 && target < musicQueue.Length)
                await PlayMusicAsync(musicQueue, target, toggle: command == "toggle");
            return;
        }
        if (command == "toggle" && waveActive)
        {
            await ToggleWaveAsync();
            return;
        }

        controllingMusic = true;
        dockPlayRequested = command is "seed" or "reset" or "next" or "previous" ||
            (command == "toggle" && !song.Playing);
        LayoutMusicSite();
        try
        {
            Task<string> Click(string name) =>
                core.ExecuteScriptAsync($"window.liveChangerDock?.('{name}',{JsonSerializer.Serialize(song.Key)})");
            string result = await Click(command);
            if (command == "seed" && result == "\"clicked\"")
            {
                for (int i = 0; i < 15; i++)
                {
                    await Task.Delay(100);
                    if (musicSite?.CoreWebView2 != core || musicRequest != null || wavePending) return;
                    result = await Click("chooseSeed");
                    if (result != "\"waiting\"") break;
                }
            }
            if (musicSite?.CoreWebView2 != core || musicRequest != null || wavePending) return;
            if (result != "\"clicked\"")
            {
                Send(new { type = "musicNotice", subscription = result == "\"subscription\"" });
                return;
            }
            if (command is "like" or "dislike" or "seed" or "reset")
            {
                if (command is "like" or "dislike" && favorites != null) favorites.Dirty = true;
                // Never infer a track-based Vibe from the song that was playing.
                // Wait for Yandex to display the actual reset chip or a login prompt.
                for (int i = 0; i < 32; i++)
                {
                    await Task.Delay(160);
                    if (musicSite?.CoreWebView2 != core || musicRequest != null || wavePending) return;
                    string status = await core.ExecuteScriptAsync("window.liveChangerFeedback?.()");
                    if (status == "\"login\"")
                    {
                        Send(new { type = "musicNotice", login = true });
                        return;
                    }
                    if (command is "like" or "dislike" && i >= 3) return;
                    if ((command == "reset" && status == "\"plain\"") || (command == "seed" && status == "\"seeded\""))
                    {
                        musicQueue = [];
                        waveActive = true;
                        ReportWave();
                        return;
                    }
                }
                Send(new { type = "musicNotice" });
            }
            else if (command == "mute")
            {
                // The next task on the page sees the updated mute button.
                // Refresh the speaker and slider together before replying.
                if (!readingDock) await ReadMusicDockAsync(core);
            }
            else await Task.Delay(300);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException)
        {
            if (musicSite?.CoreWebView2 == core) Send(new { type = "musicNotice" });
        }
        finally
        {
            controllingMusic = dockPlayRequested = false;
            nextDockCheck = nextTrackCheck = 0;
            LayoutMusicSite();
        }
    }
}
