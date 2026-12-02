using System.Diagnostics;
using System.Text;
using System.Text.RegularExpressions;

namespace WorkBuddyQQGateway;

internal enum WorkBuddyLoginSite
{
    Chinese,
    International
}

internal sealed record WorkBuddyAuthStatus(
    string? CliPath,
    string? Version,
    bool LoggedIn,
    int ModelCount,
    string Detail);

internal sealed partial class WorkBuddyAuthHelper
{
    private const string BrowserSuppressCommand = "__workbuddy_suppress_browser__";
    private static readonly TimeSpan LoginTimeout = TimeSpan.FromSeconds(180);
    private static readonly TimeSpan LogoutTimeout = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan ProbeInterval = TimeSpan.FromSeconds(2.5);
    private static readonly string[] AuthFailureMarkers =
    [
        "authentication required",
        "not logged in",
        "unauthorized",
        "login required",
        "please login",
        "please log in",
        "not authenticated"
    ];
    private static readonly string[] LoginSuccessMarkers =
    [
        "successfully logged in",
        "login successful",
        "logged in as",
        "登录成功",
        "authentication successful"
    ];

    public static WorkBuddyAuthHelper Shared { get; } = new();

    private readonly SemaphoreSlim sessionGate = new(1, 1);
    private readonly object activeLock = new();
    private CancellationTokenSource? activeCts;
    private WindowsPseudoConsole? activePty;

    public static string GetDisplayLabel(WorkBuddyLoginSite site) => site switch
    {
        WorkBuddyLoginSite.Chinese => "国内版（微信 / 腾讯云扫码）",
        WorkBuddyLoginSite.International => "国际版（GitHub / Google）",
        _ => "国内版（微信 / 腾讯云扫码）"
    };

    public static string StripAnsi(string raw)
    {
        if (string.IsNullOrEmpty(raw)) return string.Empty;
        var text = raw.Replace("\r\n", "\n", StringComparison.Ordinal).Replace("\r", "\n", StringComparison.Ordinal);
        text = OscRegex().Replace(text, string.Empty);
        text = CsiRegex().Replace(text, string.Empty);
        text = CharsetEscRegex().Replace(text, string.Empty);
        text = TwoByteEscRegex().Replace(text, string.Empty);
        return text;
    }

    public static (bool LoggedIn, int ModelCount) ParseAuthProbeOutput(string output)
    {
        if (string.IsNullOrEmpty(output)) return (false, 0);
        var lower = output.ToLowerInvariant();
        var seenModelsHeader = false;
        var bulletCountAfterHeader = 0;
        var totalBullets = 0;

        foreach (var rawLine in output.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries))
        {
            var trimmed = rawLine.Trim();
            if (trimmed.Contains("currently supported models", StringComparison.OrdinalIgnoreCase))
            {
                seenModelsHeader = true;
                continue;
            }
            if (trimmed.StartsWith("- ", StringComparison.Ordinal) && trimmed.Length > 2)
            {
                totalBullets++;
                if (seenModelsHeader) bulletCountAfterHeader++;
            }
        }

