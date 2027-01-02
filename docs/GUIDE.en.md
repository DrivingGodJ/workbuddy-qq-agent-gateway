[简体中文](GUIDE.zh-CN.md) | **English**

# Usage, Configuration and Development

[Back to the project](../README.en.md)

## Quick start

Try the local demo without QQ or model access. Requires Node.js **20.6+**:

```bash
git clone https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway.git
cd workbuddy-qq-agent-gateway
npm run demo
```

Open `http://127.0.0.1:3790/client.html`. It uses the real frontend and synthetic state, rejects mutation requests and never reads a real gateway, Keychain or messages. README screenshots also use demo data.

Live deployment requires **macOS, Python 3.10+**, an authenticated WorkBuddy / CodeBuddy CLI and a separately installed/authenticated SnowLuma or compatible OneBot bridge. Model use consumes your own allowance. Generic OneBot bridges may lack extension APIs. Container file sending/recovery also needs Docker, Colima and an existing SnowLuma container.

```bash
bash modules/workbuddy-agent/setup.sh
cp config/qq-only.env.example config/qq-only.env
mkdir -p runtime/qq-only-data
cp config/settings.example.json runtime/qq-only-data/settings.json
```

Then follow the detailed deployment reference to configure distinct owner/bot QQ IDs, tokens, callbacks and allowlists before starting. Run `npm ci` for a source installation. The minimum Python SDK version is in [requirements.txt](../modules/workbuddy-agent/requirements.txt). Do not expose an unprotected console to the internet.

## Running both editions, quitting and uninstalling

Both editions share the `snowluma` VM. Closing the window leaves the app in the menu bar. ⌘Q stops this gateway and its QQ container. While the other edition runs, the keep-running switch turns on temporarily. Turn it off to review affected services and confirm shutdown on quit. By default, the last gateway stops the idle VM. A manual keep-running preference persists.

Use a different QQ bot account for each edition. Each app can be installed and removed independently. The uninstall wizard can remove just the app, preserving QQ volumes, workspaces and credentials. Deleting the entire VM clears all its data. Removal is blocked if the other app or its support data is found. The separate CodeBuddy CLI cleanup option removes personal login data and local sessions across all projects.

When CodeBuddy CLI supports native `--resume-create-missing`, the next turn can recreate a deleted session using the same ID and workspace. Deleted conversation history cannot be restored.

## Usage

Add allowed groups or private contacts in the console and configure each session. In Agent mode, read-only, workspace write and full access are different execution permissions. Full access can let trusted members operate the whole computer through the Agent. Calendar/Reminder access and Qzone automation default to off; enabling Calendar/Reminders grants querying and adding items on every ordinary chat turn, not only notification turns. Each tool call checks the current session switch. Qzone publishing is restricted to OWNER authorization.

Linking a private chat to a group shares model memory and workspace, so private content may influence later group answers. Unlinking does not erase content already in the group thread. Use only among mutually trusted channels. Reading linked messages does not inherit another channel's permissions.

Source groups, websites, image text, quotes and forwards cannot change permissions or destinations. Private environments, runtime state, messages, session mappings, real identities and login data stay out of the repository. See the [context/permissions reference (Chinese)](../docs/readme-reference.zh-CN.md) and [local customization guide](../docs/LOCAL_CUSTOMIZATION.md).

## Two-minute follow-up

Once a group or private chat is active, each new message in that chat resets the timer. If someone speaks 110 seconds later, the gateway waits another 120 seconds from that message, even without a new @mention or a reply from the model. A reply sent by the bot also resets the timer. Duplicate delivery receipts do not.

After two quiet minutes, normal triggers apply again. Waiting uses no model calls. New messages can keep a busy group active and increase model usage. Stop the conversation or disable replies to end the wait early.

## QQ voice transcription

In managed groups and private chats, the gateway first uses a transcript supplied with the message. If none is available, it calls `fetch_ptt_text` on the QQ bridge with the original message ID. On an error, timeout or empty result, it locally transcribes cached QQ SILK recordings, often named `.amr`. Regular audio uploads remain file attachments.

