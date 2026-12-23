using System.Runtime.InteropServices;
using NAudio.CoreAudioApi;

namespace LiveChanger;

// The endpoint enumerator itself may be disconnected by an Audiosrv restart.
// Subscribe to the service independently with query-only access.
internal sealed class AudioNotifications : IDisposable
{
    private delegate void ServiceCallback(uint notification, nint context);
    private readonly ServiceCallback callback;
    private readonly Action<string, bool> changed;
    private MMDeviceEnumerator? enumerator;
    private MMDeviceNotificationClient? client;
    private nint service, subscription;

    public AudioNotifications(Action restarted, Action<string, bool> changed)
    {
        this.changed = changed;
        callback = (mask, _) =>
        {
            if (mask == 0 || (mask & 8) != 0) restarted(); // Unknown or SERVICE_NOTIFY_RUNNING
        };
        var manager = OpenSCManagerW(null, null, 1);
        if (manager != 0)
        {
            try
            {
                service = OpenServiceW(manager, "Audiosrv", 4);
                if (service != 0 && SubscribeServiceChangeNotifications(service, 2, callback, 0, out subscription) != 0)
                    subscription = 0;
            }
            finally { CloseServiceHandle(manager); }
        }
        WatchDevices();
    }

    public void WatchDevices()
    {
        StopWatchingDevices();
        try
        {
            enumerator = new MMDeviceEnumerator();
            client = enumerator.CreateNotificationClient();
            client.DeviceStateChanged += (_, e) => changed(e.DeviceId, e.NewState == DeviceState.Active);
            client.DeviceAdded += (_, e) => changed(e.DeviceId, true);
            client.DeviceRemoved += (_, e) => changed(e.DeviceId, false);
        }
        catch (COMException) { /* Stream errors and service notifications still work. */ }
    }

    public void Dispose()
    {
        if (subscription != 0) UnsubscribeServiceChangeNotifications(subscription);
        if (service != 0) CloseServiceHandle(service);
        subscription = service = 0;
        StopWatchingDevices();
        GC.KeepAlive(callback);
    }

    private void StopWatchingDevices()
    {
        try { client?.Dispose(); }
        catch (COMException) { /* The old audio service has already disconnected. */ }
        client = null;
        enumerator?.Dispose();
        enumerator = null;
    }

    [DllImport("advapi32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern nint OpenSCManagerW(string? machine, string? database, uint access);
    [DllImport("advapi32.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern nint OpenServiceW(nint manager, string name, uint access);
    [DllImport("advapi32.dll")]
    private static extern bool CloseServiceHandle(nint handle);
    [DllImport("sechost.dll")]
    private static extern uint SubscribeServiceChangeNotifications(nint service, int type,
        ServiceCallback callback, nint context, out nint registration);
    [DllImport("sechost.dll")]
    private static extern void UnsubscribeServiceChangeNotifications(nint registration);
}
