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
        // An update can relaunch while the old player or its recovery guard still owns the mixer.
        if (!VolumeRecovery.Acquire(mutex, UpdateInstaller.IsRestart(args) ? 30000 : 0))
        {
            MessageBox.Show($"{MainForm.AppName} уже запущен.", MainForm.AppName);
            return;
        }

        try
        {
            VolumeRecovery.ImportLegacyJournal();
            VolumeRecovery.TryRestore();
            using var form = new MainForm();
            Application.Run(form);
            form.BrowserShutdown.GetAwaiter().GetResult();
        }
        finally
        {
            VolumeRecovery.TryRestore();
            mutex.ReleaseMutex();
        }
    }
}
