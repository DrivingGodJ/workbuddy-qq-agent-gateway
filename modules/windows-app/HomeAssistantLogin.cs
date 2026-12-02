using System.Net.Http.Json;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace WorkBuddyQQGateway;

internal sealed record HomeAssistantLoginResult(string? Token, string? MfaFlow);

internal static class HomeAssistantLogin
{
    private static readonly HttpClient http = new(new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    {
        Timeout = TimeSpan.FromSeconds(10)
    };

    public static Uri BaseUri(string address)
    {
        var input = address.Trim();
        if (!input.Contains("://", StringComparison.Ordinal)) input = "http://" + input;
        if (!Uri.TryCreate(input, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")
            || uri.Host.Length == 0 || uri.UserInfo.Length != 0 || uri.Query.Length != 0 || uri.Fragment.Length != 0
            || uri.AbsolutePath != "/")
            throw new ArgumentException("请输入 Home Assistant 的 HTTP 或 HTTPS 根地址。");
        var authority = input[(input.IndexOf("://", StringComparison.Ordinal) + 3)..].Split('/', '?', '#')[0];
        bool explicitPort = authority.LastIndexOf(':') > authority.LastIndexOf(']');
        return new UriBuilder(uri) { Port = uri.Scheme == "http" && !explicitPort ? 8123 : uri.Port }.Uri;
    }

    public static async Task<HomeAssistantLoginResult> SignInAsync(Uri server, string username, string password)
    {
        if (username.Length == 0 || password.Length == 0) throw new ArgumentException("请输入 Home Assistant 账号和密码。");
        var clientId = server.AbsoluteUri;
        var step = await PostAsync(new Uri(server, "auth/login_flow"), new
        {
            client_id = clientId,
            handler = new string?[] { "homeassistant", null },
            redirect_uri = clientId + "?auth_callback=1"
        });
        return await ContinueAsync(server, Value(step, "flow_id"), new { client_id = clientId, username, password });
    }

    public static Task<HomeAssistantLoginResult> VerifyAsync(Uri server, string flowId, string code)
    {
        if (string.IsNullOrWhiteSpace(code)) throw new ArgumentException("请输入 Home Assistant 二步验证码。");
        return ContinueAsync(server, flowId, new { client_id = server.AbsoluteUri, code });
    }

    private static async Task<HomeAssistantLoginResult> ContinueAsync(Uri server, string flowId, object input)
    {
        if (!Regex.IsMatch(flowId, "^[a-zA-Z0-9_-]{1,128}$")) throw new IOException("Home Assistant 未返回有效的登录流程。");
        var step = await PostAsync(new Uri(server, "auth/login_flow/" + flowId), input);
        if (Value(step, "type") == "create_entry" && Value(step, "result") is { Length: > 0 } code)
            return new(await ExchangeAsync(server, code), null);
        if (Value(step, "step_id") == "mfa")
        {
            if (step.TryGetProperty("errors", out var errors) && errors.ValueKind == JsonValueKind.Object && errors.EnumerateObject().Any())
                throw new InvalidOperationException("Home Assistant 二步验证码错误或已过期。");
            var next = Value(step, "flow_id");
            return new(null, next.Length == 0 ? flowId : next);
        }
        throw new InvalidOperationException("Home Assistant 未能登录，请核对账号和密码。");
    }

    private static async Task<string> ExchangeAsync(Uri server, string code)
    {
        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["grant_type"] = "authorization_code", ["code"] = code, ["client_id"] = server.AbsoluteUri
        });
        using var response = await http.PostAsync(new Uri(server, "auth/token"), form);
        if (!response.IsSuccessStatusCode) throw new IOException("Home Assistant 未能换取登录凭证。");
        var result = await response.Content.ReadFromJsonAsync<JsonElement>();
        var temporaryToken = Value(result, "access_token");
        if (temporaryToken.Length == 0) throw new IOException("Home Assistant 未返回登录凭证。");

        using var deadline = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var token = deadline.Token;
        var endpoint = new UriBuilder(new Uri(server, "api/websocket")) { Scheme = server.Scheme == "https" ? "wss" : "ws" };
        using var websocket = new ClientWebSocket();
        using var transport = new HttpMessageInvoker(new SocketsHttpHandler { AllowAutoRedirect = false, UseCookies = false });
        await websocket.ConnectAsync(endpoint.Uri, transport, token);
        if (Value(await ReadFrameAsync(websocket, token), "type") != "auth_required")
            throw new IOException("Home Assistant 未返回登录验证。");
        await SendFrameAsync(websocket, new { type = "auth", access_token = temporaryToken }, token);
        if (Value(await ReadFrameAsync(websocket, token), "type") != "auth_ok")
            throw new IOException("Home Assistant 未接受访问凭证。");
        await SendFrameAsync(websocket, new { id = 1, type = "auth/long_lived_access_token",
            client_name = "WorkBuddy QQ Gateway Windows " + DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmss"), lifespan = 365 }, token);
        var frame = await ReadFrameAsync(websocket, token);
        if (frame.TryGetProperty("id", out var id) && id.TryGetInt32(out var number) && number == 1
            && frame.TryGetProperty("success", out var success) && success.ValueKind == JsonValueKind.True
            && Value(frame, "result") is { Length: > 0 } accessToken) return accessToken;
        throw new IOException("Home Assistant 未能为网关签发长期访问凭证。");
    }

    private static async Task<JsonElement> PostAsync(Uri uri, object body)
    {
        using var response = await http.PostAsJsonAsync(uri, body);
        if (!response.IsSuccessStatusCode) throw new IOException($"Home Assistant 登录请求失败（HTTP {(int)response.StatusCode}）。");
        return await response.Content.ReadFromJsonAsync<JsonElement>();
    }

    private static Task SendFrameAsync(ClientWebSocket websocket, object body, CancellationToken token) =>
        websocket.SendAsync(new ArraySegment<byte>(JsonSerializer.SerializeToUtf8Bytes(body)), WebSocketMessageType.Text, true, token);

    private static async Task<JsonElement> ReadFrameAsync(ClientWebSocket websocket, CancellationToken token)
    {
        using var content = new MemoryStream();
        var buffer = new byte[4096];
        WebSocketReceiveResult frame;
        do
        {
            frame = await websocket.ReceiveAsync(new ArraySegment<byte>(buffer), token);
            if (frame.MessageType != WebSocketMessageType.Text || content.Length + frame.Count > 65536)
                throw new IOException("Home Assistant 返回了无效的登录消息。");
            content.Write(buffer, 0, frame.Count);
        } while (!frame.EndOfMessage);
        return JsonSerializer.Deserialize<JsonElement>(content.ToArray());
    }

    private static string Value(JsonElement data, string field) =>
        data.ValueKind == JsonValueKind.Object && data.TryGetProperty(field, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? "" : "";
}
