using System.ComponentModel;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Runtime.CompilerServices;

namespace WorkBuddyQQGateway;

internal sealed partial class GatewayRuntime(DesktopSettings settings) : IDisposable
{
    public const int HubPort = 3789;
    public const int CallbackPort = 3791;
    private static readonly string Gateway = Path.Combine(AppContext.BaseDirectory, "gateway");
    public static string RuntimeDirectory => Path.Combine(DesktopSettings.DataDirectory, "runtime");
    public static string LogsDirectory => Path.Combine(RuntimeDirectory, "logs");
    private static string PythonDirectory => Path.Combine(DesktopSettings.DataDirectory, "python");
    public static string Python => Path.Combine(PythonDirectory, "venv", "Scripts", "python.exe");
    public static string CodeBuddy => Path.Combine(PythonDirectory, "venv", "Lib", "site-packages",
        "codebuddy_agent_sdk", "bin", "codebuddy-headless.exe");
    public static readonly Uri VncUri = new("http://127.0.0.1:6081/");
    public static readonly Uri AdminUri = new("http://127.0.0.1:5099/");
    public string Origin => $"http://127.0.0.1:{HubPort}";
    public string Token => settings.HubToken;
    private readonly HttpClient client = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        { Timeout = TimeSpan.FromSeconds(43) };
    private readonly SemaphoreSlim gate = new(1);
    private Process? process;
    public string? LastLog { get; private set; }
    public bool Running
    {
        get
        {
            var current = Volatile.Read(ref process);
            if (current is null) return false;
            try { return !current.HasExited; }
            catch (Exception error) when (error is InvalidOperationException or ObjectDisposedException or Win32Exception) { return false; }
        }
    }

