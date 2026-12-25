namespace LiveChanger;

// GSMTC describes the source player. Keep its observations on the capture frame
// axis so that changes follow the same queue and resets as the processed audio.
internal sealed class MediaHistory
{
    public const int GraceMilliseconds = 1500;
    private const int GraceFrames = VarispeedQueue.SampleRate * GraceMilliseconds / 1000;
    private readonly List<Observation> observations = [];
    private long? missingFrom;

    public void Clear()
    {
        observations.Clear();
        missingFrom = null;
    }

    // A player can briefly remove its Windows session between tracks. Only
    // expire metadata once the listener reaches that gap, not at capture time.
    public void MarkMissing(long frame) => missingFrom ??= frame;

    public void Add(long frame, TrackInfo track, double position, double duration, double rate, double tolerance = 0.3)
    {
        if (missingFrom is { } gap)
        {
            missingFrom = null;
            if (frame > gap + GraceFrames)
                observations.Add(new Observation(gap + GraceFrames, null, 0, 0, 0));
            else if (rate > 0 && position is > 0 and < 2)
            {
                // Backdate a late title only as far as the observed gap.
                long start = Math.Max(gap, frame - (long)(position / rate * VarispeedQueue.SampleRate));
                position -= (frame - start) * rate / VarispeedQueue.SampleRate;
                frame = start;
            }
        }
        if (observations.Count > 0)
        {
            var last = observations[^1];
            frame = Math.Max(frame, last.Frame);
            if (last.Track == track && last.Duration == 0 && duration > 0)
            {
                // The timeline can arrive after the title. Fill in the queued
                // interval without moving the boundary between the two songs.
                observations[^1] = last = new Observation(last.Frame, track,
                    Math.Max(0, position - (frame - last.Frame) * rate / VarispeedQueue.SampleRate), duration, rate);
            }
            if (last.Track == track && last.Duration == duration && last.Rate == rate &&
                Math.Abs(last.PositionAt(frame) - position) < tolerance)
                return;
            if (last.Frame == frame)
                observations.RemoveAt(observations.Count - 1);
        }
        observations.Add(new Observation(frame, track, position, duration, rate));

        long oldest = frame - (VarispeedQueue.CapacitySeconds + 3L) * VarispeedQueue.SampleRate;
        int keepFrom = observations.FindLastIndex(item => item.Frame < oldest);
        if (keepFrom > 0)
            observations.RemoveRange(0, keepFrom);
    }

    public MediaDisplay? At(double frame)
    {
        if (missingFrom is { } gap && frame >= gap + GraceFrames) return null;
        for (int i = observations.Count - 1; i >= 0; i--)
        {
            var item = observations[i];
            if (item.Frame <= frame)
                return item.Track == null ? null : new MediaDisplay(item.Track, item.PositionAt(frame), item.Duration, item.Rate);
        }
        return null;
    }

    private sealed record Observation(long Frame, TrackInfo? Track, double Position, double Duration, double Rate)
    {
        public double PositionAt(double frame) => Math.Clamp(
            Position + (frame - Frame) / VarispeedQueue.SampleRate * Rate, 0,
            Duration > 0 ? Duration : double.MaxValue);
    }
}

internal sealed class TrackInfo(string title, string artist, string album)
{
    public string Title { get; } = title;
    public string Artist { get; } = artist;
    public string Album { get; } = album;
    // The Vibe player can present a title without a catalog link. Keep a
    // stable identity as this observation moves through the capture queue.
    private static long nextKey;
    public long Key { get; } = Interlocked.Increment(ref nextKey);
    private bool playerMissingArtwork;
    private string? thumbnailImage;
    private ArtworkStatus thumbnailStatus;
    public string? Artwork => playerMissingArtwork ? null : thumbnailImage;
    public ArtworkStatus ArtworkStatus => playerMissingArtwork ? ArtworkStatus.Missing : thumbnailStatus;
    private int artworkEdge;
    public bool HasSmallArtwork => artworkEdge is > 0 and < 320;
    public bool NeedsCoverUpgrade => !playerMissingArtwork && artworkEdge < 1000;
    public bool CanUpgradeTo(int edge) => edge > artworkEdge;
    public string? PlayerCover { get; private set; }
    public MusicProvider? Site { get; private set; }
    public string? TrackUrl { get; private set; }
    public long YandexTrackId { get; private set; }
    public long YandexAlbumId { get; private set; }
    public string? YandexTitle { get; private set; }
    private string? playerIdentity;
    private bool recovering;

    public void SetPlayerArtworkAvailable(string name, string performer, bool available, string? address = null)
    {
        if (!Title.Trim().Equals(name.Trim(), StringComparison.OrdinalIgnoreCase) ||
            !Artist.Trim().Equals(performer.Trim(), StringComparison.OrdinalIgnoreCase)) return;
        playerMissingArtwork = !available;
        if (!available) PlayerCover = null;
        else if (address != PlayerCover && CoverCatalog.VkCoverUri(address) is { } cover)
            PlayerCover = cover.AbsoluteUri;
    }

