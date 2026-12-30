using System.Text.RegularExpressions;

namespace WorkBuddyQQGateway;

[Flags]
internal enum UninstallComponents
{
    None = 0,
    RuntimeData = 1,
    DesktopCredentials = 2,
    PrivateSdk = 4,
    WslEngine = 8,
    WindowsWsl = 16,
    Container = 32,
    Volumes = 64,
    Images = 128,
    CrashDumps = 256
}

internal static class UninstallPlan
{
    internal static UninstallComponents IncludeDependencies(UninstallComponents selection)
    {
        if (selection.HasFlag(UninstallComponents.WindowsWsl)) selection |= UninstallComponents.WslEngine;
        if (selection.HasFlag(UninstallComponents.WslEngine)) selection |= UninstallComponents.Volumes | UninstallComponents.Images;
        if ((selection & (UninstallComponents.Volumes | UninstallComponents.Images)) != 0) selection |= UninstallComponents.Container;
        return selection;
    }

    public static bool IsValid(UninstallComponents selection) =>
        (int)selection is >= 0 and <= 511 && IncludeDependencies(selection) == selection;
}

internal static partial class QqCrashDumps
{
    internal static (int Count, long Bytes) Scan(IEnumerable<string> dirs, bool preview)
    {
        int deletedFiles = 0;
        long freedBytes = 0;
        foreach (var dir in dirs)
        {
            try
            {
                if (!Directory.Exists(dir)) continue;
                var dirInfo = new DirectoryInfo(dir);
                if (dirInfo.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                foreach (var file in dirInfo.EnumerateFiles())
                {
                    if (file.Attributes.HasFlag(FileAttributes.ReparsePoint)) continue;
                    if (!QqCrashDumpPattern().IsMatch(file.Name)) continue;
                    try
                    {
                        long size = file.Length;
                        if (!preview) file.Delete();
                        deletedFiles++;
                        freedBytes += size;
                    }
                    catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
                }
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
        }

        return (deletedFiles, freedBytes);
    }

    [GeneratedRegex(@"^wsl-crash-\d+-\d+-_opt_QQ_qq-\d+\.dmp$", RegexOptions.IgnoreCase)]
    private static partial Regex QqCrashDumpPattern();
}
