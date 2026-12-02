using System.Diagnostics;

namespace WorkBuddyQQGateway;

internal sealed partial class GatewayRuntime
{
    private readonly SemaphoreSlim snowLumaGate = new(1);
    private readonly CancellationTokenSource shutdown = new();
    private static readonly TimeSpan EngineProbeTimeout = TimeSpan.FromSeconds(4);
    private static readonly TimeSpan ContainerCommandTimeout = TimeSpan.FromSeconds(22);

    public Task ResumeSnowLumaAsync(bool startDockerDesktop = false) => WithSnowLumaAsync(async cancellation =>
    {
        if (Docker is not { } docker) return false;
        if (startDockerDesktop) await WaitForLinuxEngineAsync(docker, cancellation);
        else if (string.IsNullOrEmpty(settings.Image)) return false;

        var container = await FindOwnedSnowLumaAsync(docker, cancellation);
        if (startDockerDesktop && container is { State: "running" } running)
            await EnsureQqStorageAsync(docker, running.Id, cancellation);
        if (container is null || container.Value.State is not ("created" or "exited")) return false;
        await ChangeContainerStateAsync(docker, ["start", container.Value.Id], cancellation);
        await WaitForSnowLumaAsync(docker, container.Value.Id, cancellation);
        return true;
    });

    internal static async Task<bool> WaitForLinuxEngineAsync(string docker, CancellationToken cancellation = default)
    {
        async Task<bool> EngineReadyAsync(CancellationToken token)
        {
            var engine = await TryDockerAsync(docker, ["info", "--format", "{{.OSType}}"],
                cancellation: token, timeout: EngineProbeTimeout);
            if (engine is null) return false;
            if (engine.Trim().Equals("linux", StringComparison.OrdinalIgnoreCase)) return true;
            throw new InvalidOperationException("请将 Docker Desktop 切换到 Linux 容器。");
        }

        if (await EngineReadyAsync(cancellation)) return false;
        if (DockerDesktop is not { } executable)
            throw new InvalidOperationException("未找到 Docker Desktop。请在安装向导中准备运行依赖。");
        cancellation.ThrowIfCancellationRequested();
        bool launched = !DockerDesktopSetup.IsRunning();
        if (launched)
        {
            using var launcher = Process.Start(new ProcessStartInfo(executable)
            {
                UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden
            }) ?? throw new IOException("无法启动 Docker Desktop。");
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
        deadline.CancelAfter(TimeSpan.FromMinutes(2));
        try
        {
            while (!await EngineReadyAsync(deadline.Token))
                await Task.Delay(TimeSpan.FromSeconds(2), deadline.Token);
            return launched;
        }
        catch (OperationCanceledException) when (!cancellation.IsCancellationRequested)
        {
            throw new IOException("Docker Desktop 的 Linux 引擎未在两分钟内就绪。请检查 Docker Desktop 的首次设置。");
        }
    }

    public async Task ShutdownAsync(bool stopDockerDesktop = false, Action<string>? progress = null)
    {
        shutdown.Cancel();
        progress?.Invoke("正在停止 SnowLuma 容器…");
        try { await Task.WhenAll(StopAsync(), StopOwnedSnowLumaAsync()); }
        finally
        {
            if (stopDockerDesktop)
            {
                progress?.Invoke("正在关闭 Docker Desktop…");
                await DockerDesktopSetup.StopAsync();
            }
        }
    }

    private async Task StopOwnedSnowLumaAsync()
    {
        await snowLumaGate.WaitAsync();
        try
        {
            if (Docker is not { } docker) return;
            var engine = await TryDockerAsync(docker, ["info", "--format", "{{.OSType}}"], timeout: EngineProbeTimeout);
            if (engine?.Trim() != "linux") return;
            var container = await FindOwnedSnowLumaAsync(docker, CancellationToken.None);
            if (container is not { } owned || owned.State is not ("running" or "paused" or "restarting")) return;
            await ChangeContainerStateAsync(docker, ["stop", "--time", "8", owned.Id], CancellationToken.None);
        }
        finally { snowLumaGate.Release(); }
    }

    private static async Task<(string Id, string State)?> FindOwnedSnowLumaAsync(string docker, CancellationToken cancellation)
    {
        var result = await DockerAsync(docker, ["container", "ls", "--all", "--no-trunc",
            "--filter", $"name=^/{DesktopSettings.Container}$",
            "--filter", $"label={UninstallCleanup.OwnerLabel}={UninstallCleanup.OwnerValue}",
            "--format", "{{.ID}} {{.State}}"], cancellation: cancellation, timeout: EngineProbeTimeout);
        var parts = result.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return parts is [var id, var state] && id.Length == 64 && id.All(Uri.IsHexDigit) ? (id, state) : null;
    }

    private static Task<string> ChangeContainerStateAsync(string docker, string[] args, CancellationToken cancellation,
        Dictionary<string, string>? environment = null)
    {
        // Wait for a sent container mutation to finish before the exit path inspects its state.
        cancellation.ThrowIfCancellationRequested();
        return DockerAsync(docker, args, environment: environment, timeout: ContainerCommandTimeout);
    }

    private async Task<T> WithSnowLumaAsync<T>(Func<CancellationToken, Task<T>> action)
    {
        var cancellation = shutdown.Token;
        await snowLumaGate.WaitAsync(cancellation);
        try { return await action(cancellation); }
        finally { snowLumaGate.Release(); }
    }
}
