using System.Security.Cryptography;
using System.Text.Json;

namespace WorkBuddyQQGateway;

internal sealed class DesktopSettings
{
    private static readonly object SaveGate = new();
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
    public bool KeepWslEngineRunningAfterExit { get; set; }
    public bool CheckUpdates { get; set; } = true;
    public bool KeepAwake { get; set; }
    public bool? OnboardingCompleted { get; set; }
    public int OnboardingStep { get; set; }

    public bool Configured => OwnerQq.Length > 0 && BotQq.Length > 0;
    public bool NeedsOnboarding => OnboardingCompleted switch
    {
        true => false,
        false => true,
        null => !Configured
    };
    public const string Container = "workbuddy-qq-snowluma";
    public const string WslDistro = "WorkBuddySnowLuma";
    public const string WslDockerContext = "wsl:WorkBuddySnowLuma";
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
        var bytes = JsonSerializer.SerializeToUtf8Bytes(this);
        try
        {
            var encrypted = ProtectedData.Protect(bytes, null, DataProtectionScope.CurrentUser);
            lock (SaveGate)
            {
                Directory.CreateDirectory(DataDirectory);
                var temporary = Path.Combine(DataDirectory, $"desktop.dpapi.{Environment.ProcessId}.{Guid.NewGuid():N}.tmp");
                try
                {
                    File.WriteAllBytes(temporary, encrypted);
                    File.Move(temporary, SettingsFile, overwrite: true);
                }
                catch
                {
                    try { if (File.Exists(temporary)) File.Delete(temporary); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                    throw;
                }
            }
        }
        finally { CryptographicOperations.ZeroMemory(bytes); }
    }

    private static string NewToken() => Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
}
