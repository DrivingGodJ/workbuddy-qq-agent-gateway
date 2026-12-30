using WorkBuddyQQGateway;
using static WorkBuddyQQGateway.UninstallComponents;

static void Check(bool success, string detail)
{
    if (!success) throw new InvalidOperationException(detail);
}

for (int mask = 0; mask < 512; mask++)
{
    var flags = (UninstallComponents)mask;
    var effective = UninstallPlan.IncludeDependencies(flags);
    Check(UninstallPlan.IsValid(effective), $"Non-idempotent selection {mask}");
    Check(UninstallPlan.IsValid(flags) == (effective == flags), $"Bad validation {mask}");
    Check((effective & flags) == flags, $"Lost a selection {mask}");
    Check((effective & (WindowsWsl | CrashDumps | RuntimeData | DesktopCredentials | PrivateSdk))
        == (flags & (WindowsWsl | CrashDumps | RuntimeData | DesktopCredentials | PrivateSdk)), $"Unexpected cleanup {mask}");
}
Check(!UninstallPlan.IsValid((UninstallComponents)512) && !UninstallPlan.IsValid((UninstallComponents)(-1)), "Unknown flags");
Check(UninstallPlan.IncludeDependencies(None) == None, "Keep everything");
Check(UninstallPlan.IncludeDependencies(Volumes) == (Container | Volumes), "Remove QQ data only");
Check(UninstallPlan.IncludeDependencies(Images) == (Container | Images), "Keep QQ data");
Check(UninstallPlan.IncludeDependencies(WslEngine) == (WslEngine | Container | Images | Volumes), "Keep system WSL");
Check(UninstallPlan.IncludeDependencies(WindowsWsl) == (WindowsWsl | WslEngine | Container | Images | Volumes), "Remove WSL");

var root = Directory.CreateTempSubdirectory("qq-dump-tests-");
try
{
    var match = Path.Combine(root.FullName, "wsl-crash-147-236-_opt_QQ_qq-912.dmp");
    File.WriteAllBytes(match, [1, 2, 3]);
    var keep = new[] { "wsl-crash-147-236-_usr_bin_other-912.dmp", "wsl-crash-147-236-_opt_QQ_qq-912.dmp.backup", "qq.dmp" };
    foreach (var name in keep) File.WriteAllText(Path.Combine(root.FullName, name), "keep");
    var child = root.CreateSubdirectory("subfolder");
    var nested = Path.Combine(child.FullName, Path.GetFileName(match));
    File.Copy(match, nested);
    Check(QqCrashDumps.Scan([root.FullName], preview: true) == (1, 3L) && File.Exists(match), "Preview changed files");
    Check(QqCrashDumps.Scan([root.FullName], preview: false) == (1, 3L) && !File.Exists(match), "QQ cleanup");
    Check(File.Exists(nested) && keep.All(name => File.Exists(Path.Combine(root.FullName, name))), "Other files removed");
}
finally { root.Delete(recursive: true); }

Console.WriteLine("Passed all 512 uninstall selections and isolated WSL QQ crash file checks.");
