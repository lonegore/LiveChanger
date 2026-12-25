using System.Diagnostics;
using System.Globalization;
using System.IO.Pipes;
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
    case "vst":
        CheckVst(args[1]);
        break;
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
        Require(new VstChain().IsValid() && !new VstChain { Slots = [new(Guid.Empty, Guid.Empty, "")] }.IsValid() &&
            !VstLibrary.Module(@"C:\plugins\test.dll") && VstLibrary.Module(@"C:\plugins\test.vst3"), "VST3 validation");
        var userVst = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Common", "VST3");
        Require(!VstLibrary.Standard.Contains(userVst, StringComparer.OrdinalIgnoreCase), "VST3 user folder is opt-in");
        var catalog = new VstLibrary { Folders = [VstLibrary.Standard[0].ToUpperInvariant()] };
        catalog.AddFolder(@"D:\My plug-ins");
        catalog.AddFolder(@"d:\my plug-ins");
        Require(catalog.ScanFolders.Count() == VstLibrary.Standard.Length + 1 &&
            catalog.ScanFolders.Any(p => p.EndsWith(@"Steinberg\VstPlugins", StringComparison.Ordinal)), "VST3 folders");
        catalog.RemoveFolder(VstLibrary.Standard[0]);
        Require(!catalog.ScanFolders.Contains(VstLibrary.Standard[0]), "VST3 folder exclusion");
        catalog.Excluded.Clear();
        Require(catalog.ScanFolders.SequenceEqual(VstLibrary.Standard.Append(@"D:\My plug-ins")), "VST3 restore defaults");
        CheckDelayAndPitch();
        CheckFloatGain();
        CheckLimit();
        CheckAutoReset();
        CheckReset();
        CheckReverb();
        CheckBass();
        CheckEqualizer();
        CheckAtmospheres();
        CheckEffectsQueue();
        await CheckRapidSeeksAsync();
        CheckDiscontinuities();
        CheckSeekCapture();
        CheckSeekWaveform();
        CheckNormalSpeed();
        CheckDirectOutput();
        CheckWebAudioInput();
        await CheckAudioRecoveryAsync();
        CheckBoost();
        CheckMediaHistory();
        await CheckDiscordAsync();
        await CheckLateArtworkAsync();
        CheckCoverSearch();
        CheckServices();
        CheckHotkeys();
        CheckWindowOcclusion();
        CheckLiquidLyrics();
        CheckLyricSources();
        CheckBrowserStorage();
        CheckUpdates();
        break;
    default:
        throw new ArgumentException("Expected devices, media, volume <output>, wasapi <input> <output> [monitors...], long <input> <output>, or no arguments.");
}

static async Task CheckDiscordAsync()
{
    const string path = "/track/0123456789ABCDEFGHIJKL";
    const string project = "https://github.com/lonegore/LiveChanger";
    foreach (var provider in new[] { MusicProvider.Yandex, MusicProvider.Spotify, MusicProvider.SoundCloud, MusicProvider.Vk })
    {
        var current = new TrackInfo("Song", "Artist", "");
        var playingNow = new MediaDisplay(current, 45, 145, 0.9);
        string identity = provider == MusicProvider.Vk ? "-1_42" : provider == MusicProvider.SoundCloud ? "/artist/song" : path;
        current.RememberSiteTrack(provider, "Song (Live)", "Artist", identity, 42, ["Song", "Other"]);
        Require(current.Site == null, "Discord must not combine credits from two songs");
        current.RememberSiteTrack(provider, "Song (Live)", "Artist", identity, 42, ["Song (Live)", "Artist"]);
        Require(current.Site == null, "Discord must not strip version labels");
        current.RememberSiteTrack(provider, "Song (Extra credits)", "Artist", identity, 42, ["Song", "Artist"]);
        Require(DiscordActivity.Create(playingNow, 0.9, provider, false, 1000) is { Title: "Song", Url: null, Image: null },
            "Discord Media Session match without cover or unrelated link");
        current.RememberSiteTrack(provider, "Song", "Artist", identity, 42);
        Require(current.TrackUrl != null, "Discord link when player credits catch up");
    }
    var song = new TrackInfo("Песня", "Artist", "");
    const string cover = "https://i.scdn.co/image/ab67616d0000b2730123456789abcdef01234567";
    song.RememberSpotifyCover(song.Title, song.Artist, cover);
    var display = new MediaDisplay(song, 45, 180, 1);
    song.RememberSiteTrack(MusicProvider.Spotify, song.Title, "Other artist", path, 0);
    Require(DiscordActivity.Create(display, 1, MusicProvider.Spotify, false, 1000) == null, "Discord unrelated session");
    song.RememberSiteTrack(MusicProvider.Spotify, song.Title, song.Artist, null, 0);
    Require(DiscordActivity.Create(display, 1, MusicProvider.Spotify, false, 1000) is { Url: null } &&
        DiscordActivity.Create(display, 1, MusicProvider.Yandex, false, 1000) == null, "Discord site matching");
    var noLink = DiscordActivity.Create(display, 1, MusicProvider.Spotify, true, 1000)!;
    var buttons = JsonSerializer.SerializeToElement(noLink.Payload()).GetProperty("buttons");
    Require(buttons.GetArrayLength() == 1 && buttons[0].GetProperty("url").GetString() == project &&
        buttons[0].GetProperty("label").GetString() == "LiveChanger on GitHub", "Discord without a public track URL");
    song.RememberSiteTrack(MusicProvider.Spotify, song.Title, song.Artist, path, 0);
    var activity = DiscordActivity.Create(display, 0.75, MusicProvider.Spotify, false, 1000)!;
    Require(!new AppSettings().DiscordPresence && activity.Start == 940 && activity.End == 1180 &&
        activity.Image == cover && activity.Url == "https://open.spotify.com" + path &&
        activity.SameAs(DiscordActivity.Create(display with { Position = 48 }, 0.75, MusicProvider.Spotify, false, 1004)) &&
        !activity.SameAs(DiscordActivity.Create(display with { Position = 0 }, 0.75, MusicProvider.Spotify, false, 1004)) &&
        DiscordActivity.Create(display with { Position = 180 }, 1, MusicProvider.Spotify, false, 1004) == null &&
        DiscordActivity.Create(null, 1, MusicProvider.Spotify, false, 1004) == null, "Discord heard clock");
    var paused = DiscordActivity.Create(display, 0, MusicProvider.Spotify, true, 1004, false, true, true)!;
    var hidden = DiscordActivity.Create(display, 1, MusicProvider.Spotify, false, 1005, false, false)!;
    Require(DiscordActivity.Create(display with { Position = 0, Duration = 0 }, 0, MusicProvider.Spotify, false, 1005)
        is { Paused: false, Start: 0, End: 0 }, "Discord missing timeline");
    Require(new AppSettings() is { DiscordShowService: true, DiscordServiceHeader: false, DiscordShowIcon: true, DiscordShowSpeed: false } &&
        paused is { Start: 0, End: 0, Icon: not null, ShowService: false } && !paused.SameAs(activity) &&
        hidden is { Icon: null, ShowService: false, Url: null }, "Discord pause and service settings");
    var plain = DiscordActivity.Create(display, 0, MusicProvider.Spotify, true, 1004,
        showService: false, serviceHeader: true, showIcon: false)!;
    var card = JsonSerializer.SerializeToElement(plain.Payload());
    Require(!plain.SameAs(paused) && !plain.SameAs(plain with { ServiceHeader = false }) &&
        card.GetProperty("name").GetString() == "Spotify" && card.GetProperty("assets").GetProperty("large_image").GetString() == cover &&
        card.GetProperty("assets").GetProperty("small_image").ValueKind == JsonValueKind.Null &&
        card.GetProperty("buttons")[0].GetProperty("url").GetString() == paused.Url, "Discord header without service icon");
    Require(DiscordActivity.Link("spotify", path + "?token=private", 0) == null &&
        DiscordActivity.Link("soundcloud", "/artist/track/s-secret", 0) == null &&
        DiscordActivity.Link("soundcloud", "/artist/track", 0) == "https://soundcloud.com/artist/track" &&
        DiscordActivity.Link("vk", "-123_45", 0) == "https://vk.com/audio-123_45" &&
        DiscordActivity.Link("yandex", null, 123) == "https://music.yandex.ru/track/123", "Discord public links");

    static string? State(DiscordActivity item) => JsonSerializer.SerializeToElement(item.Payload()).GetProperty("state").GetString();
    var slow = DiscordActivity.Create(display, 0.92, MusicProvider.Spotify, false, 1000, false, false, true)!;
    Require(State(slow) == "Artist · ×0,92" && slow.Url == null && State(slow with { English = true }) == "Artist · ×0.92" &&
        State(paused) == song.Artist && State(activity) == song.Artist && !slow.SameAs(slow with { SpeedPercent = 0 }) &&
        State(slow with { Artist = new string('A', 150) }) is { Length: 128 } longLabel &&
        longLabel.EndsWith(" · ×0,92", StringComparison.Ordinal), "Discord speed visibility and formatting");
    const string art = "9838169/6414be5e.a.28459855-1";
    var vibe = new TrackInfo("LKML", "Striptiz Boys", "");
    vibe.RememberPlayerCover(vibe.Title, vibe.Artist, art);
    var heard = new MediaDisplay(vibe, 78, 160.5, 0.92);
    var row = new MusicTrack(119832593, vibe.Title, vibe.Artist, "", 160500, 28459855, CoverCatalog.PlayerCoverUri(art, true));
    Require(DiscordActivity.YandexLink(heard, [row with { Artist = "Other" }, row]) ==
        "https://music.yandex.ru/album/28459855/track/119832593" &&
        DiscordActivity.YandexLink(heard, [row, row with { Id = 123 }]) == null &&
        DiscordActivity.YandexLink(heard, [row with { DurationMs = 175000 }, row with { Title = "LKML (Live)" },
            row with { Thumbnail = CoverCatalog.PlayerCoverUri("other/cover", true) }]) == null &&
        DiscordActivity.Link("yandex", null, 600_000_000_000_000) == null, "Discord My Vibe track matching");

    var missing = new TrackInfo("Song", "Artist", "");
    missing.RememberSiteTrack(MusicProvider.Yandex, missing.Title, missing.Artist, null, 123);
    var playing = new MediaDisplay(missing, 31, 150, 0.88);
    var fallback = new CatalogCover("Deezer", "data:image/jpeg;base64,AA==", 1000,
        new Uri("https://cdn-images.dzcdn.net/images/cover/album/1000x1000.jpg"));
    DiscordActivity WithCover(CatalogCover? image) =>
        DiscordActivity.Create(playing, 0.88, MusicProvider.Yandex, true, 1000, catalogCover: image)!;
    var updated = WithCover(fallback);
    Require(!updated.SameAs(WithCover(null)) && updated.Url == "https://music.yandex.ru/track/123" &&
        JsonSerializer.SerializeToElement(updated.Payload()).GetProperty("assets").GetProperty("large_image").GetString()
            == fallback.Address.AbsoluteUri &&
        WithCover(fallback with { Address = new Uri(fallback.Address, "?token=private") }).Image == null &&
        DiscordActivity.Create(display, 1, MusicProvider.Spotify, true, 1000, catalogCover: fallback)?.Image == cover,
        "Discord uses the player's public fallback artwork without changing the service");

    // Never connect to a real Discord client during tests.
    string prefix = "lc-test-" + Guid.NewGuid().ToString("N");
    using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(10));
    var token = timeout.Token;
    using var pipe = new NamedPipeServerStream(prefix + "0", PipeDirection.InOut, 1,
        PipeTransmissionMode.Byte, PipeOptions.Asynchronous | PipeOptions.CurrentUserOnly);
    async Task<JsonElement> Receive(int op)
    {
        byte[] header = new byte[8];
        await pipe.ReadExactlyAsync(header, token);
        Require(BitConverter.ToInt32(header) == op, "Discord opcode");
        var bytes = new byte[BitConverter.ToInt32(header, 4)];
        await pipe.ReadExactlyAsync(bytes, token);
        return JsonSerializer.Deserialize<JsonElement>(bytes);
    }
    async Task Reply(int op, object data)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(data);
        await pipe.WriteAsync(BitConverter.GetBytes(op), token);
        await pipe.WriteAsync(BitConverter.GetBytes(bytes.Length), token);
        await pipe.WriteAsync(bytes, token);
    }
    var client = new DiscordPresence(prefix);
    client.Follow(activity, 1000);
    await pipe.WaitForConnectionAsync(token);
    Require((await Receive(0)).GetProperty("client_id").GetString() == "1583523423668277370", "Discord handshake");
    await Reply(1, new { evt = "READY" });
    var command = await Receive(1);
    var data = command.GetProperty("args").GetProperty("activity");
    buttons = data.GetProperty("buttons");
    Require(buttons.GetArrayLength() == 2 && buttons[0].GetProperty("label").GetString() == "Открыть трек" &&
        buttons[1].GetProperty("label").GetString() == "LiveChanger на GitHub" &&
        buttons[1].GetProperty("url").GetString() == project, "Discord track and project buttons");
    Require(command.GetProperty("cmd").GetString() == "SET_ACTIVITY" && data.GetProperty("type").GetInt32() == 2 &&
        data.GetProperty("details").GetString() == song.Title && data.GetProperty("state").GetString() == song.Artist &&
        data.GetProperty("assets").GetProperty("large_image").GetString() == cover &&
        data.GetProperty("assets").GetProperty("large_text").GetString() == "Spotify" && !data.TryGetProperty("name", out _) &&
        data.GetProperty("buttons")[0].GetProperty("url").GetString() == activity.Url, "Discord listening payload");
    await Reply(1, new { evt = "ERROR", nonce = command.GetProperty("nonce").GetString() });
    command = await Receive(1);
    data = command.GetProperty("args").GetProperty("activity");
    Require(data.GetProperty("details").GetString() == song.Title && !data.TryGetProperty("assets", out _) &&
        !data.TryGetProperty("buttons", out _) && data.GetProperty("timestamps").GetProperty("end").GetInt64() == 1180,
        "Discord text fallback");
    await Reply(1, new { nonce = command.GetProperty("nonce").GetString() });
    await Reply(3, new { ping = 42 });
    Require((await Receive(4)).GetProperty("ping").GetInt32() == 42 && client.Status == "active", "Discord ping");
    client.Follow(null, 5000);
    Require(client.Status == "active", "Discord metadata gap");
    client.Follow(paused, 5500);
    command = await Receive(1);
    data = command.GetProperty("args").GetProperty("activity");
    Require(data.GetProperty("name").GetString() == "Spotify" && !data.TryGetProperty("timestamps", out _) &&
        data.GetProperty("buttons")[0].GetProperty("label").GetString() == "Open track" &&
        data.GetProperty("buttons")[0].GetProperty("url").GetString() == paused.Url &&
        data.GetProperty("buttons")[1].GetProperty("url").GetString() == project &&
        data.GetProperty("details").GetString() == "⏸ Песня" && !data.GetProperty("assets").TryGetProperty("large_text", out _) &&
        data.GetProperty("assets").GetProperty("small_image").GetString() == paused.Icon, "Discord paused header");
    await Reply(1, new { nonce = command.GetProperty("nonce").GetString() });
    await Reply(3, new { ping = 43 });
    Require((await Receive(4)).GetProperty("ping").GetInt32() == 43 && client.Status == "linked", "Discord both buttons");
    client.Follow(hidden, 8000);
    command = await Receive(1);
    data = command.GetProperty("args").GetProperty("activity");
    Require(!data.TryGetProperty("name", out _) && data.GetProperty("buttons").GetArrayLength() == 1 &&
        data.GetProperty("buttons")[0].GetProperty("url").GetString() == project &&
        !data.GetProperty("assets").TryGetProperty("large_text", out _) && !data.GetProperty("assets").TryGetProperty("small_image", out _) &&
        data.GetProperty("timestamps").GetProperty("start").GetInt64() == hidden.Start, "Discord resume with service hidden");
    await Reply(1, new { nonce = command.GetProperty("nonce").GetString() });
    await Reply(3, new { ping = 44 });
    Require((await Receive(4)).GetProperty("ping").GetInt32() == 44 && client.Status == "project", "Discord project button");
    client.Follow(null, 13000);
    Require((await Receive(1)).GetProperty("args").GetProperty("activity").ValueKind == JsonValueKind.Null &&
        client.Status == "idle", "Discord clear");
    Console.WriteLine("Discord: heard clock, service options, track and GitHub buttons, local RPC, fallback, gaps, pause, resume and clear checked.");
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

