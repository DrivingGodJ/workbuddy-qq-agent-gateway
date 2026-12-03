using System.Text.Json.Nodes;
using Microsoft.UI;
using Microsoft.UI.Text;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Shapes;
using Windows.UI;

namespace WorkBuddyQQGateway;

internal sealed class ThemeColorBrush(Color light, Color dark)
{
    public SolidColorBrush Brush { get; } = new(light);
    public void Update(bool darkTheme) => Brush.Color = darkTheme ? dark : light;
}

internal static class ConversationPalette
{
    private static ThemeColorBrush Pair(Color light, Color dark) => new(light, dark);
    private static Color Rgb(byte r, byte g, byte b) => Color.FromArgb(255, r, g, b);
    private static Color Rgba(byte a, byte r, byte g, byte b) => Color.FromArgb(a, r, g, b);

    internal static readonly ThemeColorBrush PrimaryText = Pair(Rgb(26, 29, 33), Rgb(243, 244, 246));
    internal static readonly ThemeColorBrush AccentText = Pair(Rgb(0, 95, 184), Rgb(96, 205, 255));
    internal static readonly ThemeColorBrush OutgoingBg = Pair(Rgba(26, 0, 120, 215), Rgba(38, 96, 205, 255));
    internal static readonly ThemeColorBrush OutgoingBorder = Pair(Rgba(90, 0, 120, 215), Rgba(100, 96, 205, 255));
    internal static readonly ThemeColorBrush IncomingBg = Pair(Rgba(14, 16, 24, 40), Rgba(20, 255, 255, 255));
    internal static readonly ThemeColorBrush QuotedBg = Pair(Rgba(22, 16, 24, 40), Rgba(28, 255, 255, 255));
    internal static readonly ThemeColorBrush SubCardBg = Pair(Rgba(210, 255, 255, 255), Rgba(200, 23, 30, 38));
    internal static readonly ThemeColorBrush GreenBg = Pair(Rgba(22, 22, 163, 74), Rgba(30, 74, 222, 128));
    internal static readonly ThemeColorBrush GreenText = Pair(Rgb(21, 128, 61), Rgb(74, 222, 128));
    internal static readonly ThemeColorBrush GreenPillBg = Pair(Rgba(28, 22, 163, 74), Rgba(42, 74, 222, 128));
    internal static readonly ThemeColorBrush BlueText = Pair(Rgb(9, 105, 218), Rgb(96, 165, 250));
    internal static readonly ThemeColorBrush BluePillBg = Pair(Rgba(28, 9, 105, 218), Rgba(42, 96, 165, 250));
    internal static readonly ThemeColorBrush PurpleText = Pair(Rgb(130, 80, 223), Rgb(192, 132, 252));
    internal static readonly ThemeColorBrush PurplePillBg = Pair(Rgba(28, 130, 80, 223), Rgba(42, 192, 132, 252));
    internal static readonly ThemeColorBrush OrangeText = Pair(Rgb(188, 76, 0), Rgb(251, 146, 60));
    internal static readonly ThemeColorBrush OrangePillBg = Pair(Rgba(28, 217, 119, 6), Rgba(42, 251, 146, 60));
    internal static readonly ThemeColorBrush RedText = Pair(Rgb(207, 34, 46), Rgb(248, 113, 113));
    internal static readonly ThemeColorBrush RedBg = Pair(Rgba(20, 207, 34, 46), Rgba(28, 248, 113, 113));
    internal static readonly ThemeColorBrush RedBannerBg = Pair(Rgba(28, 207, 34, 46), Rgba(36, 248, 113, 113));
    internal static readonly ThemeColorBrush RedBorder = Pair(Rgba(90, 207, 34, 46), Rgba(100, 248, 113, 113));
    internal static readonly ThemeColorBrush RedPillBg = Pair(Rgba(28, 207, 34, 46), Rgba(42, 248, 113, 113));
    internal static readonly ThemeColorBrush NeutralPillBg = Pair(Rgba(22, 100, 116, 139), Rgba(34, 148, 163, 184));

    private static readonly ThemeColorBrush[] All =
    [
        PrimaryText, AccentText, OutgoingBg, OutgoingBorder, IncomingBg, QuotedBg, SubCardBg,
        GreenBg, GreenText, GreenPillBg, BlueText, BluePillBg, PurpleText, PurplePillBg,
        OrangeText, OrangePillBg, RedText, RedBg, RedBannerBg, RedBorder, RedPillBg, NeutralPillBg
    ];

    internal static void Apply(bool darkTheme)
    {
        foreach (var item in All) item.Update(darkTheme);
    }
}

