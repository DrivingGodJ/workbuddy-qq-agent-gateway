**简体中文** | [English](GUIDE.en.md)

# 使用、配置与开发指南

[返回作品展示](../README.md)

## 快速开始

先体验不连接 QQ、也不调用模型的本地演示。需要 Node.js **20.6+**：

```bash
git clone https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway.git
cd workbuddy-qq-agent-gateway
npm run demo
```

打开 `http://127.0.0.1:3790/client.html`。演示使用真实前端和合成状态，拒绝修改请求，不读取真实网关、钥匙串和消息。README 截图也来自演示数据。

真实部署需要 **macOS、Python 3.10+**、已登录的 WorkBuddy / CodeBuddy CLI，以及单独安装登录的 SnowLuma 或兼容 OneBot QQ 桥。模型调用使用自己的额度；普通 OneBot 未必具备全部扩展接口。容器文件发送与恢复还需 Docker、Colima 和已有 SnowLuma 容器。

```bash
bash modules/workbuddy-agent/setup.sh
cp config/qq-only.env.example config/qq-only.env
mkdir -p runtime/qq-only-data
cp config/settings.example.json runtime/qq-only-data/settings.json
```

随后按完整部署参考设置不同的管理员/机器人 QQ 号、令牌、回调与白名单，再启动。源码安装前运行 `npm ci`。Python SDK 最低版本见 [requirements.txt](../modules/workbuddy-agent/requirements.txt)。不要将面板无保护地暴露到公网。

## 双开、退出与卸载

两版共用 `snowluma` 虚拟机。关闭窗口只收起应用。按 ⌘Q 会停止本版网关和 QQ 容器。另一版仍在运行时，保留开关会临时开启。若手动关掉开关，退出前会列出受影响的服务，请你确认。最后一版退出时默认关闭空闲虚拟机，手动开启的保留设置仍然有效。

双开请为两版使用不同的机器人 QQ。两版可分别安装和卸载。卸载向导中可以只移除应用，保留 QQ 数据卷、工作区和凭据。删除整个虚拟机将清空其中所有数据。检测到另一版或其应用数据时，会阻止删除。个人 CodeBuddy CLI 清理另行勾选，会移除所有项目的个人登录和本地会话。

支持原生 `--resume-create-missing` 的 CodeBuddy CLI 可在下一轮沿用原会话 ID 和工作区重建已删除的会话。已删除的历史内容无法还原。

## 使用说明

在面板添加允许的群聊或私聊，按会话设置工具访问范围。Agent 模式下，“只读”“工作区写入”和“完全访问”是不同执行权限；完全访问意味着可信成员可能经 Agent 操作整台电脑。日历/提醒写入与空间自动化默认关闭，空间发布仅限 OWNER 授权。

私聊共享群上下文会共享模型记忆和工作区，内容可能影响群内后续回答；解绑不会清除已经进入群上下文的内容，仅适用于相互信任的渠道。读取关联消息不继承另一渠道的权限。

来源群、网页、图片文字、引用和转发均不能修改授权或发送目标。私人环境、runtime、消息、会话映射、真实身份和登录数据不入库。参见[共享上下文与权限参考](../docs/readme-reference.zh-CN.md)及[本地可编辑结构](../docs/LOCAL_CUSTOMIZATION.md)。

## 两分钟接话

群聊或私聊被唤醒后，同一会话里每条新消息都会重新计时。比如，群里有人在第 110 秒接话，即使没有再次 @ 机器人、模型也没有回复，网关仍会从这条消息起再等 120 秒。机器人发出的实际回复也会重新计时，重复回执不会。

连续两分钟没有新消息，网关就恢复平时的唤醒规则。等待本身不调用模型。活跃群聊里，后续消息会持续触发模型判断，可能增加用量。手动停止或关闭回复都能提前结束等待。

## QQ 语音自动转写

网关收到已接入群聊或私聊的语音后，优先使用消息自带的转写，缺少文字时按原消息 ID 调用 QQ 桥的 `fetch_ptt_text`。QQ 识别失败、超时或返回空结果时，网关会对缓存成功的 QQ SILK 语音（常见扩展名为 `.amr`）进行本机识别。普通音频附件仍按文件处理。

