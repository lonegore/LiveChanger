namespace LiveChanger;

internal sealed record BassSettings(bool Enabled = false, int GainTenths = 60, int Frequency = 60, int WidthTenths = 24,
    int Saturation = 0)
{
    public bool IsValid() => GainTenths is >= 0 and <= 180 && Frequency is >= 40 and <= 160 &&
        WidthTenths is >= 5 and <= 40 && Saturation is >= 0 and <= 100;
}

internal sealed record EqualizerSettings
{
    public static ReadOnlySpan<int> Frequencies => [32, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    public bool Enabled { get; init; }
    public int[] HalfDb { get; init; } = new int[Frequencies.Length];
    public int LevelHalfDb { get; init; }
    public bool IsValid() => LevelHalfDb is >= -24 and <= 24 && HalfDb?.Length == Frequencies.Length &&
        HalfDb.All(value => value is >= -24 and <= 24);
}

// State-variable bell filter. Smooth the tuning and damping, not the delay
// states, so even large changes in frequency leave the waveform continuous.
internal sealed class StereoTone
{
    private const int Ramp = VarispeedQueue.SampleRate * 35 / 1000;
    private const float MixStep = 1f / Ramp;
    private readonly Band[] bands = new Band[EqualizerSettings.Frequencies.Length];
    private readonly StereoAtmosphere atmosphere = new();
    private Band bass;
    private float mix, targetMix, reduction;
    private float level = 1, targetLevel = 1, levelStep;
    private float saturation, targetSaturation;

    public bool Active => mix > 0 || targetMix > 0;
    public float BassPeak { get; private set; }

    public void Configure(BassSettings settings, EqualizerSettings equalizer, bool bypassed = false,
        AtmosphereSettings? scene = null)
    {
        bool boost = settings.Enabled && settings.GainTenths > 0;
        bool eq = equalizer.Enabled && (equalizer.LevelHalfDb != 0 || equalizer.HalfDb.AsSpan().ContainsAnyExcept(0));
        // Fade the complete chain (including limiter gain) back to dry.
        bool immerse = scene is { Enabled: true, Depth: > 0 };
        targetMix = !bypassed && (boost || eq || immerse) ? 1 : 0;
        if (targetMix == 0) return;
        targetLevel = eq ? MathF.Pow(10, equalizer.LevelHalfDb / 40f) : 1;
        if (mix == 0) level = targetLevel;
        levelStep = Math.Abs(targetLevel - level) / Ramp;
        atmosphere.Configure(immerse ? scene : null);
        targetSaturation = settings.Saturation / 100f;
        if (mix == 0) saturation = targetSaturation;
        bass.Configure(settings.Frequency, settings.WidthTenths / 10f, boost ? settings.GainTenths / 10f : 0, mix == 0);
        for (int i = 0; i < bands.Length; i++)
        {
            bands[i].Configure(EqualizerSettings.Frequencies[i], 1, eq ? equalizer.HalfDb[i] * 0.5f : 0, mix == 0);
        }
    }

    public void Clear()
    {
        bass.Clear();
        atmosphere.Clear();
        foreach (ref Band band in bands.AsSpan()) band.Clear();
        mix = reduction = BassPeak = 0;
        level = targetLevel;
        saturation = targetSaturation;
    }

    public void Process(ref float left, ref float right)
    {
        if (targetMix == 0 && mix <= MixStep)
        {
            Clear();
            return;
        }
        mix += Math.Clamp(targetMix - mix, -MixStep, MixStep);
        float l = left, r = right;
        if (saturation != targetSaturation)
            saturation += Math.Clamp(targetSaturation - saturation, -MixStep, MixStep);
        float lowPeak = bass.Active ? bass.Process(ref l, ref r, saturation) : 0;
        foreach (ref Band band in bands.AsSpan())
            if (band.Active) band.Process(ref l, ref r);

        if (level != targetLevel) level += Math.Clamp(targetLevel - level, -levelStep, levelStep);
        l *= level;
        r *= level;
        if (atmosphere.Active) atmosphere.Process(ref l, ref r);

        float gain = Limit(l, r, ref reduction);
        left += mix * (l * gain - left);
        right += mix * (r * gain - right);
        BassPeak = Math.Max(mix * gain * level * lowPeak, Flush(BassPeak * 0.99982f));
    }

