namespace LiveChanger;

// GSMTC describes the source player. Keep its observations on the capture frame
// axis so that changes follow the same queue and resets as the processed audio.
internal sealed class MediaHistory
{
    private readonly List<Observation> observations = [];

    public void Clear() => observations.Clear();

    public void Add(long frame, TrackInfo track, double position, double duration, double rate)
    {
        if (observations.Count > 0)
        {
            var last = observations[^1];
            frame = Math.Max(frame, last.Frame);
            if (last.Track == track && last.Duration == duration && last.Rate == rate &&
                Math.Abs(last.PositionAt(frame) - position) < 0.3)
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
        for (int i = observations.Count - 1; i >= 0; i--)
        {
            var item = observations[i];
            if (item.Frame <= frame)
                return new MediaDisplay(item.Track, item.PositionAt(frame), item.Duration, item.Rate);
        }
        return null;
    }

    private sealed record Observation(long Frame, TrackInfo Track, double Position, double Duration, double Rate)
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
    public string? Artwork { get; set; }
}

internal readonly record struct MediaDisplay(TrackInfo Track, double Position, double Duration, double Rate);
