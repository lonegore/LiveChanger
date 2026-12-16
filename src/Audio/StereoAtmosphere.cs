namespace LiveChanger;

internal sealed record AtmosphereSettings(bool Enabled = false, int First = 0, int Second = 5,
    int Blend = 0, int Depth = 75, int Color = 0, int Space = 0)
{
    public bool IsValid() => First is >= 0 and < 8 && Second is >= 0 and < 8 &&
        Blend is >= 0 and <= 100 && Depth is >= 0 and <= 100 &&
        Color is >= -100 and <= 100 && Space is >= -100 and <= 100;
}

// Morph a single acoustic space rather than running two rooms and switching
// their tails. The manual reverb, EQ and bass remain independently adjustable.
internal sealed class StereoAtmosphere
{
    internal readonly record struct Scene(float Cutoff, float Low, float Air, float Width,
        float Drive, float Tape, float Room, float Decay, float Brightness,
        float Water = 0, float Road = 0, float Echo = 0, float Shimmer = 0);

    // Stable indices shared with the gallery and portable sound presets.
    private static readonly Scene[] Scenes =
    [
        new(13500, 1.85f, .12f, 1.32f, .34f, 0, 14, 9, 54, Road: 1), // Midnight Drive
        new(1580, 0.35f, -0.38f, 1.24f, 0, 0, 79, 43, 16, 1),     // Underwater
        new(7700, -0.36f, 0.08f, 1.12f, 0, 0, 86, 47, 69),        // Empty Mall
        new(360, 0.55f, -0.5f, 0.08f, 0.14f, 0, 12, 6, 8),       // Next Room
        new(8800, 0.31f, 0.08f, 0.72f, 1.65f, 1, 5, 6, 32),      // Old Cassette
        new(15400, -.04f, .09f, 1.12f, 0, 0, 53, 59, 72, Shimmer: 1), // Dreamscape
        new(4400, 1.25f, -0.14f, 0.95f, 0.62f, 0, 42, 18, 19),   // Underground
        new(13200, -.08f, .16f, 1.04f, .1f, 0, 40, 35, 62, Echo: 1) // Distant Memory
    ];

    internal static IReadOnlyList<Scene> Presets => Scenes;

    private const float Step = 1f / (VarispeedQueue.SampleRate * 0.06f);
    private readonly StereoReverb room = new();
    private readonly Channel first = new(), second = new();
    private readonly MemoryEcho reflections = new();
    private readonly OctaveReturn leftGlow = new(2400), rightGlow = new(3000);
    private readonly TapeWear wear = new();
    private float mix, depth, cutoff, low, air, width, drive, tape, water;
    private float targetCutoff, targetLow, targetAir, targetWidth, targetDrive, targetTape, targetWater;
    private float road, targetRoad, echo, targetEcho, shimmer, targetShimmer;
    private int index;
    private double phase;

    public bool Active => mix > 0 || depth > 0;

