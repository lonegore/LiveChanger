using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.Web.WebView2.WinForms;

namespace LiveChanger;

internal sealed partial class MainForm
{
    private sealed record LibraryRow(long Id, string? Path, string? Title, string? Cover, bool? Liked);
    private sealed record LibraryResult(string Status, bool More, LibraryRow[]? Rows);
    private WebView2? libraryView;
    private string? libraryPath;
    private LibraryRow[] libraryCards = [];
    private LibraryRow? librarySelection;
    private CancellationTokenSource? favoriteReader;
    private FavoriteIndex? favorites;
    private Task lastLike = Task.CompletedTask;
    private readonly CancellationTokenSource likeLifetime = new();

    private void ReportAccount(string status)
    {
        if (status is "ok" or "empty" or "login")
            Send(new { type = "musicAccount", signedIn = status != "login" });
    }

    // Keep only IDs until a batch is actually displayed. Changing the search
    // cancels its metadata request, not the shared collection scan.
    private sealed class FavoriteIndex
    {
        public List<long[]> Batches { get; } = [];
        public List<MusicTrack> Loaded { get; } = [];
        public int Consumed { get; set; }
        public bool Dirty { get; set; }
        public string? End { get; set; }
        public TaskCompletionSource Changed { get; set; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public bool More => Consumed < Batches.Count || End is null or "failed";
    }

    private void ClearFavorites()
    {
        favorites = null;
        favoriteReader?.Cancel();
    }

    private FavoriteIndex StartFavorites()
    {
        if (favorites != null) return favorites;
        var index = favorites = new();
        _ = IndexFavoritesAsync(index);
        return index;
    }

    private async Task IndexFavoritesAsync(FavoriteIndex index)
    {
        using var request = new CancellationTokenSource();
        favoriteReader = request;
        var token = request.Token;
        try
        {
            using var view = NewMusicReader();
            await OpenMusicReaderAsync(view, new Uri(YandexMusic.Home, "/collection"), token);
            while (true)
            {
                var result = await PollLibraryAsync(view, "likes", index.Batches.Count, token);
                token.ThrowIfCancellationRequested();
                if (index.Batches.Count == 0) ReportAccount(result.Status);
                if (result.Status != "ok" || result.Rows is not { Length: > 0 and <= YandexMusic.PageSize } rows)
                {
                    index.End = result.Status is "login" or "empty" ? result.Status : "failed";
                    return;
                }
                var ids = rows.Select(row => row.Id).Where(id => id > 0).ToArray();
                if (ids.Length == 0) return;
                index.Batches.Add(ids);
                Send(new { type = "musicFavoriteIds", ids });
                if (!result.More)
                {
                    index.End = "ok";
                    return;
                }
                index.Changed.SetResult();
                index.Changed = new(TaskCreationOptions.RunContinuationsAsynchronously);
            }
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException or OperationCanceledException or JsonException) { }
        finally
        {
            if (favoriteReader == request) favoriteReader = null;
            index.End ??= "failed";
            index.Changed.TrySetResult();
        }
    }

    private async Task<MusicPage> ReadFavoritesAsync(FavoriteIndex index, bool append, CancellationToken token)
    {
        int start = append ? index.Loaded.Count : 0;
        while (index.Loaded.Count == start && index.More)
        {
            if (index.Consumed == index.Batches.Count)
            {
                if (index.End == "failed") throw new JsonException();
                await index.Changed.Task.WaitAsync(token);
                continue;
            }
            var ids = index.Batches[index.Consumed];
            var page = await YandexMusic.TracksAsync(ids, ids.Length, token);
            token.ThrowIfCancellationRequested();
            index.Loaded.AddRange(page.Tracks);
            index.Consumed++;
        }
        if (favorites != index) throw new OperationCanceledException();
        return new([.. index.Loaded.Skip(start)], index.Loaded.Count + (index.More ? 1 : 0), YandexMusic.PageSize);
    }

    private void CloseLibrary()
    {
        var view = libraryView;
        libraryView = null;
        libraryPath = null;
        view?.Dispose();
    }

    private WebView2 NewMusicReader()
    {
        int width = LogicalToDeviceUnits(1240);
        return new WebView2
        {
            AllowExternalDrop = false, TabStop = false,
            Bounds = new(-width - 1, 0, width, LogicalToDeviceUnits(940))
        };
    }

