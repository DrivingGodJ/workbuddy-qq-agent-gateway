using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Storage;
using Windows.Storage.Pickers;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private StackPanel NativePersonaPage()
    {
        var page = Page("人格与模型");
        var persona = gatewayState.Get("persona");
        var nickname = Field("AI 昵称", persona.Text("name"));
        nickname.MaxLength = 16;
        var status = Body("");
        page.Children.Add(Muted("所有群聊、私聊和动态共用一份人格。"));
        page.Children.Add(nickname);
        page.Children.Add(ActionButton("保存昵称", status, async () =>
        {
            var value = nickname.Text.Trim();
            if (value.Length is < 2 or > 16) return "昵称长度须为 2–16 个字符。";
            var ok = await RunWorkspaceActionAsync("/api/qq/persona/name", new { name = value }, status);
            return ok ? "昵称已保存，下轮回复生效。" : status.Text;
        }));
        page.Children.Add(Heading("固定口头禅"));
        page.Children.Add(Muted("填写短句和使用场景。"));
        var fields = new List<(TextBox Text, TextBox When)>();
        var list = new StackPanel { Spacing = 7 };
        void AddRow(JsonNode? entry)
        {
            if (fields.Count >= 20) return;
            var text = Field("短句", entry.Text("text"));
            var when = Field("使用场景", entry.Text("when"));
            var row = new StackPanel { Spacing = 6 };
            var shell = Card(row);
            row.Children.Add(text);
            row.Children.Add(when);
            row.Children.Add(Button("移除", () => { fields.Remove((text, when)); list.Children.Remove(shell); return Task.CompletedTask; }));
            fields.Add((text, when));
            list.Children.Add(shell);
        }
        foreach (var item in persona.Get("catchphrases").Items()) AddRow(item);
        page.Children.Add(list);
        page.Children.Add(InlineActions(Button("添加口头禅", () => { AddRow(null); return Task.CompletedTask; }),
            ActionButton("保存口头禅", status, async () =>
            {
                var ok = await RunWorkspaceActionAsync("/api/qq/persona/catchphrases", new
                {
                    catchphrases = fields.Select(x => new { text = x.Text.Text.Trim(), when = x.When.Text.Trim() })
                        .Where(x => x.text.Length + x.when.Length > 0).ToArray()
                }, status);
                return ok ? "口头禅已保存，下轮回复生效。" : status.Text;
            })));
        var preview = Body(persona.Text("promptPreview", "—"));
        preview.IsTextSelectionEnabled = true;
        page.Children.Add(new Expander { Header = "查看共用人格", Content = preview, HorizontalAlignment = HorizontalAlignment.Stretch });
        page.Children.Add(Heading("导入 / 导出人格文件"));
        var actions = InlineActions();
        var confirmation = new StackPanel { Spacing = 6 };
        page.Children.Add(actions);
        page.Children.Add(confirmation);
        actions.Children.Add(ActionButton("导出人格文件", status, async () =>
        {
            var export = await runtime.ApiAsync("/api/qq/persona/export");
            var picker = new FileSavePicker { SuggestedFileName = $"agent-persona-{DateTime.Now:yyyyMMdd}.laodai-persona" };
            picker.FileTypeChoices.Add("人格文件", [".json"]);
            WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
            var file = await picker.PickSaveFileAsync();
            if (file is null) return "";
            await FileIO.WriteTextAsync(file, export.GetRawText() + "\n");
            return "人格文件已导出。";
        }));
        actions.Children.Add(ActionButton("导入人格文件", status, async () =>
        {
            var picker = new FileOpenPicker();
            picker.FileTypeFilter.Add(".json");
            WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
            var file = await picker.PickSingleFileAsync();
            if (file is null) return "";
            if ((await file.GetBasicPropertiesAsync()).Size > 4 * 1024 * 1024) return "人格文件不能超过 4 MB。";
            var bundle = JsonNode.Parse(await FileIO.ReadTextAsync(file)) as JsonObject ?? throw new InvalidDataException("请选择有效的人格 JSON 文件。");
            var name = FirstText(bundle.Get("ownerStyle").Text("agentName"), bundle.Get("core").Text("name"), "未命名");
            InlineConfirm(confirmation, $"导入「{name}」将覆盖当前人格，下一轮回复生效。", "确认导入", async () =>
            {
                if (await RunWorkspaceActionAsync("/api/qq/persona/import", bundle, status, "人格已导入，请重新打开本页查看。"))
                    preview.Text = gatewayState.Get("persona").Text("promptPreview");
            });
            return "";
        }));
        actions.Children.Add(Button("恢复默认人格", () =>
        {
            InlineConfirm(confirmation, "恢复仓库自带的默认人格模板。", "恢复默认", async () =>
                await RunWorkspaceActionAsync("/api/qq/persona/reset-imported", new { }, status, "已恢复默认人格。"));
            return Task.CompletedTask;
        }));
        page.Children.Add(status);
        page.Children.Add(Heading("临时任务模型"));
        page.Children.Add(Muted("用于新表情识图和表情库筛选，之后启动的临时任务生效。"));
        var models = Picker("共用模型", [], "");
        var note = Muted("");
        BindModelPicker(models, note, gatewayState.Get("qq").Get("stickers").Get("labeling").Text("model", "hy3"));
        page.Children.Add(models);
        page.Children.Add(note);
        var modelStatus = Body("");
        page.Children.Add(ActionButton("保存共用模型", modelStatus, async () =>
        {
            if (Selected(models).Length == 0) return "请先选择模型。";
            var ok = await RunWorkspaceActionAsync("/api/qq/stickers/label-settings", new { model = Selected(models) }, modelStatus);
            return ok ? "已保存共用模型。" : modelStatus.Text;
        }));
        page.Children.Add(modelStatus);
        return page;
    }

    private StackPanel NativeMaintenancePage()
    {
        var page = Page("存储、日志与卸载");
        var status = Body("");
        var policy = Muted("QQ 临时媒体受保留时限和总占用限制，过期队列与日志会自动清理。");
        var sizes = new StackPanel { Spacing = 5 };
        page.Children.Add(Heading("存储与防膨胀清理"));
        page.Children.Add(policy);
        page.Children.Add(sizes);
        void ShowStorage(JsonNode? result)
        {
            sizes.Children.Clear();
            var rules = result.Get("policy");
            if (result is null) return;
            policy.Text = $"临时媒体 {rules.Text("mediaTtlHours", "24")} 小时 / {rules.Text("mediaMaxMb", "200")} MB。" +
                $"空闲队列 {rules.Text("chatQueueTtlHours", "72")} 小时 / {rules.Text("chatQueueMaxPerTarget", "120")} 条。" +
                $"日志上限 {rules.Text("logMaxMb", "5")} MB。";
            foreach (var item in result.Get("categories").Items())
                sizes.Children.Add(Body($"{item.Text("label")} · {Bytes(ReadSize(item, "bytes"))}"));
            sizes.Children.Add(Heading("本地临时缓存合计 · " + Bytes(ReadSize(result, "ephemeralBytes"))));
        }
        async Task<string> LoadStorage()
        {
            ShowStorage(JsonNode.Parse((await runtime.ApiAsync("/api/maintenance/storage")).GetRawText()));
            return "占用统计已更新。";
        }
        page.Children.Add(InlineActions(ActionButton("刷新占用统计", status, LoadStorage),
            ActionButton("立即清理临时缓存", status, async () =>
            {
                var result = JsonNode.Parse((await runtime.ApiAsync("/api/maintenance/storage/cleanup", new { })).GetRawText());
                ShowStorage(result.Get("storage"));
                return $"清理完成 · 处理 {result.Count("removedItems")} 项 · 释放 {Bytes(ReadSize(result, "freedBytes"))}";
            })));
        page.Children.Add(status);
        page.Children.Add(Heading("日志和数据"));
        page.Children.Add(InlineActions(
            Button("打开日志目录", () => { OpenFolder(GatewayRuntime.LogsDirectory); return Task.CompletedTask; }),
            Button("打开数据目录", () => { OpenFolder(DesktopSettings.DataDirectory); return Task.CompletedTask; })));
        page.Children.Add(Heading("卸载"));
        var uninstaller = InstallerIntegration.Uninstaller;
        if (uninstaller is not null)
        {
            page.Children.Add(Body("默认移除 SnowLuma 容器，可另选镜像、专用数据卷、运行数据、加密凭据和专用 SDK。"));
            page.Children.Add(ActionButton("打开卸载向导", status, () =>
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(uninstaller)
                {
                    Arguments = "/NORESTART", UseShellExecute = true
                });
                return Task.FromResult("卸载向导已打开。");
            }));
        }
        else
        {
            page.Children.Add(Body("便携版可在退出后移除应用文件夹。安装版可从这里打开卸载向导。"));
        }
        page.Loaded += async (_, _) =>
        {
            if (!runtime.Running) { status.Text = "请先启动网关。"; return; }
            try { await LoadStorage(); }
            catch (Exception error) { status.Text = error.Message; }
        };
        return page;
    }

    private static double ReadSize(JsonNode? node, string key) => double.TryParse(node.Text(key),
        System.Globalization.CultureInfo.InvariantCulture, out var value) ? value : 0;

    private static void InlineConfirm(StackPanel host, string message, string action, Func<Task> operation)
    {
        host.Children.Clear();
        host.Children.Add(Body(message));
        host.Children.Add(InlineActions(Button(action, async () => { await operation(); host.Children.Clear(); }),
            Button("取消", () => { host.Children.Clear(); return Task.CompletedTask; })));
    }
}