static void CheckBass()
{
    static (double Gain, float Meter) Measure(BassSettings settings, int frequency)
    {
        var bass = new StereoTone();
        bass.Configure(settings, new());
        double input = 0, output = 0;
        for (int i = 0; i < Rate; i++)
        {
            float sample = (float)(0.1 * Math.Sin(Math.Tau * frequency * i / Rate));
            float left = sample, right = 0;
            bass.Process(ref left, ref right);
            Require(right == 0, "Bass leaked between channels.");
            if (i < Rate / 2) continue;
            input += sample * sample;
            output += left * left;
        }
        return (10 * Math.Log10(output / input), bass.BassPeak);
    }

    BassSettings narrow = new(true, 90, 80, 5);
    var center = Measure(narrow, 80);
    var high = Measure(narrow, 2000);
    Require(Math.Abs(center.Gain - 9) < 0.02 && high.Gain < 0.01 && center.Meter > 20 * high.Meter,
        "Bass gain, frequency selectivity or meter incorrect.");
    Require(Measure(narrow with { WidthTenths = 30 }, 160).Gain > Measure(narrow, 160).Gain + 4 &&
        Measure(narrow with { Frequency = 160 }, 160).Gain > 8.98, "Bass width or frequency ignored.");

    BassSettings sub = new(true, 180, 60, 20);
    static double ThirdHarmonic(BassSettings settings)
    {
        var tone = new StereoTone();
        tone.Configure(settings, new());
        double harmonic = 0;
        for (int i = 0; i < Rate; i++)
        {
            double phase = Math.Tau * 60 * i / Rate;
            float left = (float)(0.1 * Math.Sin(phase)), right = 0;
            tone.Process(ref left, ref right);
            Require(right == 0 && Math.Abs(left) <= 1, "Bass saturation leaked or overloaded.");
            if (i >= Rate / 2) harmonic += left * Math.Sin(3 * phase);
        }
        return Math.Abs(4 * harmonic / Rate);
    }

    Require(ThirdHarmonic(sub) < 1e-5 && ThirdHarmonic(sub with { Saturation = 100 }) > .01 &&
        ThirdHarmonic(sub with { Saturation = 100, GainTenths = 0 }) < 1e-5,
        "Saturation must add harmonics only to boosted bass.");
    Require(!(sub with { Saturation = 101 }).IsValid(), "Bass saturation out of bounds.");
    var low = Measure(sub, 40);
    var mid = Measure(sub, 60);
    var upper = Measure(sub, 80);
    Require(Math.Abs(low.Gain - 12.79) < 0.02 && Math.Abs(mid.Gain - 18) < 0.02 &&
        Math.Abs(upper.Gain - 14.66) < 0.02 && Measure(sub, 2000).Gain < 0.1,
        "Insufficient deep bass or excessive midrange boost.");
    Console.WriteLine($"Bass 60 Hz, 30–120 Hz range: +{low.Gain:F2} / +{mid.Gain:F2} / +{upper.Gain:F2} dB at 40/60/80 Hz.");
    var bass = new StereoTone();
    bass.Configure(sub, new());
    float peak = 0;
    for (int i = 0; i < Rate * 3; i++)
    {
        float left = i < Rate ? (float)Math.Sin(Math.Tau * 80 * i / Rate) : 0;
        float right = -0.5f * left;
        bass.Process(ref left, ref right);
        peak = Math.Max(peak, Math.Abs(left));
        Require(peak <= 1, "Bass overloaded.");
        Require(Math.Abs(right + 0.5f * left) < 1e-7f, "Bass shifted stereo balance.");
        if (i > 2 * Rate) Require(left == 0, "Bass continued after silence.");
    }
    Console.WriteLine($"Bass: 80 Hz +{center.Gain:F2} dB, 2 kHz +{high.Gain:F4} dB, linked full-scale peak {peak:F4}.");
}

