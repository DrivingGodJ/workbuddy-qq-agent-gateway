using System.Text.Json.Nodes;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Storage.Pickers;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private StackPanel ExtensionsPage(string? focus)
    {
        var page = Page("扩展管理");
        var status = Muted("正在读取扩展…");
        var content = new StackPanel { Spacing = 12 };
        var tabs = Picker("管理方式", [new("skill", "Skills"), new("mcp", "MCP"), new("target", "按会话")],
            focus is null ? "skill" : "target");
        JsonNode? library = null;
        string? selected = focus;
        page.Children.Add(tabs);
        page.Children.Add(status);
        page.Children.Add(content);

        async Task Load(object? command = null)
        {
            content.IsHitTestVisible = tabs.IsEnabled = false;
            try
            {
                status.Text = "正在处理…";
                var response = await runtime.ApiAsync("/api/extensions", command);
                library = JsonNode.Parse(response.GetRawText());
                Render();
                status.Text = command is null ? "全局安装，按会话加载。使用批准由 Agent 结合对话判断。" : "已保存，下一轮对话自动生效。";
            }
            catch (Exception error) { status.Text = error.Message; }
            finally { content.IsHitTestVisible = tabs.IsEnabled = true; }
        }

        void Render()
        {
            content.Children.Clear();
            if (library is null) return;
            var kind = Selected(tabs);
            var items = library.Get("items").Items().ToList();
            var targets = library.Get("targets").Items().ToList();
            if (kind == "target")
            {
                var picker = Picker("选择会话", targets.Select(t => new Choice(t.Text("id"), t.Text("label") + " · " + t.Text("id"))), selected ?? "");
                content.Children.Add(picker);
                picker.SelectionChanged += (_, _) => { selected = Selected(picker); Render(); };
                var id = Selected(picker);
                if (id == "") { content.Children.Add(Muted("暂无会话")); return; }
                if (items.Count == 0) content.Children.Add(Muted("请先在 Skills 或 MCP 中安装扩展。"));
                foreach (var item in items)
                {
                    var scope = item.Text("scope");
                    var ids = item.Get("targets").Items().Select(t => t.ToString()).ToHashSet();
                    var included = scope == "all" || ((scope == "include") == ids.Contains(id));
                    var toggle = SettingToggle(item.Text("kind") + " · " + item.Text("name") + (item.On("enabled") ? "" : "（已停用）"),
                        item.On("enabled") && included);
                    toggle.IsEnabled = item.On("enabled");
                    toggle.Toggled += async (_, _) =>
                    {
                        if (scope == "all") { scope = "exclude"; ids.Clear(); }
                        if (toggle.IsOn == (scope == "include")) ids.Add(id); else ids.Remove(id);
                        await Load(new { action = "save", kind = item.Text("kind"), name = item.Text("name"),
                            revision = item.Text("revision"), enabled = true, approval = item.Text("approval"), scope, targets = ids.ToArray() });
                    };
                    content.Children.Add(toggle);
                }
                return;
            }
            var sources = library.Get("available").Items().Where(x => x.Text("kind") == kind);
            var sourcePicker = Picker("从本机导入", new[] { new Choice("", "自定义来源") }
                .Concat(sources.Select(x => new Choice(x.Text("source"), x.Text("source")))), "");
            var name = Field("扩展名称", "", "可从来源推断");
            var source = Field("安装来源", "", "本机路径、GitHub 地址或 MCP JSON");
            source.AcceptsReturn = true;
            source.TextWrapping = TextWrapping.Wrap;
            source.MaxHeight = 128;
            sourcePicker.SelectionChanged += (_, _) =>
            {
                source.Text = Selected(sourcePicker);
                name.Text = source.Text.Split(':').Last();
            };
            var choose = Button("选取文件…", async () =>
            {
                var picker = new FileOpenPicker();
                foreach (var ext in new[] { ".md", ".json", ".zip" }) picker.FileTypeFilter.Add(ext);
                WinRT.Interop.InitializeWithWindow.Initialize(picker, WinRT.Interop.WindowNative.GetWindowHandle(this));
                var file = await picker.PickSingleFileAsync();
                if (file != null) source.Text = file.Path;
            });
            var install = Button("安装", () => Load(new { action = "install", kind, name = name.Text.Trim(), source = source.Text }));
            var form = new StackPanel { Spacing = 8 };
            form.Children.Add(sourcePicker);
            form.Children.Add(name);
            form.Children.Add(source);
            form.Children.Add(Row(choose, install));
            form.Children.Add(Muted("仅安装可信来源。新装默认仅 OWNER 私聊。更新时先填写来源，再在已安装列表中确认更新。"));
            content.Children.Add(new Expander { Header = "安装或更新扩展", Content = form,
                IsExpanded = !items.Any(i => i.Text("kind") == kind), HorizontalAlignment = HorizontalAlignment.Stretch,
                HorizontalContentAlignment = HorizontalAlignment.Stretch });
            content.Children.Add(Muted(library.Text("root")));
            content.Children.Add(Heading("已安装 · " + items.Count(i => i.Text("kind") == kind)));
            foreach (var item in items.Where(i => i.Text("kind") == kind))
            {
                var itemName = item.Text("name");
                var revision = item.Text("revision");
                var box = new StackPanel { Spacing = 8 };
                var enabled = SettingToggle("全局启用", item.On("enabled"));
                var approval = Picker("使用权限", [new("owner", "仅 OWNER 批准"), new("everyone", "所有人可用")], item.Text("approval"));
                var range = Picker("会话范围", [new("all", "全部会话"), new("include", "仅指定会话"), new("exclude", "屏蔽指定会话")], item.Text("scope"));
                var checks = new StackPanel { Spacing = 4, Visibility = Selected(range) == "all" ? Visibility.Collapsed : Visibility.Visible };
                var ids = item.Get("targets").Items().Select(t => t.ToString()).ToHashSet();
                foreach (var t in targets)
                    checks.Children.Add(new CheckBox { Content = t.Text("label") + " · " + t.Text("id"), Tag = t.Text("id"), IsChecked = ids.Contains(t.Text("id")) });
                range.SelectionChanged += (_, _) =>
                {
                    checks.Visibility = Selected(range) == "all" ? Visibility.Collapsed : Visibility.Visible;
                    foreach (var check in checks.Children.OfType<CheckBox>()) check.IsChecked = false;
                };
                box.Children.Add(Muted(item.Text("detail")));
                box.Children.Add(enabled);
                box.Children.Add(approval);
                box.Children.Add(range);
                box.Children.Add(checks);
                var confirm = new StackPanel { Spacing = 6 };
                var save = Button("保存", () => Load(new { action = "save", kind, name = itemName, revision, enabled = enabled.IsOn,
                    approval = Selected(approval), scope = Selected(range), targets = checks.Children.OfType<CheckBox>()
                        .Where(x => x.IsChecked == true).Select(x => (string)x.Tag).ToArray() }));
                var update = Button("更新…", () =>
                {
                    var input = source.Text;
                    if (string.IsNullOrWhiteSpace(input)) status.Text = "请在上方先填写更新来源。";
                    else InlineConfirm(confirm, $"使用上方来源更新「{itemName}」并保留授权？", "确认更新",
                        () => Load(new { action = "update", kind, name = itemName, revision, source = input }));
                    return Task.CompletedTask;
                });
                var reload = Button("重新加载", () => Load(new { action = "reload", kind, name = itemName, revision }));
                var remove = Button("删除扩展", () =>
                {
                    InlineConfirm(confirm, $"删除「{itemName}」的网关副本和所有会话授权？原始来源将保留。", "确认删除",
                        () => Load(new { action = "remove", kind, name = itemName, revision }));
                    return Task.CompletedTask;
                });
                box.Children.Add(Row(save, update, reload, remove));
                box.Children.Add(confirm);
                content.Children.Add(new Expander { Header = itemName + " · " +
                    (!item.On("enabled") ? "已停用" : item.Text("approval") == "owner" ? "仅 OWNER 批准" : "所有人可用"),
                    Content = box, HorizontalAlignment = HorizontalAlignment.Stretch, HorizontalContentAlignment = HorizontalAlignment.Stretch });
            }
        }
        tabs.SelectionChanged += (_, _) => Render();
        page.Children.Add(Button("刷新列表", () => Load()));
        _ = Load();
        return page;
    }
}
