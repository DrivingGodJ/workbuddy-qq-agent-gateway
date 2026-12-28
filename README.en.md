<p align="right"><a href="README.md">简体中文</a> · <strong>English</strong></p>

<h1 align="center"><img src="docs/assets/hero-banner.svg" alt="WorkBuddy QQ Agent Gateway"></h1>

<p align="center">Manage WorkBuddy in a native desktop app. Bring it into QQ groups and direct messages to join conversations, handle files, and summarize notices.</p>
<p align="center"><a href="https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases/latest"><strong>Download</strong></a> · <a href="docs/GUIDE.en.md">Setup and deployment</a> · <a href="docs/PERSONA_GUIDE.md"><strong>Persona Guide &amp; Spec (ZH)</strong></a> · macOS 14+ (Apple Silicon) · Windows 10/11 (x64)</p>

## Native Windows workspace

The WinUI 3 app includes a three-column conversation workspace, Qzone, stickers, and native settings. Connect iCloud Calendar with your Apple ID and an app-specific password. [Download Windows x64 release](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases/latest) · [Windows setup and build guide](docs/WINDOWS.en.md)

## Native macOS workspace

<a href="docs/screenshots/macos-conversations.png"><img src="docs/screenshots/macos-conversations.png" alt="SwiftUI workspace with groups, DMs, and read-only sources on the left, messages and live output in the middle, and conversation settings on the right"></a>

Switch between groups, DMs, and notification sources in the sidebar. Follow incoming messages and live output in the main window. Use the inspector to change a conversation’s model, reasoning effort, and permissions, or pause replies and stop a running task.

<table>
<tr>
<td width="50%"><a href="docs/screenshots/macos-onboarding.png"><img src="docs/screenshots/macos-onboarding.png" alt="Six-step SwiftUI setup and sign-in wizard"></a><br><strong>Setup assistant</strong> · Check dependencies and sign in to WorkBuddy and QQ.</td>
<td width="50%"><a href="docs/screenshots/macos-settings.png"><img src="docs/screenshots/macos-settings.png" alt="Persona and model controls in the SwiftUI settings window"></a><br><strong>Native settings</strong> · Manage the persona, background-task model, LAN panel, and system permissions.</td>
</tr>
</table>

*Screenshots show the v0.3.0 SwiftUI interface in Chinese with synthetic demo data. Click an image to see it full size.*

## Install

1. Download the Apple Silicon `arm64.pkg` or Windows x64 `win-x64-setup.exe` installer from [GitHub Releases](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases/latest).
2. Open **WorkBuddy QQ Gateway** from Applications. Follow the assistant to prepare the runtime (including built-in SnowLuma mirror pull with automatic fallback) and sign in to WorkBuddy and the bot’s QQ account.
3. Add the groups or DMs you want to connect, and set the model and tool permissions for each conversation.

The assistant can detect and take over an existing deployment. The app supports starting at login, a quiet GitHub update check at launch, and persona import and export. See the [setup and deployment guide](docs/GUIDE.en.md) for installation and migration details.

## What it can do in QQ

| Feature | How it works |
| --- | --- |
| **Handle tasks in groups and DMs** | Each conversation keeps its own context by default. The agent can read merged forwards and images, then send text, files, images, and native QQ stickers. |
| **Keep casual replies short** | The agent defaults to one short sentence or sticker, leads with the answer, and gives details for troubleshooting, notices, or requests for an explanation. The gateway trims each turn and keeps the prompt prefix stable when tools and permissions match to help models reuse cached input. |
| **Understand QQ voice messages** | Group and private voice messages use QQ transcription first. If it fails, the Mac and Windows apps transcribe the recording locally. The agent sees the voice label and a separate transcript. |
| **Route notices to the right conversations** | Subscribe groups or DMs to read-only sources. The gateway batches and summarizes notices, delivers them to each subscriber, and shows delivery progress. |
| **Manage stickers and persona** | Search the sticker collection, edit descriptions, and manage the blacklist. Import or export the shared persona used across conversations. |
| **Enable tools where you need them** | Grant access to Calendar, Reminders, and smart home controls per conversation. Home Assistant, XiaoAI announcements, and Qzone features depend on local configuration and the QQ bridge. |
| **Manage Skills and MCP servers** | [Install extensions once](docs/GUIDE.en.md#extensions), then include or exclude individual chats. Choose OWNER approval or access for everyone. Changes and removals take effect on the next turn. |

<details>
<summary>Open the LAN panel on your phone</summary>

Enable the LAN panel in the Mac app’s settings to view conversation status on a phone connected to the same network. Run <code>npm run demo</code> from the source checkout to try the web panel without QQ sign-in or model calls. See the <a href="docs/GUIDE.en.md">setup and deployment guide</a>.

<p><a href="docs/screenshots/web-lan-mobile.png"><img src="docs/screenshots/web-lan-mobile.png" width="280" alt="Mobile LAN web panel showing group messages and live reply status"></a></p>

</details>

## Documentation

- [Full feature and configuration reference (Chinese)](docs/readme-reference.zh-CN.md) · [Architecture](docs/architecture.png)
- [Permissions and security](SECURITY.md) · [Home Assistant](docs/HOME_ASSISTANT.md) · [Local customization](docs/LOCAL_CUSTOMIZATION.md)
- [Virtual machine deployment](docs/MACOS_VM_DEPLOYMENT.md) · [Report an issue](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/issues)

This project is independently maintained for WorkBuddy. Third-party services and bundled persona material are subject to their own terms. See the [attribution notice](persona/QQ-BRIDGE-NOTICE.txt).
