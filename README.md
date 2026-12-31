<p align="right"><strong>简体中文</strong> · <a href="README.en.md">English</a></p>

<h1 align="center"><img src="docs/assets/hero-banner.svg" width="100%" alt="WorkBuddy QQ 网关"></h1>

<p align="center">在 QQ 群聊和私聊里使用 WorkBuddy，为每个会话单独选择模型和执行权限。</p>

<p align="center">
  <a href="https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases/latest"><strong>下载安装包</strong></a> ·
  <a href="docs/GUIDE.zh-CN.md">使用指南</a> ·
  <a href="https://github.com/DrivingGodJ/doubao-qq-agent-gateway"><strong>豆包版 ↗</strong></a>
</p>

<a href="docs/screenshots/workspace-macos.png"><img src="docs/screenshots/workspace-macos.png" width="100%" alt="WorkBuddy 的 macOS 工作台。中间是展板印前检查对话，右侧设置工作区写入权限。"></a>
<p align="center"><sub>macOS 原生工作台 · v0.4.4 演示数据 · 点击图片查看原图</sub></p>

## 两个版本怎么选

| | **WorkBuddy 版** | [豆包版](https://github.com/DrivingGodJ/doubao-qq-agent-gateway) |
| --- | --- | --- |
| 接入 | CodeBuddy CLI 与 Agent SDK | 豆包官方 CLI 与 ACP |
| 权限 | 只读、工作区写入、完全访问 | 全部允许，工具调用免审批 |
| 误删 | 支持重建的 CLI 可沿用原会话 ID | 下次请求在原工作区新建会话 |

可以把资料群设为只读，给协作群开放工作区写入。如果 CodeBuddy CLI 支持 `--resume-create-missing`，网关会在下轮尝试重建误删的会话。两版都无法还原已删除的聊天记录。

## 安装与首次连接

1. 从 [GitHub Releases](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases/latest) 下载安装包。Apple 芯片 Mac（macOS 14+）选 `arm64.pkg`，[Windows 10（2004 及以上）或 11 x64](docs/WINDOWS.zh-CN.md) 选 `win-x64-setup.exe`。升级时先退出旧版，再覆盖安装。
2. 打开 **WorkBuddy QQ Gateway**，跟随六步向导准备依赖，登录 WorkBuddy / CodeBuddy，配置 SnowLuma 容器和 OneBot。填写管理员和机器人 QQ 号，用独立的机器人账号扫码登录。
3. 验证连接，添加允许接入的群或私聊。选择执行权限和工具范围，再开启会话回复和全局派发。

> **权限提醒**　“完全访问”允许 Agent 在本机执行命令和读写文件。AI 对管理员授权的判断可能出错，第三方 MCP 服务可以按自身权限执行操作。请只接入可信会话，并核对扩展来源。[安全说明](SECURITY.md)

安装包校验值见发布页的 `SHA256SUMS.txt`。Mac 应用采用本地临时签名，安装包未签名、未公证。Windows 安装包未签名。

## 在 QQ 里试试

- **跟进群聊**　把图纸发进群，再问“按大家刚定的尺寸，帮我列一份印前检查清单”。群聊和私聊默认各自保留上下文。
- **听语音、看图片、传文件**　语音优先用 QQ 转写，失败时回退到本机识别。还可以读合并转发、收发图片和文件、使用 QQ 原生表情。
- **把通知送到对应会话**　将课程群设为只读来源，按时间窗口汇总消息，分别发送到订阅的群或私聊。面板会显示每个订阅者的进度。
- **定制回复和工具**　导入[人格模板](docs/PERSONA_GUIDE.md)，整理表情库，按会话分配 [Skill 和 MCP](docs/GUIDE.zh-CN.md#扩展管理)。扩展变更在下一轮生效。日历、提醒事项、智能家居和 QQ 空间能力取决于本机配置与 QQ 桥。

<details>
<summary>用手机查看回复进度 · 展开看局域网面板</summary>

在桌面应用中启用局域网面板并设置密码。手机连接同一网络后，打开面板显示的地址。想先试用，可以在源码目录运行 `npm run demo`，在电脑上访问 `http://127.0.0.1:3790/client.html`。演示只使用模拟数据，无需登录 QQ。

<p align="center"><a href="docs/screenshots/phone-panel.png"><img src="docs/screenshots/phone-panel.png" width="275" alt="手机浏览器中的 WorkBuddy 网关面板，显示待处理消息与生成进度"></a></p>

</details>

## 双开、退出与卸载

两版可以独立安装，也可以共用一台电脑。**双开需要两个不同的机器人 QQ 号**。两版在 macOS 上共用 Colima 虚拟机，各自使用独立容器和数据卷。在 Windows 上分别使用独立的 WSL 2 实例。

关闭窗口只会收起应用。从菜单栏或托盘退出时，网关停止本版容器，默认关闭空闲引擎。如果其他服务仍在使用同一引擎，保留开关会临时开启。手动关闭后，退出前会提示影响范围。卸载默认只移除程序，按需选择要清理的数据。

## 文档与支持

| 想了解 | 入口 |
| --- | --- |
| 安装和迁移 | [使用指南](docs/GUIDE.zh-CN.md) · [macOS 部署](docs/MACOS_VM_DEPLOYMENT.md) · [Windows 指南](docs/WINDOWS.zh-CN.md) |
| 自定义 | [人格与导入格式](docs/PERSONA_GUIDE.md) · [本地配置](docs/LOCAL_CUSTOMIZATION.md) · [Home Assistant](docs/HOME_ASSISTANT.md) |
| 实现与排查 | [完整配置参考](docs/readme-reference.zh-CN.md) · [架构图](docs/architecture.png) · [更新 SDK](docs/GUIDE.zh-CN.md#更新-agent-sdk) |
| 反馈 | [问题反馈](https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/issues) · [安全说明](SECURITY.md) |

本项目围绕 WorkBuddy 独立维护。第三方服务和素材各有适用条款。参见[人格素材来源](persona/QQ-BRIDGE-NOTICE.txt)与[离线语音许可](docs/voice-licenses/NOTICE.txt)。