    // Music renders its own signed-in UI. No session data is read or copied.
    private async Task OpenMusicReaderAsync(WebView2 view, Uri address, CancellationToken token)
    {
        Controls.Add(view);
        var environment = (IsYandex ? musicSite?.CoreWebView2?.Environment : null) ?? await MusicEnvironmentAsync();
        token.ThrowIfCancellationRequested();
        await view.EnsureCoreWebView2Async(environment);
        token.ThrowIfCancellationRequested();
        var core = view.CoreWebView2;
        ConfigureMusicView(core);
        core.IsMuted = true;
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.NavigationStarting += (_, e) => e.Cancel = !YandexMusic.IsSite(e.Uri);
        using var script = new StreamReader(typeof(MainForm).Assembly.GetManifestResourceStream("music-library.js")!);
        await core.AddScriptToExecuteOnDocumentCreatedAsync(script.ReadToEnd());
        token.ThrowIfCancellationRequested();
        core.Navigate(address.AbsoluteUri);
    }

    private sealed record LikeRequest(int Serial, int Index, bool? Liked, bool Album);

    private Task MusicLikeAsync(JsonElement value)
    {
        if (value.Deserialize<LikeRequest>(WebJson) is not { } pick || pick.Serial != searchSerial)
            return Task.CompletedTask;
        // Never navigate the playback view or the user's paged collection.
        // Keep at most one temporary reader alive even after several clicks.
        if (pick.Album)
        {
            if (searchAlbum <= 0) return Task.CompletedTask;
            var link = new Uri(YandexMusic.Home, FormattableString.Invariant($"/album/{searchAlbum}"));
            return lastLike = SetLikeAsync(lastLike, pick, searchAlbum, link);
        }
        if (pick.Liked == null || pick.Index < 0 || pick.Index >= searchTracks.Length || searchTracks[pick.Index].Standalone)
            return Task.CompletedTask;
        var track = searchTracks[pick.Index];
        return lastLike = SetLikeAsync(lastLike, pick, track.Id, track.Link);
    }

    private async Task SetLikeAsync(Task previous, LikeRequest pick, long id, Uri link)
    {
        bool confirmed = false, login = false;
        bool? liked = null;
        try
        {
            await previous;
            if (IsDisposed || likeLifetime.IsCancellationRequested || (pick.Liked == null && pick.Serial != searchSerial)) return;
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(likeLifetime.Token);
            timeout.CancelAfter(TimeSpan.FromSeconds(12));
            using var view = NewMusicReader();
            await OpenMusicReaderAsync(view, link, timeout.Token);
            var core = view.CoreWebView2;
            string command = FormattableString.Invariant(
                $"window.liveChangerLike?.({id},{JsonSerializer.Serialize(pick.Liked)},{JsonSerializer.Serialize(pick.Album)})");
            int stable = 0;
            while (stable < 4)
            {
                await Task.Delay(150, timeout.Token);
                if (pick.Liked == null && pick.Serial != searchSerial) return;
                if (Uri.TryCreate(core.Source, UriKind.Absolute, out var current) &&
                    current.IdnHost is "passport.yandex.ru" or "passport.yandex.com" or "id.yandex.ru" or "id.yandex.com")
                {
                    login = true;
                    return;
                }
                var result = await core.ExecuteScriptAsync(command);
                bool? observed = result switch { "true" => true, "false" => false, _ => null };
                stable = observed != null && observed == liked ? stable + 1 : 0;
                liked = observed;
            }
            confirmed = pick.Liked == null || liked == pick.Liked;
            if (confirmed && !pick.Album && favorites != null) favorites.Dirty = true;
            // The old virtualized list contains a snapshot from before this edit.
            if (pick.Liked != null && libraryView is { Visible: false }) CloseLibrary();
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException or OperationCanceledException) { }
        finally
        {
            if (!IsDisposed && !Disposing)
                Send(new { type = pick.Album ? "musicAlbumLike" : "musicLike", pick.Serial, id, liked, confirmed, login });
        }
    }

    private async Task<LibraryResult> ReadLibraryAsync(string path, string source, int page, CancellationToken token)
    {
        if (libraryPath != path || page == 0)
        {
            CloseLibrary();
            libraryView = NewMusicReader();
            await OpenMusicReaderAsync(libraryView, new Uri(YandexMusic.Home, path), token);
            libraryPath = path;
        }
        if (!libraryView!.Visible) SetMemoryTarget(libraryView, false);
        libraryView.Visible = true;
        return await PollLibraryAsync(libraryView, source, page, token);
    }

