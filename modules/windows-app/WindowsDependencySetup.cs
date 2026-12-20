using System.IO.Compression;

namespace WorkBuddyQQGateway;

internal static class WindowsDependencySetup
{
    private static readonly SemaphoreSlim SdkGate = new(1);
    private static readonly SemaphoreSlim LoginCliGate = new(1);
    private const string PythonPackage = "python/3.13.17/python.3.13.17.nupkg";
    private const string PythonSha256 = "DCE409744B088F94C6E37BA41F8100C384C27E029E843237364C602D30D475E5";
    // Pin the interactive login CLI to the verified CodeBuddy CLI 2.189.0 release (the Agent SDK is managed separately).
    private const string LoginCliVersion = "2.189.0";
    private const string LoginCliArchive = "/@tencent-ai/codebuddy-code/releases/download/" + LoginCliVersion + "/codebuddy-code_Windows_x86_64.zip";
    private const string LoginCliSha256 = "C7E1D6A9C689ED31A98BC9A53E076A779C3FD67770665EC0F6437AA9DCDEECC2";
    private static readonly InstallerSource[] LoginCliSources =
    [
        new("CodeBuddy 官方源", "https://acc-1258344699.cos.accelerate.myqcloud.com" + LoginCliArchive),
        new("腾讯云广州节点", "https://acc-1258344699.cos.ap-guangzhou.myqcloud.com" + LoginCliArchive)
    ];
    private static readonly InstallerSource[] PythonSources =
    [
        new("NuGet 官方源", "https://api.nuget.org/v3-flatcontainer/" + PythonPackage),
        new("华为云 NuGet 镜像", "https://repo.huaweicloud.com/artifactory/api/nuget/v3/nuget-remote/" + PythonPackage)
    ];
    private static readonly InstallerSource[] SdkSources =
    [
        new("PyPI 官方源", "https://pypi.org/simple"),
        new("清华大学 PyPI 镜像", "https://pypi.tuna.tsinghua.edu.cn/simple"),
        new("华为云 PyPI 镜像", "https://repo.huaweicloud.com/repository/pypi/simple")
    ];

    public static async Task<string> PrepareLoginCliAsync(string root, Action<SetupProgress> progress, CancellationToken cancellation = default)
    {
        await LoginCliGate.WaitAsync(cancellation);
        try
        {
            var directory = Path.Combine(root, "login-cli-" + LoginCliVersion);
            var executable = Path.Combine(directory, "codebuddy.exe");
            if (File.Exists(executable)) return executable;

            var log = Path.Combine(GatewayRuntime.LogsDirectory, "sdk-setup.log");
            Directory.CreateDirectory(root);
            using var staging = new InstallerStaging(root, log);
            var archive = Path.Combine(staging.DirectoryPath, "login-cli.zip");
            await InstallerSources.DownloadAsync(archive, LoginCliSha256, LoginCliSources, progress, log, TimeSpan.FromMinutes(4), cancellation);
            progress(new("正在解压 WorkBuddy 登录工具…"));
            var extracted = Path.Combine(staging.DirectoryPath, "login-cli");
            await Task.Run(() => ZipFile.ExtractToDirectory(archive, extracted), cancellation);
            cancellation.ThrowIfCancellationRequested();
            if (!File.Exists(Path.Combine(extracted, "codebuddy.exe"))) throw new IOException("登录工具压缩包缺少程序文件。");
            if (Directory.Exists(directory)) Directory.Delete(directory, recursive: true);
            Directory.Move(extracted, directory);
            return executable;
        }
        finally { LoginCliGate.Release(); }
    }

