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
        string? ArtworkTitle = null, string? ArtworkArtist = null, bool? HasArtwork = null, bool NeedsModes = false,
        bool NeedsBuffer = false, bool LoginRequired = false, string? Identity = null, bool Mix = false,
        bool NeedsTrack = false, bool SpeedRejected = false, bool NeedsLike = false, bool SiteLyricsOpen = false,
        string[]? MediaCredits = null);

    private DockState? dockState;
    private long nextDockCheck;
    private Task<bool>? dockRead;
    private bool readingDock => dockRead is { IsCompleted: false };
    private bool controllingMusic, dockPlayRequested;
    private bool preparingVolume;
    private bool preparingMenu;
    private MusicTrack[]? orderedQueue;
    private int queueRepeat;
    private int queueRequest;
    private bool readingQueue;
    private CancellationTokenSource? queueCovers;
    private sealed record QueueRow(string Title, string Artist, string? Cover = null, long TrackId = 0,
        int Like = 0, bool Remove = false, bool Play = false, string? Identity = null);
    private sealed record QueueEdit(int Id, int Index, string Action, bool? Liked, bool? Enabled);
    private sealed record QueueSnapshot(QueueRow[] Rows, bool? Station = null);
    private (int Id, bool Catalog, QueueSnapshot Snapshot)? displayedQueue;
    private readonly HashSet<long> omittedFavorites = [];

    private async Task ChangeUpNextAsync(JsonElement value)
    {
        if (value.Deserialize<QueueEdit>(WebJson) is not { Id: > 0, Index: >= 0, Action: "play" or "like" or "remove" or "station" } edit)
            return;
        bool station = edit.Action == "station";
        if (readingQueue || !MusicSelected || SwitchingMusic || pendingSeek != null ||
            displayedQueue is not { } page || page.Id != edit.Id || page.Catalog != MusicQueueSelected ||
            (station ? provider != MusicProvider.SoundCloud || page.Snapshot.Station == null || edit.Enabled == null
                     : edit.Index >= page.Snapshot.Rows.Length))
        {
            Send(new { type = "queueFailed", edit.Id });
            return;
        }
        if (station)
        {
            await ReadUpNextAsync(edit.Id, edit);
            return;
        }
        var row = page.Snapshot.Rows[edit.Index];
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
                QueueSnapshot? snapshot = null;
                Uri?[]? covers = null;
                bool catalog = MusicQueueSelected;
                if (catalog)
                {
                    var tracks = musicQueue.Skip(musicIndex + 1);
                    if (queueRepeat == 1) tracks = tracks.Concat(musicQueue.Take(musicIndex));
                    var upcoming = tracks.Take(50).ToArray();
                    snapshot = new(upcoming.Select(t => new QueueRow(t.Title, t.Artist, TrackId: t.Id,
                        Like: t.Standalone ? 0 : 1, Remove: true, Play: true)).ToArray());
                    covers = upcoming.Select(t => t.Thumbnail).ToArray();
                }
                else if (MusicSelected && musicReady && musicSite?.CoreWebView2 is { } core)
                {
                    snapshot = await ReadSiteQueueAsync(core, id, edit, expected);
                    covers = snapshot?.Rows.Select(row => IsYandex ? MusicThumbnail(row.Cover) :
                        IsSpotify ? CoverCatalog.SpotifyCoverUri(row.Cover, thumbnail: true) :
                        VkMusic ? null : CoverCatalog.SoundCloudCoverUri(row.Cover)).ToArray();
                }
                if (id != queueRequest) continue;
                queueRequest = 0;
                if (edit != null && snapshot == null)
                {
                    Send(new { type = "queueFailed", id });
                    continue;
                }
                if (edit?.Action == "play")
                {
                    Send(new { type = "queuePlayed", id });
                    continue;
                }
                if (snapshot != null) displayedQueue = (id, catalog, snapshot);
                Send(new { type = "upNext", id, rows = snapshot?.Rows, station = snapshot?.Station, catalog, edit,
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
            using var client = provider == MusicProvider.SoundCloud ? CoverCatalog.CreateClient(soundCloudProxy) : null;
            await ShowCoverGroupsAsync(covers.Select((uri, index) => (uri, (long)index)),
                (indices, image) => Send(new { type = "upNextCover", id, indices, image }), request.Token, client);
        }
        catch (OperationCanceledException) when (request.IsCancellationRequested) { }
        finally
        {
            if (queueCovers == request) queueCovers = null;
        }
    }

    private async Task<QueueSnapshot?> ReadSiteQueueAsync(CoreWebView2 core, int id, QueueEdit? edit, QueueRow? expected)
    {
        var navigation = musicNavigation;
        var captured = audio;
        string payload = edit == null ? "null" :
            JsonSerializer.Serialize(new { edit.Action, edit.Index, edit.Liked, edit.Enabled, expected }, WebJson);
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
                if (json.Length > (IsSpotify ? 640000 : 160000) || musicSite?.CoreWebView2 != core || navigation != musicNavigation ||
                    queueRequest != id || !MusicSelected) break;
                var snapshot = json.StartsWith('[') && JsonSerializer.Deserialize<QueueRow[]>(json, WebJson) is { } list
                    ? new QueueSnapshot(list) : json.StartsWith('{') ? JsonSerializer.Deserialize<QueueSnapshot>(json, WebJson) : null;
                if (snapshot?.Rows is { } rows && rows.Length <= (IsSpotify ? 200 : 50) && rows.All(r => r is
                    { Title.Length: > 0 and <= 240, Artist.Length: <= 240, Identity: null or { Length: <= 600 } }))
                {
                    if (play)
                    {
                        nextDockCheck = nextTrackCheck = 0;
                        if (!keepQueue && byProcess && MusicSelected && captured != null && captured == audio) JumpToLive();
                    }
                    if (IsYandex && edit?.Action == "like")
                    {
                        if (favorites != null) favorites.Dirty = true;
                        if (expected is { TrackId: > 0 })
                            Send(new { type = "musicLike", id = expected.TrackId, edit.Liked, confirmed = true });
                    }
                    return snapshot;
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
        bool monitorBuffer = (provider == MusicProvider.SoundCloud || IsSpotify) && musicDetected;
        // Without a Windows media session the dock is also the FIFO's track clock.
        bool needClock = MusicSelected && (settings.DiscordPresence || pendingStart != null || (mediaSession == null && audio != null));
        if (restoreMusicUntil == 0 && !monitorBuffer && ((!watchingMusic && !MusicSelected) ||
            (UiHidden && !needClock))) return;
        if (!musicReady || readingDock || musicRequest != null || wavePending ||
            musicSite?.CoreWebView2 is not { } core || Environment.TickCount64 < nextDockCheck) return;
        if (IsSpotify && !provider.IsPlayer(core.Source)) return;
        nextDockCheck = Environment.TickCount64 + (UiHidden && monitorBuffer && dockState?.Playing != true ? 1500 : 450);
        _ = ReadMusicDockAsync(core);
    }

    // At phone widths Music unmounts the volume slider. Give the hidden
    // desktop layout a chance to mount it without toggling mute or playback.
    private async Task PrepareMusicVolumeAsync()
    {
        if (!IsYandex || preparingVolume || !musicReady || !MusicSelected || (!minimized && !musicBounds.IsEmpty) ||
            musicSite?.CoreWebView2 is not { } core) return;
        preparingVolume = true;
        try
        {
            LayoutMusicSite();
            SendState();
            for (int i = 0; i < 6; i++)
            {
                await Task.Delay(i == 0 ? 50 : 100);
                if (musicSite?.CoreWebView2 != core || !musicReady || !MusicSelected ||
                    (!minimized && !musicBounds.IsEmpty) || musicRequest != null || wavePending) break;
                await ReadMusicDockAsync(core);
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

    private Task<string> UseVibeModesAsync(CoreWebView2 core, string key, string command) =>
        UseSiteMenuAsync(core, $"window.liveChangerDock?.('{command}',{JsonSerializer.Serialize(key)})",
            "window.liveChangerFinishModes?.()", 24, 50);

    // Let the site mount its menu offscreen. Only close menus opened by this request.
    private async Task<string> UseSiteMenuAsync(CoreWebView2 core, string script, string finish, int attempts, int interval)
    {
        if (preparingMenu || !musicBounds.IsEmpty || minimized || readingQueue) return "\"unavailable\"";
        var navigation = musicNavigation;
        preparingMenu = true;
        try
        {
            LayoutMusicSite();
            for (int i = 0; i < attempts; i++)
            {
                if (i > 0) await Task.Delay(interval);
                if (musicSite?.CoreWebView2 != core || !musicReady || !musicBounds.IsEmpty || minimized ||
                    musicRequest != null || wavePending || readingQueue || !MusicSelected || musicNavigation != navigation) break;
                string result = await core.ExecuteScriptAsync(script);
                if (result != "\"waiting\"") return result;
            }
            return "\"unavailable\"";
        }
        finally
        {
            try
            {
                if (musicSite?.CoreWebView2 == core && musicNavigation == navigation) await core.ExecuteScriptAsync(finish);
            }
            finally
            {
                preparingMenu = false;
                LayoutMusicSite();
            }
        }
    }

    private static string TransportScript(DockState song, string action, double amount = 0)
    {
        string args = JsonSerializer.Serialize(new object?[] { action, song.Key, amount, song.Title, song.Artist, song.Identity });
        return $"window.liveChangerDock?.(...{args})";
    }

    // On first use Windows has no transport session yet. Keep the site awake
    // offscreen until its own Play control and audio are ready.
    private async Task StartSitePlayerAsync()
    {
        var service = provider;
        var expected = dockState is { Title.Length: > 0 } ? dockState : null;
        controllingMusic = dockPlayRequested = true;
        error = null;
        SendState();
        try
        {
            if (musicSite == null)
            {
                Send(new { type = "musicSiteOpening", service = service.Service });
                await MusicSiteAsync(IsYandex ? "home" : service.Service, -1);
            }
            if (musicSite is not { } site || provider != service) return;
            LayoutMusicSite();
            bool clicked = false;
            ulong navigation = 0;
            long guestUntil = 0;
            long emptySince = 0;
            long deadline = Environment.TickCount64 + 12000;
            while (Environment.TickCount64 < deadline)
            {
                await Task.Delay(150);
                if (musicSite != site || !MusicSelected || musicRequest != null || wavePending ||
                    musicDetected || IsDisposed) return;
                if (!musicReady || site.CoreWebView2 is not { } core) continue;
                if (!provider.IsPlayer(core.Source)) break;
                if (navigation != 0 && navigation != musicNavigation) return;
                navigation = musicNavigation;
                if (clicked)
                {
                    // SoundCloud may offer sign-in after Play. Its own Close
                    // button continues guest playback without a second Play.
                    if (guestUntil > Environment.TickCount64 && musicBounds.IsEmpty && expected != null)
                    {
                        string status = await core.ExecuteScriptAsync(TransportScript(expected, "continueGuest"));
                        if (status != "\"waiting\"") guestUntil = 0;
                    }
                    else guestUntil = 0;
                    continue;
                }
                if (!await ReadMusicDockAsync(core) || !FirstSitePlay || musicSite != site ||
                    WebPlayer is not { } song || song.Playing) continue;
                if (song.NeedsTrack)
                {
                    if (emptySince == 0) emptySince = Environment.TickCount64;
                    if (Environment.TickCount64 - emptySince >= 2500) return;
                    continue;
                }
                emptySince = 0;
                if (!song.Toggle || (!IsYandex && song.Title.Length == 0)) continue;
                if (expected != null && (song.Key != expected.Key || song.Identity != expected.Identity ||
                    song.Title != expected.Title || song.Artist != expected.Artist)) break;
                string result = await core.ExecuteScriptAsync(TransportScript(song, "play"));
                if (musicSite != site || !MusicSelected) return;
                if (result is "\"login\"" or "\"changed\"") break;
                clicked = result == "\"clicked\"";
                if (clicked && service == MusicProvider.SoundCloud && song.LoginRequired && musicBounds.IsEmpty)
                {
                    expected = song;
                    guestUntil = Environment.TickCount64 + 3500;
                }
            }
            if (musicSite == site && FirstSitePlay)
                error = new("Выберите трек в «Сервисах». Если нужно, войдите в аккаунт.",
                    "Choose a track in Services. Sign in if needed.");
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
        finally
        {
            controllingMusic = dockPlayRequested = false;
            nextDockCheck = nextTrackCheck = 0;
            LayoutMusicSite();
        }
    }

    private Task<bool> ReadMusicDockAsync(CoreWebView2 core) =>
        dockRead is { IsCompleted: false } pending ? pending : dockRead = RefreshMusicDockAsync(core);

    private async Task<bool> RefreshMusicDockAsync(CoreWebView2 core)
    {
        var navigation = musicNavigation;
        int revision = musicRevision;
        try
        {
            async Task<DockState?> SnapshotAsync()
            {
                // Read the site's Media Session in the same snapshot, independently of artwork.
                string json = await core.ExecuteScriptAsync("""
                    (() => {
                      const song = window.liveChangerDock?.();
                      const meta = navigator.mediaSession?.metadata;
                      if (song && meta?.title && meta.title.length <= 240 && meta.artist.length <= 240 &&
                          (meta.title !== song.title || meta.artist !== song.artist))
                        return { ...song, mediaCredits: [meta.title, meta.artist] };
                      return song;
                    })()
                    """);
                if (musicSite?.CoreWebView2 != core || navigation != musicNavigation || !musicReady || musicRequest != null || wavePending ||
                    json.Length > 12000) return null;
                return JsonSerializer.Deserialize<DockState>(json, WebJson) is
                    { Key.Length: <= 2000, Title.Length: <= 240, Artist.Length: <= 240 } snapshot ? snapshot : null;
            }
            if (await SnapshotAsync() is not { } state) return false;
            if (IsSpotify && state is { Key: "spotify", NeedsLike: true, Identity.Length: > 0 and <= 600 } &&
                MusicSelected && !controllingMusic && !preparingMenu && !readingQueue && !UiHidden && musicBounds.IsEmpty)
            {
                await UseSiteMenuAsync(core, TransportScript(state, "inspectLike"), "window.liveChangerFinishStation?.()", 8, 75);
                if (musicSite?.CoreWebView2 != core || await SnapshotAsync() is not { } updated) return false;
                state = updated;
            }
            if (!IsYandex)
            {
                if (state.Key != provider.Service) return false;
                bool wasActive = KeepMusicActive;
                dockState = state with
                {
                    MediaCredits = null,
                    Volume = state.Volume is >= 0 and <= 100 && state.Mute is 1 or 2 ? state.Volume : null
                };
                if (wasActive != KeepMusicActive && (minimized || occluded || musicBounds.IsEmpty) && musicSite is { } site)
                    SetMemoryTarget(site, !KeepMusicActive);
                if (MusicSelected && mediaSession == null) ReadWebTrack(state);
                if (MusicSelected) track?.RememberSiteTrack(provider, state.Title, state.Artist, state.Identity, state.TrackId, state.MediaCredits);
                if (provider == MusicProvider.SoundCloud)
                {
                    UpdateSoundCloudBuffer(state);
                    if (MusicSelected) track?.RememberSoundCloudCover(state.Title, state.Artist, state.Cover);
                }
                else if (IsSpotify && MusicSelected)
                {
                    if (directMusic && revision == musicRevision && state.SpeedRejected && core.IsDocumentPlayingAudio)
                        UseSpotifyCapture();
                    track?.RememberSpotifyCover(state.Title, state.Artist, state.Cover);
                }
                else if (MusicSelected && state.HasArtwork is { } hasArtwork)
                    track?.SetPlayerArtworkAvailable(state.Title, state.Artist, hasArtwork, state.Cover);
                return true;
            }
            if (YandexMusic.IsPageTitle(state.Title, state.Artist)) return false;
            if (state.NeedsModes && musicQueue.Length == 0 && !controllingMusic && MusicSelected && musicBounds.IsEmpty &&
                !UiHidden && !readingQueue && !preparingMenu && restoreMusicUntil == 0)
            {
                await UseVibeModesAsync(core, state.Key, "modes");
                if (musicSite?.CoreWebView2 != core || !musicReady || musicRequest != null || wavePending) return false;
                if (await SnapshotAsync() is not { } updated || updated.Key != state.Key) return false;
                state = updated;
            }
            bool queued = musicQueue.Length > 0;
            var snapshot = state;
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
                MediaCredits = null,
                Artists = artists,
                Volume = state.Volume is >= 0 and <= 100 ? state.Volume : null,
                Queue = queued,
                Previous = queued ? QueueTarget(-1) >= 0 : state.Previous,
                Next = queued ? QueueTarget(1) >= 0 : state.Next,
                Shuffle = !queued ? state.Shuffle : musicQueue.Length < 2 ? 0 : orderedQueue == null ? 1 : 2,
                Repeat = queued ? queueRepeat + 1 : state.Repeat,
                Playing = mediaSession == null ? state.Playing : trackPlaying
            };
            bool coverChanged = dockState?.Cover != state.Cover;
            if (dockState != state)
            {
                dockState = state;
                Send(new { type = "musicDock", song = state });
            }
            if (MusicSelected)
            {
                if (mediaSession == null) ReadWebTrack(snapshot);
                track?.RememberSiteTrack(provider, snapshot.Title, snapshot.Artist, snapshot.Identity, snapshot.TrackId, snapshot.MediaCredits);
                if (settings.OnlineArtwork && IsYandex)
                    track?.RememberYandexTrack(snapshot.Title, snapshot.Artist, snapshot.TrackId, snapshot.MediaCredits, snapshot.AlbumId);
                if (settings.OnlineArtwork && snapshot.Cover is { } key &&
                    snapshot.ArtworkTitle is { } title && snapshot.ArtworkArtist is { } artist)
                    track?.RememberPlayerCover(title, artist, key);
            }
            if (watchingMusic && clock is [>= 0 and var position, > 0 and <= 86400 and var duration, >= 0 and <= 1.25 and var rate] &&
                position <= duration)
                Send(new { type = "musicClock", state.Key, position, duration, rate });
            else if (watchingMusic) Send(new { type = "musicClock", state.Key, duration = 0 });
            if (coverChanged && customCover != null) _ = DockCoverAsync(customCover.AbsoluteUri, customCover);
            else if (coverChanged && state.Cover is { } cover && MusicThumbnail(cover) is { } uri)
                _ = DockCoverAsync(cover, uri);
            return true;
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or JsonException) { return false; }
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
        !readingTitle && !metadataPending && !SwitchingMusic && (IsYandex ||
        (heardDisplay is { } heard && dockState is { } song &&
         (VkMusic ? SameVkLabel(song.Title, heard.Track.Title) && SameVkLabel(song.Artist, heard.Track.Artist)
                  : song.Title == heard.Track.Title && song.Artist == heard.Track.Artist)));

    private static bool SameVkLabel(string left, string right) =>
        left == right || left.Trim().Replace('\u00a0', ' ').Equals(right.Trim().Replace('\u00a0', ' '), StringComparison.OrdinalIgnoreCase);

    private async Task MusicControlAsync(JsonElement value, bool fromPlayer = false)
    {
        if (!value.TryGetProperty("action", out var action) || action.ValueKind != JsonValueKind.String ||
            !value.TryGetProperty("key", out var key) || key.ValueKind != JsonValueKind.String ||
            dockState is not { } song || song.Key != key.GetString() || wavePending ||
            musicRequest != null || !musicReady || musicSite?.CoreWebView2 is not { } core) return;
        string? command = action.GetString();
        if (!IsYandex && command is "like" or "mix")
        {
            bool station = command == "mix" && (provider == MusicProvider.SoundCloud || IsSpotify);
            if (!fromPlayer || !CanRateMusic || (song.LoginRequired && !station) || controllingMusic || heardDisplay is not { } heard ||
                !value.TryGetProperty("title", out var title) || title.GetString() != heard.Track.Title ||
                !value.TryGetProperty("artist", out var artist) || artist.GetString() != heard.Track.Artist) return;
            if ((VkMusic || IsSpotify || station) && (song.Identity is not { Length: > 0 } || song.Identity.Length > (VkMusic ? 48 : 600) ||
                !value.TryGetProperty("identity", out var identity) || identity.GetString() != song.Identity)) return;
            bool? target = null;
            if (command == "like")
            {
                if (song.Like is not (1 or 2) || !value.TryGetProperty("liked", out var liked) ||
                    liked.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return;
                target = liked.GetBoolean();
            }
            else if (!song.Mix) return;
            bool useMenu = station || (IsSpotify && musicBounds.IsEmpty && !minimized);
            controllingMusic = true;
            try
            {
                string args = JsonSerializer.Serialize(new object?[] { command, song.Key, target, song.Title, song.Artist, song.Identity, useMenu });
                string script = $"window.liveChangerDock?.(...{args})";
                var captured = audio;
                string result = useMenu
                    ? await UseSiteMenuAsync(core, script, "window.liveChangerFinishStation?.()", 60, 125)
                    : await core.ExecuteScriptAsync(script);
                if (station && result == "\"clicked\"" && musicSite?.CoreWebView2 == core &&
                    !keepQueue && byProcess && MusicSelected && captured != null && captured == audio) JumpToLive();
                if (musicSite?.CoreWebView2 == core && result != "\"clicked\"") Send(new { type = "musicNotice" });
                nextDockCheck = nextTrackCheck = 0;
            }
            catch (Exception ex) when (ex is COMException or InvalidOperationException) { }
            finally
            {
                controllingMusic = false;
                if (useMenu) LayoutMusicSite();
            }
            return;
        }
        if (!IsYandex && command is not ("volume" or "mute" or "shuffle" or "repeat")) return;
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
            string result = IsYandex && command is "shuffle" or "repeat"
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
            else if (command is "mute" or "shuffle" or "repeat" || !IsYandex)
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
