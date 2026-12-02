using System.Security.Cryptography;

namespace WorkBuddyQQGateway;

internal sealed record InstallerSource(string Name, string Url);

internal static class InstallerSources
{
    public static async Task DownloadAsync(string destination, string sha256, IReadOnlyList<InstallerSource> sources,
        Action<SetupProgress> progress, string log, TimeSpan transferTimeout, CancellationToken cancellation = default)
    {
        cancellation.ThrowIfCancellationRequested();
        var failures = new List<string>();
        using var transport = new SocketsHttpHandler { ConnectTimeout = TimeSpan.FromSeconds(8) };
        using var http = new HttpClient(transport) { Timeout = Timeout.InfiniteTimeSpan };
        foreach (var source in sources)
        {
            cancellation.ThrowIfCancellationRequested();
            var message = failures.Count == 0 ? $"正在从{source.Name}下载" : $"正在切换到{source.Name}下载";
            progress(new(message + "…"));
            try
            {
                using var transfer = CancellationTokenSource.CreateLinkedTokenSource(cancellation);
                transfer.CancelAfter(transferTimeout);
                using var headers = CancellationTokenSource.CreateLinkedTokenSource(transfer.Token);
                headers.CancelAfter(TimeSpan.FromSeconds(18));
                using var response = await http.GetAsync(source.Url, HttpCompletionOption.ResponseHeadersRead, headers.Token);
                response.EnsureSuccessStatusCode();
                await using var input = await response.Content.ReadAsStreamAsync(transfer.Token);
                await using (var file = File.Create(destination))
                {
                    var total = response.Content.Headers.ContentLength;
                    var buffer = new byte[81920];
                    long copied = 0;
                    long lastUpdate = Environment.TickCount64;
                    if (total > 0) progress(new(message, 0));
                    int read;
                    while ((read = await input.ReadAsync(buffer, transfer.Token)) != 0)
                    {
                        await file.WriteAsync(buffer.AsMemory(0, read), transfer.Token);
                        copied += read;
                        if (total is not > 0 || (copied < total && Environment.TickCount64 - lastUpdate < 150)) continue;
                        progress(new(message, 100.0 * copied / total.Value));
                        lastUpdate = Environment.TickCount64;
                    }
                }
                progress(new($"正在校验{source.Name}下载的文件…"));
                await using var downloaded = File.OpenRead(destination);
                var digest = Convert.ToHexString(await SHA256.HashDataAsync(downloaded, transfer.Token));
                if (!string.Equals(digest, sha256, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("下载文件的 SHA-256 校验失败。");
                WindowsDependencySetup.Log(log, source.Name + "下载并校验通过");
                return;
            }
            catch (Exception error) when (error is IOException or HttpRequestException or OperationCanceledException)
            {
                cancellation.ThrowIfCancellationRequested();
                var detail = source.Name + "：" + error.Message;
                failures.Add(detail);
                WindowsDependencySetup.Log(log, detail);
            }
        }
        throw new IOException(string.Join(Environment.NewLine, failures));
    }
}

internal sealed class InstallerStaging : IDisposable
{
    private readonly string parent;
    private readonly string log;
    public string DirectoryPath { get; }

    public InstallerStaging(string root, string log)
    {
        parent = Path.TrimEndingDirectorySeparator(Path.GetFullPath(root));
        this.log = log;
        DirectoryPath = Path.Combine(parent, "setup-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(DirectoryPath);
    }

    public void Dispose()
    {
        var target = Path.GetFullPath(DirectoryPath);
        if (!string.Equals(Path.GetDirectoryName(target), parent, StringComparison.OrdinalIgnoreCase)) return;
        try
        {
            if (Directory.Exists(target) && !File.GetAttributes(target).HasFlag(FileAttributes.ReparsePoint))
                Directory.Delete(target, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        { WindowsDependencySetup.Log(log, "暂时无法清理安装临时文件：" + error.Message); }
    }
}
