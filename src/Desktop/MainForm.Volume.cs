namespace LiveChanger;

internal sealed partial class MainForm
{
    private AudioProcess? volumeSource;
    private PlayerVolume.Control? volumeControl;
    private int? volumePercent;
    private string volumePhase = "idle";
    private int volumeRequest;
    private DateTime lastVolumeLookup;
    private long lastVolumeWrite;
    private bool settingVolume;
    private int? pendingVolume, beforeMute;
    private Task? volumeInspection;

    private void SyncVolumeSource()
    {
        var source = PlayerProcess;
        if (source?.Id == volumeSource?.Id && source?.Started == volumeSource?.Started)
            return;
        volumeSource = source;
        volumeInspection = null;
        volumeControl = null;
        volumePercent = null;
        pendingVolume = null;
        beforeMute = null;
        lastVolumeLookup = default;
        lastVolumeWrite = 0;
        volumeRequest++;
        volumePhase = "idle";
    }

    private Task InspectVolumeAsync() => volumeInspection is { IsCompleted: false }
        ? volumeInspection : volumeInspection = ReadVolumeAsync();

    private async Task TogglePlayerMuteAsync()
    {
        SyncVolumeSource();
        var source = volumeSource;
        if (source == null) return;
        await InspectVolumeAsync();
        if (IsDisposed || MusicSelected || source != volumeSource || volumePercent is not { } current) return;
        if (current > 0)
        {
            beforeMute = current;
            await SetPlayerVolumeAsync(0);
        }
        else if (beforeMute is > 0)
            await SetPlayerVolumeAsync(beforeMute.Value);
    }

    private async Task ReadVolumeAsync()
    {
        SyncVolumeSource();
        if (volumeSource is not { } source || settingVolume ||
            DateTime.UtcNow - lastVolumeLookup < TimeSpan.FromMilliseconds(500))
            return;
        lastVolumeLookup = DateTime.UtcNow;
        int request = ++volumeRequest;
        // Keep the last result visible when rechecking the same player.
        if (volumePhase == "idle")
            volumePhase = "loading";
        SendState();
        try
        {
            var control = await Task.Run(() => PlayerVolume.FindControl(source)).WaitAsync(TimeSpan.FromSeconds(2));
            if (IsDisposed || request != volumeRequest)
                return;
            if (control != null || volumeControl == null)
            {
                volumeControl = control;
                volumePercent = control?.Percent;
                volumePhase = control == null ? "unavailable" : "ready";
            }
        }
        catch (TimeoutException)
        {
            if (request == volumeRequest && volumeControl == null)
                volumePhase = "timeout";
        }
    }

    private async Task SetPlayerVolumeAsync(int percent)
    {
        if (volumeControl == null || volumePhase != "ready")
            return;
        pendingVolume = percent;
        if (settingVolume)
            return;
        settingVolume = true;
        try
        {
            while (!IsDisposed && volumeControl is { } control && volumeSource is { } source && pendingVolume is { } desired)
            {
                int request = ++volumeRequest; // Discard any older in-flight slider inspection.
                pendingVolume = null;
                // Some players keep a detached slider alive. Resolve the visible
                // control again at the start of a gesture, not for each wheel tick.
                if (Environment.TickCount64 - lastVolumeWrite > 350 || lastVolumeWrite == 0)
                {
                    var fresh = await Task.Run(() => PlayerVolume.FindControl(source));
                    if (IsDisposed || request != volumeRequest)
                        continue;
                    if (fresh != null)
                        control = volumeControl = fresh;
                    desired = pendingVolume ?? desired;
                    pendingVolume = null;
                }
                lastVolumeWrite = Environment.TickCount64;
                bool accepted = await Task.Run(() => control.SetPercent(desired));
                if (IsDisposed || request != volumeRequest)
                    continue;
                if (!accepted)
                {
                    // The player's DOM can replace its slider on a track change.
                    var replacement = await Task.Run(() => PlayerVolume.FindControl(source));
                    if (IsDisposed || request != volumeRequest)
                        continue;
                    if (replacement != null)
                    {
                        control = volumeControl = replacement;
                        desired = pendingVolume ?? desired;
                        pendingVolume = null;
                        accepted = control.Percent == desired || await Task.Run(() => control.SetPercent(desired));
                        if (IsDisposed || request != volumeRequest)
                            continue;
                    }
                }
                if (!accepted)
                {
                    volumePercent = control.Percent;
                    lastVolumeLookup = default;
                    if (pendingVolume != null)
                        continue;
                    error = new("Плеер не принял изменение громкости.", "The player did not accept the volume change.");
                    return;
                }
                volumePercent = control.Percent;
                SendState();
            }
        }
        finally { settingVolume = false; }
    }
}
