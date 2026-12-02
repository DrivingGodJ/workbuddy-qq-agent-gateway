using Microsoft.UI.Xaml;
using System.Runtime.InteropServices;
using System.Text;

namespace WorkBuddyQQGateway;

public partial class App : Application
{
    internal const string InstanceName = @"Local\WorkBuddyQQGateway";
    private Window? window;
    private Mutex? singleInstance;
    private EventWaitHandle? maintenanceEvent;
    private RegisteredWaitHandle? maintenanceWait;

    public App() => InitializeComponent();

    protected override async void OnLaunched(LaunchActivatedEventArgs args)
    {
        var arguments = Environment.GetCommandLineArgs().Skip(1).ToArray();
        if (arguments.FirstOrDefault() is InstallerIntegration.ChooseOptions)
        {
            window = new UninstallWindow();
            window.Activate();
            return;
        }
        if (arguments.FirstOrDefault() is InstallerIntegration.ApplyOptions or InstallerIntegration.StopForMaintenance)
        {
            await RunInstallerCommandAsync(arguments);
            Exit();
            return;
        }

        if (arguments.Contains("--demo"))
        {
            Environment.ExitCode = 2;
            Exit();
            return;
        }
        singleInstance = new Mutex(false, InstanceName, out bool first);
        if (!first)
        {
            var existing = FindWindow(null, MainWindow.WindowTitle);
            if (existing != 0)
            {
                ShowWindow(existing, 9);
                SetForegroundWindow(existing);
            }
            Exit();
            return;
        }
        var main = new MainWindow();
        window = main;
        maintenanceEvent = InstallerIntegration.CreateStopEvent();
        maintenanceWait = ThreadPool.RegisterWaitForSingleObject(maintenanceEvent, (_, _) =>
            main.DispatcherQueue.TryEnqueue(main.ExitForMaintenance), null, Timeout.Infinite, executeOnlyOnce: true);
        main.Closed += (_, _) =>
        {
            maintenanceWait?.Unregister(null);
            maintenanceEvent?.Dispose();
        };
        main.Activate();
    }

    private static async Task RunInstallerCommandAsync(string[] arguments)
    {
        try
        {
            if (arguments[0] == InstallerIntegration.StopForMaintenance)
            {
                await InstallerIntegration.StopInstalledAppAsync();
            }
            else if (arguments.Length == 3 && int.TryParse(arguments[1], out int selection))
            {
                if (InstallerIntegration.Uninstaller is null) throw new InvalidOperationException("只能从已安装的卸载程序清理组件。");
                await UninstallCleanup.ApplyAsync((UninstallComponents)selection);
            }
            else
            {
                throw new ArgumentException("卸载参数无效。");
            }
            Environment.ExitCode = 0;
        }
        catch (Exception error)
        {
            Environment.ExitCode = 1;
            if (arguments.Length < 2) return;
            try { await File.WriteAllTextAsync(arguments[^1], error.Message, new UTF8Encoding(true)); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern nint FindWindow(string? className, string title);
    [DllImport("user32.dll")]
    private static extern bool ShowWindow(nint window, int command);
    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(nint window);
}