static void CheckEqualizer()
{
    var tone = new StereoTone();
    var eq = new EqualizerSettings { Enabled = true };
    Require(!new EqualizerSettings { HalfDb = [10] }.IsValid() && eq.IsValid(), "Incorrect EQ band validation.");
    tone.Configure(new(), eq);
    Require(!tone.Active, "Flat EQ must bypass processing.");
    Require(!(eq with { LevelHalfDb = 25 }).IsValid(), "EQ level out of range.");
    float previous = .1f;
    foreach (int value in new[] { -24, 13, 24, 0 })
    {
        tone.Configure(new(), eq with { LevelHalfDb = value });
        for (int i = 0; i < Rate / 10; i++)
        {
            float left = .1f, right = -.05f;
            tone.Process(ref left, ref right);
            Require(Math.Abs(left - previous) < .001f && right == -.5f * left, "EQ level step or stereo imbalance.");
            previous = left;
        }
        Require(Math.Abs(20 * Math.Log10(previous / .1) - value * .5) < .01, "Incorrect master EQ gain.");
    }
    for (int band = 0; band < eq.HalfDb.Length; band++)
    {
        int frequency = EqualizerSettings.Frequencies[band];
        foreach (int value in new[] { -24, 13, 24 })
        {
            eq.HalfDb[band] = value;
            tone.Configure(new(), eq);
            double input = 0, output = 0;
            for (int i = 0; i < Rate; i++)
            {
                float sample = (float)(0.05 * Math.Sin(Math.Tau * frequency * i / Rate));
                float left = sample, right = 0;
                tone.Process(ref left, ref right);
                Require(right == 0, "EQ leaked between channels.");
                if (i < Rate / 2) continue;
                input += sample * sample;
                output += left * left;
            }
            Require(Math.Abs(10 * Math.Log10(output / input) - value * 0.5) < 0.02, "Wrong EQ gain at " + frequency);
        }
        eq.HalfDb[band] = 0;
    }

    tone.Clear(); // Remove the previous left-only tone before testing stereo symmetry.
    Array.Fill(eq.HalfDb, 24);
    tone.Configure(new(true, 180, 60, 40), eq);
    float peak = 0;
    for (int i = 0; i < Rate; i++)
    {
        float left = (float)Math.Sin(Math.Tau * 60 * i / Rate), right = -left;
        tone.Process(ref left, ref right);
        peak = Math.Max(peak, Math.Abs(left));
        Require(peak <= 1 && right == -left, "Combined bass and EQ overload or stereo imbalance.");
    }
    tone.Clear();
    float a = 0, b = 0;
    tone.Process(ref a, ref b);
    Require(a == 0 && b == 0, "Delayed EQ samples after clear.");
    Console.WriteLine($"Equalizer: all 10 bands at -12, +6.5 and +12 dB, flat bypass, bass + EQ peak {peak:F4}.");
}

static void CheckAtmospheres()
{
    static double Response(AtmosphereSettings profile, int frequency)
    {
        var tone = new StereoTone();
        tone.Configure(new(), new(), scene: profile);
        double energy = 0;
        for (int i = 0; i < Rate; ++i)
        {
            float left = 0.1f * MathF.Sin(MathF.Tau * frequency * i / Rate), right = left;
            tone.Process(ref left, ref right);
            if (i >= Rate / 2) energy += left * left;
        }
        return Math.Sqrt(energy / (Rate / 2));
    }

    var profile = new AtmosphereSettings(true, 0, 3, 0, 100);
    double open = Response(profile, 6000);
    double half = Response(profile with { Blend = 50 }, 6000);
    double closed = Response(profile with { Blend = 100 }, 6000);
    Require(open > half && half > closed && closed < open * 0.2, "Room blend did not attenuate high frequencies.");
    Require(Response(profile with { First = 3 }, 6000) == closed, "A/B endpoints differ.");
    Require(Response(profile with { Color = -100 }, 6000) < Response(profile with { Color = 100 }, 6000),
        "Map brightness is reversed.");
    double nightBass = Response(profile with { Depth = 75 }, 60) / Response(profile with { Depth = 0 }, 60);
    Require(nightBass > 1.75, "Midnight Drive has no low end.");
    // At the normal listening depth the water should move in stereo even for
    // mono sources, while sound through a wall stays narrow and stationary.
    static double SideLevel(int scene)
    {
        var tone = new StereoTone();
        tone.Configure(new(), new(), scene: new(true, scene));
        double energy = 0;
        for (int i = 0; i < Rate; ++i)
        {
            float left = .2f * MathF.Sin(MathF.Tau * 670 * i / Rate), right = left;
            tone.Process(ref left, ref right);
            energy += (left - right) * (left - right);
        }
        return Math.Sqrt(energy / Rate);
    }
    double water = SideLevel(1), wall = SideLevel(3);
    Require(water > .01 && water > wall * 3, "Water lacks stereo movement relative to Next Room.");
    double night = SideLevel(0);
    Require(night > .015, "Midnight Drive reflections are missing.");
    Console.WriteLine($"Midnight Drive at 75%: 60 Hz +{20 * Math.Log10(nightBass):F2} dB, side RMS {night:F4}.");
    CheckDreamscape();
    CheckMemoryEcho();
    CheckTapeWear();
    var tape = new StereoTone();
    tape.Configure(new(), new(), scene: profile with { First = 4 });
    int last = 0;
    bool negative = false;
    double shortest = Rate, longest = 0;
    for (int i = 0; i < 4 * Rate; ++i)
    {
        float left = i < 2 * Rate ? .18f * MathF.Sin(MathF.Tau * 240 * i / Rate) : 0, right = left;
        tape.Process(ref left, ref right);
        // Hiss can cross zero more than once. Arm the period counter only
        // after a genuine negative half-cycle of the carrier.
        if (i > Rate / 4 && left < -.04f) negative = true;
        if (i < 2 * Rate && left >= 0 && negative)
        {
            negative = false;
            if (last > 0)
            {
                shortest = Math.Min(shortest, i - last);
                longest = Math.Max(longest, i - last);
            }
            last = i;
        }
        if (i > Rate * 3) Require(Math.Abs(left) + Math.Abs(right) < 1e-6f, "Cassette hiss during silence.");
    }
    Require(shortest is > 194 and < 200 && longest is > 200 and < 206, "Cassette wow outside range.");
    Require(Response(profile with { First = 4 }, 6000) > Response(profile with { Depth = 0 }, 6000) * .85,
        "Cassette lost too much treble.");
    Console.WriteLine($"Water/wall side RMS: {water:F4}/{wall:F4}; cassette period {shortest}-{longest} samples.");
    float peak = 0;
    for (int scene = 0; scene < 8; scene++)
    {
        var tone = new StereoTone();
        tone.Configure(new(true, 180), new(), scene: profile with { First = scene, Space = 100 });
        for (int i = 0; i < Rate; ++i)
        {
            float left = MathF.Sin(MathF.Tau * 60 * i / Rate), right = 0;
            tone.Process(ref left, ref right);
            peak = Math.Max(peak, Math.Max(Math.Abs(left), Math.Abs(right)));
        }
        tone.Clear();
        for (int i = 0; i < Rate; ++i)
        {
            float left = 0, right = 0;
            tone.Process(ref left, ref right);
            Require(left == 0 && right == 0, "Atmosphere history survived reset.");
        }
    }
    Require(peak is > 0.95f and <= 1, "Atmosphere overload.");
    Console.WriteLine($"Atmospheres: 8 scenes, linked peak {peak:F4}, 6 kHz A/mid/B RMS {open:F4}/{half:F4}/{closed:F4}.");
}

static void CheckDreamscape()
{
    // Measure both pitches in short windows so the moving stereo tail
    // doesn't cancel out over the whole observation.
    static (double Direct, double Octave, double Attack) Analyze(AtmosphereSettings settings)
    {
        var tone = new StereoTone();
        tone.Configure(new(), new(), scene: settings);
        const int window = Rate / 20;
        double direct = 0, octave = 0, attack = 0;
        for (int block = 0; block < 60; ++block)
        {
            double x = 0, y = 0, u = 0, v = 0;
            for (int i = 0; i < window; ++i)
            {
                double phase = Math.Tau * 440 * i / Rate;
                float l = block < 4 ? 0 : (float)(.1 * Math.Sin(phase)), r = l;
                tone.Process(ref l, ref r);
                x += l * Math.Sin(phase);
                y += l * Math.Cos(phase);
                u += l * Math.Sin(2 * phase);
                v += l * Math.Cos(2 * phase);
            }
            if (block == 4) attack = Math.Sqrt(u * u + v * v) * 2 / window;
            if (block < 40) continue;
            direct += x * x + y * y;
            octave += u * u + v * v;
        }
        return (Math.Sqrt(direct / 20) * 2 / window, Math.Sqrt(octave / 20) * 2 / window, attack);
    }

    var dream = Analyze(new(true, 5));
    var water = Analyze(new(true, 1));
    var blend = Analyze(new(true, 1, 5, 50));
    Console.WriteLine($"Dreamscape: 440 Hz {dream.Direct:F4}, 880 Hz {dream.Octave:F4} (attack {dream.Attack:F4}, 50% {blend.Octave:F4}, water {water.Octave:F4}).");
    Require(dream.Direct > .05 && dream.Octave > .005 && dream.Octave < dream.Direct && dream.Attack < .001,
        "Dreamscape should retain the original melody and add a delayed octave.");
    Require(water.Octave < .001 && blend.Octave > water.Octave && blend.Octave < dream.Octave,
        "The octave should follow the Dreamscape share in the scene mix.");
}

static void CheckMemoryEcho()
{
    var tone = new StereoTone();
    tone.Configure(new(), new(), scene: new(true, 7));
    var peaks = new float[4];
    for (int i = -Rate / 5; i < Rate * 4 / 5; ++i)
    {
        float left = i == 0 ? .5f : 0, right = left;
        tone.Process(ref left, ref right);
        if (i < 0) continue;
        int window = i / (Rate / 5);
        float sample = window % 2 == 0 ? right : left;
        peaks[window] = Math.Max(peaks[window], Math.Abs(sample));
    }
    Require(peaks[0] > .32f && peaks[1] > peaks[2] && peaks[2] > peaks[3] && peaks[3] > .008f,
        "Distant Memory lost its clear attack or fading stereo repeats.");
    Console.WriteLine($"Memory: impulse {peaks[0]:F3}, returns {peaks[1]:F3}, {peaks[2]:F3}, {peaks[3]:F3}.");
}

static void CheckTapeWear()
{
    var tone = new StereoTone();
    tone.Configure(new(), new(), scene: new(true, 4, Depth: 100));
    // Measure short treble dips across many windows, independent of random
    // patch position. Even the most worn part must not cut out completely.
    const int window = Rate / 200;
    double quietest = double.MaxValue, loudest = 0;
    for (int block = 0; block < 500; ++block)
    {
        double energy = 0;
        for (int i = 0; i < window; ++i)
        {
            float left = .18f * MathF.Sin(MathF.Tau * 4000 * i / Rate), right = left;
            tone.Process(ref left, ref right);
            energy += left * left;
        }
        if (block < 40) continue;
        quietest = Math.Min(quietest, energy);
        loudest = Math.Max(loudest, energy);
    }
    double variation = 10 * Math.Log10(quietest / loudest);
    Require(variation is > -10 and < -1, "Missing or excessive tape wear.");
    Console.WriteLine($"Cassette: brief treble dip {variation:F2} dB.");
}

