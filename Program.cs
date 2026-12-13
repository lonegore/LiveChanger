namespace LiveChanger;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (UpdateInstaller.HandleStartup(args)) return;
        using var mutex = VolumeRecovery.CreateMutex();
        if (args is [VolumeRecovery.GuardArgument])
        {
            VolumeRecovery.Acquire(mutex, Timeout.Infinite);
            try { VolumeRecovery.TryRestore(); }
            finally { mutex.ReleaseMutex(); }
            return;
        }

        ApplicationConfiguration.Initialize();
        if (!VolumeRecovery.Acquire(mutex, 0))
        {
            MessageBox.Show($"{MainForm.AppName} уже запущен.", MainForm.AppName);
            return;
        }

        try
        {
            VolumeRecovery.ImportLegacyJournal();
            VolumeRecovery.TryRestore();
            Application.Run(new MainForm());
        }
        finally
        {
            VolumeRecovery.TryRestore();
            mutex.ReleaseMutex();
        }
    }
}
