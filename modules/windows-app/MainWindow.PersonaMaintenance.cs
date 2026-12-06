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
        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        var status = Body("");

        page.Children.Add(Heading("人格备份导入与导出"));
        bool isImported = persona.On("isImported");
        var sourceText = Muted($"当前人格来源：{persona.Text("source", "未知")} · {(isImported ? "已导入自定义人格" : "基础配置")}");
        page.Children.Add(sourceText);
        page.Children.Add(Muted("导出的 .laodai-persona.json 文件包含完整人格设定（核心规则、情境示例、昵称与口头禅），更新版本、换机或卸载重装前可随时导出保存。"));

        var confirmation = new StackPanel { Spacing = 6 };
        var preview = Body(persona.Text("promptPreview", "—"));
        preview.IsTextSelectionEnabled = true;
        Button? resetPersonaButton = null;

        var exportButton = ActionButton("导出人格到文件…", status, async () =>
        {
            var export = await runtime.ApiAsync("/api/qq/persona/export");
            var picker = new FileSavePicker { SuggestedFileName = $"agent-persona-{DateTime.Now:yyyyMMdd}.laodai-persona" };
            picker.FileTypeChoices.Add("人格文件", [".json"]);
            WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
            var file = await picker.PickSaveFileAsync();
            if (file is null) return "";
            await FileIO.WriteTextAsync(file, export.GetRawText() + "\n");
            return "人格文件已导出。";
        });
        var importButton = ActionButton("从文件导入人格…", status, async () =>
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
                if (await RunWorkspaceActionAsync("/api/qq/persona/import", bundle, status, "人格已导入，下一轮对话生效。"))
                {
                    var updatedPersona = gatewayState.Get("persona");
                    preview.Text = updatedPersona.Text("promptPreview");
                    sourceText.Text = $"当前人格来源：{updatedPersona.Text("source", "未知")} · {(updatedPersona.On("isImported") ? "已导入自定义人格" : "基础配置")}";
                    if (resetPersonaButton is not null)
                        resetPersonaButton.Visibility = updatedPersona.On("isImported") ? Visibility.Visible : Visibility.Collapsed;
                }
            });
            return "";
        });
        resetPersonaButton = Button("恢复默认人格", () =>
        {
            InlineConfirm(confirmation, "恢复仓库自带的默认人格模板。", "恢复默认", async () =>
            {
                if (await RunWorkspaceActionAsync("/api/qq/persona/reset-imported", new { }, status, "已恢复默认人格。"))
                {
                    var updatedPersona = gatewayState.Get("persona");
                    preview.Text = updatedPersona.Text("promptPreview");
                    sourceText.Text = $"当前人格来源：{updatedPersona.Text("source", "未知")} · {(updatedPersona.On("isImported") ? "已导入自定义人格" : "基础配置")}";
                    resetPersonaButton!.Visibility = updatedPersona.On("isImported") ? Visibility.Visible : Visibility.Collapsed;
                }
            });
            return Task.CompletedTask;
        });
        resetPersonaButton.Visibility = isImported ? Visibility.Visible : Visibility.Collapsed;
        var openPersonaFolderButton = Button("打开人格目录", () =>
        {
            var importedPersona = Path.Combine(GatewayRuntime.RuntimeDirectory, "qq-only-data", "persona");
            var defaultPersona = Path.Combine(AppContext.BaseDirectory, "gateway", "persona");
            TryOpenFolder(Directory.Exists(importedPersona) ? importedPersona : defaultPersona, status);
            return Task.CompletedTask;
        });
        var leftPersonaActions = InlineActions(exportButton, importButton, resetPersonaButton);
        var personaActionRow = new Grid { ColumnSpacing = 8 };
        personaActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        personaActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(leftPersonaActions, 0);
        Grid.SetColumn(openPersonaFolderButton, 1);
        personaActionRow.Children.Add(leftPersonaActions);
        personaActionRow.Children.Add(openPersonaFolderButton);
        page.Children.Add(personaActionRow);
        page.Children.Add(confirmation);

        page.Children.Add(Heading("AI 昵称（所有会话共用）"));
        var nickname = Field("", persona.Text("name"), "2–16 个字符，不含空格和 @");
        nickname.MaxLength = 16;
        var saveNameButton = ActionButton("保存昵称", status, async () =>
        {
            var value = nickname.Text.Trim();
            if (value.Length is < 2 or > 16) return "昵称长度须为 2–16 个字符。";
            var ok = await RunWorkspaceActionAsync("/api/qq/persona/name", new { name = value }, status);
            return ok ? $"AI 昵称已更新为「{value}」。" : status.Text;
        });
        var nameRow = new Grid { ColumnSpacing = 8 };
        nameRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        nameRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(nickname, 0);
        Grid.SetColumn(saveNameButton, 1);
        saveNameButton.VerticalAlignment = VerticalAlignment.Bottom;
        nameRow.Children.Add(nickname);
        nameRow.Children.Add(saveNameButton);
        page.Children.Add(nameRow);

        var fields = new List<(TextBox Text, TextBox When)>();
        var catchphraseHeading = Heading($"固定口头禅 ({fields.Count} / 20)");
        page.Children.Add(catchphraseHeading);
        var list = new StackPanel { Spacing = 7 };
        void UpdateCatchphraseHeading() => catchphraseHeading.Text = $"固定口头禅 ({fields.Count} / 20)";
        void AddRow(JsonNode? entry)
        {
            if (fields.Count >= 20) return;
            var text = Field("短句", entry.Text("text"));
            var when = Field("适用场景", entry.Text("when"));
            var row = new StackPanel { Spacing = 6 };
            var shell = Card(row);
            row.Children.Add(text);
            row.Children.Add(when);
            row.Children.Add(Button("移除", () =>
            {
                fields.Remove((text, when));
                list.Children.Remove(shell);
                UpdateCatchphraseHeading();
                return Task.CompletedTask;
            }));
            fields.Add((text, when));
            list.Children.Add(shell);
            UpdateCatchphraseHeading();
        }
        foreach (var item in persona.Get("catchphrases").Items()) AddRow(item);
        page.Children.Add(list);
        var addCatchphraseButton = Button("添加口头禅", () => { AddRow(null); return Task.CompletedTask; });
        var saveCatchphrasesButton = ActionButton("保存口头禅", status, async () =>
        {
            var ok = await RunWorkspaceActionAsync("/api/qq/persona/catchphrases", new
            {
                catchphrases = fields.Select(x => new { text = x.Text.Text.Trim(), when = x.When.Text.Trim() })
                    .Where(x => x.text.Length + x.when.Length > 0).ToArray()
            }, status);
            return ok ? "固定口头禅已保存，下轮回复生效。" : status.Text;
        });
        saveCatchphrasesButton.Style = accentStyle;
        var catchphraseActionRow = new Grid { ColumnSpacing = 8 };
        catchphraseActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        catchphraseActionRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        addCatchphraseButton.HorizontalAlignment = HorizontalAlignment.Left;
        Grid.SetColumn(addCatchphraseButton, 0);
        Grid.SetColumn(saveCatchphrasesButton, 1);
        catchphraseActionRow.Children.Add(addCatchphraseButton);
        catchphraseActionRow.Children.Add(saveCatchphrasesButton);
        page.Children.Add(catchphraseActionRow);
        page.Children.Add(status);

        page.Children.Add(Heading("临时任务共用模型（表情识图与每日筛选）"));
        var models = Picker("共用模型", [], "");
        var note = Muted("");
        BindModelPicker(models, note, gatewayState.Get("qq").Get("stickers").Get("labeling").Text("model", "hy3"));
        var modelStatus = Body("");
        var refreshModelsButton = ActionButton("刷新模型", modelStatus, async () =>
        {
            if (!runtime.Running) return "请先等待网关启动。";
            await RefreshGatewayModelCatalogAsync();
            return "模型列表已刷新。";
        });
        var saveModelButton = ActionButton("保存共用模型", modelStatus, async () =>
        {
            if (Selected(models).Length == 0) return "请先选择模型。";
            var ok = await RunWorkspaceActionAsync("/api/qq/stickers/label-settings", new { model = Selected(models) }, modelStatus);
            return ok ? "已保存共用模型。" : modelStatus.Text;
        });
        var modelRow = new Grid { ColumnSpacing = 8 };
        modelRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        modelRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        modelRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(models, 0);
        Grid.SetColumn(refreshModelsButton, 1);
        Grid.SetColumn(saveModelButton, 2);
        refreshModelsButton.VerticalAlignment = VerticalAlignment.Bottom;
        saveModelButton.VerticalAlignment = VerticalAlignment.Bottom;
        modelRow.Children.Add(models);
        modelRow.Children.Add(refreshModelsButton);
        modelRow.Children.Add(saveModelButton);
        page.Children.Add(modelRow);
        page.Children.Add(note);
        page.Children.Add(modelStatus);
        page.Children.Add(new Expander { Header = "查看完整共用人格提示词预览", Content = preview, HorizontalAlignment = HorizontalAlignment.Stretch });
        return page;
    }

    private StackPanel NativeMaintenancePage()
    {
        var page = Page("存储、日志与卸载");
        var accentStyle = Application.Current.Resources["AccentButtonStyle"] as Style;
        var status = Body("");
        var policy = Muted("系统每小时自动清理过期 QQ 临时媒体、冗余队列、超限日志与核心转储；会话工作区文件长期保留（单工作区默认上限 2048 MB）。");
        var sizes = new StackPanel { Spacing = 5 };
        var workspaceMaxMbBox = new NumberBox
        {
            Header = "单工作区保存上限（MB）",
            Minimum = 512,
            Maximum = 51200,
            SmallChange = 256,
            LargeChange = 1024,
            Value = 2048,
            SpinButtonPlacementMode = NumberBoxSpinButtonPlacementMode.Inline
        };
        page.Children.Add(Heading("存储防膨胀策略与即时清理"));
        page.Children.Add(policy);
        page.Children.Add(sizes);
        void ShowStorage(JsonNode? result)
        {
            sizes.Children.Clear();
            var rules = result.Get("policy");
            if (result is null) return;
            var mediaTtlHours = rules.Text("mediaTtlHours", "0");
            var mediaMaxMb = rules.Text("mediaMaxMb", "500");
            var mediaRule = int.TryParse(mediaTtlHours, out var parsedTtl) && parsedTtl > 0
                ? $"临时媒体 {parsedTtl} 小时 / {mediaMaxMb} MB。"
                : $"临时媒体按容量上限 {mediaMaxMb} MB 自动淘汰旧缓存。";
            policy.Text = mediaRule +
                $"单工作区上限 {rules.Text("workspaceMaxMb", "2048")} MB。" +
                $"空闲队列 {rules.Text("chatQueueTtlHours", "72")} 小时 / {rules.Text("chatQueueMaxPerTarget", "120")} 条。" +
                $"日志上限 {rules.Text("logMaxMb", "5")} MB。";
            if (int.TryParse(rules.Text("workspaceMaxMb"), out var parsedMb))
                workspaceMaxMbBox.Value = Math.Clamp(parsedMb, 512, 51200);
            foreach (var item in result.Get("categories").Items())
                sizes.Children.Add(Body($"{item.Text("label")} · {Bytes(ReadSize(item, "bytes"))}"));
            sizes.Children.Add(Heading("本地临时缓存合计 · " + Bytes(ReadSize(result, "ephemeralBytes"))));
        }
        async Task<string> LoadStorage()
        {
            ShowStorage(JsonNode.Parse((await runtime.ApiAsync("/api/maintenance/storage")).GetRawText()));
            return "占用统计已更新。";
        }
        var refreshStorageButton = ActionButton("刷新占用", status, LoadStorage);
        var cleanStorageButton = ActionButton("立即清理临时缓存", status, async () =>
        {
            var result = JsonNode.Parse((await runtime.ApiAsync("/api/maintenance/storage/cleanup", new { })).GetRawText());
            ShowStorage(result.Get("storage"));
            return $"清理完成 · 处理 {result.Count("removedItems")} 项 · 释放 {Bytes(ReadSize(result, "freedBytes"))}";
        });
        cleanStorageButton.Style = accentStyle;
        var saveWorkspaceLimitButton = ActionButton("保存工作区上限", status, async () =>
        {
            var raw = workspaceMaxMbBox.Value;
            if (double.IsNaN(raw) || raw < 512 || raw > 51200 || Math.Abs(raw - Math.Round(raw)) > 1e-6)
                return "单工作区保存上限须为 512–51200 MB（0.5–50 GB）之间的整数。";
            var maxMb = (int)Math.Round(raw);
            var result = JsonNode.Parse((await runtime.ApiAsync("/api/maintenance/workspace-limit", new { maxMb })).GetRawText());
            ShowStorage(result.Get("storage"));
            return $"已保存：单工作区上限 {result.Text("maxMb", maxMb.ToString())} MB。";
        });
        var workspaceLimitRow = new Grid { ColumnSpacing = 8 };
        workspaceLimitRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        workspaceLimitRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        Grid.SetColumn(workspaceMaxMbBox, 0);
        Grid.SetColumn(saveWorkspaceLimitButton, 1);
        saveWorkspaceLimitButton.VerticalAlignment = VerticalAlignment.Bottom;
        workspaceLimitRow.Children.Add(workspaceMaxMbBox);
        workspaceLimitRow.Children.Add(saveWorkspaceLimitButton);
        page.Children.Add(workspaceLimitRow);
        page.Children.Add(Muted("单个会话工作区长期保留，最低 512 MB（0.5 GB），默认 2048 MB（2 GB），上限 51200 MB（50 GB）。"));
        page.Children.Add(InlineActions(refreshStorageButton, cleanStorageButton));
        page.Children.Add(status);
        page.Children.Add(Heading("日志和数据"));
        page.Children.Add(InlineActions(
            Button("打开日志目录", () => { TryOpenFolder(GatewayRuntime.LogsDirectory, status); return Task.CompletedTask; }),
            Button("打开数据目录", () => { TryOpenFolder(DesktopSettings.DataDirectory, status); return Task.CompletedTask; })));
        page.Children.Add(Heading("彻底卸载与空间回收"));
        var uninstaller = InstallerIntegration.Uninstaller;
        page.Children.Add(Muted("如果你以后不再使用本软件，强烈建议使用内置彻底卸载向导：除删除程序与运行数据外，还可一并移除专用的 WorkBuddySnowLuma 轻量虚拟系统并回收磁盘空间。"));
        var uninstallButton = ActionButton("打开彻底卸载向导…", status, () =>
        {
            if (uninstaller is null) return Task.FromResult("当前为免安装运行方式，请从安装包安装后使用彻底卸载向导。");
            System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(uninstaller)
            {
                Arguments = "/NORESTART", UseShellExecute = true
            });
            return Task.FromResult("彻底卸载向导已打开。");
        });
        uninstallButton.Style = accentStyle;
        uninstallButton.IsEnabled = uninstaller is not null;
        page.Children.Add(uninstallButton);
        page.Loaded += async (_, _) =>
        {
            if (!runtime.Running) { status.Text = "等待网关启动后可读取存储占用。"; return; }
            try { await LoadStorage(); }
            catch (Exception error) { status.Text = error.Message; }
        };
        return page;
    }

    private static double ReadSize(JsonNode? node, string key) => double.TryParse(node.Text(key),
        System.Globalization.CultureInfo.InvariantCulture, out var value) ? value : 0;

    private void InlineConfirm(StackPanel host, string message, string action, Func<Task> operation)
    {
        host.Children.Clear();
        host.Children.Add(Body(message));
        host.Children.Add(InlineActions(Button(action, async () => { try { await operation(); } finally { host.Children.Clear(); } }),
            Button("取消", () => { host.Children.Clear(); return Task.CompletedTask; })));
    }
}
