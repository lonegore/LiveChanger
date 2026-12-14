using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using LiveChanger;
using NAudio.CoreAudioApi;
using NAudio.Wave;
using Windows.Media.Control;
using Windows.Storage.Streams;

const int Rate = VarispeedQueue.SampleRate;
const int BlockFrames = Rate / 100;

switch (args.FirstOrDefault())
{
    case "tone":
        PlayTone(args[1], double.Parse(args[2], CultureInfo.InvariantCulture), args[3],
            int.Parse(args[4], CultureInfo.InvariantCulture));
        break;
    case "devices":
        foreach (Endpoint endpoint in AudioDevices.GetEndpoints())
            Console.WriteLine(endpoint.Name);
        break;
    case "media":
        var manager = await GlobalSystemMediaTransportControlsSessionManager.RequestAsync();
        var mediaSessions = manager.GetSessions();
        foreach (var session in mediaSessions)
            Console.WriteLine($"{session.SourceAppUserModelId}: next={session.GetPlaybackInfo()?.Controls.IsNextEnabled}");
        foreach (var process in AudioDevices.GetAudioProcesses())
        {
            string[] matches = mediaSessions.Where(session => process.MatchesMediaSession(session.SourceAppUserModelId))
                .Select(session => session.SourceAppUserModelId).ToArray();
            Console.WriteLine($"{process.Name} {process.Id}: {process.AppUserModelId ?? process.Executable}" +
                (matches.Length > 0 ? $" · media: {string.Join(", ", matches)}" : ""));
        }
        break;
    case "wasapi":
        await CheckWasapiAsync(args[1], args[2], args.Skip(3).ToArray());
        break;
    case "long":
        await CheckLongWasapiAsync(args[1], args[2]);
        break;
    case "volume":
        using (var mutex = VolumeRecovery.CreateMutex())
        {
            Require(VolumeRecovery.Acquire(mutex, 0), "Close LiveChanger to run the mixer test.");
            try { CheckVolumeAsync(args[1]).GetAwaiter().GetResult(); }
            finally { mutex.ReleaseMutex(); }
        }
        break;
    case null:
        CheckDelayAndPitch();
        CheckFloatGain();
        CheckLimit();
        CheckAutoReset();
        CheckReset();
        CheckReverb();
        CheckReverbQueue();
        await CheckRapidSeeksAsync();
        CheckDiscontinuities();
        CheckSeekCapture();
        CheckSeekWaveform();
        CheckNormalSpeed();
        CheckBoost();
        CheckMediaHistory();
        await CheckLateArtworkAsync();
        CheckCoverSearch();
        CheckUpdates();
        break;
    default:
        throw new ArgumentException("Expected devices, media, volume <output>, wasapi <input> <output> [monitors...], long <input> <output>, or no arguments.");
}

static void CheckReverb()
{
    static (double Early, double Late, double Treble) Impulse(int decay, int brightness)
    {
        var effect = new StereoReverb();
        effect.Configure(new(true, 100, decay, brightness));
        double early = 0, late = 0, treble = 0, spread = 0, rightEnergy = 0;
        float previous = 0;
        for (int i = -Rate / 10; i < Rate; i++)
        {
            float left = i == 0 ? 0.6f : 0, right = 0;
            effect.Process(ref left, ref right);
            if (i == 0)
            {
                Require(left > 0.2f, "Reverb delayed the direct signal.");
                Require(effect.ReturnPeak == 0, "Dry sound reached the reflections meter.");
            }
            if (i == Rate / 12) Require(effect.ReturnPeak > 0, "Missing reflections on the meter.");
            if (i <= 0) continue;
            double energy = left * left + right * right;
            if (i < Rate / 4) early += energy;
            if (i > Rate / 2) late += energy;
            spread += (left - right) * (left - right);
            rightEnergy += right * right;
            treble += (left - previous) * (left - previous);
            previous = left;
        }
        Require(early > 0.0001 && rightEnergy > 0.00001 && spread > 0.00001, "Missing stereo reflections.");
        return (early, late, treble);
    }

    var shortTail = Impulse(4, 55);
    var longTail = Impulse(60, 55);
    var dark = Impulse(22, 0);
    var bright = Impulse(22, 100);
    Require(longTail.Late > shortTail.Late * 100 && longTail.Late < longTail.Early,
        "Decay setting failed to control the tail.");
    Require(bright.Treble / bright.Early > 2 * dark.Treble / dark.Early, "Brightness failed to change the reflections.");

    var effect = new StereoReverb();
    effect.Configure(new(true, 100, 60, 100));
    var noise = new Random(42);
    float peak = 0;
    for (int i = 0; i < Rate * 14; i++)
    {
        float left = i < Rate * 6 ? noise.NextSingle() * 2 - 1 : 0;
        float right = -left;
        effect.Process(ref left, ref right);
        peak = Math.Max(peak, Math.Max(Math.Abs(left), Math.Abs(right)));
        if (i > Rate * 13) Require(Math.Abs(left) < 0.001f && Math.Abs(right) < 0.001f, "Reverb did not decay.");
    }
    Require(peak is > 0.9f and <= 1, "Unbounded or invalid reverb output.");
    Require(effect.ReturnPeak < 0.001f, "Meter did not settle after the tail.");
    Console.WriteLine($"Reverb: stereo impulse, decay, brightness, full-scale input and silence OK; peak {peak:F4}.");
}