    public static async Task PrepareSdkAsync(string root, string requirements, Action<SetupProgress> progress)
    {
        await SdkGate.WaitAsync();
        string log = Path.Combine(GatewayRuntime.LogsDirectory, "sdk-setup.log");
        try
        {
            progress(new("正在检查现有 WorkBuddy SDK…"));
            Directory.CreateDirectory(root);
            string tools = Path.Combine(root, "tools");
            string basePython = Path.Combine(tools, "python.exe");
            string venv = Path.Combine(root, "venv");
            string python = Path.Combine(venv, "Scripts", "python.exe");
            const string probe = "import sys, codebuddy_agent_sdk, PIL; print(sys.version.split()[0], codebuddy_agent_sdk.__version__, PIL.__version__)";
            if (File.Exists(python) && File.Exists(GatewayRuntime.CodeBuddy))
            {
                try { await PythonAsync(python, ["-I", "-c", probe], 1, log); return; }
                catch (Exception error) when (Retryable(error)) { Log(log, "现有环境需要修复：" + error.Message); }
            }

            if (!File.Exists(basePython))
            {
                using var staging = new InstallerStaging(root, log);
                var archive = Path.Combine(staging.DirectoryPath, "python.zip");
                await InstallerSources.DownloadAsync(archive, PythonSha256, PythonSources, progress, log, TimeSpan.FromMinutes(3));
                progress(new("正在解压 Python 3.13…"));
                var extracted = Path.Combine(staging.DirectoryPath, "extracted");
                await Task.Run(() => ZipFile.ExtractToDirectory(archive, extracted));
                if (Directory.Exists(tools)) Directory.Delete(tools, recursive: true);
                Directory.Move(Path.Combine(extracted, "tools"), tools);
            }
            if (Directory.Exists(venv)) Directory.Delete(venv, recursive: true);
            await RetryAsync("创建 Python 环境", progress, log,
                () => PythonAsync(basePython, ["-I", "-m", "venv", "--clear", venv], 4, log));
            using var wheels = new InstallerStaging(root, log);
            progress(new("正在检查最新兼容的 WorkBuddy SDK…"));
            var resolved = Path.Combine(wheels.DirectoryPath, "current-sdk.txt");
            try
            {
                await PythonAsync(python, ["-I", Path.Combine(Path.GetDirectoryName(requirements)!, "sdk_manager.py"),
                    "lock", requirements, resolved], 2, log);
                await DownloadSdkAsync(python, resolved, wheels.DirectoryPath, progress, log);
                requirements = resolved;
            }
            catch (IOException)
            {
                progress(new("无法获取最新 SDK，改用随附清单中的已验证版本…"));
                await DownloadSdkAsync(python, requirements, wheels.DirectoryPath, progress, log);
            }
            await RetryAsync("安装 WorkBuddy SDK 和图像组件", progress, log,
                () => PythonAsync(python, ["-I", "-m", "pip", "--isolated", "install", "--disable-pip-version-check",
                    "--no-index", "--find-links", wheels.DirectoryPath, "--require-hashes", "--only-binary=:all:",
                    "-r", requirements], 4, log));
            await RetryAsync("验证 WorkBuddy SDK", progress, log, () => PythonAsync(python, ["-I", "-c", probe], 1, log));
            if (!File.Exists(GatewayRuntime.CodeBuddy))
                throw new IOException("未找到 WorkBuddy SDK 附带的 CodeBuddy Headless CLI。请查看 sdk-setup.log 后重试。");
        }
        finally { SdkGate.Release(); }
    }

    public static async Task<string> ManageSdkAsync(string action)
    {
        if (!await SdkGate.WaitAsync(0)) throw new IOException("正在处理 SDK，请稍后重试。");
        try
        {
            var script = Path.Combine(AppContext.BaseDirectory, "gateway", "modules", "workbuddy-agent", "sdk_manager.py");
            return (await GatewayRuntime.RunAsync(GatewayRuntime.Python, ["-I", "-X", "utf8", script, action], 8)).Trim();
        }
        finally { SdkGate.Release(); }
    }

    private static async Task DownloadSdkAsync(string python, string requirements, string destination, Action<SetupProgress> progress, string log)
    {
        var failures = new List<string>();
        foreach (var source in SdkSources)
        {
            var message = failures.Count == 0 ? $"正在从{source.Name}下载 SDK 和图像组件" : $"正在切换到{source.Name}下载 SDK 和图像组件";
            progress(new(message + "…"));
            try
            {
                await PythonAsync(python, ["-I", "-m", "pip", "--isolated", "download", "--disable-pip-version-check",
                    "--index-url", source.Url, "--dest", destination, "--require-hashes", "--only-binary=:all:",
                    "--progress-bar", "raw", "--retries", "1", "--timeout", "12", "-r", requirements], 3, log,
                    SetupProgressOutput.ForPip(message, progress));
                Log(log, source.Name + "下载并校验通过");
                return;
            }
            catch (IOException error)
            {
                failures.Add(source.Name);
                Log(log, source.Name + "：" + error.Message);
            }
        }
        throw new IOException($"以下下载源均未能准备 SDK 和图像组件：{string.Join("、", failures)}。详情见 {Path.GetFileName(log)}。");
    }

    private static async Task PythonAsync(string python, string[] arguments, int minutes, string log, Action<string>? onOutputLine = null)
    {
        var output = await GatewayRuntime.RunAsync(python, ["-X", "utf8", ..arguments], minutes, environment: new()
        {
            ["PYTHONUTF8"] = "1",
            ["PIP_CONFIG_FILE"] = "nul"
        }, onOutputLine: onOutputLine);
        Log(log, output);
    }

    private static async Task RetryAsync(string label, Action<SetupProgress> progress, string log, Func<Task> operation)
    {
        for (int attempt = 1; ; attempt++)
        {
            progress(new(attempt == 1 ? $"正在{label}…" : $"正在重试{label}（{attempt}/3）…"));
            try
            {
                await operation();
                Log(log, label + "完成");
                return;
            }
            catch (Exception error) when (Retryable(error))
            {
                Log(log, $"{label}，第 {attempt} 次：{error.Message}");
                if (attempt == 3) throw new IOException($"{label}失败。可在「存储、日志与卸载」打开 {Path.GetFileName(log)}。\n{error.Message}", error);
                await Task.Delay(TimeSpan.FromSeconds(attempt * 2));
            }
        }
    }

    private static bool Retryable(Exception error) => error is IOException or HttpRequestException or OperationCanceledException
        or UnauthorizedAccessException or System.ComponentModel.Win32Exception;

    internal static void Log(string log, string message)
    {
        try
        {
            if (string.IsNullOrWhiteSpace(message)) return;
            Directory.CreateDirectory(Path.GetDirectoryName(log)!);
            File.AppendAllText(log, DateTimeOffset.Now + " " + message.Trim() + Environment.NewLine);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
    }
}