        var modelCount = seenModelsHeader ? bulletCountAfterHeader : totalBullets;
        var authFailed = AuthFailureMarkers.Any(marker => lower.Contains(marker, StringComparison.Ordinal));
        var loggedIn = !authFailed && (
            modelCount > 0
            || lower.Contains("currently supported models", StringComparison.Ordinal)
            || (lower.Contains("__probe__", StringComparison.Ordinal) && lower.Contains("not found", StringComparison.Ordinal))
        );
        return (loggedIn, loggedIn ? modelCount : 0);
    }

    public static Uri? ExtractLoginUrl(string rawOutput)
    {
        var clean = StripAnsi(rawOutput);
        var lines = clean.Split('\n').Select(line => line.Trim()).ToArray();

        // Stitch URLs that wrapped across ConPTY lines.
        var stitched = new List<string>(lines.Length);
        var index = 0;
        while (index < lines.Length)
        {
            var current = lines[index];
            if (current.Contains("https://", StringComparison.OrdinalIgnoreCase))
            {
                var nextIndex = index + 1;
                while (nextIndex < lines.Length)
                {
                    var next = lines[nextIndex];
                    if (next.Length > 0
                        && !next.Contains("http://", StringComparison.OrdinalIgnoreCase)
                        && !next.Contains("https://", StringComparison.OrdinalIgnoreCase)
                        && !next.Contains(' ')
                        && UrlContinuationRegex().IsMatch(next))
                    {
                        current += next;
                        nextIndex++;
                    }
                    else
                    {
                        break;
                    }
                }
                index = nextIndex;
            }
            else
            {
                index++;
            }
            stitched.Add(current);
        }

        var searchText = string.Join('\n', stitched);
        foreach (Match match in HttpsUrlRegex().Matches(searchText))
        {
            var candidate = match.Value.TrimEnd('.', ',', ';');
            if (!Uri.TryCreate(candidate, UriKind.Absolute, out var uri)
                || !uri.Scheme.Equals(Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
                continue;
            var host = uri.Host.ToLowerInvariant();
            if (host is "127.0.0.1" or "localhost") continue;
            var path = uri.AbsolutePath.ToLowerInvariant();
            if (path == "/docs" || path.StartsWith("/docs/", StringComparison.Ordinal)) continue;
            var lower = candidate.ToLowerInvariant();
            if (lower.Contains("login", StringComparison.Ordinal)
                || lower.Contains("auth", StringComparison.Ordinal)
                || lower.Contains("oauth", StringComparison.Ordinal)
                || lower.Contains("state=", StringComparison.Ordinal)
                || lower.Contains("platform=cli", StringComparison.Ordinal))
                return uri;
        }
        return null;
    }

    public async Task<WorkBuddyAuthStatus> InspectAsync(CancellationToken cancellation = default)
    {
        var cli = ResolveExistingCli();
        if (cli is null)
            return new(null, null, false, 0, "未检测到 WorkBuddy CLI");

        var versionResult = await RunCliProcessAsync(cli, ["--version"], TimeSpan.FromSeconds(6), cancellation);
        var rawVersion = versionResult.TimedOut ? null : versionResult.CombinedOutput.Trim();
        var version = string.IsNullOrWhiteSpace(rawVersion) ? null : rawVersion.Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries).FirstOrDefault()?.Trim();

        var probeResult = await RunCliProcessAsync(
            cli,
            ["-p", "ping", "--model", "__probe__", "--permission-mode", "plan"],
            TimeSpan.FromSeconds(20),
            cancellation);

        var (loggedIn, modelCount) = ParseAuthProbeOutput(probeResult.CombinedOutput);
        string detail;
        if (loggedIn)
        {
            detail = modelCount > 0 ? $"已登录（{modelCount} 个可用模型）" : "已登录";
        }
        else if (probeResult.TimedOut)
        {
            detail = "账号状态探测超时或无响应，可点击「检测登录状态」重试";
        }
        else
        {
            var preview = probeResult.CombinedOutput
                .Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)
                .Select(line => line.Trim())
                .FirstOrDefault(line => line.Length > 0);
            detail = preview is null
                ? "尚未登录 WorkBuddy 账号"
                : preview.Length <= 160 ? preview : preview[..160];
        }

        return new(cli, version, loggedIn, modelCount, detail);
    }

    public async Task<WorkBuddyAuthStatus> StartBrowserLoginAsync(
        WorkBuddyLoginSite site,
        bool switchAccount,
        bool wasAlreadyLoggedIn,
        Action<SetupProgress>? onProgress = null,
        Action<string>? onStage = null,
        Action<Uri>? onAuthUrl = null,
        Action<string>? onLog = null,
        CancellationToken cancellation = default)
    {
        CancelActiveLogin();
        await sessionGate.WaitAsync(cancellation);
        try
        {
            using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            AttachActive(sessionCts, null);
            try
            {
                onStage?.Invoke("正在准备 WorkBuddy 登录工具…");
                var cli = await GatewayRuntime.PrepareLoginCliAsync(progress => onProgress?.Invoke(progress), sessionCts.Token);
                sessionCts.Token.ThrowIfCancellationRequested();

                Directory.CreateDirectory(GatewayRuntime.RuntimeDirectory);
                onStage?.Invoke("正在后台启动 WorkBuddy 登录流程…");

                var env = GatewayRuntime.BuildCliEnvironment(new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                {
                    ["TERM"] = "xterm-256color",
                    // Suppress CLI's rundll32 browser open so the desktop UI opens the default browser cleanly once.
                    ["BROWSER"] = BrowserSuppressCommand
                });

                var succeeded = await RunAutomatedLoginCoreAsync(
                    cli,
                    site,
                    switchAccount,
                    wasAlreadyLoggedIn,
                    env,
                    onStage,
                    onAuthUrl,
                    onLog,
                    sessionCts);

                if (succeeded)
                {
                    onStage?.Invoke("浏览器授权完成，正在确认登录态与可用模型…");
                }
            }
            finally
            {
                ClearActive(sessionCts);
            }
        }
        finally
        {
            sessionGate.Release();
        }

        return await InspectAsync(cancellation);
    }

    public void CancelActiveLogin()
    {
        CancellationTokenSource? cts;
        WindowsPseudoConsole? pty;
        lock (activeLock)
        {
            cts = activeCts;
            pty = activePty;
        }
        try { cts?.Cancel(); } catch (ObjectDisposedException) { }
        if (pty is not null)
        {
            pty.Send("\x1b");
            pty.Terminate();
        }
    }

    public async Task<WorkBuddyAuthStatus> LogoutAsync(
        Action<SetupProgress>? onProgress = null,
        Action<string>? onStage = null,
        CancellationToken cancellation = default)
    {
        CancelActiveLogin();
        await sessionGate.WaitAsync(cancellation);
        try
        {
            using var sessionCts = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
            AttachActive(sessionCts, null);
            try
            {
                onStage?.Invoke("正在准备 WorkBuddy 登录工具…");
                var cli = await GatewayRuntime.PrepareLoginCliAsync(progress => onProgress?.Invoke(progress), sessionCts.Token);
                sessionCts.Token.ThrowIfCancellationRequested();

                Directory.CreateDirectory(GatewayRuntime.RuntimeDirectory);
                onStage?.Invoke("正在后台退出 WorkBuddy 账号…");

                var env = GatewayRuntime.BuildCliEnvironment(new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
                {
                    ["TERM"] = "xterm-256color"
                });

                using var pty = new WindowsPseudoConsole(cli, GatewayRuntime.RuntimeDirectory, env);
                AttachActive(sessionCts, pty);

                var accumulated = new StringBuilder();
                long cursor = 0;
                var trustedFolder = false;
                DateTimeOffset? bannerSeenAt = null;
                var sentLogout = false;
                DateTimeOffset? logoutSentAt = null;
                var sentConfirm = false;
                var logoutStartCleanLength = 0;
                var deadline = DateTimeOffset.UtcNow + LogoutTimeout;

                while (DateTimeOffset.UtcNow < deadline)
                {
                    sessionCts.Token.ThrowIfCancellationRequested();

                    var delta = pty.ReadDelta(ref cursor);
                    if (delta.Length > 0) accumulated.Append(delta);

                    var clean = StripAnsi(accumulated.ToString());
                    var cleanLower = clean.ToLowerInvariant();

                    if (!trustedFolder && (cleanLower.Contains("do you trust", StringComparison.Ordinal)
                        || cleanLower.Contains("trust folder", StringComparison.Ordinal)))
                    {
                        trustedFolder = true;
                        pty.Send("\r");
                    }

                    if (!sentLogout && cleanLower.Contains("select login method", StringComparison.Ordinal))
                    {
                        break;
                    }

                    if (!sentLogout && (cleanLower.Contains("codebuddy code", StringComparison.Ordinal)
                        || cleanLower.Contains("tips for getting started", StringComparison.Ordinal)))
                    {
                        if (bannerSeenAt is null)
                        {
                            bannerSeenAt = DateTimeOffset.UtcNow;
                        }
                        else if (DateTimeOffset.UtcNow - bannerSeenAt.Value >= TimeSpan.FromSeconds(1.5))
                        {
                            sentLogout = true;
                            logoutSentAt = DateTimeOffset.UtcNow;
                            logoutStartCleanLength = clean.Length;
                            pty.Send("/logout");
                            await Task.Delay(150, sessionCts.Token);
                            pty.Send("\r");
                        }
                    }

                    if (sentLogout && logoutSentAt is { } at)
                    {
                        var afterMarker = cleanLower.Length > logoutStartCleanLength
                            ? cleanLower[logoutStartCleanLength..]
                            : cleanLower;

                        if (afterMarker.Contains("select login method", StringComparison.Ordinal)
                            || afterMarker.Contains("logged out", StringComparison.Ordinal)
                            || afterMarker.Contains("signed out", StringComparison.Ordinal)
                            || afterMarker.Contains("已退出", StringComparison.Ordinal))
                        {
                            await Task.Delay(300, sessionCts.Token);
                            break;
                        }

                        if (!sentConfirm && DateTimeOffset.UtcNow - at >= TimeSpan.FromSeconds(1.2)
                            && (afterMarker.Contains("confirm", StringComparison.Ordinal) || afterMarker.Contains("确认", StringComparison.Ordinal)))
                        {
                            sentConfirm = true;
                            pty.Send("\r");
                        }

                        if (DateTimeOffset.UtcNow - at >= TimeSpan.FromSeconds(5.0))
                        {
                            break;
                        }
                    }

                    if (pty.HasExited) break;
                    await Task.Delay(120, sessionCts.Token);
                }

                pty.Send("\x1b");
            }
            finally
            {
                ClearActive(sessionCts);
            }
        }
        finally
        {
            sessionGate.Release();
        }

        onStage?.Invoke("正在刷新 WorkBuddy 登录状态…");
        return await InspectAsync(cancellation);
    }

    public Task OpenTerminalFallbackAsync(Action<SetupProgress>? onProgress = null) =>
        GatewayRuntime.OpenCodeBuddyAsync(onProgress ?? (_ => { }));

    private async Task<bool> RunAutomatedLoginCoreAsync(
        string cli,
        WorkBuddyLoginSite site,
        bool switchAccount,
        bool wasAlreadyLoggedIn,
        Dictionary<string, string> env,
        Action<string>? onStage,
        Action<Uri>? onAuthUrl,
        Action<string>? onLog,
        CancellationTokenSource sessionCts)
    {
        using var pty = new WindowsPseudoConsole(cli, GatewayRuntime.RuntimeDirectory, env);
        AttachActive(sessionCts, pty);

        var accumulated = new StringBuilder();
        long cursor = 0;
        var trustedFolder = false;
        var selectedMethod = false;
        DateTimeOffset? bannerSeenAt = null;
        var sentSlashCommand = false;
        var effectiveAlreadyLoggedIn = wasAlreadyLoggedIn;
        var menuScanOffset = 0;
        Uri? openedUrl = null;
        var urlCapturedRawLength = 0;
        var lastProbeAt = DateTimeOffset.MinValue;
        var probeRunning = 0;
        var probeConfirmedLogin = 0;
        Task? activeProbeTask = null;
        var succeeded = false;
        string? loginError = null;
        var deadline = DateTimeOffset.UtcNow + LoginTimeout;

        try
        {
            while (DateTimeOffset.UtcNow < deadline)
            {
                sessionCts.Token.ThrowIfCancellationRequested();
                if (Volatile.Read(ref probeConfirmedLogin) != 0)
                {
                    succeeded = true;
                    break;
                }

                var delta = pty.ReadDelta(ref cursor);
                if (delta.Length > 0)
                {
                    accumulated.Append(delta);
                    var strippedDelta = StripAnsi(delta).Trim();
                    if (strippedDelta.Length > 0) onLog?.Invoke(strippedDelta);
                }

                var raw = accumulated.ToString();
                var clean = StripAnsi(raw);
                var cleanLower = clean.ToLowerInvariant();

                if (!trustedFolder && (cleanLower.Contains("do you trust", StringComparison.Ordinal)
                    || cleanLower.Contains("trust folder", StringComparison.Ordinal)))
                {
                    trustedFolder = true;
                    onStage?.Invoke("已自动确认工作目录，正在拉起登录菜单…");
                    pty.Send("\r");
                }

                var menuSearchSlice = menuScanOffset < cleanLower.Length ? cleanLower[menuScanOffset..] : string.Empty;
                if (!selectedMethod && menuSearchSlice.Contains("select login method", StringComparison.Ordinal))
                {
                    selectedMethod = true;
                    onStage?.Invoke($"已自动选择{GetDisplayLabel(site)}，正在获取登录链接…");
                    if (site == WorkBuddyLoginSite.Chinese)
                    {
                        pty.Send("\r");
                    }
                    else
                    {
                        pty.Send("\x1b[B");
                        await Task.Delay(200, sessionCts.Token);
                        pty.Send("\r");
                    }
                }

                if (!selectedMethod && !sentSlashCommand
                    && (cleanLower.Contains("codebuddy code", StringComparison.Ordinal)
                        || cleanLower.Contains("tips for getting started", StringComparison.Ordinal)))
                {
                    if (bannerSeenAt is null)
                    {
                        bannerSeenAt = DateTimeOffset.UtcNow;
                    }
                    else if (DateTimeOffset.UtcNow - bannerSeenAt.Value >= TimeSpan.FromSeconds(1.8))
                    {
                        sentSlashCommand = true;
                        menuScanOffset = cleanLower.Length;
                        if (switchAccount)
                        {
                            effectiveAlreadyLoggedIn = false;
                            onStage?.Invoke("检测到已有登录会话，正在退出当前账号并拉起登录菜单…");
                            pty.Send("/logout");
                        }
                        else
                        {
                            effectiveAlreadyLoggedIn = true;
                            onStage?.Invoke("检测到已有会话，正在唤起账号登录选择菜单…");
                            pty.Send("/login");
                        }
                        await Task.Delay(150, sessionCts.Token);
                        pty.Send("\r");
                    }
                }

                if (openedUrl is null && ExtractLoginUrl(raw) is { } url)
                {
                    openedUrl = url;
                    urlCapturedRawLength = raw.Length;
                    onAuthUrl?.Invoke(url);
                    onStage?.Invoke("已在浏览器打开登录页面，请完成授权（可随时点「取消登录」）…");
                }

                if (selectedMethod && openedUrl is not null && raw.Length > urlCapturedRawLength)
                {
                    var afterUrlLower = StripAnsi(raw[urlCapturedRawLength..]).ToLowerInvariant();
                    if (LoginSuccessMarkers.Any(marker => afterUrlLower.Contains(marker, StringComparison.Ordinal))
                        || afterUrlLower.Contains("tips for getting started", StringComparison.Ordinal)
                        || afterUrlLower.Contains("codebuddy code", StringComparison.Ordinal))
                    {
                        succeeded = true;
                        break;
                    }
                    if (afterUrlLower.Contains("failed to login", StringComparison.Ordinal))
                    {
                        loginError = "登录失败，请重试或切换为手动终端登录。";
                        break;
                    }
                }

                if (!effectiveAlreadyLoggedIn && openedUrl is not null && DateTimeOffset.UtcNow - lastProbeAt >= ProbeInterval)
                {
                    if (Interlocked.CompareExchange(ref probeRunning, 1, 0) == 0)
                    {
                        lastProbeAt = DateTimeOffset.UtcNow;
                        activeProbeTask = Task.Run(async () =>
                        {
                            try
                            {
                                var probe = await RunCliProcessAsync(
                                    cli,
                                    ["-p", "ping", "--model", "__probe__", "--permission-mode", "plan"],
                                    TimeSpan.FromSeconds(12),
                                    sessionCts.Token);
                                if (ParseAuthProbeOutput(probe.CombinedOutput).LoggedIn)
                                {
                                    Interlocked.Exchange(ref probeConfirmedLogin, 1);
                                }
                            }
                            catch { }
                            finally { Interlocked.Exchange(ref probeRunning, 0); }
                        }, CancellationToken.None);
                    }
                }

                if (pty.HasExited) break;
                await Task.Delay(120, sessionCts.Token);
            }

            sessionCts.Token.ThrowIfCancellationRequested();

            if (succeeded)
            {
                pty.Send("/exit");
                await Task.Delay(150, CancellationToken.None);
                pty.Send("\r");
                await Task.Delay(350, CancellationToken.None);
                return true;
            }

            if (loginError is not null) throw new IOException(loginError);
            if (DateTimeOffset.UtcNow >= deadline)
                throw new IOException("等待浏览器扫码登录超时（180秒），请重试或切换为手动终端登录。");
            throw new IOException("登录进程意外退出，请重试或切换为手动终端登录。");
        }
        finally
        {
            try { sessionCts.Cancel(); } catch (ObjectDisposedException) { }
            if (activeProbeTask is not null)
            {
                try { await activeProbeTask; } catch { }
            }
        }
    }

    private void AttachActive(CancellationTokenSource cts, WindowsPseudoConsole? pty)
    {
        lock (activeLock)
        {
            activeCts = cts;
            activePty = pty;
        }
    }

    private void ClearActive(CancellationTokenSource cts)
    {
        lock (activeLock)
        {
            if (ReferenceEquals(activeCts, cts))
            {
                activeCts = null;
                activePty = null;
            }
        }
    }

    private static string? ResolveExistingCli()
    {
        if (File.Exists(GatewayRuntime.CodeBuddy)) return GatewayRuntime.CodeBuddy;
        return GatewayRuntime.FindExistingLoginCli();
    }

    private static async Task<(bool TimedOut, int ExitCode, string CombinedOutput)> RunCliProcessAsync(
        string executable,
        string[] arguments,
        TimeSpan timeout,
        CancellationToken cancellation)
    {
        cancellation.ThrowIfCancellationRequested();
        var workingDirectory = Directory.Exists(GatewayRuntime.RuntimeDirectory)
            ? GatewayRuntime.RuntimeDirectory
            : AppContext.BaseDirectory;

        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = workingDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8
        };
        foreach (var arg in arguments) start.ArgumentList.Add(arg);
        foreach (var (key, value) in GatewayRuntime.BuildCliEnvironment()) start.Environment[key] = value;

        using var process = Process.Start(start) ?? throw new IOException("无法启动 " + Path.GetFileName(executable));
        try { process.StandardInput.Close(); } catch { }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout);

        var stdoutTask = process.StandardOutput.ReadToEndAsync(deadline.Token);
        var stderrTask = process.StandardError.ReadToEndAsync(deadline.Token);
        try
        {
            await process.WaitForExitAsync(deadline.Token);
            var stdout = await stdoutTask;
            var stderr = await stderrTask;
            return (false, process.ExitCode, stdout + "\n" + stderr);
        }
        catch (OperationCanceledException)
        {
            try { if (!process.HasExited) process.Kill(entireProcessTree: true); } catch { }
            cancellation.ThrowIfCancellationRequested();
            return (true, -1, string.Empty);
        }
    }

    [GeneratedRegex(@"\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)")]
    private static partial Regex OscRegex();

    [GeneratedRegex(@"\x1B\[[0-9;?]*[ -/]*[@-~]")]
    private static partial Regex CsiRegex();

    [GeneratedRegex(@"\x1B[\(\)][A-Za-z0-9]")]
    private static partial Regex CharsetEscRegex();

    [GeneratedRegex(@"\x1B[@-Z\\-_]")]
    private static partial Regex TwoByteEscRegex();

    [GeneratedRegex(@"^[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+$")]
    private static partial Regex UrlContinuationRegex();

    [GeneratedRegex(@"https://[^\s\]\)>""']+")]
    private static partial Regex HttpsUrlRegex();
}
