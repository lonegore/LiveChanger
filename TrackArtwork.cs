using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace LiveChanger;

internal static class TrackArtwork
{
    public static string Encode(Image picture, string sessionId)
    {
        var source = new Rectangle(Point.Empty, picture.Size);
        if (picture is Bitmap bitmap && sessionId.Contains("spotify", StringComparison.OrdinalIgnoreCase))
            source = SpotifyCoverBounds(bitmap);

        int longest = Math.Max(source.Width, source.Height);
        int size = Math.Min(960, longest);
        using var artwork = new Bitmap(Math.Max(1, source.Width * size / longest),
            Math.Max(1, source.Height * size / longest));
        using (var graphics = Graphics.FromImage(artwork))
        {
            graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
            graphics.DrawImage(picture, new Rectangle(Point.Empty, artwork.Size), source, GraphicsUnit.Pixel);
        }
        using var encoded = new MemoryStream();
        artwork.Save(encoded, ImageFormat.Jpeg);
        return "data:image/jpeg;base64," + Convert.ToBase64String(encoded.GetBuffer(), 0, (int)encoded.Length);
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