    public void Configure(AtmosphereSettings? settings)
    {
        if (settings == null)
        {
            depth = 0;
            return;
        }
        // Select the endpoint exactly, without rounding the other scene into it.
        var a = Scenes[settings.Blend == 100 ? settings.Second : settings.First];
        var b = Scenes[settings.Second];
        float blend = settings.Blend / 100f;
        float color = settings.Color / 100f, space = settings.Space / 100f;
        float Between(float x, float y) => x + (y - x) * blend;
        // Interpolate on a log-frequency scale so the midpoint between a
        // closed door and open air doesn't already sound fully open.
        float hz = a.Cutoff * MathF.Pow(b.Cutoff / a.Cutoff, blend) * MathF.Pow(2, color * 1.6f);
        targetCutoff = 1 - MathF.Exp(-MathF.Tau * Math.Min(hz, 22000) / VarispeedQueue.SampleRate);
        targetLow = Between(a.Low, b.Low) - color * 0.38f;
        targetAir = Between(a.Air, b.Air) + color * 0.52f;
        targetWidth = Math.Clamp(Between(a.Width, b.Width) + space * 0.44f, 0, 1.65f);
        targetDrive = Between(a.Drive, b.Drive);
        targetTape = Between(a.Tape, b.Tape);
        targetWater = Between(a.Water, b.Water);
        targetRoad = Between(a.Road, b.Road);
        targetEcho = Between(a.Echo, b.Echo) * (1 + Math.Min(space, 0));
        targetShimmer = Between(a.Shimmer, b.Shimmer) * (1 + Math.Min(space, 0));
        depth = settings.Depth / 100f;
        int amount = (int)MathF.Round(Between(a.Room, b.Room) * (1 - Math.Abs(space)) + Math.Max(0, space) * 100);
        int decay = (int)MathF.Round(Between(a.Decay, b.Decay) * (1 - Math.Abs(space)) + (space > 0 ? 60 : -4) * space);
        int brightness = (int)Math.Clamp(Between(a.Brightness, b.Brightness) + color * 22, 0, 100);
        room.Configure(new(true, amount, decay, brightness));
        if (mix == 0) SetTargets();
    }

    private void SetTargets()
    {
        cutoff = targetCutoff;
        low = targetLow;
        air = targetAir;
        width = targetWidth;
        drive = targetDrive;
        tape = targetTape;
        water = targetWater;
        road = targetRoad;
        echo = targetEcho;
        shimmer = targetShimmer;
    }

    public void Clear()
    {
        if (mix == 0) return;
        mix = 0;
        index = 0;
        phase = 0;
        wear.Clear();
        reflections.Clear();
        leftGlow.Clear();
        rightGlow.Clear();
        first.Clear();
        second.Clear();
        room.Clear();
        SetTargets();
    }

    private static float Smooth(float value, float target) =>
        Math.Abs(target - value) < 1e-6f ? target : value + (target - value) * 0.0007f;

    public void Process(ref float left, ref float right)
    {
        if (depth == 0 && mix <= Step)
        {
            Clear();
            return;
        }
        mix += Math.Clamp(depth - mix, -Step, Step);
        cutoff = Smooth(cutoff, targetCutoff);
        low = Smooth(low, targetLow);
        air = Smooth(air, targetAir);
        width = Smooth(width, targetWidth);
        drive = Smooth(drive, targetDrive);
        tape = Smooth(tape, targetTape);
        water = Smooth(water, targetWater);
        road = Smooth(road, targetRoad);
        echo = Smooth(echo, targetEcho);
        shimmer = Smooth(shimmer, targetShimmer);
        phase += Math.Tau / VarispeedQueue.SampleRate;
        if (phase >= Math.Tau * 10) phase -= Math.Tau * 10;
        float t = (float)phase;
        first.Write(index, left);
        second.Write(index, right);
        float l = left, r = right;
        if (tape > 0)
        {
            // Both heads follow the same slow wow and faster capstan flutter.
            // Crossfade the tap, not its delay, when changing scenes.
            float delay = 125 + 78 * MathF.Sin(t * .8f) + 16 * MathF.Sin(t * 1.7f)
                + 6 * MathF.Sin(t * 6.3f) + 1.6f * MathF.Sin(t * 12.7f);
            l += tape * (first.Read(index, delay) - left);
            r += tape * (second.Read(index, delay) - right);
            wear.Process(ref l, ref r, tape);
        }
        else wear.Clear();
        float filter = cutoff;
        if (water > 0)
        {
            // A drifting pair of early reflections gives even a mono source
            // sideways motion. Keep the low-pass inside its stable range.
            float drift = 90 * MathF.Sin(t * .4f) + 24 * MathF.Sin(t * 1.1f);
            l += .38f * water * (first.Read(index, 560 + drift) - left);
            r += .38f * water * (second.Read(index, 700 - drift) - right);
            filter = Math.Min(1, cutoff * (1 + water * .43f * MathF.Sin(t * .3f)));
        }
        l = first.Color(l, filter, low, air, drive);
        r = second.Color(r, filter, low, air, drive);
        if (road > 0)
        {
            // Moving roadside reflections pass on alternate sides, leaving
            // the deep bass and the direct vocal fixed in the centre.
            float pan = MathF.Sin(t * .3f);
            float sweep = 105 * MathF.Sin(t * .6f);
            l += road * (.23f + .16f * pan) * first.Passing(index, 410 + sweep);
            r += road * (.23f - .16f * pan) * second.Passing(index, 660 - sweep);
        }
        index = (index + 1) & Channel.Mask;
        float side = (l - r) * (width - 1) * 0.5f;
        l += side;
        r -= side;
        float sendLeft = l, sendRight = r;
        var wet = room.Active ? room.Process(ref l, ref r) : default;
        if (shimmer > 0)
        {
            // A quiet early reflection fills notches in the late room response.
            // Both pass through the octave delay; the direct voice stays put.
            float sway = .24f * MathF.Sin(t * .2f);
            float glowLeft = leftGlow.Process(.21f * sendLeft + wet.Left);
            float glowRight = rightGlow.Process(.21f * sendRight + wet.Right);
            l += shimmer * ((1.12f + sway) * glowLeft - .32f * wet.Left);
            r += shimmer * ((1.12f - sway) * glowRight - .32f * wet.Right);
        }
        else if (leftGlow.Active)
        {
            leftGlow.Clear();
            rightGlow.Clear();
        }
        if (echo > 0) reflections.Process(ref l, ref r, echo, t);
        else reflections.Clear();
        left += (l - left) * mix;
        right += (r - right) * mix;
    }

