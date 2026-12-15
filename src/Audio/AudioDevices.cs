using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
using NAudio.CoreAudioApi;
using NAudio.CoreAudioApi.Interfaces;

namespace LiveChanger;

internal sealed record Endpoint(string Id, string Name)
{
    public override string ToString() => Name;
}

internal sealed record AudioProcess(int Id, DateTime Started, string Name, string Window,
    string? AppUserModelId, string? Executable)
{
    public override string ToString() =>
        string.IsNullOrWhiteSpace(Window) ? $"{Name} (PID {Id})" : $"{Name} (PID {Id}) — {Window}";

    public bool MatchesMediaSession(string sourceId) =>
        string.Equals(AppUserModelId, sourceId, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(Executable, sourceId, StringComparison.OrdinalIgnoreCase) ||
        string.Equals(Name, sourceId, StringComparison.OrdinalIgnoreCase);
}

internal static class AudioDevices
{
    public static Endpoint[] GetEndpoints()
    {
        using var enumerator = new MMDeviceEnumerator();
        return enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active)
            .Select(device =>
            {
                using (device)
                    return new Endpoint(device.ID, device.FriendlyName);
            })
            .OrderBy(device => device.Name, StringComparer.CurrentCultureIgnoreCase)
            .ToArray();
    }

    public static Endpoint? GetDefaultOutput()
    {
        using var enumerator = new MMDeviceEnumerator();
        if (!enumerator.HasDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia))
            return null;
        using var device = enumerator.GetDefaultAudioEndpoint(DataFlow.Render, Role.Multimedia);
        return new Endpoint(device.ID, device.FriendlyName);
    }

    public static AudioProcess[] GetAudioProcesses()
    {
        var sessions = new HashSet<int>();
        using var enumerator = new MMDeviceEnumerator();
        foreach (var device in enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            using (device)
            {
                try
                {
                    sessions.UnionWith(GetSessionProcessIds(device, includeInactive: true));
                }
                catch (COMException) { /* Endpoint was unavailable while enumerating it. */ }
            }
        }

        var processes = Snapshot();
        var ownTree = new HashSet<int> { Environment.ProcessId };
        int ancestor = Environment.ProcessId;
        while (processes.TryGetValue(ancestor, out var item) && ownTree.Add(item.Parent))
            ancestor = item.Parent;

        var result = new Dictionary<int, AudioProcess>();
        foreach (int pid in sessions)
        {
            if (pid == 0 || !processes.TryGetValue(pid, out var entry))
                continue;

            // Chromium-style applications may make a session on a same-executable child.
            int root = pid;
            while (processes.TryGetValue(entry.Parent, out var parent) &&
                   parent.Name.Equals(entry.Name, StringComparison.OrdinalIgnoreCase) &&
                   IsOlderProcess(entry.Parent, root))
            {
                root = entry.Parent;
                entry = parent;
            }
            if (ownTree.Contains(root))
            {
                root = pid;
                entry = processes[pid];
            }
            if (ownTree.Contains(root) || result.ContainsKey(root))
                continue;

            try
            {
                using var process = Process.GetProcessById(root);
                result[root] = new AudioProcess(root, process.StartTime, entry.Name, process.MainWindowTitle,
                    ReadAppId(root), ReadExecutable(process));
            }
            catch (Exception ex) when (ex is ArgumentException or Win32Exception or InvalidOperationException)
            {
                // This audio session's owning process is no longer available.
            }
        }
        return result.Values.OrderBy(process => process.Name, StringComparer.CurrentCultureIgnoreCase)
            .ThenBy(process => process.Id).ToArray();
    }

    public static Func<int, bool> GetProcessTreeFilter(int root)
    {
        var processes = Snapshot();
        var matches = new Dictionary<int, bool> { [root] = true, [0] = false };
        return Matches;

        bool Matches(int pid)
        {
            if (matches.TryGetValue(pid, out bool match))
                return match;

            var path = new List<int>();
            int current = pid;
            while (!matches.TryGetValue(current, out match) &&
                   processes.TryGetValue(current, out var item) &&
                   processes.ContainsKey(item.Parent) && !path.Contains(current) &&
                   IsOlderProcess(item.Parent, current))
            {
                path.Add(current);
                current = item.Parent;
            }
            matches[pid] = match;
            foreach (int descendant in path)
                matches[descendant] = match;
            return match;
        }
    }

    // The WebView audio process is separate from the UI and other WebViews.
    // Set presentation metadata only on sessions in its dedicated process tree.
    internal static void NameMusicSession(int browserId)
    {
        if (browserId <= 0) return;
        try
        {
            var belongs = GetProcessTreeFilter(browserId);
            VisitRenderSessions((_, session) =>
            {
                if (!belongs((int)session.GetProcessID) || session.IsSystemSoundsSession ||
                    session.State != AudioSessionState.AudioSessionStateActive) return;
                if (session.DisplayName != "LiveChanger") session.DisplayName = "LiveChanger";
                if (Environment.ProcessPath is { } exe && session.IconPath != exe) session.IconPath = exe;
            });
        }
        catch (Exception ex) when (ex is COMException or Win32Exception or InvalidOperationException or UnauthorizedAccessException)
        {
            // Some devices do not allow session metadata changes.
        }
    }

    public static void VisitRenderSessions(Action<string, AudioSessionControl> visit)
    {
        using var enumerator = new MMDeviceEnumerator();
        foreach (var device in enumerator.EnumerateAudioEndPoints(DataFlow.Render, DeviceState.Active))
        {
            using (device)
            {
                try
                {
                    var sessions = device.AudioSessionManager.Sessions;
                    int count = sessions.Count;
                    for (int i = 0; i < count; i++)
                    {
                        using var session = sessions[i];
                        visit(device.ID, session);
                    }
                }
                catch (AudioDeviceDisconnectedException) { /* Endpoint unplugged during enumeration. */ }
            }
        }
    }

    private static int[] GetSessionProcessIds(MMDevice device, bool includeInactive)
    {
        var pids = new List<int>();
        var sessions = device.AudioSessionManager.Sessions;
        int count = sessions.Count;
        for (int i = 0; i < count; i++)
        {
            using var session = sessions[i];
            var state = session.State;
            if (!session.IsSystemSoundsSession && (state == AudioSessionState.AudioSessionStateActive ||
                includeInactive && state == AudioSessionState.AudioSessionStateInactive))
                pids.Add((int)session.GetProcessID);
        }
        return pids.ToArray();
    }

    private static string? ReadAppId(int pid)
    {
        using var handle = OpenProcess(0x1000, false, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if (handle.IsInvalid)
            return null;

        uint length = 130; // Maximum AUMID length plus terminator.
        var buffer = new char[length];
        if (GetApplicationUserModelId(handle, ref length, buffer) != 0)
            return null;
        return new string(buffer.AsSpan(0, (int)length).TrimEnd('\0'));
    }

    private static string? ReadExecutable(Process process)
    {
        try { return process.MainModule?.FileName; }
        catch (Win32Exception) { return null; }
    }

    private static bool IsOlderProcess(int parent, int child)
    {
        if (parent == child)
            return false;
        try
        {
            using var parentProcess = Process.GetProcessById(parent);
            using var childProcess = Process.GetProcessById(child);
            return parentProcess.StartTime <= childProcess.StartTime;
        }
        catch (Exception ex) when (ex is ArgumentException or Win32Exception or InvalidOperationException)
        {
            return false;
        }
    }

    private static Dictionary<int, (int Parent, string Name)> Snapshot()
    {
        using var snapshot = CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS
        if (snapshot.IsInvalid)
            throw new Win32Exception();

        var entry = new ProcessEntry { Size = (uint)Marshal.SizeOf<ProcessEntry>() };
        var result = new Dictionary<int, (int, string)>();
        if (Process32First(snapshot, ref entry))
        {
            do
            {
                result[(int)entry.ProcessId] = ((int)entry.ParentProcessId, entry.Exe);
            } while (Process32Next(snapshot, ref entry));
        }
        return result;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint Size, Usage, ProcessId;
        public nuint DefaultHeap;
        public uint ModuleId, Threads, ParentProcessId;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Exe;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern SafeFileHandle CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll")]
    private static extern SafeProcessHandle OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inherit, int pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int GetApplicationUserModelId(SafeProcessHandle process, ref uint length, [Out] char[] appId);
    [DllImport("kernel32.dll", EntryPoint = "Process32FirstW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32First(SafeFileHandle snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", EntryPoint = "Process32NextW")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool Process32Next(SafeFileHandle snapshot, ref ProcessEntry entry);
}
