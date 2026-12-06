import Foundation
import SwiftUI

struct GeneralServiceTab: View {
    @Bindable var appState: AppState
    @Environment(\.openWindow) private var openWindow
    @State private var isWorking = false
    @State private var message: String?
    @State private var errorMessage: String?

    var body: some View {
        Form {
            Section("启动与常驻") {
                Toggle("开机登录自动打开 WorkBuddy QQ Gateway", isOn: Binding(
                    get: { appState.appLoginAgentInstalled },
                    set: { enabled in
                        Task { await toggleAppLoginLaunch(enabled) }
                    }
                ))
                .disabled(isWorking)

                Toggle("防休眠保持运行（caffeinate）", isOn: Binding(
                    get: { appState.keepAwakeEnabled },
                    set: { appState.setKeepAwake($0) }
                ))

                Toggle("退出软件后保留 Colima 虚拟机运行", isOn: $appState.keepColimaRunningOnQuit)

                Text("打开应用时会自动拉起全部服务；关闭主窗口后程序常驻右上角菜单栏，点击程序坞或菜单栏图标可随时重新打开。\n默认关闭：退出软件（⌘Q）时会关闭网关、SnowLuma 容器及 Colima 虚拟机。无论此选项是否开启，退出软件时都会关闭 SnowLuma 容器；开启后仅保留 Colima 虚拟机继续运行（便于保留其他容器或加快下次启动）。")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            Section("软件更新") {
                LabeledContent("当前版本") {
                    HStack(spacing: 10) {
                        Text(GitHubReleaseChecker.installedVersion)
                            .monospacedDigit()
                        Button(appState.isCheckingForUpdates ? "正在检查…" : "检查更新") {
                            Task { await appState.checkForAppUpdates(manual: true) }
                        }
                        .disabled(appState.isCheckingForUpdates)
                    }
                }
                if let message = appState.updateCheckMessage {
                    Text(message).font(.caption).foregroundStyle(.secondary)
                }
            }

            Section("安装与引导") {
                HStack {
                    Text("如需重新体检环境、调整账号或初始化新机器配置，可随时打开安装向导。")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                    Spacer()
                    Button("重新打开安装向导") {
                        appState.prepareOnboardingForDisplay(isManualRerun: !appState.requiresMandatoryOnboarding)
                        openWindow(id: "onboarding")
                    }
                }
            }

            if let message {
                InfoBannerView(message: message)
            }
            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }
        }
        .formStyle(.grouped)
    }

    private func toggleAppLoginLaunch(_ enable: Bool) async {
        isWorking = true
        message = nil
        errorMessage = nil
        defer { isWorking = false }
        do {
            if enable {
                try await appState.launchAgents.installAppLoginAgent()
                if !appState.runtimePaths.isTakeover {
                    await appState.launchAgents.removePlist(
                        label: DeploymentDetector.hubPlistLabel,
                        plistURL: appState.launchAgents.hubPlistURL
                    )
                    await appState.launchAgents.removePlist(
                        label: DeploymentDetector.qqRuntimePlistLabel,
                        plistURL: appState.launchAgents.qqRuntimePlistURL
                    )
                }
                message = "已开启登录 macOS 后自动打开本应用。"
            } else {
                await appState.launchAgents.removeAppLoginAgent()
                message = "已关闭开机自动打开本应用。"
            }
            appState.appLoginAgentInstalled = appState.launchAgents.isAppLoginAgentInstalled()
            appState.launchAgentStatus = await appState.launchAgents.status()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