    // Linked limiting preserves stereo balance without look-ahead delay.
    internal static float Limit(float l, float r, ref float reduction)
    {
        float peak = Math.Max(Math.Abs(l), Math.Abs(r));
        float over = peak - 0.90f;
        // Compute gain directly: subtracting near-unity reduction from 1
        // loses precision when several boosts stack at the same frequency.
        float ceiling = over > 0 ? (1 - 0.01f / (0.10f + over)) / peak : 1;
        reduction = Math.Max(1 - ceiling, Flush(reduction * 0.99987f));
        return Math.Min(ceiling, 1 - reduction);
    }

    private static float Flush(float value) => Math.Abs(value) > 1e-20f ? value : 0;

    private struct Band
    {
        private Channel first, second;
        private float tuning, damping, boost, norm;
        private float targetTuning, targetDamping, targetBoost;
        private float tuningStep, dampingStep, boostStep;
        private int remaining;
        public readonly bool Active => remaining > 0 || boost != 0;

        public void Configure(int frequency, float width, float db, bool immediate)
        {
            if (db == 0 && targetBoost == 0) return;
            float amplitude = MathF.Pow(10, db / 40);
            float omega = MathF.Tau * frequency / VarispeedQueue.SampleRate;
            float g = MathF.Tan(omega / 2);
            // Compensate for compression of the digital frequency axis near Nyquist.
            float k = 2 * MathF.Sinh(MathF.Log(2) * 0.5f * width * omega / MathF.Sin(omega)) / amplitude;
            float b = amplitude * amplitude - 1;
            if (g == targetTuning && k == targetDamping && b == targetBoost) return;
            if (!Active)
            {
                tuning = g;
                damping = k;
            }
            targetTuning = g;
            targetDamping = k;
            targetBoost = b;
            if (immediate)
            {
                Clear();
                return;
            }
            remaining = Ramp;
            tuningStep = (g - tuning) / Ramp;
            dampingStep = (k - damping) / Ramp;
            boostStep = (b - boost) / Ramp;
        }

        public void Clear()
        {
            first = second = default;
            remaining = 0;
            SetTarget();
        }

        private void SetTarget()
        {
            tuning = targetTuning;
            damping = targetDamping;
            boost = targetBoost;
            norm = 1 / (1 + tuning * (tuning + damping));
        }

        // Blend a soft knee into the added band only. Keep the original
        // signal and the EQ linear even at maximum bass saturation.
        private static float Soften(float x, float amount) =>
            x + amount * 0.65f * (x / MathF.Sqrt(1 + 16 * x * x) - x);

        public float Process(ref float left, ref float right, float saturation = 0)
        {
            if (remaining > 0)
            {
                if (--remaining == 0)
                {
                    if (targetBoost == 0)
                    {
                        Clear();
                        return 0;
                    }
                    SetTarget();
                }
                else
                {
                    tuning += tuningStep;
                    damping += dampingStep;
                    boost += boostStep;
                    norm = 1 / (1 + tuning * (tuning + damping));
                }
            }
            float a = first.Band(left, tuning, norm) * damping;
            float b = second.Band(right, tuning, norm) * damping;
            left += saturation > 0 ? Soften(a * boost, saturation) : a * boost;
            right += saturation > 0 ? Soften(b * boost, saturation) : b * boost;
            return Math.Max(Math.Abs(a), Math.Abs(b));
        }
    }

    private struct Channel
    {
        private float band, low;

        public float Band(float input, float g, float norm)
        {
            float v = (band + g * (input - low)) * norm;
            band = 2 * v - band;
            low += 2 * g * v;
            // Clearing only the band at its zero crossing can strand a DC
            // residue in the second integrator during long silences.
            if (Math.Max(Math.Abs(band), Math.Abs(low)) < 1e-20f)
                band = low = 0;
            return v;
        }
    }
}