static void CheckReverbQueue()
{
    var dry = new VarispeedQueue();
    var wet = new VarispeedQueue();
    dry.Configure(0.85);
    wet.Configure(0.85);
    var input = new short[BlockFrames * 2];
    var reference = new float[input.Length];
    var output = new float[input.Length];
    float previous = 0, maxStep = 0;
    for (int block = 0; block < 400; block++)
    {
        if (block == 100) wet.ConfigureReverb(new(true, 100, 60, 100));
        if (block is >= 150 and < 230)
            wet.ConfigureReverb(block % 2 == 0 ? new(true, 5, 4, 0) : new(true, 100, 60, 100));
        if (block == 240) wet.ConfigureReverb(new());
        if (block == 260) wet.ConfigureReverb(new(true, 0));
        if (block == 300) wet.ConfigureReverb(new(true));
        FillTone(input, block * BlockFrames, 220);
        dry.Append(input);
        wet.Append(input);
        dry.Render(reference);
        wet.Render(output);
        Require(dry.Status == wet.Status, "Effects moved the FIFO or changed the playback rate.");
        bool identical = MemoryMarshal.AsBytes(output.AsSpan()).SequenceEqual(MemoryMarshal.AsBytes(reference.AsSpan()));
        if (block < 100 || block is >= 245 and < 300) Require(identical, "Bypass changed dry samples.");
        if (block is 110 or 310) Require(!identical, "Effect did not reach queued audio immediately.");
        for (int i = 0; i < output.Length; i += 2)
        {
            maxStep = Math.Max(maxStep, Math.Abs(output[i] - previous));
            previous = output[i];
        }
    }
    Require(maxStep < 0.05f && wet.Status.Seconds > 0.6, "Abrupt step while automating reverb.");
    wet.Reset(fadeOut: true);
    Require(wet.ReverbPeak == 0, "Old reflections remained on the meter after seeking.");
    wet.Render(output);
    Require(Math.Abs(output[0] - previous) < 0.05f, "Seek cut the reverb abruptly.");
    wet.Reset(fadeOut: true);
    Array.Clear(input);
    for (int block = 0; block < 100; block++)
    {
        wet.Append(input);
        wet.Render(output);
        if (block >= 2) Require(output.All(sample => sample == 0), "Old reflections after a seek.");
    }
    Console.WriteLine($"Reverb at 0.85x: bit-exact bypass, FIFO intact, peak sample step {maxStep:F5}, seek tail cleared.");
}

static void CheckUpdates()
{
    byte[] data = JsonSerializer.SerializeToUtf8Bytes(new
    {
        tag_name = "v1.10.0",
        draft = false,
        prerelease = false,
        assets = new[]
        {
            new { name = "LiveChanger-1.10.0-win-x64-Portable.zip", size = 10, digest = "sha256:" + new string('a', 64) },
            new { name = "LiveChanger-1.10.0-win-x64-Lite.zip", size = 5, digest = "sha256:" + new string('b', 64) }
        }
    });
    Require(ReleaseCatalog.FindUpdate(data, "1.10.0", "Lite") == null &&
        ReleaseCatalog.FindUpdate(data, "1.11.0-preview.1", "Lite") == null, "Never downgrade or reinstall a release.");
    var portable = ReleaseCatalog.FindUpdate(data, "1.9.9", "Portable");
    var lite = ReleaseCatalog.FindUpdate(data, "1.10.0-preview.1", "Lite");
    Require(portable?.Package?.Size == 10 && lite?.Package?.Size == 5 &&
        lite.Package.Url.AbsoluteUri == "https://github.com/lonegore/LiveChanger/releases/download/v1.10.0/LiveChanger-1.10.0-win-x64-Lite.zip",
        "Compare version numbers, allow upgrading preview to stable and preserve the edition.");
    byte[] unverified = """
        {"tag_name":"v1.10.0","draft":false,"prerelease":false,
         "assets":[{"name":"LiveChanger-1.10.0-win-x64-Lite.zip","size":50,"digest":null}]}
        """u8.ToArray();
    Require(ReleaseCatalog.FindUpdate(unverified, "1.0.0", "Lite") is { Package: null },
        "Without SHA-256, offer manual download only.");
    try
    {
        using var corrupted = new MemoryStream(new byte[5]);
        ReleaseCatalog.VerifyAndExtract(corrupted, lite!, AppContext.BaseDirectory);
        throw new InvalidOperationException("Accepted a corrupt package.");
    }
    catch (InvalidDataException) { }
    Console.WriteLine("Updates: stable versions, edition selection and package integrity checked offline.");
}

static void CheckCoverSearch()
{
    using var results = JsonDocument.Parse("""
        {"result":{"tracks":{"results":[
          {"title":"Полёт","artists":[{"name":"Другой"}],"coverUri":"avatars.yandex.net/get-music-content/other/%%"},
          {"title":"Полёт","artists":[{"name":"Группа"}],"version":"Live","coverUri":"avatars.yandex.net/get-music-content/live/%%"},
          {"title":"Полёт","artists":[{"name":"Группа"}],"albums":[{"title":"Сборник"}],"coverUri":"avatars.yandex.net/get-music-content/compilation/%%"},
          {"title":"Полет","artists":[{"name":"Группа"}],"durationMs":190000,"albums":[{"title":"Небо"}],"coverUri":"avatars.yandex.net/get-music-content/album/%%"}
        ]}}}
        """);
    var song = new CoverQuery("Группа", "ПОЛЁТ!", "Небо", 191);
    Require(CoverCatalog.Match(results.RootElement, song, true)?.AbsoluteUri ==
        "https://avatars.yandex.net/get-music-content/album/1000x1000", "Prefer the matching album over compilations.");
    Require(CoverCatalog.Match(results.RootElement, song with { Artist = "Группа 2" }, true) == null,
        "A similar artist name isn't enough.");
    using var fallback = JsonDocument.Parse("""
        {"data":[
          {"title":"Example","artist":{"name":"Band"},"album":{"cover_xl":"https://example.org/images/cover/wrong.jpg"}},
          {"title":"Example (feat. Guest)","title_short":"Example","title_version":"(feat. Guest)",
           "artist":{"name":"Band"},"duration":185,"album":{"cover_xl":"https://cdn-images.dzcdn.net/images/cover/album.jpg"}}
        ]}
        """);
    var single = new CoverQuery("Band", "Example", "", 185);
    Require(CoverCatalog.Match(fallback.RootElement, single, false)?.Host == "cdn-images.dzcdn.net",
        "The fallback should match featured artists but only use catalog image hosts.");
    Require(CoverCatalog.Match(fallback.RootElement, single with { Seconds = 120 }, false) == null,
        "Reject different lengths and untrusted artwork URLs.");
    Console.WriteLine("Cover search: artist, album, duration, featured credits and image hosts checked offline.");
}

