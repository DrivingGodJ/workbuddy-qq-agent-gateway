namespace WorkBuddyQQGateway;

internal static class AppBranding
{
    public static string IconPath => Path.Combine(AppContext.BaseDirectory, "Assets", "AppIcon.ico");
    public static Uri ImageUri => new(Path.Combine(AppContext.BaseDirectory, "Assets", "AppIcon.png"));
}
