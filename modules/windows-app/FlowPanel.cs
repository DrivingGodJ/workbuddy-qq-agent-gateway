using Microsoft.UI.Xaml.Controls;
using Windows.Foundation;

namespace WorkBuddyQQGateway;

internal sealed class FlowPanel : Panel
{
    public double Spacing { get; init; } = 7;

    protected override Size MeasureOverride(Size availableSize)
    {
        double x = 0, y = 0, line = 0, widest = 0;
        foreach (var child in Children)
        {
            child.Measure(new Size(availableSize.Width, double.PositiveInfinity));
            var size = child.DesiredSize;
            if (size.Width == 0 || size.Height == 0) continue;
            if (x != 0 && x + Spacing + size.Width > availableSize.Width)
            {
                widest = Math.Max(widest, x);
                y += line + Spacing;
                x = line = 0;
            }
            x += (x == 0 ? 0 : Spacing) + size.Width;
            line = Math.Max(line, size.Height);
        }
        return new Size(Math.Max(widest, x), y + line);
    }

    protected override Size ArrangeOverride(Size finalSize)
    {
        double x = 0, y = 0, line = 0;
        foreach (var child in Children)
        {
            var size = child.DesiredSize;
            if (size.Width == 0 || size.Height == 0) { child.Arrange(new Rect(x, y, 0, 0)); continue; }
            if (x != 0 && x + Spacing + size.Width > finalSize.Width)
            {
                y += line + Spacing;
                x = line = 0;
            }
            if (x != 0) x += Spacing;
            child.Arrange(new Rect(x, y, Math.Min(size.Width, finalSize.Width), size.Height));
            x += size.Width;
            line = Math.Max(line, size.Height);
        }
        return finalSize;
    }
}
