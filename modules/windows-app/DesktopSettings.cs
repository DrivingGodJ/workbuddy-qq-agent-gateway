using System.Security.Cryptography;
using System.Text.Json;

namespace WorkBuddyQQGateway;

internal sealed class DesktopSettings
{
    public string OwnerQq { get; set; } = "";
    public string BotQq { get; set; } = "";
    public string HubToken { get; set; } = NewToken();
    public string OneBotToken { get; set; } = NewToken();
    public string VncPassword { get; set; } = NewToken()[..8];
    public string Image { get; set; } = "";
    public string AppleId { get; set; } = "";
    public string ApplePassword { get; set; } = "";
    public string HomeAssistantUrl { get; set; } = "";
    public string HomeAssistantUsername { get; set; } = "";
    public string HomeAssistantToken { get; set; } = "";
    public string HomeAssistantSpeaker { get; set; } = "";
    public string SpeakerLocation { get; set; } = "";
    public bool StartAtLogin { get; set; }
    public bool RunInTray { get; set; } = true;
    public bool KeepDockerDesktopRunningAfterExit { get; set; }
    public bool CheckUpdates { get; set; } = true;
    public bool KeepAwake { get; set; }

    public bool Configured => OwnerQq.Length > 0 && BotQq.Length > 0;
    public const string Container = "workbuddy-qq-snowluma";
    public const string DockerContext = "desktop-linux";
    public static string DataDirectory { get; } = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "WorkBuddy QQ Gateway");
    private static string SettingsFile => Path.Combine(DataDirectory, "desktop.dpapi");

    public static DesktopSettings Load()
    {
        if (!File.Exists(SettingsFile)) return new();
        var bytes = ProtectedData.Unprotect(File.ReadAllBytes(SettingsFile), null, DataProtectionScope.CurrentUser);
        try { return JsonSerializer.Deserialize<DesktopSettings>(bytes) ?? throw new InvalidDataException("桌面配置文件无效"); }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    public void Save()
    {
        Directory.CreateDirectory(DataDirectory);
        var bytes = JsonSerializer.SerializeToUtf8Bytes(this);
        try
        {
            var temporary = SettingsFile + ".new";
            File.WriteAllBytes(temporary, ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser));
            File.Move(temporary, SettingsFile, overwrite: true);
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    private static string NewToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
}
