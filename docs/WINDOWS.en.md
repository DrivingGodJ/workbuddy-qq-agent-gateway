[简体中文](WINDOWS.zh-CN.md) | **English**

# Windows setup

The Windows desktop app uses native WinUI 3 controls. Conversations use the original three-column arrangement with the list, chat, and inspector. Narrow windows switch between these panes. The conversation retry appears above the composer when a subscription fails. Individual subscriptions have their own retry action. The LAN panel remains available through a phone browser.

The Agent Dispatch switch in the title bar controls dispatch globally. Allow Replies applies to the current conversation. Use the delete icon on the right of a conversation row to remove that conversation. Model lists sync automatically after WorkBuddy sign-in and refresh periodically while the gateway is running.

## Launch

- Use Windows 10 version 2004 or later on x64. A live setup requires Node.js 22 or later, the latest WSL 2 (used by the built-in lightweight container engine `WorkBuddySnowLuma`, with no Docker Desktop required), and two separate QQ accounts.
- Run the Windows installer (`WorkBuddyQQGateway-<version>-win-x64-setup.exe`) and open the app from Start.
- Under Runtime Dependencies in the onboarding wizard, complete these steps in order:
  1. **Node.js**: Install and detect Node.js 22 or later.
  2. **WSL 2 (install/update latest first)**: The wizard detects your WSL and kernel versions automatically; if modern WSL is missing, click Install / Update Latest WSL.
  3. **WSL lightweight container engine (`WorkBuddySnowLuma`)**: Click One-Click Install Lightweight Engine to provision the dedicated minimal WSL 2 engine `WorkBuddySnowLuma` (Alpine + `dockerd`, no Docker Desktop required, low memory footprint, no resident GUI, automatic start/stop, isolated from your other WSL distributions).
  4. **WorkBuddy SDK & CLI**: Choose Install WorkBuddy SDK and CLI to prepare Python, the SDK, and image tools for the current user. SDK setup details are recorded in `sdk-setup.log`.
- Downloads start with the official source. Node.js can fall back to npmmirror, Python to Huawei Cloud, and the WorkBuddy SDK and its dependencies to Tsinghua University or Huawei Cloud. SnowLuma defaults to GitHub Container Registry with Nanjing University as a fallback. You can also enter a custom image address.
- The wizard shows the current download or installation stage. Where a download size is available, it shows the current file’s percentage. SnowLuma pulls report completed image layers.
- Opening the WorkBuddy sign-in terminal for the first time downloads the interactive CLI. The download falls back to Tencent Cloud’s Guangzhou endpoint if needed. Follow the prompts to sign in.
- SnowLuma’s noVNC desktop and admin page open in a separate browser. QQ data persists in dedicated container volumes.
- On launch, the gateway reuses `WorkBuddySnowLuma` and its existing container. Closing the window minimizes to the tray. The two Windows editions use separate WSL distributions. Quitting stops only this edition’s container and idle distribution. If other containers are running in that distribution, the keep-running switch turns on temporarily. Turning it off prompts for confirmation on quit.
- The gateway binds to `127.0.0.1:3789` by default. Container callbacks on port `3791` accept only authenticated OneBot POST requests. When the LAN panel is enabled, use the local address and separate password shown in Settings.

## Connect iCloud Calendar

1. Create an app-specific password under Sign-In and Security in your Apple Account. Apple requires two-factor authentication. [Apple instructions](https://support.apple.com/en-us/102654)
2. Under Settings → Smart Home and Permissions → iCloud Calendar, enter your Apple ID and app-specific password, then select Connect and Save. Windows DPAPI protects the credentials in the current user’s directory.
3. In the target conversation’s inspector, enable and save iCloud Calendar automation. Authorized conversations can query calendar events and add them to Learning (学习), Clubs (社团), or Events (活动). The Windows iCloud integration covers calendar events.

## Sign in to Home Assistant

Open Settings → Smart home and permissions and enter the Home Assistant base address, username, and password. If your account uses two-step verification, enter the code when prompted. The gateway encrypts and saves a dedicated access credential. The password is used for sign-in only. Conversation permissions and speaker controls become available when the corresponding service is reachable.

## Uninstall

Open the uninstall wizard from Settings → Storage, Logs and Uninstall or from Windows Installed Apps. Only the application is removed by default. You can apply the scan recommendations and review each selection before continuing.

- **QQ container, volumes and image** can be selected separately. Removing volumes or the image also removes the container. Keep the volumes to preserve QQ login data for reinstalls. References from other containers protect shared images and volumes.
- **The entire WorkBuddySnowLuma distribution and Docker** is off by default. Selecting it unregisters this instance and removes the virtual disk, containers, volumes and other files.
- **System WSL removal** is off by default and includes the dedicated instance. The wizard protects detected WSL consumers. The scan covers only the current account, so check whether other accounts depend on WSL before removing it.
- Workspace data, account credentials, private gateway dependencies and QQ crash dumps are separate options. Dump filenames do not distinguish the two editions. Silent removal keeps optional data.

## Build from source

Run these commands from the repository root with the .NET 10 SDK and npm installed.

```powershell
npm ci
dotnet publish modules/windows-app/WorkBuddyQQGateway.csproj -c Release -o dist/WorkBuddyQQGateway-win-x64
.\dist\WorkBuddyQQGateway-win-x64\WorkBuddyQQGateway.exe
```

With Inno Setup 6 installed, run `pwsh -File modules/windows-app/Build-Installer.ps1` to create the `.exe` installer.

Desktop settings, runtime data, and logs are in `%LOCALAPPDATA%\WorkBuddy QQ Gateway`. The Docker container and volumes are separate from the application installation directory.