static void CheckEffectsQueue()
{
    var dry = new VarispeedQueue();
    var wet = new VarispeedQueue();
    dry.Configure(0.85);
    wet.Configure(0.85);
    var input = new short[BlockFrames * 2];
    var reference = new float[input.Length];
    var output = new float[input.Length];
    float previous = 0, maxStep = 0;
    var eq = new EqualizerSettings { Enabled = true, HalfDb = [0, 7, 0, 12, 0, 0, 0, -6, 0, 0] };
    for (int block = 0; block < 400; block++)
    {
        if (block == 100) wet.ConfigureEffects(new(new(true, 100, 60, 100), new(), false, new()));
        if (block == 120) wet.ConfigureEffects(new(new(), new(true), false, new()));
        if (block == 135) wet.ConfigureEffects(new(new(), new(), false, eq));
        if (block is >= 150 and < 230)
            wet.ConfigureEffects(block % 2 == 0 ? new(new(true, 5, 4, 0), new(true, 1, 40, 5), false, eq)
                : new(new(true, 100, 60, 100), new(true, 180, 160, 40), false, new()));
        if (block is >= 230 and < 240)
            wet.ConfigureEffects(new(new(), new(), false, new()) { Atmosphere = new(true, block % 8, 4, block % 2 * 100) });
        if (block == 240) wet.ConfigureEffects(new(new(true), new(true), true, eq) { Atmosphere = new(true) });
        if (block == 260) wet.ConfigureEffects(new(new(true, 0), new(true, 0), false, new() { Enabled = true })
            { Atmosphere = new(true, Depth: 0) });
        if (block == 300) wet.ConfigureEffects(new(new(true), new(true), false, eq) { Atmosphere = new(true, 4, 5, 65) });
        FillTone(input, block * BlockFrames, 220);
        dry.Append(input);
        wet.Append(input);
        dry.Render(reference);
        wet.Render(output);
        Require(dry.Status == wet.Status, "Effects moved the FIFO or changed the playback rate.");
        bool identical = MemoryMarshal.AsBytes(output.AsSpan()).SequenceEqual(MemoryMarshal.AsBytes(reference.AsSpan()));
        if (block < 100 || block is >= 245 and < 300) Require(identical, "Bypass changed dry samples.");
        if (block is 110 or 130 or 145 or 239 or 310) Require(!identical, "Effect did not reach queued audio immediately.");
        for (int i = 0; i < output.Length; i += 2)
        {
            maxStep = Math.Max(maxStep, Math.Abs(output[i] - previous));
            previous = output[i];
        }
    }
    Require(maxStep < 0.05f && wet.Status.Seconds > 0.6, "Abrupt step while automating effects.");
    Require(wet.EffectPeaks is (> 0, > 0), "Missing effect signal after bypass.");
    wet.Reset(fadeOut: true);
    Require(wet.EffectPeaks == default, "Effect meters did not clear on seek.");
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
    Console.WriteLine($"Reverb + bass at 0.85x: bit-exact bypass, FIFO intact, peak sample step {maxStep:F5}, seek tail cleared.");
}

static void CheckLiquidLyrics()
{
    var appearance = JsonSerializer.Deserialize<Appearance>("""{"language":"ru","theme":"cover"}""", JsonSerializerOptions.Web);
    Require(appearance is { MarblePattern: "onyx", BismuthDensity: 100, BismuthPalette: "natural", BismuthBlur: 1.1 },
        "Existing settings default to smoky onyx and the natural crystal palette");
    var crystals = appearance! with
    {
        MarblePattern = "bismuth", BismuthDensity = 117, BismuthPalette = "custom", BismuthBlur = 0,
        BismuthColors = ["#4101af", "#ffed06", "#a10304"]
    };
    var jsonCrystals = JsonSerializer.Serialize(crystals, JsonSerializerOptions.Web);
    Require(JsonSerializer.Deserialize<Appearance>(jsonCrystals, JsonSerializerOptions.Web) is
        { MarblePattern: "bismuth", BismuthDensity: 117, BismuthPalette: "custom", BismuthBlur: 0,
          BismuthColors: ["#4101af", "#ffed06", "#a10304"] }, "Crystal preferences");
    using var shader = typeof(AppSettings).Assembly.GetManifestResourceStream("Web/bismuth.js");
    Require(shader?.Length > 0, "Embedded bismuth shader");
    foreach (string pattern in new[] { "onyx", "veins", "agate" })
    {
        var saved = JsonSerializer.Serialize(appearance! with { MarblePattern = pattern }, JsonSerializerOptions.Web);
        Require(JsonSerializer.Deserialize<Appearance>(saved, JsonSerializerOptions.Web)?.MarblePattern == pattern,
            "Marble pattern preference");
        using var image = typeof(AppSettings).Assembly.GetManifestResourceStream($"Web/marble-{pattern}.png");
        Require(image?.Length > 0, "Embedded marble texture");
    }
    var old = JsonSerializer.Deserialize<GlassSettings>("""{"enabled":true,"marble":true}""", JsonSerializerOptions.Web);
    Require(old is { Enabled: true, Marble: true, LiquidLyrics: false, LyricDrops: false, LyricShine: true,
        LyricHighlights: 25, LyricReturnDelay: 1, LyricReturnSpeed: 80 },
        "Old glass settings should preserve plain lyrics.");
    var enabled = old! with { LiquidLyrics = true, LyricDrops = true, LyricShine = false,
        LyricHighlights = 0, Shine = 85, LyricReturnDelay = 2.3, LyricReturnSpeed = 55 };
    var json = JsonSerializer.Serialize(enabled, JsonSerializerOptions.Web);
    Require(JsonSerializer.Deserialize<GlassSettings>(json, JsonSerializerOptions.Web) == enabled, "Liquid lyric preferences");
    Console.WriteLine("Liquid lyrics: previous settings and saved switches checked.");
}

static void CheckLyricSources()
{
    const string track = "/track/1111111111111111111111";
    const string path = "/color-lyrics/v2" + track + "/image/cover";
    Require(SpotifyLyrics.Matches(new Uri("https://spclient.wg.spotify.com" + path), track) &&
        !SpotifyLyrics.Matches(new Uri("https://spclient.wg.spotify.com" + path), "/track/2111111111111111111111") &&
        !SpotifyLyrics.Matches(new Uri("https://spclient.wg.spotify.com.example.com" + path), track) &&
        !SpotifyLyrics.Matches(new Uri("https://accounts.spotify.com" + path), track),
        "Spotify accepts only lyrics delivered for the active track");
    const string body = """{"lyrics":{"syncType":"LINE_SYNCED","lines":[{"startTimeMs":"10","words":"♪"},{"startTimeMs":98765,"words":"Test"}]}}""";
    Require(SpotifyLyrics.Parse(body, 200) is [{ Text: "" }, { Text: "Test", Time: 98.765 }] &&
        SpotifyLyrics.Parse(body, 5) == null && SpotifyLyrics.Parse("{", 200) == null &&
        SpotifyLyrics.Parse(body.Replace("98765", "1", StringComparison.Ordinal), 200) == null &&
        SpotifyLyrics.Parse(body.Replace("LINE_SYNCED", "UNSYNCED", StringComparison.Ordinal), 200) == null,
        "Spotify time units, instrumental breaks and malformed lyrics");
    var old = JsonSerializer.Deserialize<Appearance>("""{"vkLyrics":true}""", JsonSerializerOptions.Web)!;
    Require(old.LyricsFor("vk").AllowLookup && !old.LyricsFor("windows").AllowLookup &&
        !old.LyricsFor("yandex").AllowLookup && !old.LyricsFor("soundcloud").AllowLookup &&
        !new LyricOptions("original", true).AllowLookup, "Permission must stay with its source");
    var priority = new LyricOptions(Online: true, PreferWords: true);
    Require(priority.UpgradeOriginal && !(priority with { Online = false }).UpgradeOriginal &&
        !(priority with { Source = "original" }).UpgradeOriginal &&
        !JsonSerializer.Deserialize<LyricOptions>("""{"online":true}""", JsonSerializerOptions.Web)!.UpgradeOriginal,
        "Existing fallback permission does not allow searching when the original is available");
    Require(LrcLib.HasWordTags("[00:01]<00:01.00>Word") && !LrcLib.HasWordTags("[00:01]Line"),
        "Keep original lyrics that already include word times");
    var song = new LyricSong("Ночь (Live)", "A feat. B", "Tour", 205);
    var entry = new LrcLib.Entry(10, "НОЧЬ — Live", "A, B", "Tour", 203, HasSyncedLyrics: true);
    Require(LrcLib.Matches(song, entry) && !LrcLib.Matches(song, entry with { TrackName = "Ночь" }) &&
        !LrcLib.Matches(song, entry with { Duration = 207.1 }) && !LrcLib.Matches(song, entry with { ArtistName = "A" }) &&
        !LrcLib.Matches(song, entry with { Instrumental = true }), "Match recording, credits and original duration");
    var other = entry with { Id = 11, AlbumName = "Another" };
    Require(LrcLib.Best(song, [other, entry], false) == entry &&
        LrcLib.Best(song with { Album = "" }, [entry, other], false) == null, "Reject ambiguous albums");
    var words = entry with
    {
        HasWordSync = true, SyncedLyrics = "[00:01]Test",
        Lyricsfile = """
            lines:
              - text: "Раз два"
                start_ms: 1000
                words:
                  - { text: Раз, start_ms: 1100 }
                  - { text: два, start_ms: 1400 }
              - text: "Three"
                start_ms: 2000
                words: [{ text: WRONG, start_ms: 2000 }]
            """
    };
    var text = words.Read(false)!;
    Require(text.HasWords && !(text with { Lines = null, Text = "[00:01]Line" }).HasWords,
        "Only word timing can supersede original lyrics");
    Require(text.Lines is [{ Time: 1, Words: [{ To: 3, Start: 1100, End: 1400 }, { To: 7, Start: 1400, End: 2000 }] },
        { Time: 2, Words.Length: 0 }], "Use verified words and keep ordinary lines");
    var overlap = words with { Lyricsfile = words.Lyricsfile!.Replace("start_ms: 1400", "start_ms: 1400, end_ms: 2400", StringComparison.Ordinal) };
    Require(overlap.Read(false)?.Lines?[0].Words is [_, { End: 2400 }], "Preserve word times across overlapping vocals");
    Require((words with { Lyricsfile = "lines: &a [*a]" }).Read(false)?.Text == words.SyncedLyrics,
        "Unsafe YAML should fall back to LRC");
    var plain = entry with { PlainLyrics = "Plain" };
    Require(plain.Read(false) == null && plain.Read(true)?.Plain == "Plain", "Untimed text is optional");
    var temp = Directory.CreateTempSubdirectory("LiveChanger-Lyrics-");
    try
    {
        var store = new LyricsStore(temp.FullName);
        string key = LyricsStore.Key("windows", song);
        Require(key != LyricsStore.Key("vk", song) && key != LyricsStore.Key("windows", song with { Duration = 208 }),
            "Separate preferences by player and recording");
        var choice = new LyricChoice(Local: "[00:00]Local", Offset: -2);
        store.Save(key, choice);
        store.Cache(key, text);
        Require(store.Cached(key, entry.Id, false)?.Lines?.Length == 2 && store.Cached(key, other.Id, false) == null,
            "Restore only the selected entry");
        for (int i = 1; i <= 151; i++) store.Cache(LyricsStore.Key("windows", song, i), text);
        Require(Directory.GetFiles(Path.Combine(temp.FullName, "LyricsCache")).Length == 150 &&
            store.Trim(false) > 0 && store.Trim(true) == 0 && store.Trim(false) == 0 && store.Choice(key) == choice,
            "Bound cache, clear it without deleting local choices");
        store.Save(key, new());
        Require(store.Choice(key) == new LyricChoice(), "Reset track choice");
    }
    finally { temp.Delete(true); }
    Console.WriteLine("Lyrics: sources, matches, word timings, local overrides and cache checked.");
}

