using System.Text.Json;

namespace WorkBuddyQQGateway;

internal sealed record DockerInventory(bool HasContainer, int VolumeCount, string Image, bool ImageEligible,
    bool ImageShared, string[] Others, int OtherVolumes, int OtherImages, string Conflict, bool SharedVolumes)
{
    public bool HasOtherData => Others.Length != 0 || OtherVolumes != 0 || OtherImages != 0 || SharedVolumes;
}

internal static class UninstallDocker
{
    private static Task<string> InvokeAsync(string[] args, int seconds)
    {
        var script = Path.Combine(AppContext.BaseDirectory, "gateway", "src", "qq", "docker-cleanup.js");
        if (!File.Exists(script)) throw new IOException("缺少容器清理组件，请先修复安装。");
        var node = GatewayRuntime.Node ?? throw new IOException("找不到 Node.js，请先修复安装或保留容器。");
        return GatewayRuntime.RunAsync(node, [script, ..args], timeout: TimeSpan.FromSeconds(seconds));
    }

    internal static async Task<DockerInventory?> ScanAsync()
    {
        if (!WslEngineSetup.HasOwnedEngineDirectory()
            || !await WslEngineSetup.IsDistroRunningAsync(CancellationToken.None)) return null;
        var json = await InvokeAsync(["--inspect"], 15);
        return JsonSerializer.Deserialize<DockerInventory>(json, new JsonSerializerOptions { PropertyNameCaseInsensitive = true });
    }

    internal static async Task ApplyAsync(UninstallComponents selection)
    {
        if (!WslEngineSetup.HasOwnedEngineDirectory())
            throw new IOException("无法确认 WorkBuddySnowLuma 实例归属，已取消容器清理。");
        var args = new List<string> { "--apply", "--remove-container" };
        if (selection.HasFlag(UninstallComponents.Volumes)) args.Add("--remove-volumes");
        if (selection.HasFlag(UninstallComponents.Images)) args.Add("--remove-images");
        var wasRunning = await WslEngineSetup.IsDistroRunningAsync(CancellationToken.None);
        try
        {
            if (!wasRunning || !(await WslEngineSetup.InspectWslAsync()).EngineReady)
                await WslEngineSetup.EnsureRunningAsync(cleanDumps: false);
            await InvokeAsync(args.ToArray(), 120);
        }
        finally
        {
            if (!wasRunning && await GatewayRuntime.OtherRunningContainersAsync(afterStop: true) is { Length: 0 })
                await WslEngineSetup.StopAsync();
            else WslEngineSetup.StopKeepAlive();
        }
    }
}
