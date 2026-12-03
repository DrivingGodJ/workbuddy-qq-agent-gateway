using System.Text.RegularExpressions;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;

namespace WorkBuddyQQGateway;

public sealed partial class MainWindow
{
    private static readonly string[] Steps =
        ["检测模式", "运行依赖", "WorkBuddy 登录", "虚拟机与容器", "QQ 扫码与 OneBot", "权限与启动"];

    private async Task OpenOnboardingAsync()
    {
        if (dialogOpen || quitting || Root.XamlRoot is null) return;
        var stepIndex = 0;
            var busy = false;
            var workBuddyBlocking = false;
            var closed = false;
            WorkBuddyAuthSection? workBuddyAuth = null;
            var content = new ContentControl { HorizontalContentAlignment = HorizontalAlignment.Stretch };
            var scroll = Scroll(content);
            scroll.Padding = new Thickness(18, 8, 10, 0);
            var list = NavigationPanel(205, scroll);
            list.Width = Math.Clamp(Root.ActualWidth - 90, 440, 790);
            list.Height = Math.Clamp(Root.ActualHeight - 180, 350, 530);
            string[] icons = ["\uE9D9", "\uE7F4", "\uE77B", "\uE7F1", "\uE8C8", "\uE72E"];
            for (int index = 0; index < Steps.Length; index++)
            {
                var entry = NavigationItem($"{index + 1} · {Steps[index]}", index, icons[index]);
                entry.SelectsOnInvoked = false;
                entry.IsTabStop = false;
                list.MenuItems.Add(entry);
            }
            var dialog = CreateDialog("安装向导", list);
            var message = Body("");
            var progressBar = new ProgressBar { Visibility = Visibility.Collapsed };
            AutomationProperties.SetName(progressBar, "安装和下载进度");
            var controls = Row();
            var previous = new Button { Content = "上一步" };
            var next = new Button { Content = "下一步" };
            previous.Click += (_, _) => Navigate(stepIndex - 1);
            next.Click += async (_, _) =>
            {
                if (stepIndex < Steps.Length - 1) { Navigate(stepIndex + 1); return; }
                if (!settings.Configured) { message.Text = "请返回上一步，先保存 QQ 配置。"; return; }
                manuallyStopped = false;
                await RunStepAsync(async () =>
                {
                    await ConnectAsync();
                    if (!runtime.Running) throw new InvalidOperationException(lastConnectError ?? "网关启动失败，请检查运行依赖。");
                    dialog.Hide();
                });
            };
            next.Style = (Style)Application.Current.Resources["AccentButtonStyle"];
            controls.Children.Add(previous);
            controls.Children.Add(next);
            dialog.Closing += (_, args) =>
            {
                if (busy && stepIndex != Steps.Length - 1)
                {
                    args.Cancel = true;
                    return;
                }
                workBuddyAuth?.Dispose();
            };
            var poll = new DispatcherTimer { Interval = TimeSpan.FromSeconds(4) };
            var polling = false;
            poll.Tick += async (_, _) =>
            {
                if (polling || busy || closed || stepIndex != 4 || !runtime.Running) return;
                polling = true;
                try
                {
                    var status = await QqStatusAsync();
                    if (stepIndex == 4 && !busy) message.Text = status;
                }
                catch { }
                finally { polling = false; }
            };

            Task RunStepAsync(Func<Task> operation) => RunStepWithProgressAsync(operation, showProgress: false);
            Task RunSetupAsync(Func<Task> operation) => RunStepWithProgressAsync(operation, showProgress: true);

            void ReportProgress(SetupProgress progress)
            {
                var percent = progress.Percent is { } value ? (int?)Math.Clamp(Math.Round(value), 0, 100) : null;
                var current = percent.HasValue ? $"{progress.Message} · {percent}%" : progress.Message;
                if (message.Text != current) message.Text = current;
                progressBar.IsIndeterminate = !percent.HasValue;
                if (percent.HasValue) progressBar.Value = percent.Value;
            }

            async Task RunStepWithProgressAsync(Func<Task> operation, bool showProgress)
            {
                if (busy) return;
                busy = true;
                next.IsEnabled = previous.IsEnabled = false;
                if (showProgress)
                {
                    ReportProgress(new("正在检查运行环境…"));
                    progressBar.Visibility = Visibility.Visible;
                }
                try { await operation(); }
                catch (Exception error) { message.Text = error.Message; }
                finally
                {
                    progressBar.Visibility = Visibility.Collapsed;
                    progressBar.IsIndeterminate = false;
                    busy = false;
                    next.IsEnabled = !workBuddyBlocking;
                    previous.IsEnabled = !workBuddyBlocking && stepIndex > 0;
                }
            }

            void Navigate(int target)
            {
                if (busy || workBuddyBlocking || target < 0 || target >= Steps.Length) return;
                if (stepIndex == 2 && target != 2)
                {
                    workBuddyAuth?.Dispose();
                    workBuddyAuth = null;
                    workBuddyBlocking = false;
                }
                try { Render(target); }
                catch (Exception error)
                {
                    WindowsDependencySetup.Log(Path.Combine(GatewayRuntime.LogsDirectory, "onboarding.log"), error.ToString());
                    message.Text = $"无法打开「{Steps[target]}」。{error.Message}";
                }
            }

            void Render(int target)
            {
                var page = Page(Steps[target]);
                switch (target)
                {
                    case 0:
                        page.Children.Add(Body(settings.Configured
                            ? "已找到网关配置。"
                            : "尚未配置网关。"));
                        break;
                    case 1:
                        page.Children.Add(BuildNodeSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message));
                        page.Children.Add(BuildWslSetupControls(RunStepAsync, RunSetupAsync, ReportProgress, message));
                        page.Children.Add(BuildWslEngineSetupControls(RunSetupAsync, ReportProgress, message));
                        page.Children.Add(Heading("WorkBuddy SDK 与 CLI"));
                        page.Children.Add(Body("为当前用户准备 Python、WorkBuddy SDK 与图像处理组件。"));
                        page.Children.Add(Button("安装 WorkBuddy SDK 与 CLI", () => RunSetupAsync(async () =>
                        {
                            await GatewayRuntime.PreparePythonAsync(ReportProgress);
                            message.Text = "WorkBuddy SDK 与 CLI 已就绪。";
                        })));
                        break;
                    case 2:
                        workBuddyAuth?.Dispose();
                        workBuddyBlocking = false;
                        var auth = CreateWorkBuddyAuthSection(
                            showHeading: false,
                            onBlockingChanged: blocking =>
                            {
                                if (closed || stepIndex != 2) return;
                                workBuddyBlocking = blocking;
                                previous.IsEnabled = !blocking && !busy && stepIndex > 0;
                                next.IsEnabled = !blocking && !busy;
                            });
                        workBuddyAuth = auth;
                        page.Children.Add(auth.Root);
                        page.Loaded += (_, _) => auth.StartAutoProbe();
                        break;
                    case 3:
                        page.Children.Add(Body($"SnowLuma 将在独立的 WSL 轻量容器引擎（{DesktopSettings.WslDistro}）中运行。"));
                        var mirror = Field("镜像来源", settings.Image, "留空时先用官方源，失败后切换南京大学镜像");
                        page.Children.Add(mirror);
                        page.Children.Add(Row(
                            Button("准备 SnowLuma", () => RunSetupAsync(async () =>
                            {
                                settings.Image = await runtime.PrepareSnowLumaAsync(mirror.Text, ReportProgress);
                                settings.Save();
                                mirror.Text = settings.Image;
                                message.Text = "SnowLuma 容器已准备。";
                            })),
                            Button("启动轻量引擎", () => RunSetupAsync(async () =>
                            {
                                await WslEngineSetup.EnsureRunningAsync(ReportProgress);
                                message.Text = await WslEngineSetup.DetectAsync();
                            }))));
                        break;
                    case 4:
                        page.Children.Add(Body("先同步 OneBot，再扫码。"));
                        var owner = Field("管理员 QQ 号", settings.OwnerQq);
                        var bot = Field("机器人小号 QQ 号", settings.BotQq);
                        owner.IsReadOnly = bot.IsReadOnly = settings.Configured;
                        page.Children.Add(owner);
                        page.Children.Add(bot);
                        page.Children.Add(Button("保存并同步 OneBot 配置", () => RunSetupAsync(async () =>
                        {
                            var adminId = owner.Text.Trim();
                            var botId = bot.Text.Trim();
                            if (!Regex.IsMatch(adminId, "^[1-9][0-9]{4,11}$") || !Regex.IsMatch(botId, "^[1-9][0-9]{4,11}$") || adminId == botId)
                                throw new ArgumentException("请填写两个不同的 5–12 位有效 QQ 号（不能以 0 开头）。");
                            if (string.IsNullOrEmpty(settings.Image)) throw new InvalidOperationException("请返回上一步准备 SnowLuma 容器。");
                            bool wasConfigured = settings.Configured;
                            var previousOwner = settings.OwnerQq;
                            var previousBot = settings.BotQq;
                            settings.OwnerQq = adminId;
                            settings.BotQq = botId;
                            manuallyStopped = false;
                            try
                            {
                                await runtime.StartAsync();
                                await runtime.ConfigureSnowLumaAsync(ReportProgress);
                                settings.Save();
                                owner.IsReadOnly = bot.IsReadOnly = true;
                                message.Text = "OneBot 配置已同步。请打开扫码桌面登录 QQ 小号。";
                            }
                            catch
                            {
                                if (!wasConfigured)
                                {
                                    settings.OwnerQq = previousOwner;
                                    settings.BotQq = previousBot;
                                }
                                throw;
                            }
                        })));
                        page.Children.Add(Row(
                            Button("打开 QQ 扫码桌面 (noVNC)", () => ShowLocalWebAsync(GatewayRuntime.VncUri, "QQ 登录桌面")),
                            Button("重新检测", () => RunStepAsync(async () => { message.Text = await QqStatusAsync(); }))));
                        break;
                    case 5:
                        var start = SettingToggle("登录 Windows 后自启", settings.StartAtLogin);
                        start.Toggled += (_, _) =>
                        {
                            try { SetStartAtLogin(start.IsOn); }
                            catch (Exception error) { message.Text = error.Message; }
                        };
                        page.Children.Add(start);
                        AddCalendarSettings(page);
                        break;
                }
                if (message.Parent is Panel oldMessage) oldMessage.Children.Remove(message);
                if (progressBar.Parent is Panel oldProgress) oldProgress.Children.Remove(progressBar);
                if (controls.Parent is Panel oldControls) oldControls.Children.Remove(controls);
                page.Children.Add(message);
                page.Children.Add(progressBar);
                page.Children.Add(controls);
                content.Content = page;
                stepIndex = target;
                list.SelectedItem = list.MenuItems[stepIndex];
                previous.IsEnabled = !workBuddyBlocking && stepIndex > 0;
                next.IsEnabled = !workBuddyBlocking;
                next.Content = stepIndex < Steps.Length - 1 ? "下一步" : "完成并启动";
                message.Text = "";
                scroll.ChangeView(null, 0, null, disableAnimation: true);
            }

            Render(0);
            poll.Start();
            try { await ShowDialogSafelyAsync(dialog); }
            finally { closed = true; poll.Stop(); workBuddyAuth?.Dispose(); }
    }

    private void SetStartAtLogin(bool enabled)
    {
        using var key = Microsoft.Win32.Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run");
        const string name = "WorkBuddyQQGateway";
        if (enabled) key.SetValue(name, "\"" + Environment.ProcessPath + "\" --background");
        else key.DeleteValue(name, throwOnMissingValue: false);
        settings.StartAtLogin = enabled;
        settings.Save();
    }
}
