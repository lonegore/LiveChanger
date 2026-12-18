using System.Diagnostics;
using System.Text.Json;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record MusicSearch(int Serial, string? Query, int Page, string? Source, int? Card, long Entity);
    private sealed record MusicPick(int Serial, int Index, bool Filtered, bool Favorites = false);
    private readonly OriginalIndex originals = new();
    private CancellationTokenSource? searchRequest;
    private CancellationTokenSource? moreRequest;
    private Task moreCovers = Task.CompletedTask;
    private bool loadingMore;
    private readonly Dictionary<MusicSearch, (long Until, MusicPage Page)> recentPages = [];
    private readonly Dictionary<Uri, string> recentCovers = [];
    private MusicTrack[] searchTracks = [];
    private long searchAlbum;
    private int searchSerial;
    private bool searchFavorites;
    private long[]? searchMatches;

    private async Task<MusicPage> PublicPageAsync(MusicSearch search, CancellationToken token)
    {
        var key = search with { Serial = 0 };
        if (recentPages.TryGetValue(key, out var cached) && cached.Until > Environment.TickCount64)
            return cached.Page;
        var page = search.Source switch
        {
            "chart" => await YandexMusic.ChartAsync(search.Page, token),
            "album" or "artist" or "artistTracks" => await YandexMusic.ProfileAsync(search.Source, search.Entity, search.Page, token),
            _ => await YandexMusic.SearchAsync(search.Query!, search.Page, token)
        };
        token.ThrowIfCancellationRequested();
        if (recentPages.Count >= 12) recentPages.Remove(recentPages.MinBy(item => item.Value.Until).Key);
        recentPages[key] = (Environment.TickCount64 + 120_000, page);
        return page;
    }

    private async Task<string?> CatalogCoverAsync(Uri uri, CancellationToken token, HttpClient? client = null)
    {
        if (recentCovers.TryGetValue(uri, out var cached)) return cached;
        var image = await YandexMusic.ThumbnailAsync(uri, token, client);
        if (image is { Length: <= 48_000 })
        {
            if (recentCovers.Count >= 96) recentCovers.Remove(recentCovers.Keys.First());
            recentCovers[uri] = image;
        }
        return image;
    }

    private async Task SearchMusicAsync(JsonElement value)
    {
        if (value.Deserialize<MusicSearch>(WebJson) is not { Query: { Length: <= 160 } query, Page: >= 0 and <= 999 } search)
            return;
        searchRequest?.Cancel();
        CancelMore();
        searchSerial = search.Serial;
        searchFavorites = search.Source == "likes" || (search.Source == "queue" && queueFavorites);
        searchMatches = null;
        searchTracks = [];
        searchAlbum = 0;
        if (search.Source == "detail" && search.Card is int index)
            librarySelection = index >= 0 && index < libraryCards.Length ? libraryCards[index] : null;
        if (search.Source is "albums" or "playlists" or "likes") librarySelection = null;
        libraryCards = [];
        bool library = search.Source is "likes" or "albums" or "playlists" or "detail";
        if (!library || search.Source == "likes") CloseLibrary();
        bool profile = search.Source is "artist" or "album" or "artistTracks";
        if (profile ? search.Entity <= 0 : !library && search.Source is not ("chart" or "queue") && string.IsNullOrWhiteSpace(query)) return;

        using var request = new CancellationTokenSource();
        searchRequest = request;
        var token = request.Token;
        try
        {
            var options = settings.Originals;
            var corrections = options.Info || options.Albums ? originals.UpdateAsync(false, token) : Task.CompletedTask;
            if (options.Albums && search.Source == "album") await corrections;
            bool restored = options.Albums && search.Source == "album" && originals.VirtualAlbum(search.Entity);
            MusicPage? page;
            if (search.Source == "likes")
            {
                if (favorites is { Dirty: true } or { End: "failed" or "login" or "empty" }) ClearFavorites();
                var collection = StartFavorites();
                page = await ReadFavoritesAsync(collection, false, token);
                if (collection.End == "login")
                {
                    Send(new { type = "musicPage", search.Serial, status = "login" });
                    return;
                }
            }
            else page = restored ? null : library ? await CollectionAsync(search, token)
                : search.Source == "queue" ? new MusicPage(musicQueue, musicQueue.Length, Math.Max(1, musicQueue.Length))
                : await PublicPageAsync(search, token);
            if (token.IsCancellationRequested || (!restored && page == null)) return;
            await corrections;
            if (options.Info || options.Albums)
                page = await originals.PageAsync(page, search.Source, search.Entity, options, token);
            if (token.IsCancellationRequested || page == null) return;
            searchTracks = page.Tracks;
            if (search.Source == "album" && !restored && page.Profile?.Header.Id == search.Entity)
                searchAlbum = search.Entity;
            Send(new { type = "musicPage", search.Serial, page, more = search.Source == "likes" && favorites?.More == true,
                canLikeAlbum = searchAlbum > 0, settings.ShowOriginalMatches });
            await Task.WhenAll(UpdateOriginalsAsync(false, token), ShowProfileAsync(search.Serial, page.Profile, token),
                ShowThumbnailsAsync(search.Serial, page.Tracks, token));
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            if (!token.IsCancellationRequested)
                Send(new { type = "musicPage", search.Serial, page = (MusicPage?)null });
        }
        finally
        {
            if (searchRequest == request) searchRequest = null;
        }
    }

    private void CancelMore()
    {
        moreRequest?.Cancel();
        moreRequest?.Dispose();
        moreRequest = null;
        moreCovers = Task.CompletedTask;
        loadingMore = false;
    }

    private async Task MoreFavoritesAsync(int serial)
    {
        if (!searchFavorites || loadingMore || favorites is not { More: true } index || searchTracks.Length == 0) return;
        loadingMore = true;
        var token = (moreRequest ??= new()).Token;
        try
        {
            var page = await ReadFavoritesAsync(index, true, token);
            token.ThrowIfCancellationRequested();
            var tracks = page.Tracks.Select(t => originals.Correct(t, settings.Originals.Info)).ToArray();
            var previous = searchTracks;
            searchTracks = [.. previous, .. tracks];
            // Going back from an artist restores the list in a new array.
            var ordered = orderedQueue ?? musicQueue;
            if (queueFavorites && (ordered == previous || ordered.Select(t => t.Id)
                .SequenceEqual(previous.Select(t => t.Id).Where(id => !omittedFavorites.Contains(id)))))
            {
                MusicTrack[] extended = omittedFavorites.Count == 0 ? searchTracks : [.. ordered, .. tracks];
                if (orderedQueue == null) musicQueue = extended;
                else
                {
                    orderedQueue = extended;
                    musicQueue = [.. musicQueue, .. tracks];
                    Random.Shared.Shuffle(musicQueue.AsSpan(ordered.Length));
                }
            }
            searchMatches = originals.Match(searchTracks);
            Send(new { type = "musicMore", serial, tracks, more = index.More, matches = searchMatches,
                selected = searchMatches?.Where(UseOriginal).ToArray() });
            // Let scrolling fetch more titles immediately, but keep the cover
            // downloads in bounded batches even on a slow connection.
            loadingMore = false;
            moreCovers = ShowThumbnailsAsync(serial, tracks, token, moreCovers);
            await moreCovers;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or OperationCanceledException)
        {
            if (!token.IsCancellationRequested)
            {
                loadingMore = false;
                Send(new { type = "musicMore", serial, failed = true, restart = index.End == "failed" });
            }
        }
    }

    private async Task ShowProfileAsync(int serial, MusicProfile? profile, CancellationToken token)
    {
        if (profile == null) return;
        var covers = profile.Albums.Concat(profile.Similar).Prepend(profile.Header);
        foreach (var group in covers.Select((card, index) => (card.Cover, index)).Chunk(4))
        {
            token.ThrowIfCancellationRequested();
            await Task.WhenAll(group.Select(async tile =>
            {
                if (tile.Cover == null) return;
                var image = await CatalogCoverAsync(tile.Cover, token);
                if (image != null && !token.IsCancellationRequested)
                    Send(new { type = "musicProfileCover", serial, tile.index, image });
            }));
        }
    }

    private void CopyMusicLink(JsonElement value)
    {
        if (value.Deserialize<MusicPick>(WebJson) is not { Index: >= 0 } pick ||
            pick.Serial != searchSerial || pick.Index >= searchTracks.Length) return;
        try
        {
            Clipboard.SetText(searchTracks[pick.Index].Link.AbsoluteUri);
            Send(new { type = "musicCopy", copied = true });
        }
        catch (System.Runtime.InteropServices.ExternalException)
        {
            Send(new { type = "musicCopy", copied = false });
        }
    }

    private async Task UpdateOriginalsAsync(bool refresh, CancellationToken token = default)
    {
        await originals.UpdateAsync(refresh, token);
        if (token.IsCancellationRequested || IsDisposed) return;
        Send(new { type = "musicOriginals", originals.Count, updated = originals.Updated?.ToUnixTimeMilliseconds(),
            originals.Failed, settings.ShowOriginalMatches, settings.Originals });
        if (searchTracks.Length == 0) return;
        searchMatches = originals.Match(searchTracks);
        Send(new { type = "musicMatches", serial = searchSerial, matches = searchMatches,
            selected = searchMatches?.Where(UseOriginal).ToArray() });
    }

    private async Task PickMusicAsync(JsonElement value)
    {
        if (value.Deserialize<MusicPick>(WebJson) is not { Index: >= 0 } pick ||
            pick.Serial != searchSerial || pick.Index >= searchTracks.Length) return;
        if (pick.Favorites && searchFavorites && queueFavorites && musicQueue.Length > 0)
        {
            if (musicRequest == null) await PlayMusicAsync(musicQueue, musicIndex, toggle: true);
            return;
        }
        var target = searchTracks[pick.Index];
        var tracks = pick.Filtered
            ? searchTracks.Where(t => searchMatches?.Contains(t.Id) == true).ToArray()
            : searchTracks;
        int index = Array.IndexOf(tracks, target);
        if (index >= 0)
            await PlayMusicAsync(tracks, index, toggle: true, startFavorites: pick.Favorites && searchFavorites);
    }

    private async Task ShowThumbnailsAsync(int serial, MusicTrack[] tracks, CancellationToken token, Task? previous = null)
    {
        if (previous != null) await previous;
        await ShowCoverGroupsAsync(tracks.Select(t => (t.Thumbnail, t.Id)),
            (ids, image) => Send(new { type = "musicCover", serial, ids, image }), token);
    }

    private async Task ShowCoverGroupsAsync(IEnumerable<(Uri? Uri, long Id)> covers,
        Action<IEnumerable<long>, string> publish, CancellationToken token, HttpClient? client = null)
    {
        foreach (var batch in covers.Where(t => t.Uri != null).GroupBy(t => t.Uri!).Chunk(5))
        {
            token.ThrowIfCancellationRequested();
            await Task.WhenAll(batch.Select(async group =>
            {
                string? image = await CatalogCoverAsync(group.Key, token, client);
                if (image != null && !token.IsCancellationRequested)
                    publish(group.Select(t => t.Id), image);
            }));
        }
    }

    private void OpenMusicTrack(int index)
    {
        if (index >= searchTracks.Length) return;
        OpenBrowser(searchTracks[index].Link.AbsoluteUri);
    }

    private void OpenBrowser(string url)
    {
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose(); }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            error = new($"Не удалось открыть браузер. Ссылка: {url}", $"Could not open browser. Link: {url}");
            SendState();
        }
    }
}
