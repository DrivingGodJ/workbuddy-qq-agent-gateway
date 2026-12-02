import SwiftUI

struct UninstallSheetView: View {
    @Bindable var appState: AppState
    @Environment(\.dismiss) private var dismiss

    private let service = UninstallService()
    @State private var scanReport: UninstallScanReport?
    @State private var isScanning = false
    @State private var options = UninstallOptions()
    @State private var savedDockerSubOptions: (container: Bool, images: Bool, volumes: Bool)?
    @State private var showConfirm = false
    @State private var errorMessage: String?

    private var selectedReclaimBytes: Int64 {
        scanReport?.selectedReclaimBytes(for: options) ?? 0
    }

    private var removeColimaBinding: Binding<Bool> {
        Binding(
            get: { options.removeColima },
            set: { options.setRemoveColima($0, savedSubOptions: &savedDockerSubOptions) }
        )
    }

    private var removeContainerBinding: Binding<Bool> {
        Binding(
            get: { options.removeContainer },
            set: { options.setRemoveContainer($0) }
        )
    }

    private var removeImagesBinding: Binding<Bool> {
        Binding(
            get: { options.removeImages },
            set: { options.setRemoveImages($0) }
        )
    }

    private var removeVolumesBinding: Binding<Bool> {
        Binding(
            get: { options.removeVolumes },
            set: { options.setRemoveVolumes($0) }
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 3) {
                    Text("彻底卸载与空间回收")
                        .font(.title3.weight(.semibold))
                    Text("勾选要删除的组件；预计可释放宿主机磁盘空间约 \(UninstallService.formatByteCount(selectedReclaimBytes))。")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button("取消") { dismiss() }
            }

            if isScanning {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text("正在扫描虚拟机磁盘、运行数据与缓存占用…")
                        .font(.callout)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let scanReport {
                Form {
                    if let vmItem = scanReport.items.first(where: { $0.id == "vm" }) {
                        Section("Colima 与 SnowLuma 容器环境") {
                            Toggle(isOn: removeColimaBinding) {
                                HStack(alignment: .top) {
                                    VStack(alignment: .leading, spacing: 2) {
                                        Text("删除 Colima 虚拟机")
                                            .font(.callout.weight(.semibold))
                                        Text("彻底删除整个 snowluma 虚拟机磁盘及其中全部容器、镜像与数据卷（同虚拟机内其他容器也会删除）。")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    Text(UninstallService.formatByteCount(vmItem.bytes))
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .toggleStyle(.checkbox)

                            VStack(alignment: .leading, spacing: 10) {
                                dockerSubOptionRow(
                                    title: "删除 SnowLuma 容器",
                                    subtitle: "停止并移除 snowluma 容器本身。",
                                    isOn: removeContainerBinding
                                )

                                dockerSubOptionRow(
                                    title: "删除 SnowLuma 镜像",
                                    subtitle: "移除 snowluma Docker 镜像，保留可免去下次重新拉取。",
                                    isOn: removeImagesBinding
                                )

                                dockerSubOptionRow(
                                    title: "删除 SnowLuma 数据卷",
                                    subtitle: "移除 snowluma-data / snowluma-qq-config / snowluma-qq-data（含 QQ 登录凭证与容器内数据）。",
                                    isOn: removeVolumesBinding
                                )
                            }
                            .padding(.leading, 22)
                            .padding(.vertical, 2)

                            if options.removeColima {
                                Text("删除 Colima 虚拟机将销毁整个虚拟磁盘，以上 3 项会随 Colima 一并删除；取消勾选可恢复之前的细项选择。")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                            } else {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text("删除镜像或数据卷前必须先删除容器；取消勾选「删除容器」会自动取消「删除镜像」与「删除数据卷」。")
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                    if options.hasAnyDockerOrColimaSelection {
                                        Text("空间说明：清理容器/镜像/数据卷会释放虚拟机内部空间；宿主机磁盘空间主要在删除 Colima 虚拟机时释放。")
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                }
                            }
                        }
                    }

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
                    }

                    Section("安全提示") {
                        Text("卸载不会删除你导出的 .laodai-persona.json 人格备份，也不会改动「文稿」「桌面」或「下载」中的任何个人文件。")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        HStack {
                            Button("卸载前先导出人格备份…") {
                                Task { await appState.exportPersonaToPanel() }
                            }
                            Spacer()
                            Button("重新扫描") {
                                Task { await runScan() }
                            }
                            .controlSize(.small)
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
                Button("开始彻底卸载…", role: .destructive) {
                    showConfirm = true
                }
                .buttonStyle(.borderedProminent)
                .tint(.red)
                .disabled(isScanning || !options.hasAnySelection)
            }
        }
        .padding(20)
        .frame(width: 620, height: 640)
        .task { await runScan() }
        .confirmationDialog(
            "确认开始彻底卸载并停止全部服务？",
            isPresented: $showConfirm,
            titleVisibility: .visible
        ) {
            Button("确认停止服务并打开终端完成卸载", role: .destructive) {
                executeUninstall()
            }
            Button("取消", role: .cancel) {}
        } message: {
            Text("应用将立即退出并停止后台服务，同时在「终端」执行清理脚本，预计释放宿主机 \(UninstallService.formatByteCount(selectedReclaimBytes)) 磁盘空间。")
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
                        if options.removeColima {
                            Text("随 Colima 一并删除")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(.orange)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(.orange.opacity(0.14), in: Capsule())
                        }
                    }
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
        }
        .toggleStyle(.checkbox)
        .disabled(options.removeColima)
    }

    private func binding(for id: String) -> Binding<Bool> {
        switch id {
        case "data":
            return $options.removeAppData
        case "app":
            return Binding(
                get: { options.removeAppAndPreferences },
                set: {
                    options.removeAppAndPreferences = $0
                    options.removeKeychain = $0
                }
            )
        case "codebuddy":
            return $options.removeCodeBuddyCLI
        default:
            return .constant(false)
        }
    }

    private func runScan() async {
        isScanning = true
        defer { isScanning = false }
        scanReport = await service.scan()
    }

    private func executeUninstall() {
        do {
            try service.launchDetachedUninstall(options: options, appState: appState)
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
