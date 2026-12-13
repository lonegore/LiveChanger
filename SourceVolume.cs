using NAudio.CoreAudioApi.Interfaces;

namespace LiveChanger;

internal sealed class SourceVolume(int processId)
{
    public const float Attenuation = 0.0001f; // −80 dB. A hard mute would also mute the loopback.
    private readonly Dictionary<(string Device, string Instance), VolumeChange> changed = new();

    public static float CaptureGain(ReadOnlySpan<float> samples)
    {
        float peak = Attenuation;
        foreach (float sample in samples)
            peak = Math.Max(peak, Math.Abs(sample));
        // A new stream can render before we see its session. Leave packets well
        // above the attenuated range at their captured level.
        return peak > 4 * Attenuation ? 1 : 1 / peak;
    }

    public bool Refresh()
    {
        var matches = AudioDevices.GetProcessTreeFilter(processId);
        bool found = false;
        AudioDevices.VisitRenderSessions((device, session) =>
        {
            if (session.State == AudioSessionState.AudioSessionStateExpired ||
                session.IsSystemSoundsSession || !matches((int)session.GetProcessID))
                return;

            var volume = session.SimpleAudioVolume;
            string instance = session.GetSessionInstanceIdentifier;
            float current = volume.Volume;
            found = true;
            if (changed.TryGetValue((device, instance), out var previous))
            {
                if (!VolumeRecovery.SameVolume(current, previous.Reduced))
                    throw new InvalidOperationException("Громкость источника изменена в Windows. " +
                        "Запустите обработку снова, чтобы использовать новую громкость.");
                return;
            }
            if (current == 0)
                return;

            var change = new VolumeChange(device, session.GetSessionIdentifier, instance, current);
            VolumeRecovery.Record(change);
            volume.Volume = change.Reduced;
            changed.Add((device, instance), change);
            if (!VolumeRecovery.SameVolume(volume.Volume, change.Reduced))
                throw new InvalidOperationException("Микшер Windows не применил приглушение источника.");
        });
        return found;
    }

    public void Restore()
    {
        changed.Clear();
        VolumeRecovery.Restore();
    }
}
