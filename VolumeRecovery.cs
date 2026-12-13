using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using NAudio.CoreAudioApi.Interfaces;

namespace LiveChanger;

internal sealed record VolumeChange(string Device, string Session, string Instance, float Original)
{
    [JsonIgnore]
    public float Reduced => Original * SourceVolume.Attenuation;
}

internal static class VolumeRecovery
{
    public const string GuardArgument = "--restore-volume";
    // Only one copy may change the user's mixer, even across portable folders.
    private const string MutexName = @"Local\LiveChanger.Volume";
    private static readonly string Journal = Path.Combine(AppSettings.DataDirectory, "volume.json");

    public static void ImportLegacyJournal()
    {
        string old = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "LiveChanger", "volume.json");
        if (!File.Exists(old) || File.Exists(Journal)) return;
        try
        {
            Directory.CreateDirectory(AppSettings.DataDirectory);
            File.Move(old, Journal);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Preserve the original journal for a later attempt.
            Debug.WriteLine(ex);
        }
    }

    public static bool SameVolume(float first, float second) =>
        Math.Abs(first - second) <= Math.Max(1e-10f, Math.Abs(second) * 0.00001f);

    public static Mutex CreateMutex() => new(false, MutexName);

    public static bool Acquire(Mutex mutex, int timeout)
    {
        try { return mutex.WaitOne(timeout); }
        catch (AbandonedMutexException) { return true; }
    }

    public static void StartGuard()
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!)
        {
            UseShellExecute = false,
            CreateNoWindow = true
        };
        if (Path.GetFileNameWithoutExtension(start.FileName).Equals("dotnet", StringComparison.OrdinalIgnoreCase))
            start.ArgumentList.Add(Environment.GetCommandLineArgs()[0]);
        start.ArgumentList.Add(GuardArgument);
        using var guard = Process.Start(start) ??
            throw new InvalidOperationException("Не удалось запустить восстановление громкости.");
    }

    public static void Record(VolumeChange change)
    {
        var entries = Read();
        if (entries.Any(item => item.Device == change.Device && item.Instance == change.Instance))
            throw new InvalidOperationException("Прежняя громкость сессии ещё не восстановлена.");
        entries.Add(change);
        Save(entries);
    }

    public static void Restore()
    {
        var entries = Read();
        if (entries.Count == 0)
            return;

        int count = entries.Count;
        RestoreSessions(entries, matchInstance: true);
        if (entries.Count > 0)
            RestoreSessions(entries, matchInstance: false);
        if (entries.Count != count)
            Save(entries);
    }

    public static void TryRestore()
    {
        try { Restore(); }
        catch (Exception ex) { Debug.WriteLine(ex); } // Keep the journal for a later retry.
    }

    private static void RestoreSessions(List<VolumeChange> entries, bool matchInstance)
    {
        var matches = entries.GroupBy(item => (item.Device, matchInstance ? item.Instance : item.Session))
            .Where(group => group.Count() == 1)
            .ToDictionary(group => group.Key, group => group.Single());
        AudioDevices.VisitRenderSessions((device, session) =>
        {
            if (session.State == AudioSessionState.AudioSessionStateExpired ||
                session.IsSystemSoundsSession)
                return;

            string id = matchInstance ? session.GetSessionInstanceIdentifier : session.GetSessionIdentifier;
            if (!matches.TryGetValue((device, id), out var saved))
                return;

            var volume = session.SimpleAudioVolume;
            if (SameVolume(volume.Volume, saved.Reduced))
            {
                volume.Volume = saved.Original;
                if (!SameVolume(volume.Volume, saved.Original))
                    return;
            }
            else if (!matchInstance)
                return; // A new instance may have its own, unrelated volume setting.

            entries.Remove(saved);
            matches.Remove((device, id));
        });
    }

    private static List<VolumeChange> Read() => File.Exists(Journal)
        ? JsonSerializer.Deserialize<List<VolumeChange>>(File.ReadAllText(Journal)) ?? []
        : [];

    private static void Save(List<VolumeChange> entries)
    {
        if (entries.Count == 0)
        {
            File.Delete(Journal);
            return;
        }

        Directory.CreateDirectory(Path.GetDirectoryName(Journal)!);
        string temporary = Journal + ".next";
        using (var stream = File.Create(temporary))
        {
            JsonSerializer.Serialize(stream, entries);
            stream.Flush(flushToDisk: true);
        }
        File.Move(temporary, Journal, overwrite: true);
    }
}