static async Task CheckLateArtworkAsync()
{
    var history = new MediaHistory();
    var first = TrackInfo.Resolve(null, "First", "Artist", "Album");
    history.Add(0, first, 20, 120, 1);
    await first.LoadArtworkAsync(null, "Player");
    Require(first.ArtworkStatus == ArtworkStatus.Missing, "A title may arrive before the thumbnail.");

    var retry = TrackInfo.Resolve(first, "First", "Artist", "Album");
    using var data = new InMemoryRandomAccessStream();
    await retry.LoadArtworkAsync(RandomAccessStreamReference.CreateFromStream(data), "Player");
    Require(retry.ArtworkStatus == ArtworkStatus.Empty, "An empty thumbnail must stay retryable.");

    using var png = new MemoryStream();
    using (var picture = new System.Drawing.Bitmap(8, 8))
        picture.Save(png, System.Drawing.Imaging.ImageFormat.Png);
    using var stream = new InMemoryRandomAccessStream();
    using (var writer = new DataWriter(stream))
    {
        writer.WriteBytes(png.ToArray());
        await writer.StoreAsync();
        writer.DetachStream();
    }
    var next = TrackInfo.Resolve(retry, "Second", "Artist", "Album");
    history.Add(Rate * 5, next, 0, 60, 1);
    await retry.LoadArtworkAsync(RandomAccessStreamReference.CreateFromStream(stream), "Player");
    var queued = history.At(Rate * 3);
    Require(queued?.Track.Artwork == "data:image/png;base64," + Convert.ToBase64String(png.ToArray()) &&
        queued.Value.Position == 23, $"Late artwork: {retry.ArtworkStatus}, queued position: {queued?.Position}.");
    Require(history.At(Rate * 6)?.Track == next && next.Artwork == null,
        "A late thumbnail must not leak into the next track.");
    var earlier = first.Artwork;
    using var changed = new InMemoryRandomAccessStream();
    using var secondImage = new System.Drawing.Bitmap(480, 480);
    using var jpeg = new MemoryStream();
    secondImage.Save(jpeg, System.Drawing.Imaging.ImageFormat.Jpeg);
    using (var writer = new DataWriter(changed))
    {
        writer.WriteBytes(jpeg.ToArray());
        await writer.StoreAsync();
        writer.DetachStream();
    }
    await retry.LoadArtworkAsync(RandomAccessStreamReference.CreateFromStream(changed), "Player");
    Require(first.Artwork == "data:image/jpeg;base64," + Convert.ToBase64String(jpeg.ToArray()) &&
        first.Artwork != earlier && !first.HasSmallArtwork, "A larger JPEG should replace a small thumbnail without recompression.");
    earlier = first.Artwork;
    await retry.LoadArtworkAsync(RandomAccessStreamReference.CreateFromStream(stream), "Player");
    Require(first.Artwork == earlier, "A low-resolution thumbnail must not replace the better cover.");
    await retry.LoadArtworkAsync(null, "Player");
    Require(first.Artwork == earlier, "An empty update must not erase the existing cover.");
    Console.WriteLine("Artwork: late, replaced and missing thumbnails stay with the correct queued track.");
}

static void CheckMediaHistory()
{
    var history = new MediaHistory();
    var old = new TrackInfo("First", "Artist", "Album");
    var next = new TrackInfo("Second", "Artist", "Album");
    history.Add(0, old, 60, 120, 1);
    history.Add(9 * Rate, next, 0, 60, 1);
    var buffered = history.At(3 * Rate);
    Require(buffered?.Track == old && buffered.Value.Position == 63,
        "Queued playback should still show the old track at its heard position.");
    var reset = history.At(10 * Rate);
    Require(reset?.Track == next && reset.Value.Position == 1,
        "A reset or catch-up should show the newer track without waiting for the old queue.");
    history.Add(15 * Rate, next, 40, 60, 1);
    Require(history.At(14 * Rate)?.Position == 5 && history.At(16 * Rate)?.Position == 41,
        "A seek should take effect at its captured frame rather than rewriting the queue.");
    history.Add(16 * Rate, next, 41, 60, 0);
    Require(history.At(17 * Rate)?.Position == 41, "Paused source progress should not advance.");
    history.Clear();
    Require(history.At(16 * Rate) == null, "A new capture must not inherit the previous capture's track history.");
    history.Add(0, old, 100, 120, 1);
    history.MarkMissing(20 * Rate);
    Require(history.At(3 * Rate)?.Position == 103 && history.At(20 * Rate)?.Track == old,
        "Losing a session 17 seconds ahead must not erase the playing track.");
    history.Add(21 * Rate, next, 1, 60, 1);
    Require(history.At(20 * Rate - 1)?.Track == old && history.At(20 * Rate)?.Track == next &&
        history.At(22 * Rate)?.Position == 2, "A replacement session must follow the captured transition.");
    var third = new TrackInfo("Third", "Artist", "Album");
    history.Add(80 * Rate, third, 0, 0, 0);
    history.Add(81 * Rate, third, 1, 150, 1);
    Require(history.At(79 * Rate)?.Track == next && history.At(80 * Rate)?.Duration == 150 &&
        history.At(80.5 * Rate)?.Position == 0.5, "A late timeline must fill the correct queued track.");
    history.MarkMissing(83 * Rate);
    history.MarkMissing(84 * Rate);
    Require(history.At(84 * Rate)?.Track == third && history.At(85 * Rate) == null,
        "Repeated blank metadata must not extend a missing track indefinitely.");
    history.Add(90 * Rate, next, 5, 60, 1);
    Require(history.At(85 * Rate) == null && history.At(90 * Rate)?.Position == 5,
        "A late reconnect must not fill a long unknown interval with the wrong song.");
    Console.WriteLine("Media history: track changes, seeks, pause and live reset follow captured frames.");
}

