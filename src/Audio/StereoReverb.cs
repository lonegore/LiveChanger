namespace LiveChanger;

internal sealed record ReverbSettings(bool Enabled = false, int Amount = 30, int DecayTenths = 22, int Brightness = 55)
{
    public bool IsValid() => Amount is >= 0 and <= 100 && DecayTenths is >= 4 and <= 60 && Brightness is >= 0 and <= 100;
}

// Fixed 48 kHz stereo feedback delay network. No delay changes or buffer
// allocations while playing; only the gains and low-pass coefficients move.
internal sealed class StereoReverb
{
    private const float MixStep = 1f / (VarispeedQueue.SampleRate * 0.035f);
    private const float Smoothing = 0.001f;
    private readonly Diffuser leftInput = new(149, 367, 613);
    private readonly Diffuser rightInput = new(181, 337, 659);
    private readonly Reflection[] lines =
    [
        new(863), new(1031), new(1217), new(1429),
        new(1601), new(1871), new(2081), new(2333)
    ];
    private float mix, targetMix, brightness, targetBrightness, level, targetLevel;

    public bool Active => mix > 0 || targetMix > 0;
    public float ReturnPeak { get; private set; }

    // Keep silent passages from leaving subnormal values in recursive filters.
    private static float Flush(float value) => Math.Abs(value) > 1e-20f ? value : 0;

    public void Configure(ReverbSettings settings)
    {
        targetMix = settings.Enabled ? settings.Amount / 100f : 0;
        targetBrightness = 0.2f + settings.Brightness * 0.0065f;
        // A trip through each line loses 60 dB per requested decay time.
        // Normalize the return so longer tails don't swamp the dry signal.
        float exponent = MathF.Log(0.001f) / (settings.DecayTenths * (VarispeedQueue.SampleRate / 10));
        float energyLoss = 0;
        foreach (var line in lines)
        {
            line.Target = MathF.Exp(exponent * line.Length);
            energyLoss += 1 - line.Target * line.Target;
            if (mix == 0) line.Feedback = line.Target;
        }
        targetLevel = MathF.Sqrt(energyLoss / lines.Length);
        if (mix == 0)
        {
            brightness = targetBrightness;
            level = targetLevel;
        }
    }

    public void Clear()
    {
        if (mix == 0) return;
        mix = 0;
        ReturnPeak = 0;
        leftInput.Clear();
        rightInput.Clear();
        foreach (var line in lines) line.Clear();
    }

    // Also expose the wet return so a scene can color only the reflections.
    public (float Left, float Right) Process(ref float left, ref float right)
    {
        if (targetMix == 0 && mix <= MixStep)
        {
            Clear();
            return default;
        }
        mix += Math.Clamp(targetMix - mix, -MixStep, MixStep);
        brightness += (targetBrightness - brightness) * Smoothing;
        level += (targetLevel - level) * Smoothing;
        float a = leftInput.Process(left) * level;
        float b = rightInput.Process(right) * level;
        Span<float> taps = stackalloc float[8];
        for (int i = 0; i < lines.Length; i++)
            taps[i] = lines[i].Read(brightness);

        float wetLeft = (taps[0] - taps[2] + taps[5] - taps[7]) * 0.5f;
        float wetRight = (taps[1] + taps[3] - taps[4] - taps[6]) * 0.5f;
        // Meter only the audible reflections. A ~160 ms release carries short
        // transients across UI updates without sending samples to the WebView.
        float peak = mix * Math.Max(Math.Abs(wetLeft), Math.Abs(wetRight));
        ReturnPeak = Math.Max(peak, ReturnPeak * 0.99987f);
        if (ReturnPeak < 1e-12f) ReturnPeak = 0;

        // Orthogonal Hadamard scattering conserves energy before damping.
        for (int stride = 1; stride < taps.Length; stride *= 2)
        {
            for (int start = 0; start < taps.Length; start += 2 * stride)
            {
                for (int i = start; i < start + stride; i++)
                {
                    float x = taps[i], y = taps[i + stride];
                    taps[i] = x + y;
                    taps[i + stride] = x - y;
                }
            }
        }
        for (int i = 0; i < lines.Length; i++)
            lines[i].Write((i & 1) == 0 ? a : b, taps[i] * 0.35355339f);

        left = Blend(left, wetLeft);
        right = Blend(right, wetRight);
        return (mix * wetLeft, mix * wetRight);
    }

    private float Blend(float dry, float wet)
    {
        float sample = dry + mix * (wet - dry * 0.45f);
        // Gradually introduce a soft knee as the return is mixed in.
        float headroom = 0.15f * mix;
        float over = Math.Abs(sample) - (1 - headroom);
        return over <= 0 ? sample : MathF.CopySign(1 - headroom * headroom / (headroom + over), sample);
    }

    private sealed class Reflection(int length)
    {
        private readonly float[] delay = new float[length];
        private int index;
        private float filtered;
        public int Length => delay.Length;
        public float Target, Feedback;

        public float Read(float coefficient)
        {
            filtered = Flush(filtered + coefficient * (delay[index] - filtered));
            return filtered;
        }

        public void Write(float input, float scattered)
        {
            Feedback += (Target - Feedback) * Smoothing;
            delay[index] = Flush(input + scattered * Feedback);
            if (++index == delay.Length) index = 0;
        }

        public void Clear()
        {
            Array.Clear(delay);
            filtered = 0;
        }
    }

    // Keep bass in the direct path and spread early reflections using
    // different all-pass delays on the two channels, even for mono music.
    private sealed class Diffuser(int first, int second, int third)
    {
        private readonly AllPass[] stages = [new(first), new(second), new(third)];
        private float bass;

        public float Process(float sample)
        {
            bass = Flush(bass + 0.018f * (sample - bass));
            sample -= bass;
            foreach (var stage in stages) sample = stage.Process(sample);
            return sample;
        }

        public void Clear()
        {
            bass = 0;
            foreach (var stage in stages) stage.Clear();
        }
    }

    private sealed class AllPass(int length)
    {
        private readonly float[] delay = new float[length];
        private int index;

        public float Process(float sample)
        {
            float output = delay[index] - 0.6f * sample;
            delay[index] = Flush(sample + 0.6f * output);
            if (++index == delay.Length) index = 0;
            return output;
        }

        public void Clear() => Array.Clear(delay);
    }
}
