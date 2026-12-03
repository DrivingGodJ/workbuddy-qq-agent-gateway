using Microsoft.UI;
using Microsoft.UI.Input;
using Microsoft.UI.Windowing;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Media;
using Microsoft.UI.Xaml.Controls.Primitives;
using Microsoft.UI.Xaml.Controls;
using Windows.Foundation;
using Windows.Graphics;
using Windows.UI;

namespace WorkBuddyQQGateway;

internal sealed class WindowPalette(Color light, Color dark)
{
    public SolidColorBrush Brush { get; } = new(light);
    private void Update(bool darkTheme) => Brush.Color = darkTheme ? dark : light;
    private static Color Rgb(uint color) => Color.FromArgb(255, (byte)(color >> 16), (byte)(color >> 8), (byte)color);
    private static WindowPalette Pair(uint light, uint dark) => new(Rgb(light), Rgb(dark));

    internal static readonly WindowPalette Muted = Pair(0x4D5D6D, 0xA4B5C6);
    internal static readonly WindowPalette Surface = Pair(0xFFFFFF, 0x171E26);
    internal static readonly WindowPalette SurfaceStroke = Pair(0xDCE2E8, 0x2E3945);
    internal static readonly WindowPalette Selected = Pair(0xDEEFFA, 0x1D3E52);
    internal static readonly WindowPalette SelectedStroke = Pair(0x9DB9CB, 0x36687F);
    internal static readonly WindowPalette Positive = Pair(0xE1F3E9, 0x183831);
    internal static readonly WindowPalette PositiveText = Pair(0x136044, 0xA0DAB8);
    internal static readonly WindowPalette Warning = Pair(0xFEF3C7, 0x3A2910);
    internal static readonly WindowPalette WarningText = Pair(0xB45309, 0xFBBF24);
    internal static readonly WindowPalette Danger = Pair(0xA82838, 0xFFA8A8);
    internal static readonly WindowPalette StatusGreen = Pair(0x16A34A, 0x4ADE80);
    internal static readonly WindowPalette StatusOrange = Pair(0xD97706, 0xFBBF24);
    internal static readonly WindowPalette StatusRed = Pair(0xDC2626, 0xF87171);
    internal static readonly WindowPalette StatusBlue = Pair(0x2563EB, 0x60A5FA);

    internal static void Apply(bool darkTheme)
    {
        foreach (var palette in new[]
        {
            Muted, Surface, SurfaceStroke, Selected, SelectedStroke,
            Positive, PositiveText, Warning, WarningText, Danger,
            StatusGreen, StatusOrange, StatusRed, StatusBlue
        })
            palette.Update(darkTheme);
    }
}

public sealed partial class MainWindow
{
    private InputNonClientPointerSource? titleBarInput;
    private RectInt32[] titleBarButtonRegions = [];
    private bool titleBarUpdateQueued;

    private void ConfigureWindowChrome()
    {
        if (File.Exists(AppBranding.IconPath)) AppWindow.SetIcon(AppBranding.IconPath);
        BrandLogo.Source = new Microsoft.UI.Xaml.Media.Imaging.BitmapImage(AppBranding.ImageUri);
        ExtendsContentIntoTitleBar = true;
        SetTitleBar(MainTitleBar);
        if (AppWindowTitleBar.IsCustomizationSupported()) AppWindow.TitleBar.PreferredHeightOption = TitleBarHeightOption.Tall;

        Root.Loaded += (_, _) =>
        {
            DesktopPageChrome.Resize(this, Root, 1250, 840);
            RefreshChrome();
        };
        Root.SizeChanged += (_, _) => UpdateCaptionSpace();
        Root.ActualThemeChanged += (_, _) => RefreshChrome();
        TitleCommands.LayoutUpdated += (_, _) => QueueTitleBarInputUpdate();
    }

