using System.Runtime.InteropServices;
using NAudio.Wave;

namespace LiveChanger;

internal enum BufferLimitBehavior { JumpToLive, Preserve }
internal enum QueueState { Starting, Playing, Refilling, LiveSpeed, NearLimit, FadingToLive }

internal readonly record struct QueueStatus(double Seconds, double Rate, QueueState State, int LimitResets,
    long Written, long First, double Cursor);

internal sealed class VarispeedQueue : IWaveProvider
{
    public const int SampleRate = 48_000;
    public const int Channels = 2;
    public const int CapacitySeconds = 120;
    private const int StartupFrames = SampleRate * 65 / 1000;
    private const int BoostFrames = SampleRate / 4;
    private const int LowFrames = SampleRate * 85 / 1000;
    private const int FadeFrames = SampleRate / 100;
    private const double RateStep = 1.0 / (SampleRate * 0.40);
    internal static readonly WaveFormat CaptureFormat = new(SampleRate, 16, Channels);

    private readonly object gate = new();
    private readonly float[] ring = new float[CapacitySeconds * SampleRate * Channels];
    private readonly int frameCapacity = CapacitySeconds * SampleRate;
    private const int LimitFrames = (CapacitySeconds - 2) * SampleRate;
    private long written;
    private long first;
    private long cursor;
    private double fraction;
    private double requested = 1;
    private double rate = 1;
    private float gain;
    private double liveAnchor = StartupFrames;
    private BufferLimitBehavior limitBehavior;
    private int limitResets;
    private QueueState state = QueueState.Starting;
    private bool prepareBoost;
    private bool limiting;
    private bool inputPaused;

    public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(SampleRate, Channels);

    public void Configure(double speed, BufferLimitBehavior behavior = BufferLimitBehavior.JumpToLive)
    {
        lock (gate)
        {
            if (speed > 1 && requested <= 1)
                prepareBoost = true;
            if (speed <= 1)
                prepareBoost = false;
            if (speed >= 1 || limitBehavior != behavior)
                limiting = false;
            requested = speed;
            limitBehavior = behavior;
        }
    }

    public QueueStatus Status
    {
        get
        {
            lock (gate)
            {
                double effective = state is QueueState.Starting or QueueState.Refilling ? 0 : rate;
                return new QueueStatus(Available / SampleRate, effective, state, limitResets,
                    written, first, cursor + fraction);
            }
        }
    }

    private double Available => written - cursor - fraction;

    public void PauseInput(bool paused)
    {
        lock (gate)
            inputPaused = paused;
    }

    public void Append(ReadOnlySpan<short> samples)
    {
        int frames = samples.Length / Channels;
        lock (gate)
        {
            if (inputPaused)
                return;
            int writeSample = GetWriteIndex(frames);
            foreach (short sample in samples)
            {
                ring[writeSample++] = sample / 32768f;
                if (writeSample == ring.Length)
                    writeSample = 0;
            }
            written += frames;
        }
    }

    public void Append(ReadOnlySpan<float> samples, float multiplier)
    {
        int frames = samples.Length / Channels;
        lock (gate)
        {
            if (inputPaused)
                return;
            int writeSample = GetWriteIndex(frames);
            foreach (float sample in samples)
            {
                ring[writeSample++] = sample * multiplier;
                if (writeSample == ring.Length)
                    writeSample = 0;
            }
            written += frames;
        }
    }

    private int GetWriteIndex(int frames)
    {
        // The retained filter history is also counted in the fixed allocation.
        if (written - Math.Max(first, cursor - SincInterpolator.HalfWidth) + frames > frameCapacity)
            throw new InvalidOperationException("Буфер переполнен: захват остановлен без автоматического пропуска.");
        return (int)(written % frameCapacity) * Channels;
    }

    public void Reset()
    {
        lock (gate)
            ResetTimeline();
    }

    private void ResetTimeline()
    {
        first = cursor = written;
        fraction = 0;
        gain = 0;
        rate = 1;
        liveAnchor = StartupFrames;
        limiting = false;
        state = QueueState.Starting;
    }

