import SwiftUI

struct UninstallSheetView: View {
    @Bindable var appState: AppState
    @Environment(\.dismiss) private var dismiss

    private let service = UninstallService()
    @State private var scanReport: UninstallScanReport?
    @State private var isScanning = false
    @State private var options = UninstallOptions()
    @State private var showConfirm = false
    @State private var errorMessage: String?

    private var selectedReclaimBytes: Int64 {
        scanReport?.selectedReclaimBytes(for: options) ?? 0
    }

    private func effective(_ key: WritableKeyPath<UninstallOptions, Bool>) -> Binding<Bool> {
        Binding(get: { options.normalized()[keyPath: key] }, set: { options[keyPath: key] = $0 })
    }

    private var confirmText: String {
        var lines = ["应用将停止本版服务并退出，在终端执行清理。"]
        if options.removeColima {
            lines.append("整个 snowluma 虚拟机及其中所有应用的数据将永久删除。依赖它的 豆包版网关会离线。")
            if let scanReport { lines.append(scanReport.impact) }
        } else if options.removeVolumes {
            lines.append("将永久删除WB 版 QQ 登录状态与卷内文件。")
        }
        if options.removeCodeBuddyCLI { lines.append("将删除个人 CodeBuddy CLI、登录信息和所有项目的本地会话。") }
        if options.removeAppData { lines.append("将永久删除本版工作区文件、人格和扩展。") }
        return lines.joined(separator: "\n\n")
    }

    @ViewBuilder
    private func dockerOptions(_ report: UninstallScanReport) -> some View {
        let scan = report.docker
        let locked = options.removeColima || scan == nil || scan?.conflict.isEmpty == false
        Section("影响范围与清理建议") {
            Text(report.impact).font(.callout)
            HStack {
                Button("采用建议") { options = report.recommendations }
                Button("只卸载程序") { options = UninstallOptions() }
                Spacer()
                if report.hasVM && scan == nil {
                    Button("启动现有虚拟机并扫描") { Task { await runScan(startVM: true) } }
                        .help("可能唤醒共用此虚拟机的其他容器。")
                }
                Button("重新扫描") { Task { await runScan() } }
            }
        }
        Section("QQ 与容器环境") {
            dockerSubOptionRow(title: "WB 版 QQ 容器", subtitle: "移除 snowluma。保留卷时可以复用 QQ 数据。",
                               isOn: effective(\.removeContainer))
                .disabled(locked || scan?.hasContainer != true || options.removeVolumes || options.removeImages)
            dockerSubOptionRow(title: "WB 版 QQ 数据卷", subtitle: "一并移除容器、本版登录状态和卷内文件。",
                               isOn: effective(\.removeVolumes))
                .disabled(locked || scan?.sharedVolumes == true || scan?.volumeCount == 0)
            dockerSubOptionRow(title: "SnowLuma 镜像", subtitle: scan?.imageEligible == true
                                ? "一并移除容器和 \(scan?.image ?? "")，可以保留 QQ 卷。" : "未识别到可单独移除的镜像。",
                               isOn: effective(\.removeImages))
                .disabled(locked || scan?.imageEligible != true)
            if let vm = report.items.first(where: { $0.id == "vm" }) {
                dockerSubOptionRow(title: vm.title + " · " + UninstallService.formatByteCount(vm.bytes),
                                   subtitle: vm.detail, isOn: $options.removeColima)
                    .disabled(!report.hasVM || report.hasPeer || scan == nil || scan?.others.isEmpty != true || scan?.conflict.isEmpty == false)
            }
            Text("单独删除容器、卷或镜像可能不会立即缩小虚拟磁盘，未计入空间估算。").font(.caption).foregroundStyle(.secondary)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("彻底卸载与空间回收")
                        .font(.title3.weight(.semibold))
                    Text("已选项目预计可释放 \(UninstallService.formatByteCount(selectedReclaimBytes))。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("取消") { dismiss() }
            }

            if isScanning {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("正在检查其他容器、镜像引用和本地空间…")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let scanReport {
                Form {
                    dockerOptions(scanReport)
                    Section("其他要移除的项目") {
                        ForEach(scanReport.items.filter { $0.id != "vm" }) { item in
                            Toggle(isOn: binding(for: item.id)) {
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.title)
                                            .font(.callout.weight(.medium))
                                        Text(item.detail)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text(UninstallService.formatByteCount(item.bytes))
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .toggleStyle(.checkbox)
                        }
                        dockerSubOptionRow(title: "个人 CodeBuddy CLI 和历史会话", subtitle: "影响所有 CodeBuddy 项目。仅在不再使用 CLI 时选择。", isOn: $options.removeCodeBuddyCLI)
                        dockerSubOptionRow(title: "本版钥匙串凭据", subtitle: "移除网关、OneBot 等令牌。个人 CLI 数据由上一项单独控制。", isOn: $options.removeKeychain)
                    }

                    Section("安全提示") {
                        Text("卸载不会删除你导出的 .laodai-persona.json 人格备份，也不会改动「文稿」「桌面」或「下载」中的任何个人文件。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack {
                            Button("卸载前先导出人格备份…") {
                                Task { await appState.exportPersonaToPanel() }
                            }
                        }
                    }
                }
                .formStyle(.grouped)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }

            if let errorMessage {
                ErrorBannerView(message: errorMessage)
            }

            HStack {
                Button("取消") { dismiss() }
                Spacer()
                if !isScanning && !options.hasAnySelection {
                    Text("请至少勾选一项要清理的内容")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Button(options.removeApp ? "继续卸载…" : "清理所选项目…", role: .destructive) {
                    showConfirm = true
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .disabled(isScanning || scanReport == nil || !options.hasAnySelection)
            }
        }
        .padding(20)
        .frame(width: 620, height: 640)
        .task { await runScan() }
        .confirmationDialog(
            options.removeColima ? "确认永久删除整个共享虚拟机？" : "确认清理所选项目？",
            isPresented: $showConfirm,
            titleVisibility: .visible
        ) {
            Button(options.removeColima ? "删除虚拟机和全部数据" : "确认清理", role: .destructive) {
                executeUninstall()
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text(confirmText)
        }
    }

    @ViewBuilder
    private func dockerSubOptionRow(
        title: String,
        subtitle: String,
        isOn: Binding<Bool>
    ) -> some View {
        Toggle(isOn: isOn) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(title)
                            .font(.callout.weight(.medium))
                    }
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
        }
        .toggleStyle(.checkbox)
    }

    private func binding(for id: String) -> Binding<Bool> {
        switch id {
        case "data":
            return $options.removeAppData
        case "app": return $options.removeApp
        case "prefs": return $options.removePreferences
        default:
            return .constant(false)
        }
    }

    private func runScan(startVM: Bool = false) async {
        isScanning = true
        errorMessage = nil
        defer { isScanning = false }
        if startVM {
            do { try await service.startExistingVMForScan() }
            catch { errorMessage = error.localizedDescription; return }
        }
        let report = await service.scan()
        scanReport = report
        options = report.recommendations
    }

    private func executeUninstall() {
        do {
            try service.launchDetachedUninstall(options: options, appState: appState)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