    // Two overlapping heads read at double speed. Each restarts at zero
    // weight, so the octave has no splice clicks and never feeds back.
    private sealed class OctaveReturn(int hop)
    {
        private const int Mask = 8191;
        private const int PreDelay = 1920;
        private readonly float[] history = new float[Mask + 1];
        private int index, position, available;
        private float bass, high, mid, soft;
        public bool Active => available > 0;

        public void Clear()
        {
            position = available = 0;
            bass = high = mid = soft = 0;
        }

        public float Process(float sample)
        {
            // Leave the bass in place and roll off sibilance before transposition.
            bass = Filter(bass, sample, .03f);
            high = Filter(high, sample - bass, .34f);
            mid = Filter(mid, high, .34f);
            soft = Filter(soft, mid, .34f);
            history[index] = soft;
            int delay = PreDelay + hop - position;
            float a = available >= delay ? history[(index - delay) & Mask] : 0;
            float b = available >= delay + hop ? history[(index - delay - hop) & Mask] : 0;
            float u = (float)position / hop;
            if (++position == hop) position = 0;
            available = Math.Min(available + 1, Mask);
            index = (index + 1) & Mask;
            return a + (b - a) * (u * u * (3 - 2 * u));
        }
    }

    // Keep the original attack clear. Only the returning fragments drift in
    // pitch, lose their extremes and alternate sides as they fade into the room.
    private sealed class MemoryEcho
    {
        private const int Mask = 32767;
        private readonly float[] history = new float[Mask + 1];
        private int index, available;
        private float bass, presence;

        public void Clear()
        {
            available = 0;
            bass = presence = 0;
        }

        public void Process(ref float left, ref float right, float amount, float t)
        {
            float mid = (left + right) * .5f;
            bass = Filter(bass, mid, .029f);
            presence = Filter(presence, mid - bass, .37f);
            history[index] = presence;
            float drift = 32 * MathF.Sin(t * .7f) + 10 * MathF.Sin(t * 1.1f);
            float a = Read(11040 + drift);
            float b = Read(21504 - drift);
            float c = Read(31488 + drift);
            left += amount * (.45f * a + .09f * b + .17f * c);
            right += amount * (.14f * a + .29f * b + .10f * c);
            index = (index + 1) & Mask;
            available = Math.Min(available + 1, Mask);
        }

