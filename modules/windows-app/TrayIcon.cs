using System.Runtime.InteropServices;
using Microsoft.UI.Xaml;

namespace WorkBuddyQQGateway;

internal sealed class TrayIcon : IDisposable
{
    private const uint Callback = 0x8000 + 63;
    private readonly nint hwnd;
    private readonly SubclassProc handler;
    private readonly Action show, settings, quit;
    private NotifyIcon data;
    private nint ownedIcon;

    public TrayIcon(Window window, Action show, Action settings, Action quit)
    {
        this.show = show;
        this.settings = settings;
        this.quit = quit;
        hwnd = WinRT.Interop.WindowNative.GetWindowHandle(window);
        handler = OnWindowMessage;
        uint dpi = GetDpiForWindow(hwnd);
        if (dpi == 0) dpi = 96;
        ownedIcon = LoadImage(0, AppBranding.IconPath, 1, GetSystemMetricsForDpi(49, dpi),
            GetSystemMetricsForDpi(50, dpi), 0x10);
        data = new NotifyIcon
        {
            Size = (uint)Marshal.SizeOf<NotifyIcon>(), Window = hwnd, Id = 1,
            Flags = 1 | 2 | 4, CallbackMessage = Callback,
            Icon = ownedIcon != 0 ? ownedIcon : LoadIcon(0, 32512), Tip = "WorkBuddy QQ Gateway"
        };
        if (!SetWindowSubclass(hwnd, handler, 1, 0))
        {
            ReleaseIcon();
            throw new InvalidOperationException("无法初始化托盘菜单");
        }
        if (!ShellNotifyIcon(0, ref data))
        {
            RemoveWindowSubclass(hwnd, handler, 1);
            ReleaseIcon();
            throw new InvalidOperationException("无法添加系统托盘图标");
        }
    }

    private nint OnWindowMessage(nint window, uint message, nuint wparam, nint lparam, nuint id, nuint context)
    {
        if (message != Callback) return DefSubclassProc(window, message, wparam, lparam);
        if (lparam == 0x0203)
        {
            show();
        }
        else if (lparam == 0x0205)
        {
            var popup = CreatePopupMenu();
            if (popup == 0) return 0;
            try
            {
                AppendMenu(popup, 0, 1, "打开主窗口");
                AppendMenu(popup, 0, 2, "设置");
                AppendMenu(popup, 0x800, 0, null);
                AppendMenu(popup, 0, 3, "退出");
                GetCursorPos(out var point);
                SetForegroundWindow(hwnd);
                var selection = TrackPopupMenu(popup, 0x0102, point.X, point.Y, 0, hwnd, 0);
                PostMessage(hwnd, 0, 0, 0);
                switch (selection)
                {
                    case 1: show(); break;
                    case 2: show(); settings(); break;
                    case 3: quit(); break;
                }
            }
            finally { DestroyMenu(popup); }
        }
        return 0;
    }

    public void Dispose()
    {
        ShellNotifyIcon(2, ref data);
        RemoveWindowSubclass(hwnd, handler, 1);
        ReleaseIcon();
    }

    private void ReleaseIcon()
    {
        if (ownedIcon == 0) return;
        DestroyIcon(ownedIcon);
        ownedIcon = 0;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Point { public int X, Y; }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct NotifyIcon
    {
        public uint Size;
        public nint Window;
        public uint Id, Flags, CallbackMessage;
        public nint Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Tip;
        public uint State, StateMask;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string? Info;
        public uint Version;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string? InfoTitle;
        public uint InfoFlags;
        public Guid Guid;
        public nint BalloonIcon;
    }

    private delegate nint SubclassProc(nint hwnd, uint message, nuint wparam, nint lparam, nuint id, nuint data);
    [DllImport("shell32.dll", EntryPoint = "Shell_NotifyIconW")]
    private static extern bool ShellNotifyIcon(uint message, ref NotifyIcon data);
    [DllImport("comctl32.dll")] private static extern bool SetWindowSubclass(nint hwnd, SubclassProc callback, nuint id, nuint data);
    [DllImport("comctl32.dll")] private static extern bool RemoveWindowSubclass(nint hwnd, SubclassProc callback, nuint id);
    [DllImport("comctl32.dll")] private static extern nint DefSubclassProc(nint hwnd, uint message, nuint wparam, nint lparam);
    [DllImport("user32.dll", EntryPoint = "LoadIconW")] private static extern nint LoadIcon(nint instance, nint resource);
    [DllImport("user32.dll", EntryPoint = "LoadImageW", CharSet = CharSet.Unicode)]
    private static extern nint LoadImage(nint instance, string path, uint type, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern bool DestroyIcon(nint icon);
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(nint window);
    [DllImport("user32.dll")] private static extern int GetSystemMetricsForDpi(int index, uint dpi);
    [DllImport("user32.dll")] private static extern nint CreatePopupMenu();
    [DllImport("user32.dll", EntryPoint = "AppendMenuW", CharSet = CharSet.Unicode)]
    private static extern bool AppendMenu(nint menu, uint flags, nuint id, string? text);
    [DllImport("user32.dll")] private static extern uint TrackPopupMenu(nint menu, uint flags, int x, int y, int reserved, nint hwnd, nint rect);
    [DllImport("user32.dll")] private static extern bool DestroyMenu(nint menu);
    [DllImport("user32.dll")] private static extern bool GetCursorPos(out Point point);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern bool PostMessage(nint hwnd, uint msg, nuint wparam, nint lparam);
}