static void CheckFloatGain()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.85);
    var input = new float[BlockFrames * 2];
    var output = new float[input.Length];
    var measured = new List<float>(Rate);
    for (int block = 0; block < 150; block++)
    {
        for (int i = 0; i < BlockFrames; i++)
            input[2 * i] = input[2 * i + 1] = 0.3f * SourceVolume.Attenuation *
                (float)Math.Sin((block * BlockFrames + i) * (2 * Math.PI * 440 / Rate));
        queue.Append(input, SourceVolume.CaptureGain(input));
        queue.Render(output);
        if (block >= 50)
            AddLeft(output, measured);
    }

    Require(Math.Abs(Level(measured, 374) - 0.3) < 0.001 && SourceVolume.CaptureGain([0.3f, -0.3f]) == 1,
        "Float capture gain failed to recover the attenuated signal or boosted a new dry stream.");
    Console.WriteLine("Float capture: recovered the original amplitude at 374 Hz with -80 dB session attenuation");
}

static void CheckDelayAndPitch()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.85);
    var input = new short[BlockFrames * 2];
    var output = new float[input.Length];
    var measured = new List<float>(Rate);
    var gaps = 0;
    for (int block = 0; block < 18_000; block++)
    {
        FillTone(input, block * BlockFrames, 440);
        queue.Append(input);
        queue.Render(output);
        if (block is >= 250 and < 350)
            AddLeft(output, measured);
        if (block > 30 && output.All(sample => sample == 0))
            gaps++;
        if (block == 5_999)
        {
            double delay = queue.Status.Seconds;
            Require(Math.Abs(delay - 9) < 0.1, $"Unexpected delay after 60s: {delay:F3}s");
            Console.WriteLine($"60s at 0.85x: {delay:F3}s queued");
        }
    }
    double frequency = EstimateFrequency(measured);
    Require(Math.Abs(frequency - 374) < 0.2 && gaps == 0 &&
        Math.Abs(queue.Status.Seconds - 27) < 0.1, "Pitch, delay or uninterrupted playback failed.");
    Console.WriteLine($"180s: {queue.Status.Seconds:F3}s queued; {gaps} silent output blocks; 440 -> {frequency:F2} Hz");
}

static void CheckLimit()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.75, BufferLimitBehavior.Preserve);
    var input = Enumerable.Repeat((short)6000, BlockFrames * 2).ToArray();
    var output = new float[input.Length];
    double max = 0;
    for (int block = 0; block < 56_000; block++)
    {
        queue.Append(input);
        queue.Render(output);
        QueueStatus status = queue.Status;
        max = Math.Max(max, status.Seconds);
        Require(block < 30 || output[0] > 0.18f, "Audio interrupted while reaching capacity.");
    }
    Require(queue.Status is { State: QueueState.NearLimit, Rate: > 0.999 and < 1.001, LimitResets: 0 } &&
        max is > 118 and < 120,
        "Limit did not stabilize playback at unity before reaching capacity.");
    Console.WriteLine($"560s: max {max:F3}s, final {queue.Status.Rate:F4}x, no interruption at the limit");
}

static void CheckAutoReset()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.75);
    var input = new short[BlockFrames * 2];
    var output = new float[input.Length];
    for (int cycle = 1; cycle <= 2; cycle++)
    {
        int sign = cycle == 1 ? 1 : -1;
        Array.Fill(input, (short)(sign * 9000));
        double peak = 0;
        for (int block = 0; block < 48_000 && queue.Status.LimitResets < cycle; block++)
        {
            queue.Append(input);
            queue.Render(output);
            peak = Math.Max(peak, queue.Status.Seconds);
        }

        Require(peak is > 117.9 and < 120 &&
            queue.Status is { Seconds: 0, State: QueueState.Starting } status && status.LimitResets == cycle &&
            Math.Abs(output[^2]) < 0.001f, "Automatic reset did not fade out and clear the queue at the limit.");
        Array.Fill(input, (short)(-sign * 9000));
        for (int block = 0; block < 30; block++)
        {
            queue.Append(input);
            queue.Render(output);
            Require(output.All(sample => sample * sign <= 0.001f) &&
                (block < 8 || output[0] * sign < -0.15f), "Automatic reset retained old sound.");
        }
        Require(queue.Status is { State: QueueState.Playing, Rate: 0.75 }, "Automatic reset changed the selected speed.");
    }
    Console.WriteLine("Repeated automatic resets at 118s: old sound faded out, fresh audio resumed at 0.75x");
}