public sealed partial class MainWindow
{
    private static Border StatusPill(string text, SolidColorBrush foreground, SolidColorBrush background, string? glyph = null)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4, VerticalAlignment = VerticalAlignment.Center };
        if (!string.IsNullOrEmpty(glyph))
            row.Children.Add(new FontIcon { Glyph = glyph, FontSize = 10, Foreground = foreground, VerticalAlignment = VerticalAlignment.Center });
        row.Children.Add(new TextBlock
        {
            Text = text,
            FontSize = 11,
            FontWeight = FontWeights.SemiBold,
            Foreground = foreground,
            VerticalAlignment = VerticalAlignment.Center
        });
        return new Border
        {
            Child = row,
            Background = background,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(7, 2, 7, 2),
            VerticalAlignment = VerticalAlignment.Center
        };
    }

    private static StackPanel IconLabel(string glyph, string text, SolidColorBrush? foreground = null, double fontSize = 12, Windows.UI.Text.FontWeight? weight = null)
    {
        var row = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
        var brush = foreground ?? WindowPalette.Muted.Brush;
        row.Children.Add(new FontIcon { Glyph = glyph, FontSize = fontSize, Foreground = brush, VerticalAlignment = VerticalAlignment.Center });
        row.Children.Add(new TextBlock
        {
            Text = text,
            FontSize = fontSize,
            FontWeight = weight ?? FontWeights.Normal,
            Foreground = brush,
            TextWrapping = TextWrapping.Wrap,
            VerticalAlignment = VerticalAlignment.Center
        });
        return row;
    }

    private UIElement BuildConversationSidebarRow(Target target, bool isSelected)
    {
        bool replyEnabled = target.Data.On("replyEnabled", true);
        bool canReset = !target.IsRunning && !(target.Kind == "private" && target.Linked);
        bool canDelete = !target.IsRunning && !target.Linked;
        int pendingCount = target.Data.Count("pendingCount");

        var left = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        var titleRow = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 4 };
        titleRow.Children.Add(new TextBlock
        {
            Text = target.Name,
            FontSize = 13.5,
            FontWeight = FontWeights.Medium,
            TextTrimming = TextTrimming.CharacterEllipsis,
            VerticalAlignment = VerticalAlignment.Center
        });
        if (target.Linked)
        {
            var linkIcon = new FontIcon
            {
                Glyph = "\uE71B",
                FontSize = 11,
                Foreground = ConversationPalette.BlueText.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            ToolTipService.SetToolTip(linkIcon, "已绑定共享群上下文");
            titleRow.Children.Add(linkIcon);
        }
        left.Children.Add(titleRow);
        left.Children.Add(new TextBlock
        {
            Text = target.Id,
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush
        });

        var indicators = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 5, VerticalAlignment = VerticalAlignment.Center };
        if (target.IsRunning || target.Busy)
        {
            indicators.Children.Add(new ProgressRing
            {
                Width = 14,
                Height = 14,
                MinWidth = 0,
                MinHeight = 0,
                IsActive = true,
                VerticalAlignment = VerticalAlignment.Center
            });
        }
        if (!replyEnabled)
        {
            var mutedIcon = new FontIcon
            {
                Glyph = "\uE74F",
                FontSize = 12,
                Foreground = WindowPalette.Muted.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            ToolTipService.SetToolTip(mutedIcon, "已静音（禁止回复）");
            indicators.Children.Add(mutedIcon);
        }
        if (pendingCount > 0)
        {
            indicators.Children.Add(new Border
            {
                Child = new TextBlock
                {
                    Text = pendingCount.ToString(),
                    FontSize = 11,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = ConversationPalette.AccentText.Brush
                },
                Background = ConversationPalette.OutgoingBg.Brush,
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(6, 1, 6, 1),
                VerticalAlignment = VerticalAlignment.Center
            });
        }
        if (target.HasAnyConversationError)
        {
            var dot = new Ellipse
            {
                Width = 7,
                Height = 7,
                Fill = ConversationPalette.RedText.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            ToolTipService.SetToolTip(dot, target.PrimaryErrorSummary ?? "发送未完成");
            indicators.Children.Add(dot);
        }

        var mainGrid = new Grid { ColumnSpacing = 6 };
        mainGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        mainGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        mainGrid.Children.Add(left);
        Grid.SetColumn(indicators, 1);
        mainGrid.Children.Add(indicators);

        var mainButton = new Button
        {
            Content = mainGrid,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = new SolidColorBrush(Colors.Transparent),
            BorderThickness = new Thickness(0),
            Padding = new Thickness(8, 6, 6, 6)
        };
        mainButton.Click += (_, _) => SelectTarget(target);

        var removeButton = new Button
        {
            Content = new FontIcon
            {
                Glyph = "\uE74D",
                FontSize = 13,
                Foreground = canDelete ? ConversationPalette.RedText.Brush : WindowPalette.Muted.Brush
            },
            Background = new SolidColorBrush(Colors.Transparent),
            BorderThickness = new Thickness(0),
            Padding = new Thickness(6),
            MinWidth = 28,
            VerticalAlignment = VerticalAlignment.Center,
            IsEnabled = canDelete,
            Visibility = isSelected ? Visibility.Visible : Visibility.Collapsed
        };
        AutomationProperties.SetName(removeButton, "删除会话 " + target.Name);
        ToolTipService.SetToolTip(removeButton, canDelete
            ? "删除会话并清理工作目录与记录"
            : (target.Linked ? "请先解除共享群上下文关联" : "会话运行中，暂不可删除"));
        removeButton.Click += async (_, _) => await RunUiActionAsync(() => DeleteTargetAsync(target));

        var rowGrid = new Grid { ColumnSpacing = 2 };
        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        rowGrid.Children.Add(mainButton);
        Grid.SetColumn(removeButton, 1);
        rowGrid.Children.Add(removeButton);

        var flyout = new MenuFlyout();
        var resetItem = new MenuFlyoutItem
        {
            Text = "新建会话（清空工作区与记录）…",
            Icon = new FontIcon { Glyph = "\uE72C" },
            IsEnabled = canReset
        };
        resetItem.Click += async (_, _) => await RunUiActionAsync(() => ResetTargetAsync(target));
        var toggleItem = new MenuFlyoutItem
        {
            Text = replyEnabled ? "暂停回复当前会话" : "允许回复当前会话",
            Icon = new FontIcon { Glyph = replyEnabled ? "\uE74F" : "\uE767" }
        };
        toggleItem.Click += async (_, _) => await RunUiActionAsync(() => RunWorkspaceActionAsync(target.Route + "/reply-enabled", new { enabled = !replyEnabled }));
        var deleteItem = new MenuFlyoutItem
        {
            Text = "删除网关会话…",
            Icon = new FontIcon { Glyph = "\uE74D" },
            IsEnabled = canDelete
        };
        deleteItem.Click += async (_, _) => await RunUiActionAsync(() => DeleteTargetAsync(target));
        flyout.Items.Add(resetItem);
        flyout.Items.Add(toggleItem);
        flyout.Items.Add(new MenuFlyoutSeparator());
        flyout.Items.Add(deleteItem);

        var container = new Border
        {
            Child = rowGrid,
            CornerRadius = new CornerRadius(7),
            BorderThickness = new Thickness(1),
            Background = isSelected ? WindowPalette.Selected.Brush : new SolidColorBrush(Colors.Transparent),
            BorderBrush = isSelected ? WindowPalette.SelectedStroke.Brush : new SolidColorBrush(Colors.Transparent),
            ContextFlyout = flyout
        };
        container.PointerEntered += (_, _) => removeButton.Visibility = Visibility.Visible;
        container.PointerExited += (_, _) => { if (!isSelected) removeButton.Visibility = Visibility.Collapsed; };
        return container;
    }

    private UIElement BuildSourceSidebarRow(Target source, bool isSelected)
    {
        int subCount = source.Data.Count("subscriptionCount");
        int failedCount = source.Data.Count("failedSubscriberCount");
        int pendingCount = source.Data.Count("pendingSubscriberCount");

        var left = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        left.Children.Add(new TextBlock
        {
            Text = source.Name,
            FontSize = 13.5,
            FontWeight = FontWeights.Medium,
            TextTrimming = TextTrimming.CharacterEllipsis
        });
        left.Children.Add(new TextBlock
        {
            Text = $"只读源 · {subCount} 个订阅",
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush
        });

        var rowGrid = new Grid { ColumnSpacing = 6 };
        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        rowGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        rowGrid.Children.Add(left);

        if (failedCount > 0)
        {
            var dot = new Ellipse
            {
                Width = 7,
                Height = 7,
                Fill = ConversationPalette.RedText.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(dot, 1);
            rowGrid.Children.Add(dot);
        }
        else if (pendingCount > 0)
        {
            var pill = new Border
            {
                Child = new TextBlock
                {
                    Text = pendingCount.ToString(),
                    FontSize = 11,
                    FontWeight = FontWeights.SemiBold,
                    Foreground = ConversationPalette.OrangeText.Brush
                },
                Background = ConversationPalette.OrangePillBg.Brush,
                CornerRadius = new CornerRadius(9),
                Padding = new Thickness(6, 1, 6, 1),
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(pill, 1);
            rowGrid.Children.Add(pill);
        }

        var button = new Button
        {
            Content = rowGrid,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            HorizontalContentAlignment = HorizontalAlignment.Stretch,
            Background = new SolidColorBrush(Colors.Transparent),
            BorderThickness = new Thickness(0),
            Padding = new Thickness(8, 6, 8, 6)
        };
        button.Click += (_, _) => SelectTarget(source);

        return new Border
        {
            Child = button,
            CornerRadius = new CornerRadius(7),
            BorderThickness = new Thickness(1),
            Background = isSelected ? WindowPalette.Selected.Brush : new SolidColorBrush(Colors.Transparent),
            BorderBrush = isSelected ? WindowPalette.SelectedStroke.Brush : new SolidColorBrush(Colors.Transparent)
        };
    }

    private static UIElement BuildLastCompletedReplyCard(string agentName, JsonNode reply)
    {
        var stack = new StackPanel { Spacing = 5 };
        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var label = IconLabel("\uE8BD", $"{agentName} 上一条已发回复", WindowPalette.Muted.Brush, 12, FontWeights.SemiBold);
        header.Children.Add(label);

        var timeText = FirstText(reply.Text("displayTime"), FormatTime(FirstText(reply.Text("sentAt"), reply.Text("completedAt"))));
        var timeBlock = new TextBlock
        {
            Text = timeText,
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(timeBlock, 1);
        header.Children.Add(timeBlock);

        if (reply.On("recalled"))
        {
            var recalledPill = StatusPill("已撤回", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush);
            Grid.SetColumn(recalledPill, 2);
            header.Children.Add(recalledPill);
        }

        stack.Children.Add(header);
        stack.Children.Add(new TextBlock
        {
            Text = reply.Text("text"),
            FontSize = 13.5,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true
        });

        return new Border
        {
            Child = stack,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(11),
            Background = ConversationPalette.GreenBg.Brush
        };
    }

    private static UIElement BuildEmptyTimelineState()
    {
        var stack = new StackPanel
        {
            Spacing = 8,
            HorizontalAlignment = HorizontalAlignment.Center,
            VerticalAlignment = VerticalAlignment.Center,
            Margin = new Thickness(0, 48, 0, 24),
            MaxWidth = 420
        };
        stack.Children.Add(new FontIcon
        {
            Glyph = "\uE715",
            FontSize = 32,
            Foreground = WindowPalette.Muted.Brush,
            HorizontalAlignment = HorizontalAlignment.Center
        });
        stack.Children.Add(new TextBlock
        {
            Text = "当前暂无待处理消息",
            FontSize = 16,
            FontWeight = FontWeights.SemiBold,
            HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center
        });
        stack.Children.Add(new TextBlock
        {
            Text = "新到达的 QQ 消息会实时显示在此处；可在下方以 OWNER 身份直接发送指令。",
            FontSize = 12.5,
            Foreground = WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap,
            HorizontalAlignment = HorizontalAlignment.Center,
            TextAlignment = TextAlignment.Center
        });
        return stack;
    }

    private static UIElement BuildMessageBubbleCard(JsonNode message, string agentName)
    {
        bool isOutgoing = message.Text("direction") == "outgoing" || message.On("isSelf");
        bool isOwner = message.Text("trust") == "OWNER";
        string senderRole = message.Text("senderRole");

        var stack = new StackPanel { Spacing = 6 };

        var header = new Grid { ColumnSpacing = 8 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var leftHeader = new FlowPanel { Spacing = 6 };
        var senderLabel = isOutgoing ? agentName : FirstText(message.Text("senderName"), message.Text("senderId"), "成员");
        var senderBlock = new TextBlock
        {
            Text = senderLabel,
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = isOwner ? ConversationPalette.BlueText.Brush
                : isOutgoing ? ConversationPalette.GreenText.Brush
                : ConversationPalette.PrimaryText.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        leftHeader.Children.Add(senderBlock);

        if (isOwner)
            leftHeader.Children.Add(StatusPill("OWNER", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush));
        else if (senderRole is "owner" or "admin")
            leftHeader.Children.Add(StatusPill(senderRole == "owner" ? "群主" : "管理", ConversationPalette.PurpleText.Brush, ConversationPalette.PurplePillBg.Brush));

        if (message.On("mentionedBot"))
            leftHeader.Children.Add(StatusPill("提及", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush));
        if (message.On("recalled"))
            leftHeader.Children.Add(StatusPill("已撤回", ConversationPalette.RedText.Brush, ConversationPalette.RedPillBg.Brush));

        header.Children.Add(leftHeader);

        var timeBlock = new TextBlock
        {
            Text = FirstText(message.Text("displayTime"), FormatTime(message.Text("timestamp"))),
            FontSize = 11,
            Foreground = WindowPalette.Muted.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        Grid.SetColumn(timeBlock, 1);
        header.Children.Add(timeBlock);
        stack.Children.Add(header);

        if (message.Get("quotedMessage") is JsonObject quoted)
        {
            var quoteStack = new StackPanel { Spacing = 2 };
            quoteStack.Children.Add(new TextBlock
            {
                Text = $"引用 {FirstText(quoted.Text("senderName"), quoted.Text("senderId"), "消息")}：",
                FontSize = 11,
                FontWeight = FontWeights.Medium,
                Foreground = WindowPalette.Muted.Brush
            });
            quoteStack.Children.Add(new TextBlock
            {
                Text = quoted.Text("text"),
                FontSize = 12,
                Foreground = WindowPalette.Muted.Brush,
                MaxLines = 3,
                TextTrimming = TextTrimming.CharacterEllipsis,
                TextWrapping = TextWrapping.Wrap
            });
            stack.Children.Add(new Border
            {
                Child = quoteStack,
                HorizontalAlignment = HorizontalAlignment.Stretch,
                CornerRadius = new CornerRadius(6),
                Padding = new Thickness(7),
                Background = ConversationPalette.QuotedBg.Brush
            });
        }
        else if (!string.IsNullOrWhiteSpace(message.Text("quoteError")))
        {
            stack.Children.Add(new TextBlock
            {
                Text = $"引用：{message.Text("quoteError")}",
                FontSize = 12,
                Foreground = ConversationPalette.OrangeText.Brush,
                TextWrapping = TextWrapping.Wrap
            });
        }

        var bodyText = message.Text("text");
        if (!string.IsNullOrEmpty(bodyText))
        {
            stack.Children.Add(new TextBlock
            {
                Text = bodyText,
                FontSize = 14,
                TextWrapping = TextWrapping.Wrap,
                IsTextSelectionEnabled = true
            });
        }

        var images = message.Get("images").Items().ToArray();
        if (images.Length > 0)
            stack.Children.Add(IconLabel("\uE91B", $"附带 {images.Length} 张图片", WindowPalette.Muted.Brush, 12));

        foreach (var file in message.Get("attachments").Items())
        {
            var fileName = FirstText(file.Text("fileName"), file.Text("name"), "附件");
            var fileStatus = !string.IsNullOrWhiteSpace(file.Text("localPath"))
                ? "已保存"
                : !string.IsNullOrWhiteSpace(file.Text("error"))
                    ? "下载失败"
                    : "未下载";
            stack.Children.Add(IconLabel("\uE8A5", $"{fileName} · {fileStatus}", WindowPalette.Muted.Brush, 12));
        }

        return new Border
        {
            Child = stack,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(11),
            Background = isOutgoing ? ConversationPalette.OutgoingBg.Brush : ConversationPalette.IncomingBg.Brush
        };
    }

    private static UIElement BuildActiveReplyCard(string agentName, JsonNode active, string statusText, out TextBlock statusLabel, out TextBlock bodyText)
    {
        var stack = new StackPanel { Spacing = 6 };
        var header = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        header.Children.Add(new ProgressRing
        {
            Width = 14,
            Height = 14,
            MinWidth = 0,
            MinHeight = 0,
            IsActive = true,
            VerticalAlignment = VerticalAlignment.Center
        });
        statusLabel = new TextBlock
        {
            Text = $"{agentName} · {statusText}",
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = ConversationPalette.AccentText.Brush,
            VerticalAlignment = VerticalAlignment.Center
        };
        header.Children.Add(statusLabel);
        stack.Children.Add(header);

        string text = active.Text("text");
        bool hasText = !string.IsNullOrEmpty(text);
        bodyText = new TextBlock
        {
            Text = hasText ? text : "等待模型返回文本…",
            FontSize = hasText ? 14 : 13,
            Foreground = hasText ? ConversationPalette.PrimaryText.Brush : WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true
        };
        stack.Children.Add(bodyText);

        return new Border
        {
            Child = stack,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(12),
            Background = ConversationPalette.OutgoingBg.Brush,
            BorderBrush = ConversationPalette.OutgoingBorder.Brush,
            BorderThickness = new Thickness(1)
        };
    }

    private static UIElement BuildActivityNoticeCard(string title, string detail)
    {
        var stack = new StackPanel { Spacing = 4 };
        stack.Children.Add(new TextBlock
        {
            Text = title,
            FontSize = 12,
            FontWeight = FontWeights.SemiBold,
            Foreground = ConversationPalette.AccentText.Brush
        });
        stack.Children.Add(new TextBlock
        {
            Text = detail,
            FontSize = 13,
            TextWrapping = TextWrapping.Wrap,
            IsTextSelectionEnabled = true
        });
        return new Border
        {
            Child = stack,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(10),
            Padding = new Thickness(11),
            Background = ConversationPalette.IncomingBg.Brush
        };
    }

    private UIElement BuildConversationFailureCard(Target target, bool isRetryingTarget, bool isRetryDisabled)
    {
        var failedSubs = target.FailedSubscriptions;
        var extraError = target.DeduplicatedConversationError;
        var delivery = target.Data.Get("failedDelivery");
        bool showPerSubRetry = failedSubs.Length > 1 || extraError is not null || delivery is not null;

        string cardTitle = failedSubs.Length > 1
            ? $"消息订阅执行失败（{failedSubs.Length} 项）"
            : failedSubs.Length == 1 ? "消息订阅执行失败"
            : delivery is not null ? "消息发送未完成"
            : "消息处理出错";

        string cardSubtitle = failedSubs.Length > 0
            ? "以下来源群通知汇总未能完成，已暂停自动推送；点击下方按钮即可立即重试。"
            : delivery is not null
            ? "回复内容已生成，但在发送到 QQ 时失败；点击立即重试可重新补发。"
            : "上一轮消息处理发生异常，点击立即重试可重新拉起处理。";

        var rootStack = new StackPanel { Spacing = 12 };

        var headerGrid = new Grid { ColumnSpacing = 10 };
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        headerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        headerGrid.Children.Add(new FontIcon
        {
            Glyph = "\uE7BA",
            FontSize = 18,
            Foreground = ConversationPalette.RedText.Brush,
            VerticalAlignment = VerticalAlignment.Top,
            Margin = new Thickness(0, 2, 0, 0)
        });

        var titleStack = new StackPanel { Spacing = 2 };
        titleStack.Children.Add(new TextBlock { Text = cardTitle, FontSize = 15, FontWeight = FontWeights.SemiBold });
        titleStack.Children.Add(new TextBlock { Text = cardSubtitle, FontSize = 12, Foreground = WindowPalette.Muted.Brush, TextWrapping = TextWrapping.Wrap });
        Grid.SetColumn(titleStack, 1);
        headerGrid.Children.Add(titleStack);

        var badge = StatusPill("需要重试", ConversationPalette.RedText.Brush, ConversationPalette.RedPillBg.Brush, "\uE783");
        badge.VerticalAlignment = VerticalAlignment.Top;
        Grid.SetColumn(badge, 2);
        headerGrid.Children.Add(badge);
        rootStack.Children.Add(headerGrid);

        if (failedSubs.Length > 0)
        {
            var subsList = new StackPanel { Spacing = 8 };
            foreach (var sub in failedSubs)
                subsList.Children.Add(BuildFailedSubscriptionRow(target, sub, showPerSubRetry, isRetryingTarget));
            rootStack.Children.Add(subsList);
        }

        if (extraError is not null)
        {
            var errStack = new StackPanel { Spacing = 4 };
            errStack.Children.Add(IconLabel("\uE8BD", "会话执行报错", WindowPalette.Muted.Brush, 12, FontWeights.SemiBold));
            errStack.Children.Add(new TextBlock
            {
                Text = extraError,
                FontSize = 13,
                Foreground = ConversationPalette.RedText.Brush,
                TextWrapping = TextWrapping.Wrap,
                IsTextSelectionEnabled = true
            });
            rootStack.Children.Add(new Border
            {
                Child = errStack,
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10),
                Background = ConversationPalette.SubCardBg.Brush,
                BorderBrush = ConversationPalette.RedBorder.Brush,
                BorderThickness = new Thickness(1)
            });
        }

        if (delivery is not null)
        {
            var deliveryRow = new FlowPanel { Spacing = 8 };
            deliveryRow.Children.Add(IconLabel("\uE724", "待补发记录", ConversationPalette.OrangeText.Brush, 12, FontWeights.SemiBold));
            var failedAt = delivery.Text("failedAt");
            if (!string.IsNullOrWhiteSpace(failedAt))
            {
                deliveryRow.Children.Add(new TextBlock
                {
                    Text = $"失败时间：{FormatTime(failedAt)}",
                    FontSize = 12,
                    Foreground = WindowPalette.Muted.Brush,
                    VerticalAlignment = VerticalAlignment.Center
                });
            }
            var subIdsCount = delivery.Get("subscriptionIds").Items().Count();
            if (subIdsCount > 0)
                deliveryRow.Children.Add(StatusPill($"关联 {subIdsCount} 个订阅", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush));

            rootStack.Children.Add(new Border
            {
                Child = deliveryRow,
                CornerRadius = new CornerRadius(8),
                Padding = new Thickness(10, 7, 10, 7),
                Background = ConversationPalette.OrangePillBg.Brush
            });
        }

        var footerGrid = new Grid { ColumnSpacing = 10 };
        footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        footerGrid.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        if (!target.Data.On("replyEnabled", true))
        {
            footerGrid.Children.Add(IconLabel("\uE74F", "当前会话已暂停自动回复，如需立即触发请确认已开启「允许回复」",
                ConversationPalette.OrangeText.Brush, 12));
        }

        var retryBtn = new Button
        {
            Content = isRetryingTarget ? "重试中…" : (failedSubs.Length > 1 ? "立即重试全部" : "立即重试"),
            Style = (Style)Application.Current.Resources["AccentButtonStyle"],
            IsEnabled = !isRetryDisabled
        };
        retryBtn.Click += async (_, _) => await RunUiActionAsync(() => RetryTargetAsync(target));
        Grid.SetColumn(retryBtn, 1);
        footerGrid.Children.Add(retryBtn);
        rootStack.Children.Add(footerGrid);

        return new Border
        {
            Child = rootStack,
            HorizontalAlignment = HorizontalAlignment.Stretch,
            CornerRadius = new CornerRadius(12),
            Padding = new Thickness(14),
            Background = ConversationPalette.RedBg.Brush,
            BorderBrush = ConversationPalette.RedBorder.Brush,
            BorderThickness = new Thickness(1.2)
        };
    }

    private UIElement BuildFailedSubscriptionRow(Target target, JsonNode sub, bool showPerSubRetry, bool isRetryingTarget)
    {
        string subId = sub.Text("id");
        bool subEnabled = sub.On("enabled", true);
        bool retryingThis = retrySubscriptions.Contains(subId);
        string sourceName = Target.SubscriptionSourceName(sub);
        int pending = sub.Get("state").Count("pendingCount");
        string errAt = sub.Get("state").Text("lastErrorAt");
        string err = sub.Get("state").Text("lastError").Trim();

        var stack = new StackPanel { Spacing = 6 };
        var topRow = new Grid { ColumnSpacing = 8 };
        topRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        topRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        topRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var leftFlow = new FlowPanel { Spacing = 6 };
        leftFlow.Children.Add(IconLabel("\uEA8F", $"来源群：{sourceName}", ConversationPalette.PrimaryText.Brush, 13, FontWeights.SemiBold));
        if (pending > 0)
            leftFlow.Children.Add(StatusPill($"待汇总 {pending} 条", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush));
        topRow.Children.Add(leftFlow);

        if (!string.IsNullOrWhiteSpace(errAt))
        {
            var errTime = new TextBlock
            {
                Text = FormatTime(errAt),
                FontSize = 11,
                Foreground = WindowPalette.Muted.Brush,
                VerticalAlignment = VerticalAlignment.Center
            };
            Grid.SetColumn(errTime, 1);
            topRow.Children.Add(errTime);
        }

        if (showPerSubRetry)
        {
            var btn = new Button
            {
                Content = retryingThis ? "重试中…" : "重试此订阅",
                IsEnabled = subEnabled && !target.Busy && !isRetryingTarget && !retryingThis
            };
            ToolTipService.SetToolTip(btn, subEnabled ? "重试此消息订阅" : "该订阅已停用，请先启用后再重试");
            btn.Click += async (_, _) => await RunUiActionAsync(() => RetrySubscriptionAsync(sub));
            Grid.SetColumn(btn, 2);
            topRow.Children.Add(btn);
        }

        stack.Children.Add(topRow);
        if (err.Length > 0)
        {
            stack.Children.Add(new TextBlock
            {
                Text = err,
                FontSize = 13,
                Foreground = ConversationPalette.RedText.Brush,
                TextWrapping = TextWrapping.Wrap,
                IsTextSelectionEnabled = true
            });
        }

        return new Border
        {
            Child = stack,
            CornerRadius = new CornerRadius(8),
            Padding = new Thickness(10),
            Background = ConversationPalette.SubCardBg.Brush,
            BorderBrush = ConversationPalette.RedBorder.Brush,
            BorderThickness = new Thickness(1)
        };
    }

    private static void RenderSourceGroupTimeline(StackPanel container, Target source)
    {
        var data = source.Data;
        var root = new StackPanel { Spacing = 16, Padding = new Thickness(4) };

        var header = new Grid { ColumnSpacing = 12 };
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
        header.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

        var titleStack = new StackPanel { Spacing = 4 };
        titleStack.Children.Add(new TextBlock
        {
            Text = FirstText(data.Text("groupName"), "只读通知源 " + source.Id),
            FontSize = 21,
            FontWeight = FontWeights.SemiBold,
            TextWrapping = TextWrapping.Wrap
        });
        titleStack.Children.Add(new TextBlock
        {
            Text = $"群号 {source.Id} · 仅接收消息并汇总给订阅会话，绝不主动在此群发言",
            FontSize = 13,
            Foreground = WindowPalette.Muted.Brush,
            TextWrapping = TextWrapping.Wrap
        });
        header.Children.Add(titleStack);

        var sourcePill = StatusPill("只读通知源", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush, "\uEA8F");
        sourcePill.VerticalAlignment = VerticalAlignment.Center;
        Grid.SetColumn(sourcePill, 1);
        header.Children.Add(sourcePill);
        root.Children.Add(header);

        var progressList = data.Get("subscriberProgress").Items().ToArray();
        var progressGroup = new StackPanel { Spacing = 10 };
        progressGroup.Children.Add(new TextBlock
        {
            Text = $"各订阅目标处理进度 ({progressList.Length})",
            FontSize = 14,
            FontWeight = FontWeights.SemiBold
        });
        if (progressList.Length > 0)
        {
            for (int i = 0; i < progressList.Length; i++)
            {
                var item = progressList[i];
                var row = new Grid { ColumnSpacing = 10, Padding = new Thickness(0, 4, 0, 4) };
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
                row.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var itemLeft = new StackPanel { Spacing = 2 };
                var prefix = item.Text("targetType") == "private" ? "私聊" : "群聊";
                itemLeft.Children.Add(new TextBlock
                {
                    Text = $"{prefix} · {FirstText(item.Text("targetName"), item.Text("targetId"))}",
                    FontSize = 13,
                    FontWeight = FontWeights.Medium
                });

                var err = item.Text("lastError");
                var deadline = item.Text("collectionDeadline");
                if (!string.IsNullOrWhiteSpace(err))
                {
                    itemLeft.Children.Add(new TextBlock
                    {
                        Text = err,
                        FontSize = 12,
                        Foreground = ConversationPalette.RedText.Brush,
                        TextWrapping = TextWrapping.Wrap,
                        IsTextSelectionEnabled = true
                    });
                    var errAt = item.Text("lastErrorAt");
                    if (!string.IsNullOrWhiteSpace(errAt))
                    {
                        itemLeft.Children.Add(new TextBlock
                        {
                            Text = $"失败时间：{FormatTime(errAt)}",
                            FontSize = 11,
                            Foreground = WindowPalette.Muted.Brush
                        });
                    }
                }
                else if (!string.IsNullOrWhiteSpace(deadline))
                {
                    itemLeft.Children.Add(new TextBlock
                    {
                        Text = $"收集截止：{FormatTime(deadline)}",
                        FontSize = 12,
                        Foreground = WindowPalette.Muted.Brush
                    });
                }
                row.Children.Add(itemLeft);

                int pending = item.Count("pendingCount");
                if (pending > 0)
                {
                    var pendingLabel = new TextBlock
                    {
                        Text = $"待汇总 {pending}",
                        FontSize = 12,
                        Foreground = WindowPalette.Muted.Brush,
                        VerticalAlignment = VerticalAlignment.Center
                    };
                    Grid.SetColumn(pendingLabel, 1);
                    row.Children.Add(pendingLabel);
                }

                string rawStatus = item.Text("status");
                var (statusLabel, fg, bg) = SourceStatusDisplay(rawStatus);
                var statusPill = StatusPill(statusLabel, fg, bg);
                Grid.SetColumn(statusPill, 2);
                row.Children.Add(statusPill);

                progressGroup.Children.Add(row);
                if (i < progressList.Length - 1)
                    progressGroup.Children.Add(new Border { Height = 1, Background = WindowPalette.SurfaceStroke.Brush });
            }
        }
        else
        {
            progressGroup.Children.Add(new TextBlock
            {
                Text = "当前暂无启用中的订阅目标。",
                FontSize = 13,
                Foreground = WindowPalette.Muted.Brush
            });
        }
        root.Children.Add(Card(progressGroup));

        var sourceMessages = (data.Get("visibleMessages") ?? data.Get("retainedMessages")).Items().ToArray();
        var msgGroup = new StackPanel { Spacing = 8 };
        msgGroup.Children.Add(new TextBlock
        {
            Text = $"近期来源消息 ({sourceMessages.Length})",
            FontSize = 14,
            FontWeight = FontWeights.SemiBold
        });
        if (sourceMessages.Length > 0)
        {
            foreach (var msg in sourceMessages)
            {
                var cardStack = new StackPanel { Spacing = 3 };
                var msgHeader = new Grid { ColumnSpacing = 8 };
                msgHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
                msgHeader.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

                var leftFlow = new FlowPanel { Spacing = 6 };
                leftFlow.Children.Add(new TextBlock
                {
                    Text = FirstText(msg.Text("senderName"), msg.Text("senderId"), "群成员"),
                    FontSize = 12,
                    FontWeight = FontWeights.SemiBold,
                    VerticalAlignment = VerticalAlignment.Center
                });
                if (msg.On("retainedBySubscription"))
                    leftFlow.Children.Add(StatusPill("待订阅消费", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush));
                msgHeader.Children.Add(leftFlow);

                var msgTime = new TextBlock
                {
                    Text = FirstText(msg.Text("displayTime"), FormatTime(msg.Text("timestamp"))),
                    FontSize = 11,
                    Foreground = WindowPalette.Muted.Brush,
                    VerticalAlignment = VerticalAlignment.Center
                };
                Grid.SetColumn(msgTime, 1);
                msgHeader.Children.Add(msgTime);
                cardStack.Children.Add(msgHeader);

                cardStack.Children.Add(new TextBlock
                {
                    Text = msg.Text("text"),
                    FontSize = 13,
                    TextWrapping = TextWrapping.Wrap,
                    IsTextSelectionEnabled = true
                });

                msgGroup.Children.Add(new Border
                {
                    Child = cardStack,
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    CornerRadius = new CornerRadius(8),
                    Padding = new Thickness(9),
                    Background = ConversationPalette.IncomingBg.Brush
                });
            }
        }
        else
        {
            msgGroup.Children.Add(new TextBlock
            {
                Text = "尚无缓存的来源群消息。",
                FontSize = 13,
                Foreground = WindowPalette.Muted.Brush
            });
        }
        root.Children.Add(Card(msgGroup));

        container.Children.Add(root);
    }

    private static (string Label, SolidColorBrush Fg, SolidColorBrush Bg) SourceStatusDisplay(string raw) => raw switch
    {
        "collecting" => ("收集等待中", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush),
        "queued" => ("排队处理", ConversationPalette.OrangeText.Brush, ConversationPalette.OrangePillBg.Brush),
        "running" => ("正在汇总", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush),
        "sending" => ("正在发送", ConversationPalette.BlueText.Brush, ConversationPalette.BluePillBg.Brush),
        "paused" => ("已暂停", WindowPalette.Muted.Brush, ConversationPalette.NeutralPillBg.Brush),
        "failed" => ("失败", ConversationPalette.RedText.Brush, ConversationPalette.RedPillBg.Brush),
        "complete" or "completed" => ("已完成", ConversationPalette.GreenText.Brush, ConversationPalette.GreenPillBg.Brush),
        _ => (raw.Length > 0 ? raw : "等待通知", WindowPalette.Muted.Brush, ConversationPalette.NeutralPillBg.Brush)
    };
}
