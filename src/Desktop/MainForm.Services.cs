using System.Diagnostics;
using System.Text.Json;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record MusicSearch(int Serial, string? Query, int Page, string? Source, int? Card, long Entity);
    private sealed record MusicPick(int Serial, int Index, bool Filtered, bool Favorites = false);
    private readonly OriginalIndex originals = new();
    private CancellationTokenSource? searchRequest;
    private MusicTrack[] searchTracks = [];
    private long searchAlbum;
    private int searchSerial;
    private bool searchFavorites;
    private long[]? searchMatches;

    private async Task SearchMusicAsync(JsonElement value)
    {
        if (value.Deserialize<MusicSearch>(WebJson) is not { Query: { Length: <= 160 } query, Page: >= 0 and <= 999 } search)
            return;
        searchRequest?.Cancel();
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
        if (library)
        {
            accountCheck?.Cancel();
            accountCheck = null;
        }
        else if (accountCheck == null) CloseLibrary();
        bool profile = search.Source is "artist" or "album" or "artistTracks";
        if (profile ? search.Entity <= 0 : !library && search.Source is not ("chart" or "queue") && string.IsNullOrWhiteSpace(query)) return;

        using var request = new CancellationTokenSource();
        searchRequest = request;
        var token = request.Token;
        try
        {
            var options = settings.Originals;
            if (options.Info || options.Albums) await originals.UpdateAsync(false, token);
            bool restored = options.Albums && search.Source == "album" && originals.VirtualAlbum(search.Entity);
            var page = restored ? null : library ? await CollectionAsync(search, token) : search.Source switch
            {
                "chart" => await YandexMusic.ChartAsync(search.Page, token),
                "album" or "artist" or "artistTracks" => await YandexMusic.ProfileAsync(search.Source, search.Entity, search.Page, token),
                "queue" => new MusicPage(musicQueue, musicQueue.Length, Math.Max(1, musicQueue.Length)),
                _ => await YandexMusic.SearchAsync(query, search.Page, token),
            };
            if (token.IsCancellationRequested || (!restored && page == null)) return;
            if (options.Info || options.Albums)
                page = await originals.PageAsync(page, search.Source, search.Entity, options, token);
            if (token.IsCancellationRequested || page == null) return;
            searchTracks = page.Tracks;
            if (search.Source == "album" && !restored && page.Profile?.Header.Id == search.Entity)
                searchAlbum = search.Entity;
            Send(new { type = "musicPage", search.Serial, page, canLikeAlbum = searchAlbum > 0, settings.ShowOriginalMatches });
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
                var image = await YandexMusic.ThumbnailAsync(tile.Cover, token);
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

    private async Task ShowThumbnailsAsync(int serial, MusicTrack[] tracks, CancellationToken token)
    {
        foreach (var batch in tracks.Where(t => t.Thumbnail != null).GroupBy(t => t.Thumbnail!).Chunk(5))
        {
            token.ThrowIfCancellationRequested();
            await Task.WhenAll(batch.Select(async group =>
            {
                string? image = await YandexMusic.ThumbnailAsync(group.Key, token);
                if (image != null && !token.IsCancellationRequested)
                    Send(new { type = "musicCover", serial, ids = group.Select(t => t.Id), image });
            }));
        }
    }

    private void OpenMusicTrack(int index)
    {
        if (index >= searchTracks.Length) return;
        string url = searchTracks[index].Link.AbsoluteUri;
        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true })?.Dispose(); }
        catch (Exception ex) when (ex is System.ComponentModel.Win32Exception or InvalidOperationException)
        {
            error = new($"Не удалось открыть браузер. Ссылка: {url}", $"Could not open browser. Link: {url}");
            SendState();
        }
    }
}