static void CheckReset()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.85);
    var old = Enumerable.Repeat((short)9000, BlockFrames * 2).ToArray();
    var fresh = Enumerable.Repeat((short)-9000, BlockFrames * 2).ToArray();
    var output = new float[old.Length];
    for (int block = 0; block < 250; block++)
    {
        queue.Append(old);
        queue.Render(output);
    }
    queue.Append(fresh);
    queue.Render(output);
    Require(queue.Status.Seconds > 0.4 && output[0] > 0, "A new input block bypassed the accumulated queue.");
    queue.Reset();
    Require(queue.Status.Seconds == 0, "Reset kept old data.");
    for (int block = 0; block < 25; block++)
    {
        queue.Append(fresh);
        queue.Render(output);
        Require(block < 8 || output[0] < -0.15f, "Stale audio after reset.");
    }
    Require(Math.Abs(queue.Status.Rate - 0.85) < 0.001, "Reset changed the selected speed.");
    Console.WriteLine("New input preserved FIFO order; manual reset removed old sound and retained 0.85x");
}

static async Task CheckRapidSeeksAsync()
{
    var burst = new SeekBurst();
    var sent = new List<double>();
    burst.Request(TimeSpan.FromSeconds(110));
    var result = burst.SendAsync(async target =>
    {
        sent.Add(target.TotalSeconds);
        if (sent.Count == 1)
        {
            // More clicks while Windows is still processing the first command.
            burst.Request(TimeSpan.FromSeconds(55));
            burst.Request(TimeSpan.Zero);
            await Task.Yield();
            return false;
        }
        return true;
    });
    burst.Request(TimeSpan.FromSeconds(1));
    burst.Request(TimeSpan.FromSeconds(60));
    Require(await result && sent.SequenceEqual([60d, 0d]), "A slow player lost the final seek or replayed intermediate clicks.");
    Console.WriteLine("Rapid seeks: only the latest target sent before and during a slow response.");
}

static void CheckDiscontinuities()
{
    var queue = new VarispeedQueue();
    queue.Configure(0.85);
    // Opposite polarities make a stale fragment or a hard cut easy to detect.
    var input = new float[BlockFrames * 2];
    var output = new float[input.Length];
    float previous = 0, peakStep = 0;
    void Render(int frames)
    {
        queue.Render(output.AsSpan(0, frames * 2));
        for (int i = 0; i < frames * 2; i += 2)
        {
            peakStep = Math.Max(peakStep, Math.Abs(output[i] - previous));
            previous = output[i];
        }
    }

    for (int i = 0; i < 20; i++)
    {
        float level = i % 2 == 0 ? 0.6f : -0.6f;
        Array.Fill(input, level);
        for (int j = 0; j < 20; j++)
        {
            queue.Append(input, 1);
            Render(BlockFrames);
        }
        Require(Math.Abs(previous - level) < 0.001f, "Wrong segment after seeking.");
        queue.Reset(fadeOut: true);
        Render(125);
        queue.Reset(fadeOut: true);
        Render(BlockFrames - 125);
        float afterTen = previous / level;
        Render(BlockFrames);
        float afterTwenty = previous / level;
        Require(afterTen is > 0.5f and < 0.75f && afterTwenty is > 0 and < 0.2f,
            $"Expected a short, progressively quieter tail: {afterTen:F3}, {afterTwenty:F3}.");
        Render(BlockFrames / 2);
        Require(previous == 0 && queue.Status.Seconds == 0, "A second seek replayed the outgoing fade.");
    }
    // Simulate a stalled capture thread while the render callback keeps running.
    for (int i = 0; i < 30; i++)
    {
        if (i < 15) queue.Append(input, 1);
        Render(BlockFrames);
    }
    Require(queue.Status.State == QueueState.Refilling && previous == 0 && peakStep < 0.005f,
        $"Abrupt cut at seek or starvation: {peakStep:F5}.");
    Console.WriteLine($"Seeks and delayed capture: max sample step {peakStep:F5} at amplitude 0.6.");
}

static void CheckSeekCapture()
{
    // The source can splice audio inside a packet, well before or after the
    // Windows reply. The outgoing reset fade alone cannot cover these cuts.
    var queue = new VarispeedQueue();
    var input = new float[BlockFrames * 2];
    var output = new float[input.Length];
    float peak = 0;
    foreach (double speed in new[] { 0.75, 0.85, 1, 1.25 })
    foreach (bool keep in new[] { false, true })
    {
        queue.Reset();
        queue.Configure(speed);
        long start = queue.Status.First;
        float left = 0, right = 0;
        for (int block = 0; block < 160; block++)
        {
            if (block == 40) queue.SetSeeking(true);
            if (block == 50)
            {
                queue.SetSeeking(false);
                if (!keep) queue.Reset(fadeOut: true);
            }
            for (int i = 0; i < BlockFrames; i++)
            {
                int frame = block * BlockFrames + i;
                input[2 * i] = frame < 43 * BlockFrames ? 0.6f : frame < 52 * BlockFrames + 127 ? -0.6f : 0.6f;
                input[2 * i + 1] = frame < 61 * BlockFrames - 1 ? -0.4f : frame < 72 * BlockFrames + 1 ? 0 : 0.4f;
            }
            queue.Append(input, 1);
            queue.Render(output);
            for (int i = 0; i < output.Length; i += 2)
            {
                peak = Math.Max(peak, Math.Max(Math.Abs(output[i] - left), Math.Abs(output[i + 1] - right)));
                left = output[i];
                right = output[i + 1];
            }
        }
        Require(Math.Abs(left - 0.6f) < 0.001f && Math.Abs(right - 0.4f) < 0.001f &&
            queue.Status.First == start + (keep ? 0 : 50 * BlockFrames), "Lost audio or reset the wrong queue after a seek.");
    }
    Require(peak < 0.01f, $"Abrupt splice in captured audio around a seek: {peak:F5}.");
    Console.WriteLine($"Early/late seek capture, silence and both queue policies: max sample step {peak:F5}.");
}