    // Store the website identifiers with this observation. By the time the FIFO
    // reaches it the web player may already be showing another album.
    public void RememberSiteTrack(MusicProvider provider, string name, string performer, string? identity, long id,
        string[]? mediaCredits = null)
    {
        if (TrackUrl != null) return;
        bool MatchesCredits(string title, string artist) =>
            Title.Trim().Equals(title.Trim(), StringComparison.OrdinalIgnoreCase) &&
            Artist.Trim().Equals(artist.Trim(), StringComparison.OrdinalIgnoreCase);

        if (MatchesCredits(name, performer))
        {
            Site = provider;
            TrackUrl = DiscordActivity.Link(provider.Service, identity, id);
        }
        // The visible title can include extra credits or already point at the next song.
        // A matching Media Session confirms the source, never the visible link.
        else if (Site == null && mediaCredits is [string mediaTitle, string mediaArtist] && MatchesCredits(mediaTitle, mediaArtist))
            Site = provider;
    }

    public void RememberYandexTrack(string name, string performer, long id, string[]? mediaCredits = null, long albumId = 0)
    {
        if (!Artist.Trim().Equals(performer.Trim(), StringComparison.OrdinalIgnoreCase)) return;
        var title = Title.Trim();
        name = name.Trim();
        if (title.Length == 0 || !name.StartsWith(title, StringComparison.OrdinalIgnoreCase)) return;
        // A longer site title is a catalog hint only. Never assign its URL or
        // artwork by prefix: the page might already be showing the next track.
        if (name.Length != title.Length && (mediaCredits is not [string mediaTitle, string mediaArtist] ||
            !title.Equals(mediaTitle.Trim(), StringComparison.OrdinalIgnoreCase) ||
            !Artist.Trim().Equals(mediaArtist.Trim(), StringComparison.OrdinalIgnoreCase))) return;
        if (name == YandexTitle && id <= 0) return;
        YandexTitle = name;
        YandexTrackId = id > 0 && !MusicTrack.IsStandalone(id) ? id : 0;
        YandexAlbumId = YandexTrackId > 0 && albumId > 0 ? albumId : 0;
    }

    public void RememberPlayerCover(string name, string performer, string key)
    {
        // Discord still needs a public URL when Windows already has a large thumbnail.
        if (key == PlayerCover ||
            !Title.Trim().Equals(name.Trim(), StringComparison.OrdinalIgnoreCase) ||
            !Artist.Trim().Equals(performer.Trim(), StringComparison.OrdinalIgnoreCase)) return;
        if (CoverCatalog.PlayerCoverUri(key) != null) PlayerCover = key;
    }

    public void RememberSoundCloudCover(string name, string performer, string? address)
    {
        if (name != Title || performer != Artist || address == PlayerCover) return;
        PlayerCover = CoverCatalog.SoundCloudCoverUri(address)?.AbsoluteUri;
    }

    public void RememberSpotifyCover(string name, string performer, string? address)
    {
        if (name == Title && performer == Artist && address != PlayerCover && CoverCatalog.SpotifyCoverUri(address) != null)
            PlayerCover = address;
    }

    public bool Matches(string title, string artist, string album) =>
        Title == title && Artist == artist && Album == album;

    // A thumbnail can arrive in a separate media event. Keep the same object so
    // buffered observations also gain the artwork, without restarting the timeline.
    public static TrackInfo Resolve(TrackInfo? previous, string title, string artist, string album, string? identity = null)
    {
        // Two releases can have identical credits. A link may also arrive after the title.
        if (previous == null || !previous.Matches(title, artist, album) ||
            (identity is { Length: > 0 } && previous.playerIdentity != null && previous.playerIdentity != identity))
            previous = new(title, artist, album);
        if (identity is { Length: > 0 }) previous.playerIdentity = identity;
        return previous;
    }

    public async Task LoadArtworkAsync(Windows.Storage.Streams.IRandomAccessStreamReference? thumbnail, string sessionId)
    {
        if (thumbnail == null && thumbnailImage != null) return;
        var result = await TrackArtwork.ReadAsync(thumbnail, sessionId);
        if (thumbnailImage == null || (result.Image != null && result.Edge >= artworkEdge && result.Image != thumbnailImage))
            (thumbnailStatus, thumbnailImage, artworkEdge) = result;
    }

    public async Task RecoverArtworkAsync(string sessionId)
    {
        if (recovering || thumbnailImage != null) return;
        recovering = true;
        try
        {
            var result = await Task.Run(() => TrackArtwork.ReadFreshAsync(this, sessionId));
            if (thumbnailImage != null) return;
            if (result.Image != null)
                (thumbnailStatus, thumbnailImage, artworkEdge) = (ArtworkStatus.Recovered, result.Image, result.Edge);
            else if (thumbnailStatus is ArtworkStatus.Loading or ArtworkStatus.Missing)
                thumbnailStatus = result.Status;
        }
        finally { recovering = false; }
    }
}

internal readonly record struct MediaDisplay(TrackInfo Track, double Position, double Duration, double Rate);