    private async Task<LibraryResult> PollLibraryAsync(WebView2 view, string source, int page, CancellationToken token)
    {
        var browser = view.CoreWebView2;
        string command = FormattableString.Invariant(
            $"window.liveChangerLibrary?.({JsonSerializer.Serialize(source)},{page},{YandexMusic.PageSize})");
        long deadline = Environment.TickCount64 + 18000;
        while (Environment.TickCount64 < deadline)
        {
            await Task.Delay(source == "likes" ? 100 : 170, token);
            // Pause the offscreen collection renderer, including mid-page.
            // Time away from the catalog is not part of its loading timeout.
            if (!watchingMusic || minimized)
            {
                long paused = Environment.TickCount64;
                view.Visible = false;
                SetMemoryTarget(view, true);
                while (!watchingMusic || minimized) await Task.Delay(350, token);
                SetMemoryTarget(view, false);
                view.Visible = true;
                deadline += Environment.TickCount64 - paused;
            }
            if (Uri.TryCreate(browser.Source, UriKind.Absolute, out var current) &&
                current.IdnHost is "passport.yandex.ru" or "passport.yandex.com" or "id.yandex.ru" or "id.yandex.com")
                return new("login", false, null);
            string json = await browser.ExecuteScriptAsync(command);
            token.ThrowIfCancellationRequested();
            if (json.Length > 64000) break;
            if (JsonSerializer.Deserialize<LibraryResult>(json, WebJson) is { } result) return result;
        }
        return new("failed", false, null);
    }

    private static bool ValidCard(LibraryRow row, string source)
    {
        if (row.Title is not { Length: > 0 and <= 240 } || row.Path is not { Length: > 0 and <= 400 } path ||
            path.Contains('\\') || path.Contains('?') || path.Contains('#') ||
            !Uri.TryCreate(YandexMusic.Home, path, out var uri) || uri.IdnHost != YandexMusic.Home.IdnHost ||
            uri.AbsolutePath != path) return false;
        var parts = path.TrimEnd('/').Split('/');
        if (source == "albums") return parts is ["", "album", var id] && long.TryParse(id, out _);
        return parts is ["", "playlists", { Length: > 0 }] or ["", "users", { Length: > 0 }, "playlists", { Length: > 0 }];
    }

    private async Task<MusicPage?> CollectionAsync(MusicSearch search, CancellationToken token)
    {
        string source = search.Source!;
        string? path = source switch
        {
            "detail" => librarySelection?.Path,
            _ => "/collection/" + source
        };
        if (path == null) throw new JsonException();
        LibraryResult result;
        try
        {
            result = await ReadLibraryAsync(path, source, search.Page, token);
        }
        catch (Exception ex) when (ex is COMException or InvalidOperationException or IOException or
            UnauthorizedAccessException or ArgumentException or NotImplementedException)
        {
            token.ThrowIfCancellationRequested();
            result = new("failed", false, null);
        }
        token.ThrowIfCancellationRequested();
        if (source != "detail") ReportAccount(result.Status);
        if (!result.More || result.Status != "ok") CloseLibrary();
        else if (libraryView != null)
        {
            libraryView.Visible = false;
            SetMemoryTarget(libraryView, true);
        }
        if (result.Status != "ok" || result.Rows is not { Length: > 0 and <= YandexMusic.PageSize } rows)
        {
            Send(new { type = "musicPage", search.Serial, status = result.Status is "login" or "empty" ? result.Status : "failed" });
            return null;
        }
        int total = search.Page * YandexMusic.PageSize + rows.Length + (result.More ? 1 : 0);
        if (source is "albums" or "playlists")
        {
            libraryCards = rows.Where(r => ValidCard(r, source)).ToArray();
            if (libraryCards.Length == 0) throw new JsonException();
            Send(new { type = "musicCards", search.Serial, titles = libraryCards.Select(c => c.Title), result.More,
                albumIds = source == "albums" ? libraryCards.Select(c => c.Path!.Split('/')[2]) : null });
            foreach (var batch in libraryCards.Select((card, index) => (card, index)).Chunk(5))
            {
                token.ThrowIfCancellationRequested();
                await Task.WhenAll(batch.Select(async item =>
                {
                    if (item.card.Cover is not { Length: > 0 and <= 300 } cover) return;
                    var uri = CoverCatalog.CoverUri($"avatars.yandex.net/get-music-content/{cover}/%%", true, true);
                    if (uri == null) return;
                    string? image = await CatalogCoverAsync(uri, token);
                    if (image != null && !token.IsCancellationRequested)
                        Send(new { type = "musicCardCover", search.Serial, item.index, image });
                }));
            }
            return null;
        }
        var ids = rows.Select(r => r.Id).Where(id => id > 0).ToArray();
        var page = await YandexMusic.TracksAsync(ids, total, token);
        for (int i = 0; i < page.Tracks.Length; i++)
        {
            var track = page.Tracks[i];
            page.Tracks[i] = track with { Liked = rows.FirstOrDefault(r => r.Id == track.Id)?.Liked };
        }
        return page.Tracks.Length == 0 ? throw new JsonException() : page;
    }
}