static void CheckSeekWaveform()
{
    // Repeated seek requests must not duck continuous music while the player
    // is still responding. Compare the output against an unguarded reference.
    var reference = new VarispeedQueue();
    var guarded = new VarispeedQueue();
    var input = new short[BlockFrames * 2];
    var expected = new float[input.Length];
    var actual = new float[input.Length];
    const int cut = 2 * Rate + 17;
    float last = 0, lastExpected = 0, peak = 0, original = 0;
    for (int block = 0; block < 260; block++)
    {
        if (block % 17 == 0) guarded.SetSeeking(true);
        if (block % 17 == 4) guarded.SetSeeking(false);
        for (int i = 0; i < BlockFrames; i++)
        {
            int frame = block * BlockFrames + i;
            double t = (frame - cut) * 2 * Math.PI / Rate;
            double sample = 0.41 * Math.Cos(110 * t) + 0.18 * Math.Sin(660 * t) + 0.05 * Math.Sin(5400 * t);
            input[2 * i] = input[2 * i + 1] = (short)(sample * (frame < cut ? 32000 : -32000));
        }
        reference.Append(input);
        guarded.Append(input.AsSpan(0, 34));
        guarded.Append(input.AsSpan(34));
        reference.Render(expected);
        guarded.Render(actual);
        if (block < 204 || block > 208)
            Require(actual.AsSpan().SequenceEqual(expected), "Seek protection changed continuous PCM audio.");
        for (int i = 0; i < actual.Length; i += 2)
        {
            original = Math.Max(original, Math.Abs(expected[i] - lastExpected));
            peak = Math.Max(peak, Math.Abs(actual[i] - last));
            last = actual[i];
            lastExpected = expected[i];
        }
    }
    Require(original > 0.5f && peak < 0.08f, $"Unsmoothed PCM cut: {original:F4} -> {peak:F4}.");
    Console.WriteLine($"Repeated seeks: PCM waveform peak step {original:F4} -> {peak:F4}, continuous sections unchanged.");
}

static void CheckNormalSpeed()
{
    var queue = new VarispeedQueue();
    var input = Enumerable.Repeat((short)9000, BlockFrames * 2).ToArray();
    var output = new float[input.Length];
    foreach (double speed in new[] { 0.75, 1.25 })
    {
        queue.Configure(speed);
        for (int i = 0; i < (speed < 1 ? 500 : 200); i++)
        {
            queue.Append(input);
            queue.Render(output);
        }
        var before = queue.Status;
        Require(Math.Abs(before.Rate - speed) < 0.001 && before.Seconds > 0.5, "Expected queued playback.");
        queue.Configure(1);
        for (int i = 0; i < 200; i++)
        {
            queue.Append(input);
            queue.Render(output);
            Require(output.All(sample => sample > 0), "Returning to normal speed interrupted playback.");
        }
        Require(Math.Abs(queue.Status.Rate - 1) < 0.002 && Math.Abs(queue.Status.Seconds - before.Seconds) < 0.02,
            "Returning to normal speed must stabilize at the current delay.");
    }
    Console.WriteLine("Normal speed: preserved the queue after slowdown and acceleration.");
}

static void CheckBoost()
{
    var queue = new VarispeedQueue();
    queue.Configure(1.25);
    var input = new short[BlockFrames * 2];
    var output = new float[input.Length];
    bool accelerated = false, fallback = false, audible = false;
    float latest = 0;
    for (int block = 0; block < 650; block++)
    {
        for (int i = 0; i < BlockFrames; i++)
            input[2 * i] = input[2 * i + 1] = (short)(4000 + (block * BlockFrames + i) / 16);
        queue.Append(input);
        queue.Render(output);
        QueueStatus status = queue.Status;
        if (audible)
            Require(output[0] > 0, "Boost fallback interrupted output.");
        if (output[^2] > 0.1f)
        {
            Require(output[^2] > latest, "The playback cursor did not progress.");
            latest = output[^2];
            audible = true;
        }
        accelerated |= status.Rate > 1.24;
        fallback |= status.State == QueueState.LiveSpeed;
    }
    Require(accelerated && fallback && Math.Abs(queue.Status.Rate - 1) < 0.01 && latest > 0.65f,
        "Expected acceleration followed by a continuous unity fallback.");

    queue.Configure(1);
    for (int block = 0; block < 100; block++)
    {
        if (block == 20)
            queue.Configure(1.25);
        queue.Append(input);
        queue.Render(output);
        Require(output.All(sample => sample > 0), "Requesting boost without a reserve interrupted playback.");
    }
    Console.WriteLine("Boost: accelerated with reserve; continuous unity fallback and speed changes without pauses");
}

