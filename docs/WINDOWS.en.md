[简体中文](WINDOWS.zh-CN.md) | **English**

# Windows setup

The Windows desktop app uses native WinUI 3 controls. Conversations use the original three-column arrangement with the list, chat, and inspector. Narrow windows switch between these panes. The conversation retry appears above the composer when a subscription fails. Individual subscriptions have their own retry action. The LAN panel remains available through a phone browser.

The Agent Dispatch switch in the title bar controls dispatch globally. Allow Replies applies to the current conversation. Use the delete icon on the right of a conversation row to remove that conversation. Model lists sync automatically after WorkBuddy sign-in and refresh periodically while the gateway is running.

## Launch

- Use Windows 10 version 2004 or later on x64. A live setup requires Node.js 22 or later, Docker Desktop running Linux containers, and two separate QQ accounts.
- Run `WorkBuddyQQGateway-0.3.9-win-x64-setup.exe` and open the app from Start. For the portable build, extract the full directory and run `WorkBuddyQQGateway.exe`.
- Under Runtime Dependencies, install and detect Node.js LTS, install Docker Desktop and detect its Linux engine, or prepare Python, the WorkBuddy SDK, and the image tools for the current user. The wizard opens the Microsoft Store if the Docker Desktop installer download fails. SDK setup details are recorded in `sdk-setup.log`.
- Downloads start with the official source. Node.js can fall back to npmmirror, Python to Huawei Cloud, and the WorkBuddy SDK and its dependencies to Tsinghua University or Huawei Cloud. SnowLuma defaults to GitHub Container Registry with Nanjing University as a fallback. You can also enter a custom image address.
- The wizard shows the current download or installation stage. Where a download size is available, it shows the current file’s percentage. Docker reports completed layers while pulling SnowLuma.
- Complete authorization in the WorkBuddy sign-in terminal. SnowLuma’s noVNC desktop and admin page open in a separate browser. QQ data persists in dedicated Docker volumes.
- Under Runtime Dependencies, choose Install WorkBuddy SDK and CLI to download the SDK, its bundled CodeBuddy Headless CLI, and the private Python environment into the gateway’s user directory. The Windows installer deploys the desktop app first. The wizard fetches these dependencies during setup.
- On launch, the gateway starts Docker Desktop if needed and starts its existing SnowLuma container when the Linux engine is ready. Closing the window to the tray keeps SnowLuma running. Choose Exit from the tray to stop SnowLuma and then shut down Docker Desktop. Turn on Keep Docker Desktop running after exit under Settings → Service and startup if other containers should keep running.
- The gateway binds to `127.0.0.1:3789` by default. The Docker Desktop callback on port `3791` accepts only authenticated OneBot POST requests. When the LAN panel is enabled, use the local address and separate password shown in Settings.

## Connect iCloud Calendar

1. Create an app-specific password under Sign-In and Security in your Apple Account. Apple requires two-factor authentication. [Apple instructions](https://support.apple.com/en-us/102654)
2. Under Settings → Smart Home and Permissions → iCloud Calendar, enter your Apple ID and app-specific password, then select Connect and Save. Windows DPAPI protects the credentials in the current user’s directory.
3. In the target conversation’s inspector, enable and save iCloud Calendar automation. Authorized conversations can query calendar events and add them to Learning (学习), Clubs (社团), or Events (活动). The Windows iCloud integration covers calendar events.

## Sign in to Home Assistant

Open Settings → Smart home and permissions and enter the Home Assistant base address, username, and password. If your account uses two-step verification, enter the code when prompted. The gateway encrypts and saves a dedicated access credential. The password is used for sign-in only. Conversation permissions and speaker controls become available when the corresponding service is reachable.

## Uninstall

Open the uninstall wizard from Settings → Storage, Logs and Uninstall, or from Windows Installed Apps. By default it removes the SnowLuma container and keeps Docker Desktop, the image, and the volumes. Selecting the SnowLuma image or volumes also selects the container. Deleting volumes clears the bot’s QQ login.

Choosing Uninstall Docker Desktop runs Docker’s official uninstaller and clears local Docker Desktop containers, images, and volumes, including other projects. Runtime data, saved credentials, and the gateway’s private SDK and CLI are separate options. Silent uninstallation retains optional data.

## Build from source

Run these commands from the repository root with the .NET 10 SDK and npm installed.

```powershell
npm ci
dotnet publish modules/windows-app/WorkBuddyQQGateway.csproj -c Release -o dist/WorkBuddyQQGateway-win-x64
.\dist\WorkBuddyQQGateway-win-x64\WorkBuddyQQGateway.exe
```

With Inno Setup 6 installed, run `pwsh -File modules/windows-app/Build-Installer.ps1` to create the `.exe` installer.

Desktop settings, runtime data, and logs are in `%LOCALAPPDATA%\WorkBuddy QQ Gateway`. The Docker container and volumes are separate from the portable application directory.