    public int Read(Span<byte> buffer)
    {
        Render(MemoryMarshal.Cast<byte, float>(buffer));
        return buffer.Length;
    }

    internal void Render(Span<float> output)
    {
        lock (gate)
        {
            double target = SelectRate();
            if (state is QueueState.Starting or QueueState.Refilling)
            {
                output.Clear();
                return;
            }

            bool jump = state == QueueState.FadingToLive;
            float gainStep = (jump ? -1f : 1f) / FadeFrames;
            for (int i = 0; i < output.Length; i += Channels)
            {
                if (written - cursor <= SincInterpolator.HalfWidth)
                {
                    // Hardware starvation is possible (for example after a device pause).
                    // Resume at the same cursor once fresh input is available.
                    state = QueueState.Refilling;
                    gain = 0;
                    output[i..].Clear();
                    break;
                }

                rate += Math.Clamp(target - rate, -RateStep, RateStep);
                gain = Math.Clamp(gain + gainStep, 0, 1);
                ReadFrame(output[i..]);
                fraction += rate;
                int step = (int)fraction;
                cursor += step;
                fraction -= step;

                if (jump && gain <= 0)
                {
                    ResetTimeline();
                    limitResets++;
                    output[(i + Channels)..].Clear();
                    break;
                }
            }
        }
    }

    private double SelectRate()
    {
        double available = Available;
        if (state is QueueState.Starting or QueueState.Refilling)
        {
            bool needBoostReserve = requested > 1 && state == QueueState.Starting;
            if (available < (needBoostReserve ? BoostFrames : StartupFrames))
                return 1;

            prepareBoost = false;
            state = requested > 1 && !needBoostReserve ? QueueState.LiveSpeed : QueueState.Playing;
            rate = 1;
        }

        if (requested < 1 && (available >= LimitFrames || state == QueueState.FadingToLive))
        {
            if (limitBehavior == BufferLimitBehavior.JumpToLive)
            {
                state = QueueState.FadingToLive;
                return rate;
            }
            limiting = true;
        }
        if (limiting)
        {
            state = QueueState.NearLimit;
            return FollowClock(available, LimitFrames + SampleRate / 4, 0.015);
        }

        if (requested <= 1)
        {
            if (state != QueueState.Playing)
                liveAnchor = Math.Max(StartupFrames, available);
            state = QueueState.Playing;
            if (requested < 1)
                liveAnchor = Math.Max(StartupFrames, available);
            return requested < 1 ? requested : FollowClock(available, liveAnchor, 0.006);
        }

        if ((prepareBoost && available < BoostFrames) ||
            (state == QueueState.Playing && available < LowFrames))
        {
            state = QueueState.LiveSpeed;
            liveAnchor = Math.Max(StartupFrames, available);
        }
        prepareBoost = false;

        if (state == QueueState.LiveSpeed && available < BoostFrames)
            return FollowClock(available, liveAnchor, 0.006);

        // Returning to 1x after a boost should hold the remaining delay,
        // rather than slowly rebuilding the old pre-boost backlog.
        liveAnchor = available;
        state = QueueState.Playing;
        return requested;
    }

    private static double FollowClock(double available, double anchor, double maxCorrection) =>
        1 + Math.Clamp((available - anchor) / SampleRate * 0.08, -maxCorrection, maxCorrection);

    private void ReadFrame(Span<float> output)
    {
        ReadOnlySpan<float> coefficients = SincInterpolator.At(fraction, rate);
        long start = cursor - SincInterpolator.HalfWidth + 1;
        int index = (int)((start + frameCapacity) % frameCapacity) * Channels;
        float left = 0, right = 0;
        for (int tap = 0; tap < coefficients.Length; tap++)
        {
            if (start + tap >= first)
            {
                left += ring[index] * coefficients[tap];
                right += ring[index + 1] * coefficients[tap];
            }
            index += Channels;
            if (index == ring.Length)
                index = 0;
        }
        output[0] = left * gain;
        output[1] = right * gain;
    }
}