static async Task CheckWasapiAsync(string inputName, string outputName, string[] monitorNames)
{
    var input = FindEndpoint(inputName);
    var output = FindEndpoint(outputName);
    Require(input.Id != output.Id, "Use distinct endpoints for this test.");
    string stopFile = Path.Combine(Path.GetTempPath(), $"livechanger-check-{Guid.NewGuid():N}.signal");
    Console.WriteLine($"Windows {Environment.OSVersion.Version}; input: {input}; output: {output}");
    using var first = StartTone(input.Name, 440, stopFile);
    using var second = StartTone(input.Name, 733, stopFile);
    try
    {
        await Task.Delay(1300);
        var processes = AudioDevices.GetAudioProcesses();
        var firstAudio = processes.Single(p => p.Id == first.Id);
        Require(processes.Any(p => p.Id == second.Id), "Second test process has no Windows audio session.");
        Console.WriteLine($"Two simultaneous audio sessions found: PID {first.Id}, PID {second.Id}");

        using var enumerator = new MMDeviceEnumerator();
        using var dryDevice = enumerator.GetDevice(input.Id);
        using var dry = await AudioRun.OpenCaptureAsync(null, dryDevice);
        var drySamples = await RecordAsync(dry, 1000);
        double inputFirst = Level(drySamples, 440);
        double inputSecond = Level(drySamples, 733);
        Console.WriteLine($"Cable originals: 440 ({inputFirst:F4}), 733 ({inputSecond:F4}); {drySamples.Length} frames");

        using var outDevice = enumerator.GetDevice(output.Id);
        foreach (var process in new AudioProcess?[] { firstAudio, null })
        {
            using var run = await AudioRun.OpenAsync(process, process == null ? input : null, output, 0.85);
            await Task.Delay(600);
            Require(run.Failure == null, run.Failure?.ToString() ?? "");
            using var processed = await AudioRun.OpenCaptureAsync(null, outDevice);
            var result = await RecordAsync(processed, 1750);
            double firstShifted = Level(result, 374);
            double secondShifted = Level(result, 733 * 0.85);
            double firstDry = Level(result, 440);
            double secondDry = Level(result, 733);
            Console.WriteLine($"{(process != null ? "Process Loopback" : "Endpoint Loopback")}: " +
                $"374 Hz={firstShifted:F4}; 623.05 Hz={secondShifted:F4}; originals={firstDry:F4}/{secondDry:F4}; {result.Length} frames");
            Require(firstShifted > 0.001 && (process == null ? secondShifted > 0.001 : secondShifted < firstShifted * 0.08),
                "The output did not contain exactly the expected shifted tones.");
            Require(firstDry < firstShifted * 0.08 && secondDry < firstShifted * 0.08,
                "Unprocessed original present on the output endpoint.");
            double before = run.Queue.Status.Seconds;
            run.JumpToLive();
            Require(before > 0.2 && run.Queue.Status.Seconds < 0.1, "Live reset failed in the WASAPI pipeline.");
            await Task.Delay(300);
            Require(Math.Abs(run.Queue.Status.Rate - 0.85) < 0.001, "Speed did not resume after live reset.");
        }
        Require(inputFirst > 0.004 && inputSecond > 0.004, "The original test tones did not reach the input cable.");

        foreach (string name in monitorNames)
        {
            using var device = enumerator.GetDevice(FindEndpoint(name).Id);
            using var monitor = await AudioRun.OpenCaptureAsync(null, device);
            var samples = await RecordAsync(monitor, 1250);
            Require(Level(samples, 440) < 0.003 && Level(samples, 733) < 0.003,
                $"Originals leak to {name}, possibly via cable monitoring.");
            Console.WriteLine($"No dry test tones detected on {name}");
        }
    }
    finally
    {
        await File.WriteAllTextAsync(stopFile, "");
        await Task.WhenAll(first.WaitForExitAsync(), second.WaitForExitAsync());
        File.Delete(stopFile);
    }
}

static async Task CheckVolumeAsync(string outputName)
{
    var output = FindEndpoint(outputName);
    string stopFile = Path.Combine(Path.GetTempPath(), $"livechanger-check-{Guid.NewGuid():N}.signal");
    // TestTone at 0 Hz writes exact zeroes. This test never plays an audible signal.
    using var first = StartTone(output.Name, 0, stopFile);
    using var second = StartTone(output.Name, 0, stopFile);
    try
    {
        await Task.Delay(1300);
        var source = AudioDevices.GetAudioProcesses().Single(p => p.Id == first.Id);
        float initial = ReadVolume(first.Id);
        float unrelated = ReadVolume(second.Id);
        Require(initial > 0 && unrelated > 0, "Test mixer sessions must have nonzero volume.");
        using (var run = await AudioRun.OpenAsync(source, null, output, 0.85))
        {
            await Task.Delay(1100);
            run.RefreshSourceVolume();
            Require(run.Failure == null && run.Queue.Status.Seconds > 0.14,
                run.Failure?.ToString() ?? "The float process capture did not fill the queue.");
            Require(VolumeRecovery.SameVolume(ReadVolume(first.Id), initial * SourceVolume.Attenuation),
                "The selected source was not attenuated.");
            Require(VolumeRecovery.SameVolume(ReadVolume(second.Id), unrelated),
                "An unrelated process's volume changed.");
        }
        Require(VolumeRecovery.SameVolume(ReadVolume(first.Id), initial), "Original source volume was not restored.");
        Console.WriteLine($"Silent WASAPI ({output}): same-device capture/render; selected source -80 dB; " +
            "second session unchanged; original level restored on stop.");
    }
    finally
    {
        await File.WriteAllTextAsync(stopFile, "");
        await Task.WhenAll(first.WaitForExitAsync(), second.WaitForExitAsync());
        File.Delete(stopFile);
    }

    float ReadVolume(int pid)
    {
        float? result = null;
        AudioDevices.VisitRenderSessions((device, session) =>
        {
            if (device == output.Id && session.GetProcessID == (uint)pid)
                result = session.SimpleAudioVolume.Volume;
        });
        return result ?? throw new InvalidOperationException($"No audio session for test PID {pid}.");
    }
}

