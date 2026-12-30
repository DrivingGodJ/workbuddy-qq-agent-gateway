using System.Diagnostics;

namespace WorkBuddyQQGateway;

internal sealed partial class GatewayRuntime
{
    private readonly SemaphoreSlim snowLumaGate = new(1);
    private readonly CancellationTokenSource shutdown = new();
    private static readonly TimeSpan EngineProbeTimeout = TimeSpan.FromSeconds(4);
    private static readonly TimeSpan ContainerCommandTimeout = TimeSpan.FromSeconds(22);

    public Task ResumeSnowLumaAsync(bool startEngine = false) => WithSnowLumaAsync(async cancellation =>
    {
        if (ResolveDockerCommand() is not { } docker) return false;
        if (!WslEngineSetup.IsDistroRegistered())
        {
            if (!startEngine || string.IsNullOrEmpty(settings.Image)) return false;
        }

        if (startEngine)
        {
            await WaitForLinuxEngineAsync(cancellation);
        }
        else
        {
            if (string.IsNullOrEmpty(settings.Image) || !WslEngineSetup.HasOwnedEngineDirectory() ||
                !await WslEngineSetup.IsDistroRunningAsync(cancellation)) return false;
            var probe = await TryDockerAsync(docker, ["info", "--format", "{{.OSType}}"],
                cancellation: cancellation, timeout: EngineProbeTimeout);
            if (!string.Equals(probe?.Trim(), "linux", StringComparison.OrdinalIgnoreCase)) return false;
        }

        var container = await FindOwnedSnowLumaAsync(docker, cancellation);
        if (startEngine && container is { State: "running" } running)
            await EnsureQqStorageAsync(docker, running.Id, cancellation);
        if (container is null || container.Value.State is not ("created" or "exited")) return false;
        await ChangeContainerStateAsync(docker, ["start", container.Value.Id], cancellation);
        await WaitForSnowLumaAsync(docker, container.Value.Id, cancellation);
        return true;
    });

    internal static Task<bool> WaitForLinuxEngineAsync(CancellationToken cancellation = default) =>
        WslEngineSetup.EnsureRunningAsync(cancellation: cancellation);

    // The other gateway has a separate distro. Only processes using this
    // engine are interrupted by terminating it. Never wake a stopped distro.
    internal static async Task<string[]?> OtherRunningContainersAsync(bool afterStop = false)
    {
        try
        {
            if (!WslEngineSetup.HasOwnedEngineDirectory() || ResolveDockerCommand() is not { } docker ||
                !await WslEngineSetup.IsDistroRunningAsync(CancellationToken.None)) return null;
            var names = await TryDockerAsync(docker, ["ps", "--format", "{{.Names}}"], timeout: EngineProbeTimeout);
            return names?.Split(['\r', '\n'], StringSplitOptions.TrimEntries | StringSplitOptions.RemoveEmptyEntries)
                .Where(n => afterStop || n != DesktopSettings.Container).ToArray();
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or TimeoutException or OperationCanceledException)
        {
            return null;
        }
    }

    public async Task ShutdownAsync(bool stopEngine = false, Action<string>? progress = null,
        Func<string[], bool>? confirmStop = null)
    {
        shutdown.Cancel();
        progress?.Invoke("正在停止 SnowLuma 容器…");
        try { await Task.WhenAll(StopAsync(), StopOwnedSnowLumaAsync()); }
        finally
        {
            if (stopEngine && await OtherRunningContainersAsync(afterStop: true) is { } others &&
                (others.Length == 0 || (confirmStop?.Invoke(others) == true &&
                    await OtherRunningContainersAsync(afterStop: true) is { } latest && !latest.Except(others).Any())))
            {
                progress?.Invoke("正在停止 WSL 轻量引擎（WorkBuddySnowLuma）…");
                await WslEngineSetup.StopAsync();
            }
        }
    }

    private async Task StopOwnedSnowLumaAsync()
    {
        await snowLumaGate.WaitAsync();
        try
        {
            if (ResolveDockerCommand() is not { } docker || !WslEngineSetup.HasOwnedEngineDirectory() ||
                !await WslEngineSetup.IsDistroRunningAsync(CancellationToken.None)) return;
            var engine = await TryDockerAsync(docker, ["info", "--format", "{{.OSType}}"], timeout: EngineProbeTimeout);
            if (!string.Equals(engine?.Trim(), "linux", StringComparison.OrdinalIgnoreCase)) return;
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
        if (parts is not [var id, var state] || id.Length != 64 || !id.All(Uri.IsHexDigit)) return null;
        if (!await HasWorkBuddyMountsAsync(docker, id, cancellation))
            throw new IOException("QQ 容器挂载与WB版不符，已拒绝操作。");
        return (id, state);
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