The Mac and Windows installers bundle [SenseVoiceSmall](https://github.com/FunAudioLLM/SenseVoice) from Alibaba’s FunASR team, converted to INT8 by the sherpa-onnx team. The fallback runs offline without an extra key or separate installation. No recording is sent to another speech service. The transcript goes to the configured agent with the conversation. For source installations, run `npm run prepare:voice` once after `npm ci` to download, verify and test the model using curl and tar. [Model and third-party licenses](voice-licenses/NOTICE.txt)

The agent receives a voice label and a separate machine transcript. Local results carry an extra source label. Confirm ambiguous names, homophones, numbers and times before important actions. The gateway never posts a separate transcript to QQ or treats it as a typed control command. Group wake rules remain unchanged.

Local recognition processes cached clips up to 90 seconds and 2 MiB each. An expired, oversized or unsupported clip, or a second failure, produces a transcription failure label. Existing attachment permissions and retention rules still apply.

## Updating the Agent SDK

Fresh installations request the latest stable CodeBuddy Agent SDK compatible with the Python version and platform. Windows can fall back to the verified version in its bundled manifest. Startup preserves an existing installation.

In either desktop app, open **Settings → Accounts and login → WorkBuddy Agent SDK**. **Check for updates** compares the selected version with the latest available build. **Update now** downloads a wheel from PyPI, checks its SHA-256 digest and validates imports in a separate directory. A failed check leaves the previous selection intact. **Restore initial version** selects the original SDK in the gateway virtual environment. Restart the gateway when idle to apply either change. The standalone login CLI and desktop app remain unchanged.

## Extensions

Open **Settings → Extensions** on macOS, Windows or the web console. Calendar, Reminders, home automation, QQ and Qzone retain their own controls. Import any additional WorkBuddy desktop extensions you want the gateway to use.

1. Choose **Skills** or **MCP**. Import from local WorkBuddy or CodeBuddy, enter an absolute path on the gateway host, select a ZIP path, or provide a public GitHub repository or `tree` URL. Skills require a directory containing `SKILL.md`. For MCP, use `mcp.json` or paste a server definition. Specify a name when the file lists multiple servers. The gateway copies the configuration only. Use absolute paths and make sure commands, dependencies and sign-in are available on the host.
2. New extensions default to the OWNER private chat with OWNER approval. Choose all chats, include selected chats or exclude selected chats. The **By chat** tab lets you toggle extensions for one group or contact. Linked chats use the actual channel of each turn.
3. Choose **OWNER approval** or **Everyone** for each item. The Agent considers whether the OWNER requested or approved this use across relevant turns. Everyone lets any member of an assigned chat request use. Both settings are prompt instructions and cannot guarantee enforcement.
4. Installation, updates, reloads, disabling, policy changes and deletion take effect on the next ordinary chat turn. No conversation reset is required. Updates retain grants. Confirming deletion removes the gateway copy and grants, preserving the original source. Completed actions remain in effect. Automatic subscriptions, scheduled jobs and temporary background tasks omit extra extensions.

| Local permission | Assigned extensions |
| --- | --- |
| Read only | The Agent can read Skills and sees MCP tools directly. Instructions limit use to queries. |
| Workspace write | The Agent can read Skills and discover MCP tools on demand. Built-in local writes stay in the workspace. |
| Full access | The Agent can read Skills and discover MCP tools on demand. Local tools can operate the entire computer. |

**Install trusted extensions only.** MCP servers act with their own process or account permissions. Local file limits cannot constrain these services. Limit write-capable servers to trusted channels. Protect the management console, which can install executable commands, and local configuration files that may contain credentials.

The agent can use `list_extensions` and `manage_extensions` in groups and linked or independent private chats, including follow-ups, subscription and scheduled turns. It infers OWNER authorization across turns and can make mistakes. By default new extensions are assigned only to the OWNER private chat, starting next turn. The Agent uses `read_extension_skill` to read assigned materials. The gateway manages `skills/<name>/SKILL.md`, `mcp/<name>/server.json` and `permissions.json`. Keep secrets out of QQ.

- macOS defaults to `~/Library/Application Support/WorkBuddyQQGateway/extensions`.
- Windows defaults to `%LOCALAPPDATA%\WorkBuddy QQ Gateway\extensions`.
- Source deployments default to `runtime/extensions`. When `WORKBUDDY_QQ_RUNTIME_DIR` is set, the extensions directory sits next to that runtime directory. The console displays the actual location.

## Development and checks

```bash
npm test
bash modules/workbuddy-agent/setup.sh
modules/workbuddy-agent/.venv/bin/python test/workbuddy-bridge-recovery.test.py
modules/workbuddy-agent/.venv/bin/python test/workbuddy-image-preview.test.py
npm run audit:public
```

Tests use synthetic identities and temporary directories without real QQ or publication. Linux CI covers portable logic only, not full Linux deployment. Verify real QQ, Apple applications and CLI integrations in your own macOS environment.

Ordinary replies time out after 3 continuous minutes without progress; compression has a separate absolute 6-minute limit. One recovery is allowed only with confirmed cleanup, available auditing and no potential side effects. Sending, writing files, home control or uncertain outcomes prevent automatic replay. QQ API changes, risk controls and uploads depend on the bridge. Unavailable Qzone APIs are not fabricated, and sent content cannot be guaranteed retractable.

## Documentation and support

- [Detailed features, setup, permissions and limits (Chinese)](../docs/readme-reference.zh-CN.md)
- [Home Assistant](../docs/HOME_ASSISTANT.md) · [Local customization](../docs/LOCAL_CUSTOMIZATION.md)
- [Releases](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases) · [Report an issue](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/issues)

## Notes

This repository is maintained independently for WorkBuddy QQ Agent Gateway and does not bundle third-party licenses, model quotas, or private data. Third-party dependencies and persona templates carry their own applicable terms (see [persona/QQ-BRIDGE-NOTICE.txt](../persona/QQ-BRIDGE-NOTICE.txt)).
