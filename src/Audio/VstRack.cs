using System.Globalization;

namespace LiveChanger;

internal sealed class VstRack : IDisposable
{
    private static readonly string Marker = Path.Combine(VstHost.Root, "running");
    private readonly Dictionary<Guid, Guid> loaded = [];
    private readonly HashSet<Guid> unsupported = [];
    private readonly HashSet<Guid> states = [];
    private volatile VstHost? host;
    private volatile bool blocked = File.Exists(Marker);
    private volatile bool routed;
    private int fadeFrames;
    private Task pending = Task.CompletedTask;
    private long nextCheck;
    private bool closed;
    private int active;
    private Guid[] missing = [], failed = [], unsaved = [];
    internal Action<object>? Notify { get; set; }
    internal int Latency => routed && host is { Failed: false } h ? h.Latency : 0;
    internal void Process(Span<float> samples)
    {
        if (!routed)
        {
            if (Volatile.Read(ref fadeFrames) <= 0) return;
            Interlocked.Add(ref fadeFrames, -samples.Length / 2);
        }
        host?.Render(samples);
    }

    internal object Status(bool audible)
    {
        var h = audible && routed ? host : null;
        return new { blocked, missing, failed, unsaved, active = h == null ? 0 : active,
            latency = h == null ? 0 : Latency, input = h?.Input ?? 0, output = h?.Output ?? 0 };
    }

    // Keep commands, preset snapshots and destruction in order even when loading is slow.
    internal Task Run(Action action)
    {
        if (closed) return pending;
        return pending = pending.ContinueWith(_ =>
        {
            try { action(); }
            catch (Exception)
            {
                blocked = true;
                CloseHost();
            }
        }, TaskScheduler.Default);
    }

    internal void Tick()
    {
        if (host == null || !pending.IsCompleted) return;
        long now = Environment.TickCount64;
        if (host.Dead) Run(() => { blocked = true; CloseHost(); });
        else if (now >= nextCheck)
        {
            nextCheck = now + 8000;
            Run(SaveAll);
        }
    }

    private static string State(Guid id) => Path.Combine(VstHost.Root, id.ToString("N") + ".state");
    private static IEnumerable<Guid> References(AppSettings settings) => settings.SoundPresets
        .SelectMany(p => p.Effects.Vst.Slots).Concat(settings.Vst.Slots).Select(s => s.Id);
    internal void Remember(AppSettings settings) => states.UnionWith(References(settings));

    // Only retire states owned by this session, after the final settings file is committed.
    internal void Prune(AppSettings saved)
    {
        states.ExceptWith(References(saved));
        foreach (var id in states)
        {
            try { File.Delete(State(id)); }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
    }

    private void Save(Guid id)
    {
        if (host == null || !loaded.ContainsKey(id)) return;
        string value = host.Send($"save\t{id}", 3000);
        if (value == "error") { unsupported.Add(id); return; }
        unsupported.Remove(id);
        string file = State(id);
        if (!File.Exists(file) || value != File.ReadAllText(file)) VstLibrary.Write(file, value);
        states.Add(id);
    }
    private void SaveAll()
    {
        foreach (var id in loaded.Keys) Save(id);
        unsaved = unsupported.ToArray();
    }
    internal void Copy(Guid from, Guid to)
    {
        if (from == Guid.Empty || to == Guid.Empty || from == to) return;
        Save(from);
        if (File.Exists(State(from)) && !File.Exists(State(to)))
        {
            File.Copy(State(from), State(to));
            states.Add(to);
        }
    }

    private void CloseHost()
    {
        routed = false;
        Volatile.Write(ref fadeFrames, 0);
        var old = host;
        host = null;
        old?.Dispose();
        loaded.Clear();
        unsupported.Clear();
        unsaved = [];
        if (old != null && !blocked) File.Delete(Marker);
    }

    internal void Configure(VstChain chain, bool bypassed, VstPlugin[] plugins, bool retry = false)
    {
        if (retry)
        {
            if (host is { Dead: false }) SaveAll();
            blocked = false;
            CloseHost();
            File.Delete(Marker);
        }
        if (blocked && chain.Slots.Any(s => !s.Unloaded)) return;
        var desired = chain.Slots.Where(s => !s.Unloaded).ToArray();
        var removed = loaded.Keys.Where(id => !desired.Any(s => s.Id == id && loaded[id] == s.Key)).ToArray();
        void FadeRemoved()
        {
            if (removed.Length == 0) return;
            if (host!.Send("fade\t" + string.Join('\t', removed)) != "ok") throw new IOException("VST3 fade");
            foreach (var id in removed) Save(id);
        }
        if (desired.Length == 0)
        {
            FadeRemoved();
            CloseHost();
            if (blocked) File.Delete(Marker);
            blocked = false;
            missing = failed = [];
            return;
        }
        List<Guid> absent = [], errors = [];
        foreach (var slot in desired)
        {
            if (loaded.ContainsKey(slot.Id)) continue;
            var plugin = Array.Find(plugins, p => p.Key == slot.Key);
            if (plugin == null || !Path.Exists(plugin.Path)) { absent.Add(slot.Id); continue; }
            if (host == null)
            {
                VstLibrary.Write(Marker, slot.Name);
                host = new();
            }
            string path = State(slot.Id);
            string state = File.Exists(path) ? File.ReadAllText(path) : "-\t-\t0 0 0 0";
            if (state.Contains('\n') || state.Contains('\r') ||
                host.Send($"load\t{slot.Id}\t{plugin.Path}\t{plugin.ClassId}\t{state}", 20000) != "ok")
                errors.Add(slot.Id);
            else loaded.Add(slot.Id, slot.Key);
        }
        missing = absent.ToArray();
        if (host == null) { failed = errors.ToArray(); return; }
        FadeRemoved();
        int count = 0;
        string order = "order";
        foreach (var slot in desired.Where(s => loaded.ContainsKey(s.Id) && !removed.Contains(s.Id)))
        {
            bool on = chain.Enabled && !bypassed && slot.Enabled;
            if (on) count++;
            order += $"\t{(on ? '+' : '-')}{slot.Id}";
        }
        if (host.Send(order) != "ok") throw new IOException("VST3 order");
        active = count;
        if (routed && count == 0) Volatile.Write(ref fadeFrames, 256);
        routed = count != 0;
        foreach (var id in removed)
        {
            if (host.Send($"drop\t{id}") != "ok") throw new IOException("VST3 unload");
            loaded.Remove(id);
            unsupported.Remove(id);
        }
        failed = errors.ToArray();
        unsaved = unsupported.ToArray();
        if (loaded.Count == 0) CloseHost();
    }

    internal void Edit(Guid id, bool generic)
    {
        if (host == null || !loaded.ContainsKey(id)) return;
        var reply = host.Send($"{(generic ? "params" : "editor")}\t{id}");
        if (reply.StartsWith("params", StringComparison.Ordinal))
            Notify?.Invoke(new { type = "vstParams", id, fields = reply.Split('\t').Skip(1).ToArray() });
    }

    internal void Set(Guid id, uint parameter, double value)
    {
        if (host != null && loaded.ContainsKey(id) && value is >= 0 and <= 1)
            host.Send(string.Create(CultureInfo.InvariantCulture, $"set\t{id}\t{parameter}\t{value}"));
    }

    public void Dispose()
    {
        if (closed) return;
        Run(() => { SaveAll(); CloseHost(); });
        closed = true;
        if (!pending.Wait(2800)) host?.Kill();
    }
}
