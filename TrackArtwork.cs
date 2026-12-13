using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using Windows.Media.Control;
using Windows.Storage.Streams;

namespace LiveChanger;

internal enum ArtworkStatus { Loading, Missing, Empty, TooLarge, ReadError, InvalidImage, Ready, Recovered }
internal readonly record struct ArtworkResult(ArtworkStatus Status, string? Image = null, int Edge = 0);

internal static class TrackArtwork
{
    // Read a fresh snapshot without rebinding the player, moving the audio cursor
    // or using the system's "current" session (which might be a different app).
    public static async Task<ArtworkResult> ReadFreshAsync(TrackInfo track, string sessionId)
    {
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
            var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync().AsTask(timeout.Token);
            var candidates = manager.GetSessions().Where(s => s.SourceAppUserModelId == sessionId).Take(2).ToArray();
            if (candidates.Length != 1) return new(ArtworkStatus.Missing);
            var info = await candidates[0].TryGetMediaPropertiesAsync().AsTask(timeout.Token);
            if (info == null || !track.Matches(info.Title, info.Artist, info.AlbumTitle))
                return new(ArtworkStatus.Missing);
            return await ReadAsync(info.Thumbnail, sessionId);
        }
        catch (Exception ex) when (IsReadFailure(ex))
        {
            return new(ArtworkStatus.ReadError);
        }
    }

    private static bool IsReadFailure(Exception ex) => ex is ExternalException or InvalidOperationException
        or ArgumentException or IOException or UnauthorizedAccessException or OperationCanceledException or NotSupportedException;

    public static async Task<ArtworkResult> ReadAsync(
        IRandomAccessStreamReference? reference, string sessionId)
    {
        if (reference == null) return new(ArtworkStatus.Missing);
        byte[] bytes;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(4));
            using var thumbnail = await reference.OpenReadAsync().AsTask(timeout.Token);
            ulong length = thumbnail.Size;
            if (length == 0) return new(ArtworkStatus.Empty);
            if (length > 16_000_000) return new(ArtworkStatus.TooLarge);
            bytes = new byte[(int)length];
            // A shared thumbnail may have been read before. Always start at byte zero.
            using var input = thumbnail.GetInputStreamAt(0);
            using var reader = new DataReader(input);
            if (await reader.LoadAsync((uint)length).AsTask(timeout.Token) != length)
                return new(ArtworkStatus.ReadError);
            reader.ReadBytes(bytes);
        }
        catch (Exception ex) when (IsReadFailure(ex))
        {
            return new(ArtworkStatus.ReadError);
        }

        // WebView2 can display WebP even on machines where GDI+ cannot decode it.
        if (bytes.Length >= 12 && bytes.AsSpan(0, 4).SequenceEqual("RIFF"u8) &&
            bytes.AsSpan(8, 4).SequenceEqual("WEBP"u8))
            return new(ArtworkStatus.Ready, "data:image/webp;base64," + Convert.ToBase64String(bytes));
        try
        {
            using var stream = new MemoryStream(bytes, writable: false);
            using var picture = Image.FromStream(stream);
            return Encode(picture, sessionId, bytes);
        }
        catch (Exception ex) when (ex is ArgumentException or ExternalException or InvalidOperationException)
        {
            return new(ArtworkStatus.InvalidImage);
        }
    }

    private static ArtworkResult Encode(Image picture, string sessionId, byte[] bytes)
    {
        var source = new Rectangle(Point.Empty, picture.Size);
        if (picture is Bitmap bitmap && sessionId.Contains("spotify", StringComparison.OrdinalIgnoreCase))
            source = SpotifyCoverBounds(bitmap);

        int longest = Math.Max(source.Width, source.Height);
        // Most players supply an already compressed thumbnail. Pass it through
        // byte-for-byte, unless we need to crop it or bound its size in history.
        if (source.Size == picture.Size && longest <= 2048 && bytes.Length <= 2_000_000)
        {
            string? type = picture.RawFormat.Equals(ImageFormat.Jpeg) ? "jpeg" :
                picture.RawFormat.Equals(ImageFormat.Png) ? "png" : null;
            if (type != null)
                return new(ArtworkStatus.Ready, $"data:image/{type};base64," + Convert.ToBase64String(bytes), longest);
        }
        int size = Math.Min(960, longest);
        using var artwork = new Bitmap(Math.Max(1, source.Width * size / longest),
            Math.Max(1, source.Height * size / longest));
        using (var graphics = Graphics.FromImage(artwork))
        {
            graphics.InterpolationMode = size == longest ? InterpolationMode.NearestNeighbor : InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(picture, new Rectangle(Point.Empty, artwork.Size), source, GraphicsUnit.Pixel);
        }
        using var encoded = new MemoryStream();
        artwork.Save(encoded, ImageFormat.Png);
        return new(ArtworkStatus.Ready,
            "data:image/png;base64," + Convert.ToBase64String(encoded.GetBuffer(), 0, (int)encoded.Length), size);
    }

    internal static Rectangle SpotifyCoverBounds(Bitmap picture)
    {
        var whole = new Rectangle(Point.Empty, picture.Size);
        if (picture.Width != picture.Height || picture.Width < 96)
            return whole;

        // Spotify's Windows media thumbnail can be a square composite: a centered
        // square cover, a black gutter, then a white logo and wordmark. Check the
        // footer's landmarks in a normalized 300px grid before cropping anything.
        Color Pixel(int x, int y) => picture.GetPixel(x * picture.Width / 300, y * picture.Height / 300);
        static bool Dark(Color pixel) => Math.Max(pixel.R, Math.Max(pixel.G, pixel.B)) < 35;
        static bool Light(Color pixel) => Math.Min(pixel.R, Math.Min(pixel.G, pixel.B)) > 205;
        for (int x = 12; x < 300; x += 8)
            if (!Dark(Pixel(x, 242)))
                return whole;
        for (int y = 250; y < 300; y += 5)
            if (!Dark(Pixel(27, y)) || !Dark(Pixel(272, y)))
                return whole;
        if (!Light(Pixel(80, 254)) || !Light(Pixel(57, 275)) || !Light(Pixel(105, 275)) ||
            !Light(Pixel(80, 293)) || !Dark(Pixel(58, 252)) || !Dark(Pixel(104, 252)))
            return whole;

        int wordmark = 0;
        for (int y = 262; y < 288; y += 2)
            for (int x = 116; x < 245; x += 2)
                wordmark += Light(Pixel(x, y)) ? 1 : 0;
        if (wordmark is < 185 or > 510)
            return whole;

        int side = (int)Math.Round(234d / 300 * picture.Width);
        return new Rectangle((picture.Width - side) / 2, 0, side, side);
    }
}