        private float Read(float delay)
        {
            if (available < delay) return 0;
            return Tap(history, Mask, index, delay);
        }
    }

    private sealed class TapeWear
    {
        private const int Rate = VarispeedQueue.SampleRate;
        private uint noise = (uint)Random.Shared.Next();
        private float envelope, lowLeft, lowRight, strength, dust, crackle;
        private int wait, remaining, duration;

        public void Clear()
        {
            envelope = lowLeft = lowRight = dust = crackle = 0;
            wait = remaining = duration = 0;
        }

        private float Noise()
        {
            noise = unchecked(noise * 1664525u + 1013904223u);
            return (int)noise / 2147483648f;
        }

        public void Process(ref float left, ref float right, float amount)
        {
            envelope = Math.Max(Math.Max(Math.Abs(left), Math.Abs(right)), envelope * .9997f);
            if (envelope < 1e-6f) envelope = 0;
            lowLeft = Filter(lowLeft, left, .13f);
            lowRight = Filter(lowRight, right, .13f);
            if (envelope == 0) return;

            // Worn patches briefly lose treble and raise the noise floor.
            // The same smooth envelope drives both heads, never a hard mute.
            float patch = 0;
            if (remaining > 0)
            {
                float fade = MathF.Sin(MathF.PI * remaining-- / duration);
                patch = strength * fade * fade;
            }
            else if (wait == 0)
            {
                wait = (int)(Rate * (duration == 0 ? 1.25f + .5f * Noise() : 3.5f + 1.8f * Noise()));
            }
            else if (--wait == 0)
            {
                remaining = duration = (int)(Rate * (.082f + .049f * Noise()));
                strength = .7f + .25f * Noise();
            }
            float wet = amount * amount;
            // A short, rounded burst of surface noise, shared by both channels.
            // Scale it with the music so quiet passages stay quiet.
            float grain = Noise();
            if (grain > .9995f) dust = .035f + .022f * Noise();
            else dust = FlushDust(dust * .979f);
            crackle = Filter(crackle, dust, .17f);
            float floor = wet * Math.Min(envelope, .3f);
            float hiss = floor * (.013f + .018f * patch);
            float tick = floor * crackle * grain;
            float loss = wet * patch * .62f;
            left += loss * (lowLeft - left) + Noise() * hiss + tick;
            right += loss * (lowRight - right) + Noise() * hiss + tick;
        }

        private static float FlushDust(float value) => value < 1e-8f ? 0 : value;
    }

    private static float Tap(float[] history, int mask, int index, float delay)
    {
        int position = index - (int)delay;
        float a = history[position & mask];
        float b = history[(position - 1) & mask];
        return a + (b - a) * (delay - (int)delay);
    }

    private static float Filter(float value, float input, float amount)
    {
        float next = value + (input - value) * amount;
        return Math.Abs(next) < 1e-20f ? 0 : next;
    }

    private sealed class Channel
    {
        public const int Mask = 1023;
        private readonly float[] history = new float[Mask + 1];
        private float wall, body, treble, passingBass;

        public void Clear()
        {
            Array.Clear(history);
            wall = body = treble = passingBass = 0;
        }

        public void Write(int index, float sample) => history[index] = sample;

        public float Read(int index, float delay) => Tap(history, Mask, index, delay);

        public float Passing(int index, float delay)
        {
            float reflection = Read(index, delay);
            passingBass = Filter(passingBass, reflection, .04f);
            return reflection - passingBass;
        }

        public float Color(float sample, float cutoff, float low, float air, float drive)
        {
            wall = Filter(wall, sample, cutoff);
            body = Filter(body, wall, 0.018f);
            treble = Filter(treble, wall, 0.32f);
            float tone = wall + low * body + air * (wall - treble);
            return tone * (1 + drive * 0.42f) / (1 + drive * Math.Abs(tone));
        }
    }
}
