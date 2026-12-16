using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record DockState(string Key, string Title, string Artist, string? Cover, string? Source,
        int Mute, int Like, int Dislike, bool Previous, bool Next, bool Toggle, bool Seed,
        bool Playing, bool Queue, double? Volume = null, bool Seek = false, int Shuffle = 0, int Repeat = 0,
        double[]? Clock = null, long TrackId = 0, long AlbumId = 0, MusicCredit[]? Artists = null,
        string? ArtworkTitle = null, string? ArtworkArtist = null, bool? HasArtwork = null, bool NeedsModes = false);

    private DockState? dockState;
    private long nextDockCheck;
    private bool readingDock, controllingMusic, dockPlayRequested;
    private bool preparingVolume;
    private bool preparingModes;
    private MusicTrack[]? orderedQueue;
    private int queueRepeat;
    private int queueRequest;
    private bool readingQueue;
    private CancellationTokenSource? queueCovers;
    private sealed record QueueRow(string Title, string Artist, string? Cover = null, long TrackId = 0,
        int Like = 0, bool Remove = false, bool Play = false);
    private sealed record QueueEdit(int Id, int Index, string Action, bool? Liked);
    private (int Id, bool Catalog, QueueRow[] Rows)? displayedQueue;
    private readonly HashSet<long> omittedFavorites = [];

    private async Task ChangeUpNextAsync(JsonElement value)
    {
        if (value.Deserialize<QueueEdit>(WebJson) is not { Id: > 0, Index: >= 0, Action: "play" or "like" or "remove" } edit)
            return;
        if (VkMusic || readingQueue || !MusicSelected || SwitchingMusic || pendingSeek != null ||
            displayedQueue is not { } page || page.Id != edit.Id || page.Catalog != MusicQueueSelected ||
            edit.Index >= page.Rows.Length)
        {
            Send(new { type = "queueFailed", edit.Id });
            return;
        }
        var row = page.Rows[edit.Index];
        if (!page.Catalog)
        {
            await ReadUpNextAsync(edit.Id, edit, row);
            return;
        }
        int target = QueueTarget(edit.Index + 1);
        if (target < 0 || target == musicIndex || musicQueue[target].Id != row.TrackId)
        {
            Send(new { type = "queueFailed", edit.Id });
            return;
        }
        var track = musicQueue[target];
        switch (edit.Action)
        {
            case "play":
                Send(new { type = "queuePlayed", edit.Id });
                await PlayMusicAsync(musicQueue, target);
                break;
            case "like" when !track.Standalone && edit.Liked != null:
                var pick = new LikeRequest(searchSerial, target, edit.Liked, false);
                lastLike = SetLikeAsync(lastLike, pick, track.Id, track.Link);
                await lastLike;
                break;
            case "remove":
                // The queue may share its array with the collection. Edit a
                // copy and keep the unshuffled order in sync with this one.
                musicQueue = [.. musicQueue.AsSpan(0, target), .. musicQueue.AsSpan(target + 1)];
                if (target < musicIndex) musicIndex--;
                if (orderedQueue != null && Array.IndexOf(orderedQueue, track) is >= 0 and var original)
                    orderedQueue = [.. orderedQueue.AsSpan(0, original), .. orderedQueue.AsSpan(original + 1)];
                if (queueFavorites) omittedFavorites.Add(track.Id);
                nextDockCheck = nextTrackCheck = 0;
                await ReadUpNextAsync(edit.Id, edit);
                break;
            default:
                Send(new { type = "queueFailed", edit.Id });
                break;
        }
    }

    private async Task ReadUpNextAsync(int id, QueueEdit? edit = null, QueueRow? expected = null)
    {
        queueRequest = id;
        displayedQueue = null;
        queueCovers?.Cancel();
        if (readingQueue || id == 0) return;
        // Serialize reads: a quick skip or a second click must not restore
        // the previous fullscreen mode in the middle of the next request.
        readingQueue = true;
        try
        {
            while (queueRequest != 0 && !IsDisposed)
            {
                id = queueRequest;
                if (edit?.Id != id) edit = null;
                QueueRow[]? rows = null;
                Uri?[]? covers = null;
                bool catalog = MusicQueueSelected;
                if (catalog)
                {
                    var tracks = musicQueue.Skip(musicIndex + 1);
                    if (queueRepeat == 1) tracks = tracks.Concat(musicQueue.Take(musicIndex));
                    var upcoming = tracks.Take(50).ToArray();
                    rows = upcoming.Select(t => new QueueRow(t.Title, t.Artist, TrackId: t.Id,
                        Like: t.Standalone ? 0 : 1, Remove: true, Play: true)).ToArray();
                    covers = upcoming.Select(t => t.Thumbnail).ToArray();
                }
                else if (MusicSelected && musicReady && musicSite?.CoreWebView2 is { } core)
                {
                    rows = await ReadSiteQueueAsync(core, id, edit, expected);
                    covers = rows?.Select(row => MusicThumbnail(row.Cover)).ToArray();
                }
                if (id != queueRequest) continue;
                queueRequest = 0;
                if (edit != null && rows == null)
                {
                    Send(new { type = "queueFailed", id });
                    continue;
                }
                if (edit?.Action == "play")
                {
                    Send(new { type = "queuePlayed", id });
                    continue;
                }
                if (rows != null) displayedQueue = (id, catalog, rows);
                Send(new { type = "upNext", id, rows, catalog, edit,
                    queueIndex = catalog ? musicIndex : -1, queueSize = catalog ? musicQueue.Length : 0 });
                if (covers is { Length: > 0 }) _ = ShowQueueCoversAsync(id, covers);
            }
        }
        finally
        {
            readingQueue = false;
            LayoutMusicSite();
        }
    }

    private async Task ShowQueueCoversAsync(int id, Uri?[] covers)
    {
        using var request = new CancellationTokenSource();
        queueCovers = request;
        try
        {
            await ShowCoverGroupsAsync(covers.Select((uri, index) => (uri, (long)index)),
                (indices, image) => Send(new { type = "upNextCover", id, indices, image }), request.Token);
        }
        catch (OperationCanceledException) when (request.IsCancellationRequested) { }
        finally
        {
            if (queueCovers == request) queueCovers = null;
        }
    }

    private async Task<QueueRow[]?> ReadSiteQueueAsync(CoreWebView2 core, int id, QueueEdit? edit, QueueRow? expected)
    {
        var navigation = musicNavigation;
        var captured = audio;
        string payload = edit == null ? "null" :
            JsonSerializer.Serialize(new { edit.Action, edit.Index, edit.Liked, expected }, WebJson);
        bool play = edit?.Action == "play";
        if (play) queuePlayRequested = true;
        try
        {
            LayoutMusicSite();
            for (int i = 0; i < 32; i++)
            {
                await Task.Delay(75);
                if (queueRequest != id || !MusicSelected || minimized || musicSite?.CoreWebView2 != core ||
                    !musicReady || navigation != musicNavigation || MusicQueueSelected) break;
                if (!musicBounds.IsEmpty || SwitchingMusic) continue;
                string json = await core.ExecuteScriptAsync($"window.liveChangerQueue?.(true,false,{payload})");
                if (json == "null") continue;
                if (json.Length > 160000 || !json.StartsWith('[')) break;
                var rows = JsonSerializer.Deserialize<QueueRow[]>(json, WebJson);
                if (rows is { Length: <= 50 } && rows.All(r => r is { Title.Length: > 0 and <= 240, Artist.Length: <= 240 }))
                {
                    if (play)
                    {
                        nextDockCheck = nextTrackCheck = 0;
                        if (!keepQueue && byProcess && MusicSelected && captured != null && captured == audio) JumpToLive();
                    }
                    if (edit?.Action == "like")
                    {
                        if (favorites != null) favorites.Dirty = true;
                        if (expected is { TrackId: > 0 })
                            Send(new { type = "musicLike", id = expected.TrackId, edit.Liked, confirmed = true });
                    }
                    return rows;
                }
                break;
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { }
        finally
        {
            if (play) queuePlayRequested = false;
            try
            {
                for (int i = 0; i <= 12 && musicSite?.CoreWebView2 == core && navigation == musicNavigation; i++)
                {
                    bool stop = i == 12 || minimized;
                    string script = stop ? "window.liveChangerQueue?.(false,true)" : "window.liveChangerQueue?.(false)";
                    if (await core.ExecuteScriptAsync(script) != "false" || stop) break;
                    await Task.Delay(60);
                }
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
        }
        return null;
    }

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

    // At phone widths Music unmounts the volume slider. Give the hidden
    // desktop layout a chance to mount it without toggling mute or playback.
    private async Task PrepareMusicVolumeAsync()
    {
        if (VkMusic || preparingVolume || !musicReady || !MusicSelected || minimized || !musicBounds.IsEmpty ||
            musicSite?.CoreWebView2 is not { } core) return;
        preparingVolume = true;
        try
        {
            LayoutMusicSite();
            SendState();
            for (int i = 0; i < 6; i++)
            {
                await Task.Delay(i == 0 ? 50 : 100);
                if (musicSite?.CoreWebView2 != core || !musicReady || !MusicSelected || minimized ||
                    !musicBounds.IsEmpty || musicRequest != null || wavePending) break;
                if (!readingDock) await ReadMusicDockAsync(core);
                if (dockState?.Volume != null) break;
            }
        }
        finally
        {
            preparingVolume = false;
            LayoutMusicSite();
            SendState();
        }
    }

    // The Vibe menu is only inspected offscreen. Let the site mount its
    // items, then wait for a click to be reflected before closing our menu.
    private async Task<string> UseVibeModesAsync(CoreWebView2 core, string key, string command)
    {
        if (preparingModes || !musicBounds.IsEmpty || minimized || readingQueue) return "\"unavailable\"";
        preparingModes = true;
        try
        {
            LayoutMusicSite();
            string script = $"window.liveChangerDock?.('{command}',{JsonSerializer.Serialize(key)})";
            for (int i = 0; i < 24; i++)
            {
                if (i > 0) await Task.Delay(50);
                if (musicSite?.CoreWebView2 != core || !musicReady || !musicBounds.IsEmpty || minimized ||
                    musicRequest != null || wavePending || readingQueue || !MusicSelected) break;
                string result = await core.ExecuteScriptAsync(script);
                if (result != "\"waiting\"") return result;
            }
            return "\"unavailable\"";
        }
        finally
        {
            try
            {
                if (musicSite?.CoreWebView2 == core) await core.ExecuteScriptAsync("window.liveChangerFinishModes?.()");
            }
            finally
            {
                preparingModes = false;
                LayoutMusicSite();
            }
        }
    }

    private async Task ReadMusicDockAsync(CoreWebView2 core)
    {
        readingDock = true;
        try
        {
            async Task<DockState?> SnapshotAsync()
            {
                string json = await core.ExecuteScriptAsync("window.liveChangerDock?.()");
                if (musicSite?.CoreWebView2 != core || !musicReady || musicRequest != null || wavePending ||
                    json.Length > 12000) return null;
                return JsonSerializer.Deserialize<DockState>(json, WebJson) is
                    { Key.Length: <= 2000, Title.Length: <= 240, Artist.Length: <= 240 } snapshot ? snapshot : null;
            }
            if (await SnapshotAsync() is not { } state) return;
            if (VkMusic)
            {
                if (MusicSelected && state is { Key: "vk", HasArtwork: { } hasArtwork })
                    track?.SetPlayerArtworkAvailable(state.Title, state.Artist, hasArtwork);
                if (state.Key == "vk" && state.Volume is >= 0 and <= 100 && state.Mute is 1 or 2)
                    dockState = state;
                return;
            }
            if (YandexMusic.IsPageTitle(state.Title, state.Artist)) return;
            if (state.NeedsModes && musicQueue.Length == 0 && !controllingMusic && MusicSelected && musicBounds.IsEmpty &&
                !minimized && !readingQueue && !preparingModes && restoreMusicUntil == 0)
            {
                await UseVibeModesAsync(core, state.Key, "modes");
                if (musicSite?.CoreWebView2 != core || !musicReady || musicRequest != null || wavePending) return;
                if (await SnapshotAsync() is not { } updated || updated.Key != state.Key) return;
                state = updated;
            }
            bool queued = musicQueue.Length > 0;
            if (MusicSelected && settings.OnlineArtwork && state.Cover is { } key &&
                state.ArtworkTitle is { } title && state.ArtworkArtist is { } artist)
                track?.RememberPlayerCover(title, artist, key);
            var queuedTrack = queued && musicQueue[musicIndex].Id == state.TrackId ? musicQueue[musicIndex] : null;
            Uri? customCover = null;
            if (settings.Originals.Info || queuedTrack?.Standalone == true)
            {
                var corrected = originals.Correct(new MusicTrack(state.TrackId, state.Title, state.Artist, "", 0,
                    state.AlbumId, null) { Artists = state.Artists ?? [] }, settings.Originals.Info);
                customCover = corrected.Thumbnail;
                state = state with { Title = corrected.Title, Artist = corrected.Artist, Artists = corrected.Artists,
                    Cover = customCover?.AbsoluteUri ?? state.Cover };
            }
            var artists = state.Artists is { Length: > 0 } ? state.Artists : queuedTrack?.Artists;
            // Reuse unchanged credits: a fresh array on every poll would
            // continually replace the buttons under the pointer.
            if (artists != null && dockState?.Artists is { } previous && artists.SequenceEqual(previous))
                artists = previous;
            var clock = state.Clock;
            state = state with
            {
                Clock = null,
                AlbumId = state.AlbumId > 0 ? state.AlbumId : queuedTrack?.AlbumId ?? 0,
                ArtworkTitle = null,
                ArtworkArtist = null,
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
            else if (coverChanged && state.Cover is { } cover && MusicThumbnail(cover) is { } uri)
                _ = DockCoverAsync(cover, uri);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { }
        finally { readingDock = false; }
    }

    private static Uri? MusicThumbnail(string? cover) => CoverCatalog.PlayerCoverUri(cover, thumbnail: true);

    private async Task DockCoverAsync(string cover, Uri uri)
    {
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
        if (VkMusic && command is not ("volume" or "mute" or "shuffle" or "repeat")) return;
        if (fromPlayer && (!MusicSelected || command is not ("like" or "dislike" or "volume" or "mute" or "shuffle" or "repeat") ||
            (command is "like" or "dislike" && !CanRateMusic))) return;
        if (command is "volume" or "seek")
        {
            if (!value.TryGetProperty("amount", out var amount) || amount.ValueKind != JsonValueKind.Number ||
                !amount.TryGetDouble(out double level) || !double.IsFinite(level) ||
                level < 0 || level > (command == "volume" ? 100 : 10000)) return;
            level = Math.Round(level, command == "volume" && level < 1 ? 1 : 0);
            var captured = audio;
            try
            {
                string result = await core.ExecuteScriptAsync(
                    $"window.liveChangerDock?.('{command}',{JsonSerializer.Serialize(song.Key)},{JsonSerializer.Serialize(level)})");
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
            string result = !VkMusic && command is "shuffle" or "repeat"
                ? await UseVibeModesAsync(core, song.Key, command)
                : await Click(command);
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
            else if (command is "mute" or "shuffle" or "repeat" || VkMusic)
            {
                // Read the site's actual switch state on the next browser task.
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