    private void RefreshChrome()
    {
        bool dark = Root.ActualTheme == ElementTheme.Dark;
        WindowPalette.Apply(dark);
        if (AppWindowTitleBar.IsCustomizationSupported())
        {
            var title = AppWindow.TitleBar;
            title.ButtonBackgroundColor = Colors.Transparent;
            title.ButtonInactiveBackgroundColor = Colors.Transparent;
            title.ButtonForegroundColor = dark ? Colors.White : Colors.Black;
            title.ButtonInactiveForegroundColor = dark ? Colors.LightGray : Colors.DimGray;
            title.ButtonHoverForegroundColor = title.ButtonForegroundColor;
            title.ButtonPressedForegroundColor = title.ButtonForegroundColor;
            title.ButtonHoverBackgroundColor = Color.FromArgb(28, dark ? (byte)255 : (byte)0,
                dark ? (byte)255 : (byte)0, dark ? (byte)255 : (byte)0);
            title.ButtonPressedBackgroundColor = Color.FromArgb(44, dark ? (byte)255 : (byte)0,
                dark ? (byte)255 : (byte)0, dark ? (byte)255 : (byte)0);
        }
        UpdateCaptionSpace();
    }

    private void UpdateCaptionSpace()
    {
        if (Root.XamlRoot is null || !AppWindowTitleBar.IsCustomizationSupported()) return;
        var width = AppWindow.TitleBar.RightInset / Root.XamlRoot.RasterizationScale;
        if (width > 0 && Math.Abs(CaptionButtonsSpace.Width.Value - width) > .2) CaptionButtonsSpace.Width = new GridLength(width);
    }

    private void QueueTitleBarInputUpdate()
    {
        if (titleBarUpdateQueued) return;
        titleBarUpdateQueued = DispatcherQueue.TryEnqueue(() =>
        {
            titleBarUpdateQueued = false;
            UpdateTitleBarInputRegions();
        });
    }

    private void UpdateTitleBarInputRegions()
    {
        if (Root.XamlRoot is null || TitleCommands.ActualWidth <= 0 || TitleCommands.ActualHeight <= 0) return;
        var bounds = BoundsInRoot(TitleCommands);
        double scale = Root.XamlRoot.RasterizationScale;
        var regions = TitleBarControls(TitleCommands)
            .Select(button => ButtonRegion(BoundsInRoot(button), bounds, scale))
            .OfType<RectInt32>()
            .Distinct()
            .ToArray();
        if (regions.SequenceEqual(titleBarButtonRegions)) return;
        titleBarInput ??= InputNonClientPointerSource.GetForWindowId(AppWindow.Id);
        // SetTitleBar handles dragging outside interactive controls.
        titleBarInput.SetRegionRects(NonClientRegionKind.Passthrough, regions);
        titleBarButtonRegions = regions;
    }

    private Rect BoundsInRoot(FrameworkElement element) => element.TransformToVisual(Root)
        .TransformBounds(new Rect(0, 0, element.ActualWidth, element.ActualHeight));

    private static IEnumerable<FrameworkElement> TitleBarControls(DependencyObject element)
    {
        if (element is UIElement input && (input.Visibility == Visibility.Collapsed || !input.IsHitTestVisible)) yield break;
        if (element is (ButtonBase or ToggleSwitch) && element is FrameworkElement control)
        {
            if (control.ActualWidth > 0 && control.ActualHeight > 0) yield return control;
            yield break;
        }
        for (int i = 0; i < VisualTreeHelper.GetChildrenCount(element); i++)
            foreach (var child in TitleBarControls(VisualTreeHelper.GetChild(element, i)))
                yield return child;
    }

    private static RectInt32? ButtonRegion(Rect button, Rect toolbar, double scale)
    {
        double left = Math.Max(button.Left, toolbar.Left);
        double top = Math.Max(button.Top, toolbar.Top);
        double right = Math.Min(button.Right, toolbar.Right);
        double bottom = Math.Min(button.Bottom, toolbar.Bottom);
        if (left >= right || top >= bottom) return null;
        int x = (int)Math.Floor(left * scale);
        int y = (int)Math.Floor(top * scale);
        return new RectInt32(x, y, (int)Math.Ceiling(right * scale) - x, (int)Math.Ceiling(bottom * scale) - y);
    }
}