    public static string? Node => FindExecutable("node.exe",
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"));

    public async Task StartAsync()
    {
        var cancellation = shutdown.Token;
        await gate.WaitAsync(cancellation);
        try
        {
            if (Running && await OwnHealthAsync()) return;
            cancellation.ThrowIfCancellationRequested();
            StopProcess();
            var node = Node ?? throw new InvalidOperationException("请安装 Node.js 22 或以上版本，然后重试。");
            if (!settings.Configured) throw new InvalidOperationException("请先在安装向导填写管理员 QQ 号与机器人 QQ 号。");
            if (!File.Exists(CodeBuddy)) throw new InvalidOperationException("请先在安装向导准备 Python 和 WorkBuddy SDK。");
            Directory.CreateDirectory(LogsDirectory);
            var start = CreateStart(node, ["src/server.js"]);
            start.Environment.Remove("ELECTRON_RUN_AS_NODE");
            if (Path.GetDirectoryName(node) is { } nodeDir && nodeDir.Length > 0)
            {
                start.Environment.TryGetValue("PATH", out var existingPath);
                start.Environment["PATH"] = string.IsNullOrEmpty(existingPath) ? nodeDir : nodeDir + Path.PathSeparator + existingPath;
            }
            Set(start, "WORKBUDDY_QQ_OWNER_QQ_ID", settings.OwnerQq);
            Set(start, "WORKBUDDY_QQ_BOT_QQ_ID", settings.BotQq);
            Set(start, "WORKBUDDY_QQ_HOST", "127.0.0.1");
            Set(start, "WORKBUDDY_QQ_PORT", HubPort.ToString());
            Set(start, "WORKBUDDY_QQ_ONEBOT_CALLBACK_PORT", CallbackPort.ToString());
            Set(start, "WORKBUDDY_QQ_API_TOKEN", settings.HubToken);
            Set(start, "WORKBUDDY_QQ_DISABLE_AUTH", "0");
            Set(start, "ONEBOT_ACCESS_TOKEN", settings.OneBotToken);
            Set(start, "ONEBOT_API_BASE", "http://127.0.0.1:3000");
            Set(start, "WORKBUDDY_QQ_RUNTIME_DIR", RuntimeDirectory);
            Set(start, "WORKBUDDY_QQ_DATA_DIR", Path.Combine(RuntimeDirectory, "qq-only-data"));
            Set(start, "WORKBUDDY_QQ_WORKSPACE_DIR", Path.Combine(RuntimeDirectory, "workspace"));
            Set(start, "WORKBUDDY_QQ_SHARED_DATA_DIR", Path.Combine(RuntimeDirectory, "shared"));
            Set(start, "WORKBUDDY_QQ_WB_PYTHON", Python);
            Set(start, "WB_AGENT_CLI", CodeBuddy);
            Set(start, "WB_AGENT_SESSION_MAP_PATH", Path.Combine(RuntimeDirectory, "workbuddy-sessions.json"));
            Set(start, "WORKBUDDY_QQ_DOCKER_CONTEXT", DesktopSettings.WslDockerContext);
            Set(start, "WORKBUDDY_QQ_SNOWLUMA_CONTAINER", DesktopSettings.Container);
            Set(start, "WORKBUDDY_QQ_DOCKER_PATH", WslEngineSetup.WslExecutable);
            Set(start, "WORKBUDDY_QQ_ICLOUD_ID", settings.AppleId);
            Set(start, "WORKBUDDY_QQ_ICLOUD_PASSWORD", settings.ApplePassword);
            Set(start, "WORKBUDDY_QQ_HA_ENABLED", string.IsNullOrEmpty(settings.HomeAssistantToken) ? "0" : "1");
            Set(start, "WORKBUDDY_QQ_HA_BASE_URL", settings.HomeAssistantUrl);
            Set(start, "WORKBUDDY_QQ_HA_TOKEN", settings.HomeAssistantToken);
            Set(start, "WORKBUDDY_QQ_HA_GREETING_SPEAKER", settings.HomeAssistantSpeaker);
            Set(start, "WORKBUDDY_QQ_SPEAKER_WEATHER_LOCATION", settings.SpeakerLocation);
            LastLog = null;
            var child = new Process { StartInfo = start };
            child.OutputDataReceived += (_, e) => WriteLog(e.Data);
            child.ErrorDataReceived += (_, e) => WriteLog(e.Data);
            if (!child.Start()) throw new IOException("无法启动网关");
            process = child;
            child.BeginOutputReadLine();
            child.BeginErrorReadLine();
            try
            {
                for (int i = 0; i < 36 && Running; i++)
                {
                    if (await OwnHealthAsync()) return;
                    await Task.Delay(250, cancellation);
                }
            }
            catch (OperationCanceledException)
            {
                StopProcess();
                throw;
            }
            StopProcess();
            throw new IOException("网关启动失败。请检查端口和日志。" + (LastLog is { Length: > 0 } ? "\n" + LastLog : ""));
        }
        finally { gate.Release(); }
    }

    public Task StopAsync() => RunExclusiveAsync(() => { StopProcess(); return Task.CompletedTask; });

    private async Task RunExclusiveAsync(Func<Task> action)
    {
        await gate.WaitAsync();
        try { await action(); }
        finally { gate.Release(); }
    }

    public async Task<bool> OwnHealthAsync()
    {
        if (!Running) return false;
        try
        {
            using var deadline = new CancellationTokenSource(TimeSpan.FromMilliseconds(800));
            var health = await client.GetFromJsonAsync<JsonElement>(Origin + "/api/health", deadline.Token);
            var current = Volatile.Read(ref process);
            if (current is null) return false;
            return health.TryGetProperty("pid", out var pid) && pid.TryGetInt32(out var value) && value == current.Id;
        }
        catch (Exception e) when (e is HttpRequestException or OperationCanceledException or JsonException or ObjectDisposedException or InvalidOperationException) { return false; }
    }

    public async Task<JsonElement> ApiAsync(string path, object? body = null, CancellationToken cancellation = default)
    {
        using var request = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, Origin + path);
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        if (body != null) request.Content = JsonContent.Create(body);
        using var response = await client.SendAsync(request, cancellation);
        if (!response.IsSuccessStatusCode)
        {
            var rawError = await response.Content.ReadAsStringAsync(cancellation);
            string? detail = null;
            if (!string.IsNullOrWhiteSpace(rawError))
            {
                try
                {
                    var error = JsonSerializer.Deserialize<JsonElement>(rawError);
                    if (error.ValueKind == JsonValueKind.Object && error.TryGetProperty("error", out var detailProp))
                        detail = detailProp.GetString();
                }
                catch (JsonException) { }
            }
            throw new InvalidOperationException(string.IsNullOrWhiteSpace(detail)
                ? $"HTTP {(int)response.StatusCode}" : detail);
        }
        return await response.Content.ReadFromJsonAsync<JsonElement>(cancellationToken: cancellation);
    }