static void CheckHotkeys()
{
    var bindings = new Dictionary<string, int>(HotkeySettings.Defaults);
    var hotkeys = new HotkeySettings(true, bindings);
    Require(!new AppSettings().Hotkeys.Enabled && hotkeys.Validated() != null, "Hotkey defaults");
    foreach (int code in new[] { bindings["next"], 65 << 16, (65 << 16) | 4, (123 << 16) | 2, (112 << 16) | 8 })
    {
        bindings["play"] = code;
        Require(hotkeys.Validated() == null, "Duplicate, unmodified or reserved hotkey");
    }
    bindings["play"] = 112 << 16;
    bindings["previous"] = bindings["next"] = 0;
    Require(hotkeys.Validated() != null, "F1 and multiple unassigned actions");
    bindings.Remove("like");
    bindings["unknown"] = 0;
    Require(hotkeys.Validated() == null, "Unknown hotkey action");
    Console.WriteLine("Hotkeys: defaults, duplicates, reserved keys and cleared bindings checked.");
}

static void CheckWindowOcclusion()
{
    var player = new System.Drawing.Rectangle(-900, 20, 1200, 720);
    var left = new System.Drawing.Rectangle(-1200, 0, 1200, 900);
    var right = new System.Drawing.Rectangle(0, 0, 900, 900);
    Require(WindowOcclusion.FullyCovered(player, [left, right]), "Adjacent windows cover the player.");
    Require(!WindowOcclusion.FullyCovered(player, [left, left]), "Overlapping windows leave part visible.");
    right.X++;
    Require(!WindowOcclusion.FullyCovered(player, [left, right]), "A one-pixel gap must keep rendering active.");
    Console.WriteLine("Window: multiple monitors, overlap and partial visibility checked.");
}

static void CheckBrowserStorage()
{
    var temp = Directory.CreateTempSubdirectory("LiveChanger-cache-");
    try
    {
        string Add(string folder, long length, int days = 0)
        {
            string path = Path.Combine(temp.FullName, folder);
            Directory.CreateDirectory(path);
            string file = Path.Combine(path, "fixture");
            using (var stream = File.Create(file)) stream.SetLength(length);
            var date = DateTime.UtcNow.AddDays(-days);
            File.SetLastWriteTimeUtc(file, date);
            Directory.SetLastWriteTimeUtc(path, date);
            return file;
        }
        const string main = @"Spotify\EBWebView\Default\";
        const string alternate = @"Spotify\EBWebView\WV2Profile_spotifyalternate\";
        string stale = Add(@"SoundCloud\EBWebView\Default\Cache", 1, 31);
        string recent = Add(@"SoundCloud\EBWebView\Default\Code Cache", 2);
        string pages = Add(main + "Cache", BrowserStorage.Budget, 3);
        string scripts = Add(alternate + "Code Cache", 1024);
        string resources = Add(alternate + @"Service Worker\CacheStorage\origin", 256);
        string oldResources = Add(@"SoundCloud\EBWebView\Default\Service Worker\CacheStorage", 8, 31);
        string large = Add(@"YandexMusic\EBWebView\Default\Code Cache", BrowserStorage.Budget + 1);
        string[] retained = [Add(main + "Network", 11), Add(alternate + "IndexedDB", 12),
            Add(main + @"Service Worker\Cache", 13), Add(main + "Local Storage", 14),
            Add(alternate + @"Service Worker\Database", 17), Add(alternate + @"Service Worker\ScriptCache", 18),
            Add(alternate + @"CacheStorage", 19),
            Add(@"Lyrics\Cache", 15), Add(@"Unknown\EBWebView\Default\Cache", 16)];
        var spotify = BrowserStorage.Measure(temp.FullName).Single(row => row.Folder == "Spotify");
        Require(spotify.Cache == BrowserStorage.Budget + 1280 && spotify.Total == spotify.Cache + 104,
            "Count both Spotify profiles, but only disposable files as cache.");
        var busy = new HashSet<string> { MusicProvider.Yandex.Profile };
        Require(!new AppSettings().ClearCacheOnExit && BrowserStorage.Clean(temp.FullName, false, busy) &&
            !File.Exists(stale) && !File.Exists(oldResources) && File.Exists(resources) && File.Exists(recent) &&
            !File.Exists(pages) && File.Exists(scripts) && File.Exists(large),
            "Bound the combined service cache and skip live and recent data.");
        busy.Clear();
        Require(BrowserStorage.Clean(temp.FullName, false, busy, new HashSet<string> { "Spotify" }) &&
            !File.Exists(large) && !File.Exists(scripts) && !File.Exists(resources) && File.Exists(recent),
            "Deferred cleanup after browser exit.");
        string locked = Add(@"SoundCloud\EBWebView\Default\Cache", 3, 10);
        using (File.OpenRead(locked))
            Require(!BrowserStorage.Clean(temp.FullName, true, busy) && File.Exists(locked) && !File.Exists(recent),
                "A locked cache must not prevent clearing other available caches.");
        Require(BrowserStorage.Clean(temp.FullName, true, busy) && !File.Exists(locked) &&
            retained.All(File.Exists), "Keep sign-ins, site storage, lyrics and unknown directories.");
        Console.WriteLine("Storage: sizes, alternate profile, limits, expiry, live browsers and site data checked.");
    }
    finally { temp.Delete(true); }
}

