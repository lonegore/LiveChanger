namespace LiveChanger;

internal static class SincInterpolator
{
    internal const int HalfWidth = 16;
    private const int Taps = 2 * HalfWidth;
    private const int Phases = 256;
    private const int SpeedBands = 32;
    private const double MaxBoost = 0.25;
    private static readonly float[] Kernels = BuildKernels();

    internal static void Prepare() => GC.KeepAlive(Kernels);

    internal static ReadOnlySpan<float> At(double fraction, double speed)
    {
        int phase = (int)(fraction * Phases + 0.5);
        int band = Math.Clamp((int)Math.Ceiling((speed - 1) * (SpeedBands / MaxBoost)), 0, SpeedBands);
        return Kernels.AsSpan((band * (Phases + 1) + phase) * Taps, Taps);
    }

    private static float[] BuildKernels()
    {
        var result = new float[(SpeedBands + 1) * (Phases + 1) * Taps];
        for (int band = 0; band <= SpeedBands; band++)
        {
            // Low-pass before skipping input samples at speeds above unity.
            double cutoff = 1 / (1 + MaxBoost * band / SpeedBands);
            for (int phase = 0; phase <= Phases; phase++)
            {
                int offset = (band * (Phases + 1) + phase) * Taps;
                double sum = 0;
                for (int tap = 0; tap < Taps; tap++)
                {
                    double x = tap - HalfWidth + 1 - (double)phase / Phases;
                    double window = 0.5 + 0.5 * Math.Cos(Math.PI * x / HalfWidth);
                    double sinc = x == 0 ? cutoff : Math.Sin(Math.PI * x * cutoff) / (Math.PI * x);
                    result[offset + tap] = (float)(sinc * window);
                    sum += result[offset + tap];
                }
                for (int tap = 0; tap < Taps; tap++)
                    result[offset + tap] /= (float)sum;
            }
        }
        return result;
    }
}