    public async IAsyncEnumerable<JsonObject> EventsAsync([EnumeratorCancellation] CancellationToken cancellation)
    {
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
            { Timeout = Timeout.InfiniteTimeSpan };
        using var request = new HttpRequestMessage(HttpMethod.Get, Origin + "/api/qq/stream");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation);
        response.EnsureSuccessStatusCode();
        using var reader = new StreamReader(await response.Content.ReadAsStreamAsync(cancellation));
        while (await reader.ReadLineAsync(cancellation) is { } line)
        {
            if (!line.StartsWith("data:", StringComparison.Ordinal)) continue;
            var raw = line[5..].TrimStart();
            if (raw.Length > 0 && JsonNode.Parse(raw) is JsonObject frame)
                yield return frame;
        }
    }

    public async Task<byte[]> StickerImageAsync(string id)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, Origin + "/api/qq/stickers/" + Uri.EscapeDataString(id) + "/image");
        request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        using var response = await client.SendAsync(request);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadAsByteArrayAsync();
    }

    public static Task PreparePythonAsync(Action<SetupProgress> progress) => WindowsDependencySetup.PrepareSdkAsync(
        PythonDirectory, Path.Combine(Gateway, "modules", "workbuddy-agent", "windows-requirements.txt"), progress);

    public static Task<string> PrepareLoginCliAsync(Action<SetupProgress> progress, CancellationToken cancellation = default) =>
        WindowsDependencySetup.PrepareLoginCliAsync(PythonDirectory, progress, cancellation);

    public static string? FindExistingLoginCli()
    {
        if (!Directory.Exists(PythonDirectory)) return null;
        return Directory.EnumerateDirectories(PythonDirectory, "login-cli-*")
            .OrderByDescending(path => path, StringComparer.OrdinalIgnoreCase)
            .Select(dir => Path.Combine(dir, "codebuddy.exe"))
            .FirstOrDefault(File.Exists);
    }

    public static Dictionary<string, string> BuildCliEnvironment(IReadOnlyDictionary<string, string>? extra = null)
    {
        var env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
        {
            if (entry.Key is string key && entry.Value is string value)
                env[key] = value;
        }
        env.Remove("ELECTRON_RUN_AS_NODE");
        if (Node is { } node && Path.GetDirectoryName(node) is { } nodeDir)
        {
            env.TryGetValue("PATH", out var path);
            env["PATH"] = string.IsNullOrEmpty(path) ? nodeDir : nodeDir + Path.PathSeparator + path;
        }
        ApplySystemProxy(env);
        if (extra is not null)
        {
            foreach (var (key, value) in extra) env[key] = value;
        }
        return env;
    }

    private static void ApplySystemProxy(Dictionary<string, string> env)
    {
        try
        {
            var proxy = WebRequest.GetSystemWebProxy();
            var hasAny = false;
            hasAny |= TrySetProxyVar(env, proxy, new Uri("http://copilot.tencent.com"), "HTTP_PROXY", "http_proxy");
            hasAny |= TrySetProxyVar(env, proxy, new Uri("https://copilot.tencent.com"), "HTTPS_PROXY", "https_proxy");
            if (hasAny)
            {
                env.TryAdd("NO_PROXY", "127.0.0.1,localhost,::1");
                env.TryAdd("no_proxy", "127.0.0.1,localhost,::1");
            }
        }
        catch { }
    }

    private static bool TrySetProxyVar(Dictionary<string, string> env, IWebProxy proxy, Uri probeUri, string upperKey, string lowerKey)
    {
        if (env.ContainsKey(upperKey) || env.ContainsKey(lowerKey)) return false;
        if (proxy.IsBypassed(probeUri)) return false;
        var resolved = proxy.GetProxy(probeUri);
        if (resolved is null || Uri.Compare(resolved, probeUri, UriComponents.SchemeAndServer, UriFormat.Unescaped, StringComparison.OrdinalIgnoreCase) == 0)
            return false;
        var address = resolved.GetLeftPart(UriPartial.Authority);
        if (string.IsNullOrEmpty(address)) return false;
        env[upperKey] = address;
        env[lowerKey] = address;
        return true;
    }

    public static async Task OpenCodeBuddyAsync(Action<SetupProgress> progress)
    {
        var executable = await WindowsDependencySetup.PrepareLoginCliAsync(PythonDirectory, progress);
        Directory.CreateDirectory(RuntimeDirectory);
        // Run the CLI in an interactive console and keep it open if the CLI exits.
        var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"))
        {
            UseShellExecute = false, CreateNoWindow = false, WorkingDirectory = RuntimeDirectory,
            Arguments = "/d /v:off /k \"\"%WB_GATEWAY_LOGIN_EXE%\"\""
        };
        start.Environment["WB_GATEWAY_LOGIN_EXE"] = executable;
        start.Environment.Remove("ELECTRON_RUN_AS_NODE");
        if (Node is { } node)
        {
            start.Environment.TryGetValue("PATH", out var path);
            start.Environment["PATH"] = Path.GetDirectoryName(node) + Path.PathSeparator + path;
        }
        using var terminal = Process.Start(start) ?? throw new IOException("无法打开 WorkBuddy 登录终端。");
    }

    public Task<string> PrepareSnowLumaAsync(string image, Action<SetupProgress> progress) =>
        WithSnowLumaAsync(cancellation => PrepareSnowLumaCoreAsync(image, progress, cancellation));

    private async Task<string> PrepareSnowLumaCoreAsync(string image, Action<SetupProgress> progress, CancellationToken cancellation)
    {
        progress(new("正在启动并检查 WSL 轻量引擎（WorkBuddySnowLuma）…"));
        await WslEngineSetup.EnsureRunningAsync(progress, cancellation);
        var docker = RequireDocker();
        var engine = await DockerAsync(docker, ["info", "--format", "{{.OSType}}"], cancellation: cancellation);
        if (!engine.Trim().Equals("linux", StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("WSL 轻量引擎（WorkBuddySnowLuma）未返回 Linux 容器模式，请在安装向导重新检测。");
        var inspected = await TryDockerAsync(docker, ["inspect", "--format", "{{index .Config.Labels \"org.workbuddy.qq-gateway\"}}",
            DesktopSettings.Container], cancellation: cancellation);
        if (inspected is not null && inspected.Trim() != "windows")
            throw new InvalidOperationException("同名 SnowLuma 容器由其他部署管理，请先调整冲突的容器名。");
        if (inspected is null)
        {
            var requested = image.Trim();
            var candidates = requested is "" or OfficialSnowLumaImage or PrimaryMirrorSnowLumaImage or BackupMirrorSnowLumaImage or LegacyMirrorSnowLumaImage
                ? new[] { PrimaryMirrorSnowLumaImage, BackupMirrorSnowLumaImage, OfficialSnowLumaImage }
                : [requested];
            string? selected = null;
            var failures = new List<string>();
            foreach (var candidate in candidates)
            {
                if (candidate.StartsWith('-') || candidate.Any(char.IsWhiteSpace)) throw new ArgumentException("镜像地址格式无效");
                if (await TryDockerAsync(docker, ["image", "inspect", candidate], cancellation: cancellation) is not null)
                {
                    selected = candidate;
                    break;
                }
                var label = candidate switch
                {
                    PrimaryMirrorSnowLumaImage => "国内镜像 (1ms.run)",
                    BackupMirrorSnowLumaImage => "备用镜像 (chenby.cn)",
                    OfficialSnowLumaImage => "GitHub 官方源 (ghcr.io)",
                    _ => candidate
                };
                var message = $"正在从 {label} 下载 SnowLuma 镜像";
                progress(new(message + "…"));
                try
                {
                    await DockerAsync(docker, ["pull", candidate], minutes: 5,
                        onOutputLine: SetupProgressOutput.ForDockerPull(message, progress),
                        cancellation: cancellation);
                    selected = candidate;
                    break;
                }
                catch (IOException error)
                {
                    var detail = error.Message.Replace('\r', ' ').Replace('\n', ' ').Trim();
                    if (detail.Length > 180) detail = detail[..180] + "…";
                    WindowsDependencySetup.Log(Path.Combine(LogsDirectory, "docker-lifecycle.log"),
                        $"Pull failed for {candidate}: {error.Message}");
                    failures.Add($"{candidate} ({detail})");
                }
            }
            if (selected is null)
            {
                var reasonText = failures.Count > 0
                    ? $"已尝试：{string.Join("；", failures)}"
                    : "请检查网络或填写可用的本地镜像。";
                throw new IOException($"SnowLuma 镜像拉取失败。{reasonText}");
            }
            progress(new("正在创建 SnowLuma 容器…"));
            foreach (var (name, _) in UninstallCleanup.Volumes)
            {
                if (await TryDockerAsync(docker, ["volume", "inspect", name], cancellation: cancellation) is null)
                    await DockerAsync(docker, ["volume", "create", "--label",
                        UninstallCleanup.OwnerLabel + "=" + UninstallCleanup.OwnerValue, name],
                        cancellation: cancellation);
                var owner = await DockerAsync(docker, ["volume", "inspect", "--format",
                    "{{index .Labels \"org.workbuddy.qq-gateway\"}}", name], cancellation: cancellation);
                if (owner.Trim() != UninstallCleanup.OwnerValue)
                    throw new IOException($"数据卷 {name} 归属不符，已停止。");
            }
            var id = await CreateSnowLumaContainerAsync(docker, selected, cancellation);
            if (!await HasWorkBuddyMountsAsync(docker, id.Trim(), cancellation))
                throw new IOException("新建容器的 QQ 数据卷与配置不一致，已停止后续操作。");
            await WaitForSnowLumaAsync(docker, id.Trim(), cancellation);
            return selected;
        }
        progress(new("正在启动现有 SnowLuma 容器…"));
        var owned = await FindOwnedSnowLumaAsync(docker, cancellation)
            ?? throw new InvalidOperationException("SnowLuma 容器状态已变化，请重试。");
        var activeId = await EnsureSnowLumaRunningAsync(docker, owned, cancellation, progress);
        return (await DockerAsync(docker, ["inspect", "--format", "{{.Config.Image}}", activeId],
            cancellation: cancellation)).Trim();
    }

    public Task ManageSnowLumaAsync(string operation) => WithSnowLumaAsync(async cancellation =>
    {
        if (operation is "start" or "restart")
            await WslEngineSetup.EnsureRunningAsync(cancellation: cancellation);
        var docker = RequireDocker();
        var container = await FindOwnedSnowLumaAsync(docker, cancellation)
            ?? throw new InvalidOperationException("请在安装向导中准备 SnowLuma 容器。");
        return await ChangeContainerStateAsync(docker, [operation, container.Id], cancellation);
    });

    public Task ConfigureSnowLumaAsync(Action<SetupProgress> progress) => WithSnowLumaAsync(async cancellation =>
    {
        progress(new("正在检查 WSL 轻量引擎（WorkBuddySnowLuma）…"));
        await WslEngineSetup.EnsureRunningAsync(progress, cancellation);
        var docker = RequireDocker();
        if (string.IsNullOrEmpty(settings.Image)) throw new InvalidOperationException("请先在运行环境步骤准备 SnowLuma。");
        var owned = await FindOwnedSnowLumaAsync(docker, cancellation)
            ?? throw new InvalidOperationException("请返回「虚拟机与容器」准备 SnowLuma 容器。");
        progress(new("正在检查 SnowLuma 容器…"));
        var id = await EnsureSnowLumaRunningAsync(docker, owned, cancellation, progress);
        progress(new("正在同步 OneBot 配置…"));
        var account = (await DockerAsync(docker, ["exec", id, "sh", "-c",
            "if id snowluma >/dev/null 2>&1; then echo snowluma; else id node >/dev/null && echo node; fi"],
            cancellation: cancellation)).Trim();
        var file = "/app/data/config/onebot_" + settings.BotQq + ".json";
        const string reader = "const fs=require('node:fs');try{process.stdout.write(fs.readFileSync(process.argv[1],'utf8'))}"
            + "catch(e){if(e.code!=='ENOENT')throw e}";
        var existing = await DockerAsync(docker, ["exec", "-u", account, id, "node", "-e", reader, file],
            cancellation: cancellation);
        var config = existing.Length == 0 ? new JsonObject() : JsonNode.Parse(existing)?.AsObject()
            ?? throw new InvalidDataException("现有 OneBot 配置不是 JSON 对象。");
        config["mode"] ??= "snapshot";
        config["networks"] ??= new JsonObject();
        var networks = config["networks"]!.AsObject();
        MergeNetwork(networks, "httpServers", "http-default", "port", "3000", new JsonObject
        {
            ["name"] = "http-default", ["accessToken"] = settings.OneBotToken,
            ["messageFormat"] = "array", ["reportSelfMessage"] = false,
            ["host"] = "0.0.0.0", ["port"] = 3000, ["path"] = "/", ["enableWebSocket"] = false
        });
        MergeNetwork(networks, "httpClients", "workbuddy-qq-gateway", "url", "/api/onebot/event", new JsonObject
        {
            ["name"] = "workbuddy-qq-gateway", ["accessToken"] = settings.OneBotToken,
            ["messageFormat"] = "array", ["reportSelfMessage"] = false,
            ["url"] = $"http://host.docker.internal:{CallbackPort}/api/onebot/event"
        });
        networks["wsServers"] ??= new JsonArray();
        networks["wsClients"] ??= new JsonArray();
        const string writer = "const fs=require('node:fs');const path=process.argv[1];fs.mkdirSync('/app/data/config',{recursive:true});"
            + "const temp=path+'.tmp';fs.writeFileSync(temp,fs.readFileSync(0),{mode:0o600});fs.renameSync(temp,path);";
        await DockerAsync(docker, ["exec", "-i", "-u", account, id, "node", "-e", writer, file],
            stdin: config.ToJsonString(), cancellation: cancellation);
        progress(new("正在重启 SnowLuma 容器…"));
        await ChangeContainerStateAsync(docker, ["restart", id], cancellation);
        await WaitForSnowLumaAsync(docker, id, cancellation);
        return true;
    });

    private static void MergeNetwork(JsonObject networks, string kind, string name, string field, string value, JsonObject changes)
    {
        networks[kind] ??= new JsonArray();
        var entries = networks[kind]!.AsArray();
        var item = entries.OfType<JsonObject>().FirstOrDefault(x => x["name"]?.ToString() == name
            || (x[field]?.ToString().EndsWith(value, StringComparison.Ordinal) ?? false));
        if (item is null) { entries.Add(changes); return; }
        foreach (var change in changes) item[change.Key] = change.Value?.DeepClone();
    }

    internal static string? ResolveDockerCommand() =>
        File.Exists(WslEngineSetup.WslExecutable) ? WslEngineSetup.WslExecutable : null;

    private static string RequireDocker() =>
        ResolveDockerCommand() ?? throw new InvalidOperationException("未找到 wsl.exe。请先在安装向导中安装 WSL 2 与 WSL 轻量引擎（WorkBuddySnowLuma）。");

    internal static Task<string> DockerAsync(string docker, string[] args, int minutes = 1, string? stdin = null,
        Dictionary<string, string>? environment = null, Action<string>? onOutputLine = null,
        CancellationToken cancellation = default, TimeSpan? timeout = null)
    {
        if (!WslEngineSetup.HasOwnedEngineDirectory())
            throw new IOException("未找到网关管理的 WorkBuddySnowLuma 实例，已拒绝操作容器。");
        var wslEnvironment = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["WSL_UTF8"] = "1"
        };
        if (environment is { Count: > 0 })
        {
            var forwardedKeys = new List<string>();
            foreach (var (key, value) in environment)
            {
                wslEnvironment[key] = value;
                if (!string.Equals(key, "WSL_UTF8", StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(key, "WSLENV", StringComparison.OrdinalIgnoreCase))
                    forwardedKeys.Add(key);
            }
            if (forwardedKeys.Count > 0)
            {
                var existingWslEnv = Environment.GetEnvironmentVariable("WSLENV");
                var existingParts = string.IsNullOrWhiteSpace(existingWslEnv)
                    ? []
                    : existingWslEnv.Split(':', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                wslEnvironment["WSLENV"] = string.Join(':', existingParts.Concat(forwardedKeys).Distinct(StringComparer.OrdinalIgnoreCase));
            }
        }
        return RunAsync(docker, ["-d", DesktopSettings.WslDistro, "-u", "root", "--", "docker", ..args], minutes, stdin,
            wslEnvironment, onOutputLine, cancellation, timeout);
    }

    private static async Task<string?> TryDockerAsync(string docker, string[] args, int minutes = 1, Action<string>? onOutputLine = null,
        CancellationToken cancellation = default, TimeSpan? timeout = null)
    {
        try { return await DockerAsync(docker, args, minutes, onOutputLine: onOutputLine, cancellation: cancellation, timeout: timeout); }
        catch (IOException) { return null; }
    }

    public static async Task<string> RunAsync(string executable, string[] args, int minutes = 1, string? stdin = null,
        Dictionary<string, string>? environment = null, Action<string>? onOutputLine = null,
        CancellationToken cancellation = default, TimeSpan? timeout = null)
    {
        cancellation.ThrowIfCancellationRequested();
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(timeout ?? TimeSpan.FromMinutes(minutes));
        var start = CreateStart(executable, args);
        start.RedirectStandardInput = stdin is not null;
        if (environment is not null) foreach (var (key, value) in environment) Set(start, key, value);
        using var command = Process.Start(start) ?? throw new IOException("无法启动 " + Path.GetFileName(executable));
        var output = onOutputLine is null ? command.StandardOutput.ReadToEndAsync(deadline.Token)
            : ReadOutputAsync(command.StandardOutput, onOutputLine, deadline.Token);
        var errors = command.StandardError.ReadToEndAsync(deadline.Token);
        string result;
        string error;
        try
        {
            if (stdin is not null)
            {
                await command.StandardInput.WriteAsync(stdin.AsMemory(), deadline.Token);
                command.StandardInput.Close();
            }
            await command.WaitForExitAsync(deadline.Token);
            result = await output;
            error = await errors;
        }
        catch (OperationCanceledException)
        {
            try { if (!command.HasExited) command.Kill(entireProcessTree: true); }
            catch (Exception killError) when (killError is InvalidOperationException or Win32Exception) { }
            cancellation.ThrowIfCancellationRequested();
            throw new IOException(Path.GetFileName(executable) + " 执行超时");
        }
        if (command.ExitCode != 0)
        {
            string detail = error.Trim();
            if (detail.Length == 0) detail = result.Trim();
            throw new IOException($"{Path.GetFileName(executable)}（退出码 0x{command.ExitCode:X8}）{(detail.Length == 0 ? "" : "：" + detail)}");
        }
        return result;
    }

    private static async Task<string> ReadOutputAsync(StreamReader reader, Action<string> onLine, CancellationToken token)
    {
        var output = new System.Text.StringBuilder();
        while (await reader.ReadLineAsync(token) is { } line)
        {
            output.AppendLine(line);
            onLine(line);
        }
        return output.ToString();
    }

    private static ProcessStartInfo CreateStart(string executable, string[] args)
    {
        var start = new ProcessStartInfo(executable)
        {
            WorkingDirectory = Directory.Exists(Gateway) ? Gateway : AppContext.BaseDirectory,
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = System.Text.Encoding.UTF8, StandardErrorEncoding = System.Text.Encoding.UTF8
        };
        foreach (var argument in args) start.ArgumentList.Add(argument);
        return start;
    }

    private static string? FindExecutable(string name, params string[] knownPaths)
    {
        var known = knownPaths.FirstOrDefault(File.Exists);
        if (known is not null) return known;
        var paths = new[] { EnvironmentVariableTarget.Process, EnvironmentVariableTarget.User, EnvironmentVariableTarget.Machine };
        foreach (var directory in paths.SelectMany(target =>
                     (Environment.GetEnvironmentVariable("PATH", target) ?? "").Split(Path.PathSeparator,
                         StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)))
        {
            var expanded = Environment.ExpandEnvironmentVariables(directory.Trim('"'));
            if (!Path.IsPathFullyQualified(expanded)) continue;
            var candidate = Path.Combine(expanded, name);
            if (File.Exists(candidate)) return candidate;
        }
        return null;
    }

    private static void Set(ProcessStartInfo start, string name, string value) => start.Environment[name] = value;
    private readonly object logLock = new();
    private void WriteLog(string? line)
    {
        if (string.IsNullOrWhiteSpace(line)) return;
        lock (logLock)
        {
            LastLog = line;
            try { File.AppendAllText(Path.Combine(LogsDirectory, "gateway.log"), DateTimeOffset.Now + " " + line + "\n"); }
            catch (IOException) { }
        }
    }

    private void StopProcess()
    {
        var current = Interlocked.Exchange(ref process, null);
        if (current is null) return;
        try
        {
            if (!current.HasExited) current.Kill(entireProcessTree: true);
        }
        catch (Exception error) when (error is InvalidOperationException or Win32Exception) { }
        try { current.WaitForExit(3500); }
        catch (Exception error) when (error is InvalidOperationException or Win32Exception) { }
        current.Dispose();
    }

    public void Dispose()
    {
        StopProcess();
        client.Dispose();
    }
}