static void CheckUpdates()
{
    Require(UpdateInstaller.IsRestart(["--restart-webview"]) &&
        UpdateInstaller.IsRestart(["--finish-update", Guid.NewGuid().ToString("N"), "123"]) &&
        !UpdateInstaller.IsRestart([]) && !UpdateInstaller.IsRestart([VolumeRecovery.GuardArgument]),
        "Only update restarts should wait for the previous player's volume lock.");
    Require(WebViewRuntime.Latest("Microsoft.WebView2.FixedVersionRuntime.99.0.1.1.x64.cab " +
        "Microsoft.WebView2.FixedVersionRuntime.159.0.4402.55.x64.cab " +
        "Microsoft.WebView2.FixedVersionRuntime.160.0.1.1.arm64.cab") == new Version(159, 0, 4402, 55),
        "Read the newest x64 engine, not another architecture or the installer version.");
    try
    {
        WebViewRuntime.Latest("<html>1.3.327.23</html>");
        throw new InvalidOperationException("Missing runtime information must be reported.");
    }
    catch (InvalidDataException) { }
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

static void CheckServices()
{
    Require(YandexMusic.IsPageTitle("Яндекс Музыка — собираем музыку для вас", "")
        && YandexMusic.IsPageTitle("Yandex Music", null)
        && !YandexMusic.IsPageTitle("Яндекс Музыка", "Исполнитель")
        && !YandexMusic.IsPageTitle("Yandex Music Festival", ""),
        "Skip transient browser headings without discarding track credits.");
    var vk = MusicProvider.Vk;
    Require(vk.Allows(vk.Home.AbsoluteUri) && vk.IsPlayer("https://vk.ru/music")
        && vk.Allows("https://id.vk.com/") && !vk.IsPlayer("https://id.vk.com/")
        && !vk.Allows("https://vk.com.example.org/") && !vk.Allows("https://vk.ru:8080/music")
        && !vk.IsPlayer("http://vk.com/music") && !vk.Allows("https://user@vk.com/")
        && !vk.Allows(YandexMusic.Home.AbsoluteUri) && !MusicProvider.Yandex.IsPlayer(vk.Home.AbsoluteUri)
        && !MusicProvider.Yandex.IsPlayer(YandexMusic.Login.AbsoluteUri)
        && vk.Profile != MusicProvider.Yandex.Profile && vk.Key != MusicProvider.Yandex.Key,
        "Keep music profiles, playback sources and sign-in origins separate.");
    var sc = MusicProvider.SoundCloud;
    var spotify = MusicProvider.ForService("spotify");
    Require(spotify == MusicProvider.Spotify && spotify.Profile == "Spotify" && spotify.Service == "spotify"
        && spotify.Allows(spotify.Home.AbsoluteUri) && spotify.IsPlayer("https://open.spotify.com/intl-ru/track/1")
        && spotify.Allows("https://accounts.spotify.com/en/login") && !spotify.IsPlayer("https://accounts.spotify.com/")
        && spotify.Allows("https://challenge.spotify.com/") && !spotify.IsPlayer("https://challenge.spotify.com/")
        && !spotify.Allows("http://challenge.spotify.com/") && !spotify.Allows("https://challenge.spotify.com:8080/")
        && !spotify.Allows("https://challenge.spotify.com.example.org/") && !spotify.Allows("https://accounts.google.com/")
        && !spotify.IsPlayer("https://www.spotify.com/signup") && !spotify.Allows("http://open.spotify.com/")
        && !spotify.Allows("https://open.spotify.com.example.com/") && !spotify.Allows("https://user@open.spotify.com/")
        && !spotify.Allows("https://open.spotify.com:123/") && !spotify.Allows(sc.Home.AbsoluteUri)
        && !sc.Allows(spotify.Home.AbsoluteUri), "Isolate Spotify sign-in, playback and other service profiles.");
    Require(MusicProvider.IsSpotifyLogin(MusicProvider.SpotifyLogin.AbsoluteUri)
        && MusicProvider.IsSpotifyLogin("https://challenge.spotify.com/")
        && !MusicProvider.IsSpotifyLogin(spotify.Home.AbsoluteUri)
        && !MusicProvider.IsSpotifyLogin("https://accounts.spotify.com.example.org/")
        && !MusicProvider.IsSpotifyLogin("http://accounts.spotify.com/")
        && !MusicProvider.IsSpotifyLogin("https://accounts.spotify.com:8080/")
        && !MusicProvider.IsSpotifyLogin("https://user@accounts.spotify.com/")
        && !MusicProvider.IsSpotifyLogin("https://www.spotify.com/"),
        "Keep Spotify login error handling limited to the secure account and verification sites.");
    Require(MusicProvider.IsSpotifyForm(MusicProvider.SpotifyLogin.AbsoluteUri)
        && MusicProvider.IsSpotifyForm("https://accounts.spotify.com/ru/login/?continue=1")
        && !MusicProvider.IsSpotifyForm("https://accounts.spotify.com/login/google")
        && !MusicProvider.IsSpotifyForm("https://accounts.spotify.com.example.org/login")
        && !MusicProvider.IsSpotifyForm("https://challenge.spotify.com/login")
        && !MusicProvider.IsSpotifyForm("https://open.spotify.com/login"),
        "Only offer the second Spotify profile on the official sign-in form.");
    Require(spotify.IsExternalSignIn("https://accounts.spotify.com/ru/login/google?continue=1")
        && spotify.IsExternalSignIn("https://accounts.spotify.com/login/apple/")
        && spotify.IsExternalSignIn("https://accounts.spotify.com/en/login/facebook")
        && spotify.IsExternalSignIn("https://accounts.google.com/")
        && !spotify.IsExternalSignIn("https://accounts.spotify.com/ru/login?continue=/login/google")
        && !spotify.IsExternalSignIn("https://accounts.spotify.com/login/signup")
        && !spotify.IsExternalSignIn("https://challenge.spotify.com/") && !sc.IsExternalSignIn("https://accounts.google.com/"),
        "Keep Spotify email sign-in and verification available when third-party sign-in cannot run here.");
    Require(sc.IsPlayer(sc.Home.AbsoluteUri) && sc.Allows("https://secure.soundcloud.com/connect")
        && !sc.IsPlayer("https://secure.soundcloud.com/connect") && !sc.Allows("https://soundcloud.com.example.org/")
        && !sc.Allows("https://soundcloud.com:8080/") && !sc.Allows("http://soundcloud.com/")
        && !sc.Allows(vk.Home.AbsoluteUri) && !sc.Allows(YandexMusic.Home.AbsoluteUri)
        && sc.Profile != vk.Profile && sc.Profile != MusicProvider.Yandex.Profile,
        "SoundCloud sign-in and other services must not receive the SoundCloud audio bridge.");
    Require(new SoundCloudConnection().Mode == "auto" &&
        SoundCloudConnection.Endpoint("socks5://127.0.0.1:1080") == "socks5://127.0.0.1:1080" &&
        SoundCloudConnection.Endpoint("http://[::1]:8000/") == "http://[::1]:8000" &&
        SoundCloudConnection.Endpoint("http://EXAMPLE.org:80") == "http://example.org:80",
        "SoundCloud proxy endpoints must preserve the scheme, host and explicit port.");
    foreach (string value in new[] { "https://example.org:123", "http://proxy", "http://proxy:0",
        "socks5://user:password@proxy:1080", "http://a:80;direct://", "http://a:1/a:12",
        "http://a:80 --no-proxy-server", "socks5://proxy:65536", "http://a:8?x=3" })
        Require(new SoundCloudConnection("proxy", value).Validated() == null, "Reject unsafe proxy settings.");
    Require(YandexMusic.IsSite("https://sso.passport.yandex.ru/prepare?finish=https%3A%2F%2Fmusic.yandex.ru%2F")
        && YandexMusic.IsSite("https://sso.ya.ru/sync")
        && !YandexMusic.IsSite("https://sso.passport.yandex.ru.example.org/prepare")
        && !YandexMusic.IsSite("https://sso.ya.ru:8080/sync") && !YandexMusic.IsSite("http://sso.ya.ru/sync")
        && !YandexMusic.IsSite("https://ya.ru/"), "Allow only the HTTPS session handoff hosts used after account selection.");
    Require(YandexMusic.IsSite(YandexMusic.Login.AbsoluteUri) && YandexMusic.IsSite(YandexMusic.Home.AbsoluteUri)
        && !YandexMusic.IsSite("http://music.yandex.ru/") && !YandexMusic.IsSite("https://music.yandex.ru.example.org/")
        && !YandexMusic.IsSite("https://example.org@passport.yandex.ru/") && !YandexMusic.IsSite("https://livechanger.local/")
        && !YandexMusic.IsSite("file:///C:/"), "Keep embedded navigation within the music and sign-in sites.");
    var index = OriginalIndex.Parse("""
        {"sources":[{"tracks":{"42":{"__fckCensor":{"lyrics":"raw.githubusercontent.com/fcensor-data/FkCensorData/refs/heads/main/lyrics/42.lrc?v=12"}}},
          "tracksStorages":[{"urlTemplate":"raw.githubusercontent.com/fcensor-data/FkCensorData_03/refs/heads/main/tracks/%%","trackIds":[7,{"id":8,"v":17},7]},
          {"urlTemplate":"example.org/tracks/%%","trackIds":[42]}]}]}
        """u8.ToArray());
    Require(index.Count == 2 && index.HasRecording(7) && !index.HasRecording(42) &&
        index.Recording(7)?.AbsoluteUri == "https://raw.githubusercontent.com/fcensor-data/FkCensorData_03/refs/heads/main/tracks/7" &&
        index.Recording(8)?.AbsoluteUri == "https://raw.githubusercontent.com/fcensor-data/FkCensorData_03/refs/heads/main/tracks/8?v=17" &&
        index.Recording(42) == null && index.Lyrics(42) != null, "Reject unknown storage and separate audio from lyrics.");
    Require(OriginalIndex.RecordingType("ID3"u8) == "audio/mpeg" &&
        OriginalIndex.RecordingType("\0\0\0\u000cftypiso5\0\0\0\u0010moovsounmp4a"u8) == "audio/mp4" &&
        OriginalIndex.RecordingType("\0\0\0\u000cftypiso5\0\0\0\u0010mdatsounmp4a"u8) == null &&
        OriginalIndex.RecordingType("\0\0\0\u000cftypiso5\0\0\0\u0014moovsounmp4a"u8) == null,
        "Recognize extensionless MP3 and AAC/MP4 recordings and reject missing or truncated movie headers.");
    var page = YandexMusic.Parse("""
        {"result":{"tracks":{"total":3,"perPage":20,"results":[
          {"id":"7","title":"Test","artists":[{"name":"A"},{"name":"B"}],"albums":[{"id":5,
           "coverUri":"avatars.yandex.net/get-music-content/1/test/%%"}]},
          {"id":42,"title":"Test","coverUri":"example.org/get-music-content/1/test/%%"},
          {"id":7,"title":"Duplicate"}
        ]}}}
        """u8);
    Require(page.Tracks is [{ Artist: "A, B" }, { Thumbnail: null }] &&
        page.Tracks[0].Thumbnail?.AbsoluteUri == "https://avatars.yandex.net/get-music-content/1/test/100x100" &&
        page.Tracks[0].Link.AbsoluteUri == "https://music.yandex.ru/album/5/track/7" &&
        index.Match(page.Tracks) is [7], "Match by track ID and accept only trusted cover hosts.");
    Require(YandexMusic.Parse("""{"result":{"text":"missing"}}"""u8).Tracks.Length == 0,
        "Yandex omits the tracks section for empty results.");
    var chart = YandexMusic.ParseChart("""
        {"result":{"chart":{"tracks":[{"track":{"id":"3","title":"First"}},null,
            {"track":{"id":2,"title":"Second"}},{"track":{"id":3,"title":"Repeat"}}]}}}
        """u8, 0);
    Require(chart.Tracks is [{ Id: 3 }, { Id: 2 }] && chart.Total == 4,
        "Keep chart order and paging offsets when a recording is missing or repeated.");
    var album = YandexMusic.ParseAlbum("""
        {"result":{"id":17,"title":"Collection","volumes":[[{"id":7,"title":"A","albums":[{"id":5}],
          "artists":[{"name":"One","id":13},{"name":"Two","id":"14"}]}],[{"id":8,"title":"B"}]]}}
        """u8);
    Require(album.Tracks is [{ Id: 7, Artists: [{ Id: 13 }, { Id: 14 }] }, { Id: 8 }] &&
        album.Tracks[0].Link.AbsolutePath == "/album/17/track/7",
        "Keep disc order, separate collaborators and the requested release even for previously published singles.");
    var artist = YandexMusic.ParseArtist("""
        {"result":{"artist":{"id":13,"name":"One"},"albums":[{"id":17,"title":"A","releaseDate":"2024"},
          {"id":22,"title":"B","releaseDate":"2026"}],"similarArtists":[{"id":14,"name":"Two"}]}}
        """u8);
    Require(artist.Profile is { Albums: [{ Id: 22 }, { Id: 17 }], Similar: [{ Id: 14 }] },
        "Show newest releases first even for artists without popular tracks.");
}

static void CheckCoverSearch()
{
    var heard = new TrackInfo("First", "Artist", "Album");
    var next = new TrackInfo("Second", "Artist", "Album");
    var history = new MediaHistory();
    history.Add(0, heard, 0, 180, 1);
    heard.RememberPlayerCover("First", "Artist", "12/album-1");
    history.Add(48000, next, 0, 180, 1);
    next.RememberPlayerCover("First", "Artist", "12/album-1");
    next.RememberPlayerCover("Second", "Other", "13/wrong");
    next.RememberPlayerCover("Second", "Artist", "../other");
    Require(next.PlayerCover == null, "Reject stale player covers, other artists and invalid image paths.");
    next.RememberPlayerCover("Second", "Artist", "13/album-2");
    Require(CoverCatalog.PlayerCoverUri(history.At(23999)?.Track.PlayerCover)?.AbsoluteUri ==
        "https://avatars.yandex.net/get-music-content/12/album-1/1000x1000" &&
        CoverCatalog.PlayerCoverUri(history.At(48000)?.Track.PlayerCover, true)?.AbsoluteUri ==
        "https://avatars.yandex.net/get-music-content/13/album-2/100x100",
        "HD player artwork follows the heard track, independently of dock thumbnails.");
    const string artwork = "https://i1.sndcdn.com/artworks-123-abcd-t500x500.jpg";
    next.RememberSoundCloudCover("Second", "Artist", artwork);
    next.RememberSoundCloudCover("First", "Artist", null);
    Require(next.PlayerCover == artwork && CoverCatalog.SoundCloudCoverUri("https://i1.sndcdn.com.example.org/artworks-1.jpg") == null
        && CoverCatalog.SoundCloudCoverUri("https://i1.sndcdn.com/artworks-1.jpg?token=test") == null
        && CoverCatalog.SoundCloudCoverUri("https://i1.sndcdn.com/other.jpg") == null,
        "Keep SoundCloud covers on the correct track and restrict downloads to public artwork.");
    const string spotifyCover = "https://i.scdn.co/image/ab67616d0000b2739478c87599550dd73bfa7e02";
    Require(CoverCatalog.SpotifyCoverUri(spotifyCover, thumbnail: true)?.AbsoluteUri ==
        "https://i.scdn.co/image/ab67616d000048519478c87599550dd73bfa7e02", "Spotify queue thumbnail size");
    next.RememberSpotifyCover("Second", "Artist", spotifyCover);
    next.RememberSpotifyCover("First", "Artist", spotifyCover[..^1] + "3");
    Require(next.PlayerCover == spotifyCover && CoverCatalog.SpotifyCoverUri(spotifyCover + "?size=640") == null
        && CoverCatalog.SpotifyCoverUri(spotifyCover[..^1] + "x") == null
        && CoverCatalog.SpotifyCoverUri(spotifyCover.Replace("i.scdn.co", "cdn.example", StringComparison.Ordinal)) == null,
        "Only accept Spotify image IDs from the public artwork host for the matching track.");
    var spotifyTrack = TrackInfo.Resolve(next, next.Title, next.Artist, next.Album, "/track/1111111111111111111111");
    Require(spotifyTrack == next && TrackInfo.Resolve(spotifyTrack, next.Title, next.Artist, next.Album, "") == spotifyTrack &&
        TrackInfo.Resolve(spotifyTrack, next.Title, next.Artist, next.Album, "/track/2222222222222222222222").PlayerCover == null,
        "Keep delayed Spotify links with their track but separate other releases with identical credits.");
    const string vkCover = "https://sun9-12.userapi.com/music/album.jpg?size=600x600";
    next.SetPlayerArtworkAvailable("Second", "Artist", true, vkCover);
    next.SetPlayerArtworkAvailable("First", "Artist", false);
    Require(next.PlayerCover == vkCover && CoverCatalog.VkCoverUri("https://cdn.userapi.com.example.org/test.jpg") == null &&
        CoverCatalog.VkCoverUri("http://sun9-12.userapi.com/test.jpg") == null &&
        CoverCatalog.VkCoverUri("https://cdn.userapi.com/test.mp3") == null, "Use only matching VK artwork from image hosts.");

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
    using var production = JsonDocument.Parse("""
        {"result":{"tracks":{"results":[
          {"title":"otaku","artists":[{"name":"3umph"},{"name":"bluetoothgod"}],"durationMs":136040,
           "version":"prod. by ryxga, notee1 (remix)","coverUri":"avatars.yandex.net/get-music-content/remix/%%"},
          {"title":"otaku","artists":[{"name":"3umph"},{"name":"bluetoothgod"}],"durationMs":136040,
           "version":"prod. by ryxga, notee1","coverUri":"avatars.yandex.net/get-music-content/otaku/%%"}
        ]}}}
        """);
    var produced = new CoverQuery("3umph, bluetoothgod", "otaku", "", 136);
    Require(CoverCatalog.Match(production.RootElement, produced, true)?.AbsolutePath == "/get-music-content/otaku/1000x1000" &&
        CoverCatalog.Match(production.RootElement, produced with { Artist = "3umph" }, true) == null &&
        CoverCatalog.Match(production.RootElement, produced with { Seconds = 139 }, true) == null,
        "Omitted producer credits require all artists and a matching duration.");
    const string remix = """
        {"id":"79849172","title":"Kawaii Dancing Girl","version":"Yandere Remix",
         "artists":[{"name":"Mistry"},{"name":"Yandere"}],"durationMs":134080,
         "coverUri":"avatars.yandex.net/get-music-content/4716681/6bc243ef.a.14557436-1/%%"}
        """;
    static Uri? Search(CoverQuery query, params string[] rows)
    {
        using var json = JsonDocument.Parse("{\"result\":{\"tracks\":{\"results\":[" + string.Join(',', rows) + "]}}}");
        return CoverCatalog.Match(json.RootElement, query, true);
    }
    var shortTitle = new CoverQuery("Mistry, Yandere", "Kawaii Dancing Girl", "", 134, YandexTitle: "Kawaii Dancing Girl");
    const string key = "4716681/6bc243ef.a.14557436-1";
    var image = Search(shortTitle, remix);
    Require(image == CoverCatalog.PlayerCoverUri(key) &&
        Search(shortTitle with { Seconds = 0 }, remix) == null &&
        Search(shortTitle with { Seconds = 137 }, remix) == null &&
        Search(shortTitle with { Artist = "Mistry" }, remix) == null &&
        Search(shortTitle with { YandexTitle = null }, remix) == null &&
        Search(shortTitle, remix, remix.Replace("Yandere Remix", "", StringComparison.Ordinal)
            .Replace(key, "other/original", StringComparison.Ordinal)) == null &&
        Search(shortTitle, remix, remix.Replace(key, "other/release", StringComparison.Ordinal)) == null,
        "A hidden version needs matching Yandex credits, a close duration and an unambiguous cover.");
    using var editions = JsonDocument.Parse("""
        {"result":[{"id":17197988,"title":"Musica","version":"Radio Edit","durationMs":219290,
         "artists":[{"name":"Fly Project"}],"coverUri":"avatars.yandex.net/get-music-content/first/%%",
         "albums":[{"id":2308724,"coverUri":"avatars.yandex.net/get-music-content/first/%%"},
                   {"id":"489102","coverUri":"avatars.yandex.net/get-music-content/second/%%"}]}]}
        """);
    var linkedSong = new TrackInfo("Musica", "Fly Project", "");
    linkedSong.RememberYandexTrack("Musica (Radio Edit)", linkedSong.Artist, 17197988,
        [linkedSong.Title, linkedSong.Artist], 489102);
    var edition = new CoverQuery(linkedSong.Artist, linkedSong.Title, "", 219,
        linkedSong.YandexTrackId, linkedSong.YandexTitle, linkedSong.YandexAlbumId);
    Require(CoverCatalog.Match(editions.RootElement, edition, true, true) == CoverCatalog.PlayerCoverUri("second") &&
        CoverCatalog.Match(editions.RootElement, edition with { YandexAlbumId = 0 }, true, true) == CoverCatalog.PlayerCoverUri("first") &&
        CoverCatalog.Match(editions.RootElement, edition with { YandexId = 1 }, true, true) == null,
        "Prefer the album linked by the player only when the recording matches.");
    using var conflict = JsonDocument.Parse("{\"result\":{\"tracks\":{\"results\":[" + remix + "," +
        remix.Replace(key, "other/release", StringComparison.Ordinal) + "]}}}");
    Require(CoverCatalog.Match(conflict.RootElement, shortTitle, true, false, out bool ambiguous) == null && ambiguous,
        "A conflicting edition must stop the lookup before a second catalog can guess another cover.");
    foreach (string version in new[] { "Yandere Remix", "prod. by ryxga, notee1", "feat. Guest", "Live",
        "Radio Edit", "Extended Mix", "Acoustic", "Sped Up", "Remastered 2026", "Версия для кино", "夜のセッション" })
    {
        string row = remix.Replace("Yandere Remix", version, StringComparison.Ordinal);
        var observed = new TrackInfo(shortTitle.Title, shortTitle.Artist, "");
        var full = observed.Title + version;
        observed.RememberYandexTrack(full, observed.Artist, 111, ["Another", observed.Artist]);
        Require(observed.YandexTrackId == 0 && observed.YandexTitle == null, "Reject stale media credits.");
        observed.RememberYandexTrack(full, observed.Artist, 79849172, [observed.Title, observed.Artist]);
        var exact = shortTitle with { YandexId = observed.YandexTrackId, YandexTitle = observed.YandexTitle };
        var marquee = shortTitle with { YandexTitle = $"{observed.Title} ({version})" };
        using var byId = JsonDocument.Parse("{\"result\":[" + row + "]}");
        Require(exact.YandexId == 79849172 && exact.YandexTitle == full &&
            CoverCatalog.Match(byId.RootElement, exact, true, true) == image &&
            Search(exact with { Seconds = 0 }, row) == image && Search(marquee, row) == image &&
            Search(shortTitle, row) == image && Search(marquee with { Seconds = 0 }, row) == null &&
            Search(exact with { YandexId = 111 }, row) == null &&
            Search(exact with { YandexTitle = full + " II" }, row) == null &&
            Search(marquee with { Artist = "Mistry" }, row) == null,
            $"Match hidden, linked and separate Yandex version labels: {version}");
    }
    var hidden = new TrackInfo(shortTitle.Title, shortTitle.Artist, "");
    hidden.RememberSiteTrack(MusicProvider.Yandex, shortTitle.Title + "Yandere Remix", shortTitle.Artist,
        null, 79849172, [shortTitle.Title, shortTitle.Artist]);
    var display = new MediaDisplay(hidden, 42, 134, 1);
    var without = DiscordActivity.Create(display, 1, MusicProvider.Yandex, true, 1000);
    var withImage = DiscordActivity.Create(display, 1, MusicProvider.Yandex, true, 1000,
        catalogCover: new CatalogCover("Yandex", "data:image/jpeg;base64,AA==", 1000, image!));
    Require(without is { Image: null } && withImage is { Url: null } && !withImage.SameAs(without) &&
        withImage.Image == $"https://avatars.yandex.net/get-music-content/{key}/1000x1000",
        "Discord refreshes the hidden player's remix cover even without a verified track link.");
    using var recording = JsonDocument.Parse("""
        {"result":[{"id":"123","title":"Полет","artists":[{"name":"Группа"}],"durationMs":190000,
          "coverUri":"avatars.yandex.net/get-music-content/exact/%%"}]}
        """);
    next.RememberYandexTrack("First", "Artist", 124);
    Require(next.YandexTrackId == 0, "A stale player link must not follow the next track.");
    next.RememberYandexTrack("Second", "Artist", 123);
    var linked = song with { YandexId = next.YandexTrackId };
    Require(CoverCatalog.Match(recording.RootElement, linked, true, true)?.AbsolutePath == "/get-music-content/exact/1000x1000" &&
        CoverCatalog.Match(recording.RootElement, linked with { YandexId = 124 }, true, true) == null &&
        CoverCatalog.Match(recording.RootElement, linked with { Title = "Другой" }, true, true) == null,
        "Verify the player link and song credits before using a direct cover.");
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
    using var secondImage = new System.Drawing.Bitmap(1000, 1000);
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
    first.RememberSiteTrack(MusicProvider.Yandex, first.Title, first.Artist, null, 123);
    first.RememberPlayerCover(first.Title, first.Artist, "12/album-1");
    Require(!first.NeedsCoverUpgrade && DiscordActivity.Create(queued, 1, MusicProvider.Yandex, true, 1000)?.Image ==
        "https://avatars.yandex.net/get-music-content/12/album-1/1000x1000",
        "Discord still needs a public artwork URL when Windows already has a large image.");
    next.SetPlayerArtworkAvailable("Second", "Artist", false);
    await next.LoadArtworkAsync(RandomAccessStreamReference.CreateFromStream(changed), "Player");
    next.SetPlayerArtworkAvailable("First", "Artist", true);
    Require(history.At(Rate * 6)?.Track.Artwork == null && next.ArtworkStatus == ArtworkStatus.Missing &&
        !next.NeedsCoverUpgrade && history.At(Rate * 3)?.Track.Artwork == earlier,
        "A stale Windows thumbnail must not override a confirmed empty player cover or alter queued tracks.");
    next.SetPlayerArtworkAvailable("Second", "Artist", true);
    Require(next.Artwork == earlier, "Two tracks can legitimately share the same album image.");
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
    history.Add(0, old, 40, 120, .9, tolerance: .04);
    history.Add(Rate, old, 40.7, 120, .9, tolerance: .04);
    Require(history.At(Rate / 2)?.Position == 40.45 && history.At(Rate)?.Position == 40.7,
        "A 200 ms clock correction must reach word timing only when the matching audio is heard.");
    history.Clear();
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
    Require(!AudioRun.HasSignal([0, -0f, float.NaN, float.PositiveInfinity, float.Epsilon], 0) &&
        !AudioRun.HasSignal([0.3f], AudioClientBufferFlags.Silent) && AudioRun.HasSignal([0, -0.00001f], 0),
        "Process capture must provide real samples before lowering the original audio.");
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
    // The built-in send is upstream of the mixer. Sliding the session from
    // zero to full volume must never undo attenuation or normalize quiet music.
    foreach (var level in new[] { 0f, .05f, .01f, 1f, 0f, .001f, .5f })
    {
        float sample = .01f * SourceVolume.Attenuation * level;
        float recovered = sample * SourceVolume.CaptureGain([sample, -sample]);
        Require(Math.Abs(recovered - .01f * level) < 1e-8 && sample <= SourceVolume.Attenuation,
            "Changing mixer volume normalized or boosted quiet web audio.");
    }
    Console.WriteLine("Float capture: recovered 374 Hz at -80 dB and preserved mixer levels through zero");
}

static void CheckVst(string path)
{
    var library = new VstLibrary();
    var plugins = library.Scan(Path.GetFullPath(path), CancellationToken.None).ToArray();
    var gain = plugins.Single(p => p.Name == "AGain Sample Accurate");
    var first = new VstSlot(Guid.NewGuid(), gain.Key, gain.Name);
    var second = first with { Id = Guid.NewGuid() };
    var chain = new VstChain { Enabled = true, Slots = [first] };
    Require(!new VstChain { Slots = [first, first] }.IsValid(), "VST3 duplicate identity");
    using var rack = new VstRack();
    void Check(float expected)
    {
        float[] data = new float[1680 * 2];
        for (int i = 0; i < 10; i++)
        {
            Array.Fill(data, .8f);
            rack.Process(data);
        }
        Require(data.All(x => Math.Abs(x - expected) < .00001), $"Expected {expected}, got {data[^1]}");
    }
    rack.Configure(chain, false, plugins, retry: true);
    rack.Set(first.Id, 1, .5);
    Check(.4f);
    rack.Copy(first.Id, second.Id);
    rack.Configure(chain with { Slots = [first, second] }, false, plugins);
    Check(.2f);
    rack.Set(first.Id, 1, .25);
    Check(.1f);
    var reordered = chain with { Slots = [second, first with { Enabled = false }] };
    rack.Configure(reordered, false, plugins);
    Check(.4f);
    rack.Configure(reordered, true, plugins);
    float[] fade = Enumerable.Repeat(.8f, 512).ToArray();
    rack.Process(fade);
    Require(fade[0] < .41f && Math.Abs(fade[^1] - .8f) < .00001, "VST3 master ramp");
    Check(.8f);
    rack.Set(first.Id, 1, .375);
    rack.Configure(new(), false, plugins);
    rack.Configure(chain, false, plugins);
    Check(.3f);
    rack.Set(first.Id, 1, .25);
    rack.Configure(chain with { Slots = [first with { Unloaded = true }] }, false, plugins);
    Check(.8f);
    rack.Configure(chain, false, plugins);
    Check(.2f);
    rack.Configure(new(), false, plugins);
    var preset = new SoundPreset("Saved", new(new(), new(), false, new()) { Vst = chain });
    rack.Prune(new() { SoundPresets = [preset] });
    Require(File.Exists(Path.Combine(VstHost.Root, $"{first.Id:N}.state")) &&
        !File.Exists(Path.Combine(VstHost.Root, $"{second.Id:N}.state")), "VST3 preset state retention");
    VstLibrary.Write(Path.Combine(VstHost.Root, "running"), "abnormal exit");
    using (var safe = new VstRack())
    {
        safe.Configure(chain, false, plugins);
        float[] probe = Enumerable.Repeat(.8f, 1024).ToArray();
        safe.Process(probe);
        Require(probe.All(x => x == .8f), "VST3 safe start");
        safe.Configure(chain, false, plugins, retry: true);
        safe.Process(probe);
        Require(Math.Abs(probe[^1] - .2f) < .00001, "VST3 retry");
    }
    using var host = new VstHost();
    host.Kill();
    var dry = new float[] { .75f, -.3f };
    host.Render(dry);
    Require(host.Failed && dry is [.75f, -.3f], "VST3 timeout fallback");
    Console.WriteLine("VST3: SDK scan, processing, duplicate, order, bypass ramp, stopped edits, unload, safe start, retry and host failure passed.");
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

static void CheckDirectOutput()
{
    var direct = new VarispeedQueue(directOutput: true);
    var reference = new VarispeedQueue();
    var input = new float[BlockFrames * 2];
    var expected = new float[input.Length];
    var actual = new float[input.Length];
    for (int block = 0; block < 900; block++)
    {
        for (int i = 0; i < BlockFrames; i++)
        {
            double phase = (block * BlockFrames + i) * 2 * Math.PI / Rate;
            input[2 * i] = 0.2f * (float)Math.Sin(phase * 293);
            input[2 * i + 1] = 0.1f * (float)Math.Cos(phase * 139);
        }
        // Exercise the seek scan and interpolation across ring boundaries.
        if (block % 200 == 195) direct.SetSeeking(true);
        if (block % 200 == 5) direct.SetSeeking(false);
        // Offset writes by one stereo frame so the bulk copy straddles the wrap.
        var frames = input.AsSpan(block == 0 ? 2 : 0);
        direct.Append(frames, 1);
        for (int i = 0; i < frames.Length; i++) frames[i] *= 0.5f;
        reference.Append(frames, 2);
        direct.Render(actual);
        reference.Render(expected);
        Require(actual.AsSpan().SequenceEqual(expected), "Direct output changed across a ring wrap.");
        if (block > 10)
            Require(direct.Status.Seconds is > 0.02 and < 0.1 && direct.Status.State == QueueState.Playing,
                "Direct output stalled or accumulated delay.");
    }
    Console.WriteLine("Direct output: continuous stereo across buffer wraps with no delay buildup.");
}

static async Task CheckAudioRecoveryAsync()
{
    var preferred = new Endpoint("missing-endpoint", "Music");
    Endpoint[] others = [new("default", "Music")];
    Require(AudioDevices.Selected(others, preferred.Id, null)?.Id == preferred.Id &&
        AudioDevices.Selected([], preferred.Id, preferred) == preferred &&
        AudioDevices.Selected([preferred], preferred.Id, null) == preferred,
        "A missing output was replaced by a similarly named device.");

    var retry = new AudioRetry();
    Require(!retry.TryBegin(0, false), "Silence triggered recovery.");
    retry.Wake(0);
    retry.Wake(0);
    Require(retry.TryBegin(0, false) && !retry.TryBegin(1, true), "Overlapping recovery.");
    retry.Complete(50, true);
    // Play can return successfully and then fail on the render thread.
    Require(!retry.TryBegin(100, true) && !retry.TryBegin(599, true), "Missing retry backoff.");
    int attempts = 1;
    for (long now = 600; now <= 60000; now += 200)
    {
        if (!retry.TryBegin(now, true)) continue;
        attempts++;
        retry.Complete(now, true);
    }
    Require(attempts == 6 && retry.Exhausted && !retry.Pending, "Unbounded retries after async stops.");
    retry.Wake(60001);
    Require(retry.TryBegin(60001, true), "Device arrival or manual retry ignored.");
    retry.Complete(60002, true);
    Require(retry.TryBegin(80000, true), "Stable playback did not reset the retry budget.");
    retry.Complete(80001, false);
    for (int i = 1; i < attempts; i++)
    {
        retry.Wake(80001 + i);
        Require(retry.TryBegin(80001 + i, true), "Device event ignored.");
        retry.Complete(80001 + i, false);
    }
    retry.Wake(80100);
    Require(retry.TryBegin(80100, true), "Device arrival just after the final attempt was lost.");

    // An invalid endpoint exercises the real failing open path without rendering any audio.
    using var run = AudioRun.OpenWeb(preferred, .85, BufferLimitBehavior.Preserve, direct: false);
    Require(run.Failure != null && run.Uses(preferred.Id) && !run.Uses("default"), "Lost endpoint identity.");
    run.Queue.Append(new float[Rate], 1);
    run.SetPaused(true);
    var buffered = run.Queue.Status;
    var input = run.WebInput;
    await run.ReconnectAsync();
    Require(run.Failure != null && run.IsPaused && run.WebInput == input &&
        buffered.Seconds > 0 && run.Queue.Status == buffered, "Retry changed pause, FIFO or PCM routing.");
    Console.WriteLine("Audio recovery: device identity, bounded retries, async stops, pause and FIFO passed.");
}

static void CheckWebAudioInput()
{
    var queue = new VarispeedQueue(directOutput: true);
    var reference = new VarispeedQueue(directOutput: true);
    var input = new WebAudioInput(queue);
    var mapping = new byte[WebAudioInput.Bytes];
    var pin = GCHandle.Alloc(mapping, GCHandleType.Pinned);
    try
    {
        input.Attach(pin.AddrOfPinnedObject());
        BitConverter.TryWriteBytes(mapping, (uint)BlockFrames);
        Require(input.WrittenFrames == BlockFrames, "Silent PCM did not advance the producer counter.");
        input.DiscardPending();
        input.Pump();
        Require(queue.Status.Written == 0, "Replayed packets from before the reconnect.");
        var pcm = MemoryMarshal.Cast<byte, float>(mapping.AsSpan(sizeof(int)));
        var block = new float[BlockFrames * 2];
        var expected = new float[block.Length];
        var actual = new float[block.Length];
        // Resume near the 32-bit counter rollover, skipping everything before it.
        uint cursor = uint.MaxValue - 149;
        BitConverter.TryWriteBytes(mapping, cursor);
        input.DiscardPending();
        for (int n = 0; n < 180; n++)
        {
            for (int i = 0; i < BlockFrames; i++)
            {
                int offset = (int)(cursor++ % WebAudioInput.Frames) * 2;
                pcm[offset] = block[2 * i] = (i - 240) / 1024f;
                pcm[offset + 1] = block[2 * i + 1] = -n / 512f;
                if (i == 0) pcm[offset + 1] = float.NaN;
            }
            block[1] = 0;
            BitConverter.TryWriteBytes(mapping, cursor);
            input.Pump();
            input.Pump();
            reference.Append(block, 1);
            queue.Render(actual);
            reference.Render(expected);
            Require(actual.AsSpan().SequenceEqual(expected), "Web audio lost, duplicated or corrupted stereo frames.");
        }
        double before = queue.Status.Seconds;
        BitConverter.TryWriteBytes(mapping, cursor + WebAudioInput.Frames + 1);
        input.Pump();
        Require(queue.Status.Seconds - before is > 0 and < .1, "Web audio replayed a stale ring after a device stall.");
        input.Attach(IntPtr.Zero);
        Require(input.WrittenFrames == null, "Detached PCM mapping is still readable.");
    }
    finally { pin.Free(); }
    Console.WriteLine("Web audio: stereo, resume, ring and counter wrap, invalid samples and overrun passed.");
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