static async Task CheckLongWasapiAsync(string inputName, string outputName)
{
    var input = FindEndpoint(inputName);
    var output = FindEndpoint(outputName);
    string stopFile = Path.Combine(Path.GetTempPath(), $"livechanger-check-{Guid.NewGuid():N}.signal");
    const int duration = 180;
    using var tone = StartTone(input.Name, 440, stopFile, duration + 15);
    try
    {
        await Task.Delay(600);
        using var run = await AudioRun.OpenAsync(null, input, output, 0.85);
        using var enumerator = new MMDeviceEnumerator();
        using var device = enumerator.GetDevice(output.Id);
        using var capture = await AudioRun.OpenCaptureAsync(null, device);
        await Task.Delay(400);
        Console.WriteLine($"Recording {duration}s through WASAPI: {input} -> {output}");
        var frames = await RecordAsync(capture, duration * 1000);
        Require(run.Failure == null, run.Failure?.ToString() ?? "");
        var delay = run.Queue.Status.Seconds;
        int silent = 0;
        for (int i = 0; i + BlockFrames <= frames.Length; i += BlockFrames)
        {
            double rms = 0;
            for (int j = i; j < i + BlockFrames; j++)
                rms += frames[j] * frames[j];
            if (rms < BlockFrames * 0.001 * 0.001)
                silent++;
        }
        double frequency = EstimateFrequency(frames.Take(Rate * 2).ToList());
        Require(Math.Abs(delay - 27) < 0.25 && silent == 0 && Math.Abs(frames.Length / (double)Rate - duration) < 0.25 &&
            Math.Abs(frequency - 374) < 0.25, $"Real-time result: {delay:F3}s queued; {silent} silent blocks; {frames.Length} frames; {frequency:F2} Hz.");
        Console.WriteLine($"{frames.Length / (double)Rate:F2}s; {delay:F3}s queued; {silent} silent blocks; {frequency:F2} Hz");
    }
    finally
    {
        await File.WriteAllTextAsync(stopFile, "");
        await tone.WaitForExitAsync();
        File.Delete(stopFile);
    }
}

static Endpoint FindEndpoint(string name) =>
    AudioDevices.GetEndpoints().Single(endpoint => endpoint.Name.Equals(name, StringComparison.OrdinalIgnoreCase));

static Process StartTone(string endpoint, double frequency, string stopFile, int seconds = 60)
{
    var start = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true };
    start.ArgumentList.Add("tone");
    start.ArgumentList.Add(endpoint);
    start.ArgumentList.Add(frequency.ToString(CultureInfo.InvariantCulture));
    start.ArgumentList.Add(stopFile);
    start.ArgumentList.Add(seconds.ToString(CultureInfo.InvariantCulture));
    return Process.Start(start)!;
}

static void PlayTone(string endpoint, double frequency, string stopFile, int seconds)
{
    using var enumerator = new MMDeviceEnumerator();
    using var device = enumerator.GetDevice(FindEndpoint(endpoint).Id);
    using var player = AudioRun.CreatePlayer(device, new TestTone(frequency));
    player.Play();
    var clock = Stopwatch.StartNew();
    while (!File.Exists(stopFile) && clock.Elapsed < TimeSpan.FromSeconds(seconds))
        Thread.Sleep(40);
}

static async Task<float[]> RecordAsync(WasapiRecorder recorder, int milliseconds)
{
    var samples = new List<float>();
    var gate = new object();
    var stopped = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    recorder.RecordingStopped += (_, e) =>
    {
        if (e.Exception != null)
            stopped.TrySetException(e.Exception);
        else
            stopped.TrySetResult();
    };
    recorder.DataAvailable += (bytes, _, _, _) =>
    {
        var data = MemoryMarshal.Cast<byte, short>(bytes);
        lock (gate)
        {
            for (int i = 0; i < data.Length; i += 2)
                samples.Add(data[i] / 32768f);
        }
    };
    recorder.StartRecording();
    try
    {
        await stopped.Task.WaitAsync(TimeSpan.FromMilliseconds(milliseconds));
    }
    catch (TimeoutException)
    {
        if (!stopped.Task.IsCompleted)
            recorder.StopRecording();
        await stopped.Task.WaitAsync(TimeSpan.FromSeconds(3));
    }
    lock (gate)
        return samples.ToArray();
}

static double Level(IReadOnlyList<float> samples, double hz)
{
    if (samples.Count == 0)
        return 0;
    double re = 0, im = 0;
    for (int i = 0; i < samples.Count; i++)
    {
        double phase = i * (2 * Math.PI * hz / Rate);
        re += samples[i] * Math.Cos(phase);
        im += samples[i] * Math.Sin(phase);
    }
    return 2 * Math.Sqrt(re * re + im * im) / samples.Count;
}

static double EstimateFrequency(List<float> samples)
{
    var crossings = new List<double>();
    for (int i = 1; i < samples.Count; i++)
        if (samples[i - 1] < 0 && samples[i] >= 0)
            crossings.Add(i - 1 - samples[i - 1] / (samples[i] - samples[i - 1]));
    return Rate * (crossings.Count - 1) / (crossings[^1] - crossings[0]);
}

static void FillTone(short[] buffer, int start, double frequency)
{
    for (int i = 0; i < buffer.Length / 2; i++)
        buffer[2 * i] = buffer[2 * i + 1] = (short)(Math.Sin((start + i) * (2 * Math.PI * frequency / Rate)) * 8000);
}

static void AddLeft(float[] stereo, List<float> mono)
{
    for (int i = 0; i < stereo.Length; i += 2)
        mono.Add(stereo[i]);
}

static void Require(bool condition, string message)
{
    if (!condition)
        throw new InvalidOperationException(message);
}

internal sealed class TestTone(double frequency) : IWaveProvider
{
    private long position;
    public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(VarispeedQueue.SampleRate, 2);

    public int Read(Span<byte> buffer)
    {
        var samples = MemoryMarshal.Cast<byte, float>(buffer);
        for (int i = 0; i < samples.Length; i += 2)
        {
            float value = 0.05f * (float)Math.Sin(position++ * (2 * Math.PI * frequency / VarispeedQueue.SampleRate));
            samples[i] = samples[i + 1] = value;
        }
        return buffer.Length;
    }
}