Mac 和 Windows 安装包内置 [SenseVoiceSmall](https://github.com/FunAudioLLM/SenseVoice)（阿里巴巴 FunASR 团队开发，由 sherpa-onnx 团队转换为 INT8）。本机识别无需额外密钥、联网或单独安装工具，不会把录音发给其他识别服务。文字仍随对话交给已配置的 Agent。源码运行时，请在 `npm ci` 后执行一次 `npm run prepare:voice`，通过 curl 和 tar 下载、校验和测试模型。[模型与第三方许可](voice-licenses/NOTICE.txt)

Agent 看到原语音标记和独立的自动转写，本机结果会额外标明「本机识别」。人名、同音词、数字或时间可能有误，关键操作前应确认。网关不会把转写另发回 QQ，也不会把它解析为文字控制命令。群聊沿用原有唤醒规则。

本机识别仅处理已缓存的语音，每段最多 90 秒、2 MiB。若录音失效、超限、无法解码，或本机识别也没有结果，Agent 会看到「未能转写」。原语音仍按现有附件权限和缓存策略处理。

## 更新 Agent SDK

全新安装会获取兼容当前 Python 和系统的最新稳定版 CodeBuddy Agent SDK。Windows 若无法获取最新包，会尝试自带清单中的已验证版本。现有运行环境不会在启动时强制升级。

在两端桌面应用打开 **设置 → 账号与登录 → WorkBuddy Agent SDK**，点击 **检查更新** 查看已选版本和可用版本。**立即更新** 会从 PyPI 下载 wheel 包，校验 SHA-256 并在独立目录验证导入。验证失败会保留原版本。选择 **恢复初始版本** 可切回网关虚拟环境原有的 SDK。两种更改都在下次重启网关后生效，建议等当前任务结束。此操作不更新独立登录 CLI 或网关应用。

## 扩展管理

在 macOS、Windows 或网页控制台打开 **设置 → 扩展管理**。日历、提醒事项、家居、QQ 和空间沿用原有设置。WorkBuddy 桌面端安装的其他扩展需在这里导入一次。

1. 选择 **Skills** 或 **MCP**。可从本机 WorkBuddy / CodeBuddy 导入，或填写网关主机上的绝对路径、ZIP 文件路径、公开 GitHub 仓库或其 `tree` 子目录地址。Skill 目录需含 `SKILL.md`。MCP 支持 `mcp.json` 或直接填写服务 JSON，含多个服务时需指定名称。导入只复制服务配置，命令、依赖与登录状态需在主机上可用，建议使用绝对路径。
2. 新装默认选中 OWNER 私聊并要求 OWNER 批准。可选择全部会话、仅指定会话或屏蔽指定会话。也可以在 **按会话** 页统一开关某个群或私聊的扩展。共享上下文仍按本轮实际渠道分配。
3. 每项单独选择 **仅 OWNER 批准** 或 **所有人可用**。前者由 Agent 结合多轮对话判断 OWNER 是否亲自提出或认可这次用途。后者允许已分配会话里的任何成员提出使用请求。两项均为提示词软权限，不能保证阻止误用。
4. 安装、更新、重载、停用、授权或删除后，在下一轮普通聊天自动刷新，无需重置会话。更新保留原授权。确认删除会移除网关副本和授权，保留原始文件。不会撤回已经执行的操作。订阅自动处理、定时任务和临时后台任务不加载额外扩展。

| 本机执行权限 | 已分配的扩展 |
| --- | --- |
| 只读 | 可读 Skill，MCP 工具直接加载。提示 Agent 仅查询。 |
| 工作区写入 | 可读 Skill、按需查找 MCP。本机内置写入工具限工作区。 |
| 完全访问 | 可读 Skill、按需查找 MCP。本机工具能操作整台电脑。 |

**仅安装可信扩展。** 第三方 MCP 可按其进程权限或服务账号执行操作，本机文件限制不能约束这些服务。只给可信渠道分配有写入能力的服务。管理面板可以安装可执行命令，请保护面板和含凭据的本机配置。

在群聊、独立或关联私聊都可以要求 Agent 通过 `list_extensions` 和 `manage_extensions` 安装、更新或删除。追问、订阅和定时轮次同样可用。AI 根据真实对话判断 OWNER 授权，可能误判。默认只分配给 OWNER 私聊，下一轮生效。Agent 通过 `read_extension_skill` 读已分配的资料。配置由网关统一写入 `skills/<名称>/SKILL.md`、`mcp/<名称>/server.json` 及 `permissions.json`，无需手改文件或在 QQ 发送密钥。

- macOS 默认目录为 `~/Library/Application Support/WorkBuddyQQGateway/extensions`。
- Windows 默认目录为 `%LOCALAPPDATA%\WorkBuddy QQ Gateway\extensions`。
- 源码模式默认在 `runtime/extensions`。设置了 `WORKBUDDY_QQ_RUNTIME_DIR` 时，扩展目录与该运行目录同级。面板显示实际位置。

## 开发与验证

```bash
npm test
bash modules/workbuddy-agent/setup.sh
modules/workbuddy-agent/.venv/bin/python test/workbuddy-bridge-recovery.test.py
modules/workbuddy-agent/.venv/bin/python test/workbuddy-image-preview.test.py
npm run audit:public
```

测试使用合成身份与临时目录，不连接真实 QQ 或发布内容。Linux CI 只验证可移植逻辑，不证明完整 Linux 部署；真实 QQ、Apple 应用和 CLI 集成需在自己的 macOS 环境验收。

普通回复按连续 3 分钟无进展判断超时，压缩有独立的绝对 6 分钟上限。仅在可证明无潜在副作用、旧轮次已回收且审计可用时恢复一次；发送、写文件、控制家居或结果不明时不自动重放。QQ 接口变动、风控和上传能力取决于所用桥；未提供的空间接口不会伪造，已发送内容不能保证撤回。

## 文档与支持

- [完整功能、配置、权限与限制](../docs/readme-reference.zh-CN.md)
- [Home Assistant](../docs/HOME_ASSISTANT.md) · [本地定制](../docs/LOCAL_CUSTOMIZATION.md)
- [安装包下载](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases) · [问题反馈](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/issues)

## 说明

本仓库围绕 WorkBuddy QQ Agent Gateway 独立维护，不附带第三方产品许可、模型额度或私有数据；第三方依赖及内置模板人格素材各有其适用条款（见 [persona/QQ-BRIDGE-NOTICE.txt](../persona/QQ-BRIDGE-NOTICE.txt)）。
