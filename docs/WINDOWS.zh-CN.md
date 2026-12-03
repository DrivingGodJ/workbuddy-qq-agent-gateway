**简体中文** | [English](WINDOWS.en.md)

# Windows 版使用指南

Windows 桌面版使用 WinUI 3 原生控件。会话首页沿用左侧列表、中间对话、右侧操作栏。窄窗按列表、聊天和详情切换。订阅失败时可以从输入框上方重试整个会话，也可以在订阅卡片上单独重试。局域网面板仍可通过手机上的浏览器使用。

标题栏的「Agent 派发」控制全局派发，会话标题下的「允许回复」只影响当前会话。会话列表每一行右侧可删除该会话。模型列表会在 WorkBuddy 登录后自动同步，并在网关运行时定期检查更新。

## 启动

- 支持 Windows 10 2004 或更新版本的 x64 系统。实际接入需要 Node.js 22 或以上、最新版 WSL 2（用于运行极简轻量容器引擎 `WorkBuddySnowLuma`，无需安装 Docker Desktop），以及两个不同的 QQ 账号。
- 运行 `WorkBuddyQQGateway-0.3.11-win-x64-setup.exe`，安装后从开始菜单启动。便携版也可解压完整目录并运行 `WorkBuddyQQGateway.exe`。
- 在安装向导的「运行依赖」中按顺序完成以下准备：
  1. **Node.js**：安装并检测 Node.js 22 或以上版本。
  2. **WSL 2（必须先安装最新版）**：向导会自动检测当前 WSL 版本与内核；若未安装新版 WSL，可点击「安装 / 更新最新 WSL」完成更新。
  3. **WSL 轻量容器引擎（`WorkBuddySnowLuma`）**：点击「一键安装轻量引擎」，即可创建本应用专用的极简 WSL 2 容器引擎 `WorkBuddySnowLuma`（基于 Alpine 与 `dockerd`，无需安装 Docker Desktop，低内存占用、无常驻界面、随网关自动启停，且与你的其他 WSL 发行版完全隔离）。
  4. **WorkBuddy SDK 与 CLI**：点击「安装 WorkBuddy SDK 与 CLI」，为当前用户准备 Python、SDK 和图像处理组件。SDK 安装阶段和错误记录在 `sdk-setup.log`。
- 下载优先使用官方源。Node.js 可自动切换到 npmmirror，Python 可切换到华为云，WorkBuddy SDK 及其依赖可切换到清华大学或华为云。SnowLuma 默认先用 GitHub 容器仓库，失败时切换到南京大学镜像。也可在向导里填写自己的镜像地址。
- 下载和安装时，向导会显示当前阶段。能取得下载总量时显示当前文件的百分比，SnowLuma 拉取时显示已完成的镜像层数。
- 首次打开 WorkBuddy 登录终端时，网关会下载交互式 CLI，官方源失败时切换到腾讯云广州节点。按终端提示完成授权。
- SnowLuma 的扫码桌面和管理页在独立浏览器中打开。QQ 数据保存在专用容器数据卷中。
- 打开网关时会自动启动 `WorkBuddySnowLuma` 轻量引擎，引擎就绪后启动已有的 SnowLuma 容器。关闭窗口并收起到托盘时，SnowLuma 会继续运行。从托盘选择「退出」会先停止 SnowLuma，再关闭 `WorkBuddySnowLuma` 实例。在「设置 → 服务与启动」打开「退出后保留 WSL 轻量引擎运行」可保留引擎继续运行；关闭引擎时仅停止 `WorkBuddySnowLuma` 实例，不会影响你的其他 WSL 发行版。
- 网关面板默认绑定 `127.0.0.1:3789`。容器回调使用 `3791` 端口，入口只处理带有效令牌或签名的 OneBot POST。开启局域网面板时，使用设置页中的局域网地址和独立密码。

## 连接 iCloud 日历

1. 在 Apple 账户的「登录与安全」中生成应用专用密码。苹果要求账户开启双重认证。[Apple 使用说明](https://support.apple.com/zh-cn/102654)
2. 在「设置 → 智能家居与权限 → iCloud 日历」填入 Apple ID 和应用专用密码，选择「连接并保存」。凭据由 Windows DPAPI 加密后写入当前用户目录。
3. 在目标会话右侧「参数」打开「iCloud 日历自动化权限」并保存。已授权的会话可以查询日程，并向「学习」「社团」「活动」写入事件。Windows 的 iCloud 集成范围为日历事件。

## 登录 Home Assistant

在「设置 → 智能家居与权限」填写 Home Assistant 的根地址、账号和密码。若账号开启二步验证，按界面提示输入验证码。成功后网关加密保存专用访问凭证，账号密码用于当次登录。会话中的日历、智能家居和小爱播报选项会在对应服务可用后启用。

## 卸载

从「设置 → 存储、日志与卸载」或 Windows「已安装的应用」打开卸载向导，可按需选择以下清理项：

- **删除本应用专用虚拟系统（`WorkBuddySnowLuma`）**（默认勾选）：一次性注销 `WorkBuddySnowLuma` 并删除其虚拟磁盘、镜像、容器与 QQ 登录数据，不会影响你的其他 WSL 发行版。若只是重装并想保留 QQ 登录状态，取消勾选即可。
- **卸载 Windows 的 WSL 组件本身**（默认不勾选）：卸载系统级「适用于 Linux 的 Windows 子系统（WSL）」组件；选中时会连带清理 `WorkBuddySnowLuma`。如果本机还有其他 WSL 发行版（如 Ubuntu）或开发工具依赖 WSL，请勿勾选此项。
- 运行数据、账号凭据、网关专用 SDK 与 CLI 可单独选择清理。静默卸载保留可选数据。

## 从源码构建

在仓库根目录运行，需要 .NET 10 SDK 和 npm。

```powershell
npm ci
dotnet publish modules/windows-app/WorkBuddyQQGateway.csproj -c Release -o dist/WorkBuddyQQGateway-win-x64
.\dist\WorkBuddyQQGateway-win-x64\WorkBuddyQQGateway.exe
```

安装了 Inno Setup 6 时，可运行 `pwsh -File modules/windows-app/Build-Installer.ps1` 生成 `.exe` 安装包。

桌面设置、运行数据和日志位于 `%LOCALAPPDATA%\WorkBuddy QQ Gateway`。容器和卷独立于便携程序目录。
