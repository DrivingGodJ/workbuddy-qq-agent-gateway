using System.Text.Json;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private bool calendarAvailable, homeAssistantAvailable, speakerAvailable;
    private bool integrationsChecking;
    private int integrationRevision;
    private DateTimeOffset nextIntegrationCheck;
    private event Action? IntegrationAvailabilityChanged;

    private void SetIntegrationAvailability(bool calendar, bool homeAssistant, bool speaker)
    {
        if (calendarAvailable == calendar && homeAssistantAvailable == homeAssistant && speakerAvailable == speaker) return;
        (calendarAvailable, homeAssistantAvailable, speakerAvailable) = (calendar, homeAssistant, speaker);
        IntegrationAvailabilityChanged?.Invoke();
    }

    private void ClearIntegrationAvailability()
    {
        integrationRevision++;
        nextIntegrationCheck = default;
        SetIntegrationAvailability(false, false, false);
    }

    private static bool IsTrue(JsonElement status, string key) => status.ValueKind == JsonValueKind.Object
        && status.TryGetProperty(key, out var value) && value.ValueKind == JsonValueKind.True;

    private async Task RefreshIntegrationAvailabilityAsync()
    {
        if (quitting || !runtime.Running || integrationsChecking || DateTimeOffset.UtcNow < nextIntegrationCheck) return;
        integrationsChecking = true;
        nextIntegrationCheck = DateTimeOffset.UtcNow.AddMinutes(1);
        int requestedRevision = integrationRevision;
        try
        {
            var status = await runtime.ApiAsync("/api/desktop/integrations");
            var ha = status.GetProperty("homeAssistant");
            if (requestedRevision == integrationRevision && !quitting)
                SetIntegrationAvailability(IsTrue(status, "calendar"), IsTrue(ha, "ready"), IsTrue(ha, "speakerReady"));
        }
        catch (Exception)
        {
            if (requestedRevision == integrationRevision && !quitting) SetIntegrationAvailability(false, false, false);
        }
        finally { integrationsChecking = false; }
    }

    private void CalendarAvailabilityChanged(bool connected)
    {
        integrationRevision++;
        SetIntegrationAvailability(connected, homeAssistantAvailable, speakerAvailable);
    }
}
