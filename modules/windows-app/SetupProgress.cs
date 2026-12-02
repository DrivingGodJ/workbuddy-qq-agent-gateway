using System.Globalization;
using System.Text.RegularExpressions;

namespace WorkBuddyQQGateway;

internal readonly record struct SetupProgress(string Message, double? Percent = null);

internal static partial class SetupProgressOutput
{
    public static Action<string> ForDockerPull(string message, Action<SetupProgress> report)
    {
        var layers = new HashSet<string>();
        var completed = new HashSet<string>();
        return line =>
        {
            var layer = DockerLayer().Match(line.Trim());
            if (!layer.Success) return;
            var id = layer.Groups["id"].Value;
            var state = layer.Groups["status"].Value;
            layers.Add(id);
            if (state is "Already exists" or "Pull complete") completed.Add(id);
            if (completed.Count == 0) return;
            report(new($"{message} · 已完成 {completed.Count}/{layers.Count} 层",
                Math.Min(99, 100.0 * completed.Count / layers.Count)));
        };
    }

    public static Action<string> ForPip(string message, Action<SetupProgress> report)
    {
        var current = message;
        return line =>
        {
            var wheel = PipWheel().Match(line.Trim());
            if (wheel.Success)
            {
                current = $"{message} · {wheel.Groups["package"].Value}";
                report(new(current));
                return;
            }
            var progress = PipBytes().Match(line.Trim());
            if (TryReadProgress(progress, out var done, out var total))
                report(new(current, 100 * done / total));
        };
    }

    public static Action<string> ForWinGet(string message, Action<SetupProgress> report) => line =>
    {
        var progress = WinGetBytes().Match(line);
        if (TryReadProgress(progress, out var done, out var total))
            report(new(message, 100 * (done / total) *
                UnitFactor(progress.Groups["doneUnit"].Value) / UnitFactor(progress.Groups["totalUnit"].Value)));
    };

    private static double UnitFactor(string unit) => char.ToUpperInvariant(unit[0]) switch
    {
        'K' => 1024,
        'M' => 1024 * 1024,
        'G' => 1024 * 1024 * 1024,
        _ => 1
    };

    private static bool TryReadProgress(Match match, out double done, out double total)
    {
        total = 0;
        return double.TryParse(match.Groups["done"].Value.Replace(',', '.'), NumberStyles.AllowDecimalPoint,
                   CultureInfo.InvariantCulture, out done)
               && double.TryParse(match.Groups["total"].Value.Replace(',', '.'), NumberStyles.AllowDecimalPoint,
                   CultureInfo.InvariantCulture, out total)
               && total > 0;
    }

    [GeneratedRegex(@"^(?<id>[0-9a-f]{8,64}):\s*(?<status>Pulling fs layer|Waiting|Downloading|Verifying Checksum|Download complete|Extracting|Already exists|Pull complete)\b")]
    private static partial Regex DockerLayer();

    [GeneratedRegex(@"^Downloading\s+(?<package>[^\s/-]+)[^\s/]*\.whl(?:\s|$)")]
    private static partial Regex PipWheel();

    [GeneratedRegex(@"^Progress (?<done>\d+) of (?<total>\d+)$")]
    private static partial Regex PipBytes();

    [GeneratedRegex(@"(?<done>\d+(?:[.,]\d+)?)\s*(?<doneUnit>[KMG]?i?B)\s*/\s*(?<total>\d+(?:[.,]\d+)?)\s*(?<totalUnit>[KMG]?i?B)", RegexOptions.IgnoreCase)]
    private static partial Regex WinGetBytes();
}
