using System.Numerics;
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
    private const int OutgoingFrames = SampleRate * 25 / 1000;
    private const int SpliceOutFrames = SampleRate * 15 / 1000;
    private const int SpliceFrames = SampleRate / 200;
    private const double RateStep = 1.0 / (SampleRate * 0.40);
    internal static readonly WaveFormat CaptureFormat = new(SampleRate, 16, Channels);

    private readonly object gate = new();
    private readonly StereoReverb reverb = new();
    private readonly StereoTone tone = new();
    private readonly float[] ring;
    private readonly float[] tail = new float[OutgoingFrames * Channels];
    private int tailIndex = OutgoingFrames * Channels;
    private readonly int frameCapacity;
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
    private long protectUntil;

    public VarispeedQueue(bool directOutput = false)
    {
        // In direct mode the source already runs at the requested speed.
        // Only endpoint clock drift and scheduling jitter need buffering.
        frameCapacity = (directOutput ? 2 : CapacitySeconds) * SampleRate;
        ring = new float[frameCapacity * Channels];
    }

    public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(SampleRate, Channels);

    public void Configure(double speed, BufferLimitBehavior behavior = BufferLimitBehavior.JumpToLive)
    {
        if (frameCapacity < CapacitySeconds * SampleRate && speed != 1)
            throw new InvalidOperationException("Direct output requires source-side speed control.");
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

    public void ConfigureEffects(EffectSettings settings)
    {
        lock (gate)
        {
            reverb.Configure(settings.Bypassed ? settings.Reverb with { Enabled = false } : settings.Reverb);
            tone.Configure(settings.Bass, settings.Equalizer, settings.Bypassed, settings.Atmosphere);
        }
    }

    public (float Reverb, float Bass) EffectPeaks
    {
        get { lock (gate) return (reverb.ReturnPeak, tone.BassPeak); }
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
            CommitInput(frames);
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
            if (multiplier == 1 && samples.Length <= ring.Length)
            {
                int count = Math.Min(samples.Length, ring.Length - writeSample);
                samples[..count].CopyTo(ring.AsSpan(writeSample));
                samples[count..].CopyTo(ring);
            }
            else
            {
                foreach (float sample in samples)
                {
                    ring[writeSample++] = sample * multiplier;
                    if (writeSample == ring.Length)
                        writeSample = 0;
                }
            }
            CommitInput(frames);
        }
    }

    // A seek acknowledgement is not an audio timestamp. The actual splice
    // may arrive before the reply or several capture packets after the reset.
    public void SetSeeking(bool seeking)
    {
        lock (gate)
            protectUntil = seeking ? long.MaxValue : written + SampleRate / 2;
    }

    private void CommitInput(int frames)
    {
        long start = written;
        written += frames;
        if (start - SpliceFrames >= protectUntil || protectUntil == 0) return;

        // Use the existing FIFO as lookahead. Scan each boundary once, even
        // across capture callbacks, without touching the resampler's history.
        long editable = gain == 0 ? cursor : cursor + SincInterpolator.HalfWidth;
        long from = Math.Max(Math.Max(first + 1, editable), start - SpliceFrames);
        long end = Math.Min(written - SpliceFrames, protectUntil);
        for (long frame = from; frame < end; frame++)
        {
            if (!IsSplice(frame, 0) && !IsSplice(frame, 1)) continue;
            // Use more of the queued audio for the fade-out without adding
            // lookahead or softening the attack of the new section further.
            int before = (int)Math.Min(SpliceOutFrames, frame - editable);
            for (int i = 0; i < before; i++)
                Taper(frame - i - 1, (float)i / before);
            for (int i = 0; i < SpliceFrames; i++)
                Taper(frame + i, (float)i / SpliceFrames);
        }
    }

    private bool IsSplice(long frame, int channel)
    {
        float At(long n) => ring[(int)(n % frameCapacity) * Channels + channel];
        float left = At(frame - 1), right = At(frame);
        float step = Math.Abs(right - left);
        if (step < 0.01f) return false;

        // Only isolated jumps or a hard cut to/from digital silence. A loud
        // but continuous waveform has comparable slopes on either side.
        bool silentLeft = left == 0, silentRight = right == 0;
        bool isolated = true;
        for (int i = 1; i <= 16; i++)
        {
            float a = At(Math.Max(first, frame - 1 - i)), b = At(frame + i);
            silentLeft &= a == 0;
            silentRight &= b == 0;
            isolated &= Math.Max(Math.Abs(a - left), Math.Abs(b - right)) * 3 < step;
            if (!isolated && !silentLeft && !silentRight) return false;
            left = a;
            right = b;
        }
        return true;
    }

    private static float SmoothGain(float t) => t * t * (3 - 2 * t);

    private void Taper(long frame, float t)
    {
        int index = (int)(frame % frameCapacity) * Channels;
        float level = SmoothGain(t);
        ring[index] *= level;
        ring[index + 1] *= level;
    }

    private int GetWriteIndex(int frames)
    {
        // The retained filter history is also counted in the fixed allocation.
        if (written - Math.Max(first, cursor - SincInterpolator.HalfWidth) + frames > frameCapacity)
            throw new InvalidOperationException("Буфер переполнен: захват остановлен без автоматического пропуска.");
        return (int)(written % frameCapacity) * Channels;
    }

    public void Reset(bool fadeOut = false)
    {
        lock (gate)
        {
            if (!fadeOut)
                tailIndex = tail.Length;
            else if (gain > 0)
            {
                // Fade the next 25 ms at the current phase while the new
                // queue fills. Repeated seeks must not restart this tail.
                int frames = Math.Clamp((int)((Available - SincInterpolator.HalfWidth) / rate), 0, OutgoingFrames);
                tailIndex = tail.Length - frames * Channels;
                float startGain = gain;
                for (int i = 0; i < frames; i++)
                {
                    gain = startGain * SmoothGain((float)(frames - i - 1) / frames);
                    ReadAndAdvance(tail.AsSpan(tailIndex + i * Channels));
                }
            }
            ResetTimeline();
        }
    }

    private void ResetTimeline()
    {
        reverb.Clear();
        tone.Clear();
        first = cursor = written;
        fraction = 0;
        gain = 0;
        rate = 1;
        liveAnchor = StartupFrames;
        limiting = false;
        state = QueueState.Starting;
    }

    internal volatile VstRack? Vst;

    public int Read(Span<byte> buffer)
    {
        var samples = MemoryMarshal.Cast<byte, float>(buffer);
        Render(samples);
        Vst?.Process(samples);
        return buffer.Length;
    }

    internal void Render(Span<float> output)
    {
        lock (gate)
        {
            if (tailIndex < tail.Length)
            {
                int count = Math.Min(output.Length, tail.Length - tailIndex);
                tail.AsSpan(tailIndex, count).CopyTo(output);
                tailIndex += count;
                output = output[count..];
                if (output.IsEmpty) return;
            }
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
                long remaining = written - cursor - SincInterpolator.HalfWidth;
                if (remaining <= 0)
                {
                    // Hardware starvation is possible (for example after a device pause).
                    // Resume at the same cursor once fresh input is available.
                    state = QueueState.Refilling;
                    gain = 0;
                    reverb.Clear();
                    tone.Clear();
                    output[i..].Clear();
                    break;
                }

                rate += Math.Clamp(target - rate, -RateStep, RateStep);
                gain = Math.Clamp(gain + gainStep, 0, 1);
                // A delayed capture callback can drain the reserve under load.
                // Ease into silence instead of cutting the last sample to zero.
                if (!jump && remaining < FadeFrames / 2)
                    gain = Math.Min(gain, remaining / (FadeFrames / 2f));
                ReadAndAdvance(output[i..]);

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

    private void ReadAndAdvance(Span<float> output)
    {
        ReadOnlySpan<float> coefficients = SincInterpolator.At(fraction, rate);
        long start = cursor - SincInterpolator.HalfWidth + 1;
        if (start < first)
        {
            coefficients = coefficients[(int)(first - start)..];
            start = first;
        }
        // Accumulate both channels together, preserving tap order even at the ring boundary.
        var frames = MemoryMarshal.Cast<float, Vector2>(ring.AsSpan());
        int index = (int)(start % frameCapacity);
        int count = Math.Min(coefficients.Length, frameCapacity - index);
        Vector2 sum = default;
        for (int tap = 0; tap < count; tap++)
            sum += frames[index + tap] * coefficients[tap];
        for (int tap = count; tap < coefficients.Length; tap++)
            sum += frames[tap - count] * coefficients[tap];
        float left = sum.X, right = sum.Y;
        // Process heard time, not captured time. The same final envelope
        // fades both the direct sound and reflections on seeks and resets.
        if (reverb.Active) reverb.Process(ref left, ref right);
        if (tone.Active) tone.Process(ref left, ref right);
        output[0] = left * gain;
        output[1] = right * gain;
        fraction += rate;
        int step = (int)fraction;
        cursor += step;
        fraction -= step;
    }
}
