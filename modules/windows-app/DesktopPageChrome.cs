using Microsoft.UI;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Windows.Graphics;

namespace WorkBuddyQQGateway;

internal static class DesktopPageChrome
{
    public static void SetContent(Window window, FrameworkElement content, int width, int height)
    {
        var header = new TitleBar { Title = window.Title, IconSource = new ImageIconSource
            { ImageSource = new Microsoft.UI.Xaml.Media.Imaging.BitmapImage(AppBranding.ImageUri) } };
        if (File.Exists(AppBranding.IconPath)) window.AppWindow.SetIcon(AppBranding.IconPath);
        var shell = new Grid();
        shell.Background = WindowPalette.Surface.Brush;
        shell.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        shell.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        Grid.SetRow(content, 1);
        shell.Children.Add(header);
        shell.Children.Add(content);
        window.ExtendsContentIntoTitleBar = true;
        window.Content = shell;
        window.SetTitleBar(header);
        void RefreshTheme()
        {
            bool dark = shell.ActualTheme == ElementTheme.Dark;
            WindowPalette.Apply(dark);
            if (!AppWindowTitleBar.IsCustomizationSupported()) return;
            var captions = window.AppWindow.TitleBar;
            captions.ButtonBackgroundColor = Colors.Transparent;
            captions.ButtonInactiveBackgroundColor = Colors.Transparent;
            captions.ButtonForegroundColor = dark ? Colors.White : Colors.Black;
            captions.ButtonInactiveForegroundColor = dark ? Colors.LightGray : Colors.DimGray;
        }
        shell.ActualThemeChanged += (_, _) => RefreshTheme();
        shell.Loaded += (_, _) =>
        {
            RefreshTheme();
            Resize(window, shell, width, height);
        };
    }

    public static void Resize(Window window, FrameworkElement root, int width, int height)
    {
        double scale = root.XamlRoot.RasterizationScale;
        var screen = DisplayArea.GetFromWindowId(window.AppWindow.Id, DisplayAreaFallback.Nearest).WorkArea;
        window.AppWindow.Resize(new SizeInt32(Math.Min((int)Math.Ceiling(width * scale), screen.Width),
            Math.Min((int)Math.Ceiling(height * scale), screen.Height)));
    }
}

public sealed partial class MainWindow
{
    private static NavigationView NavigationPanel(double width, FrameworkElement content) => new()
    {
        PaneDisplayMode = NavigationViewPaneDisplayMode.Left,
        OpenPaneLength = width,
        IsPaneOpen = true,
        IsPaneToggleButtonVisible = false,
        IsBackButtonVisible = NavigationViewBackButtonVisible.Collapsed,
        IsSettingsVisible = false,
        AlwaysShowHeader = false,
        Content = content
    };

    private static NavigationViewItem NavigationItem(string text, int index, string glyph) => new()
    {
        Content = text,
        Tag = index,
        Icon = new FontIcon { Glyph = glyph }
    };
}
