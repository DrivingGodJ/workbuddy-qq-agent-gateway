import AppKit
import Foundation

public struct UninstallScannedItem: Identifiable, Equatable, Sendable {
    public var id: String
    public var title: String
    public var detail: String
    public var bytes: Int64
    public var paths: [String]
}

public struct UninstallDockerScan: Decodable, Equatable, Sendable {
    public let hasContainer: Bool
    public let volumeCount: Int
    public let image: String
    public let imageEligible: Bool
    public let imageShared: Bool
    public let others: [String]
    public let otherVolumes: Int
    public let otherImages: Int
    public let conflict: String
    public let sharedVolumes: Bool

    var hasOtherResources: Bool {
        !others.isEmpty || otherVolumes > 0 || otherImages > 0 || sharedVolumes || imageShared
    }
}

public struct UninstallScanReport: Equatable, Sendable {
    public var items: [UninstallScannedItem]
    public var totalBytes: Int64
    public var docker: UninstallDockerScan?
    public var hasPeer: Bool
    public var hasVM: Bool

    public init(items: [UninstallScannedItem], totalBytes: Int64, docker: UninstallDockerScan? = nil,
                hasPeer: Bool = false, hasVM: Bool = false) {
        self.items = items
        self.totalBytes = totalBytes
        self.docker = docker
        self.hasPeer = hasPeer
        self.hasVM = hasVM
    }

    public var recommendations: UninstallOptions {
        var options = UninstallOptions()
        guard let docker, docker.conflict.isEmpty else { return options }
        options.removeContainer = docker.hasContainer
        options.removeImages = docker.hasContainer && docker.imageEligible && !hasPeer && !docker.hasOtherResources
        return options
    }

    public var impact: String {
        var lines: [String] = []
        if hasPeer { lines.append("检测到 Doubao 网关。建议保留共享虚拟机和镜像。") }
        guard let docker else {
            lines.append(hasVM ? "Docker 未运行或清单不可读。启动已有虚拟机并重新扫描后可单独清理容器、卷或镜像。" : "未检测到 snowluma 虚拟机。")
            return lines.joined(separator: "\n")
        }
        if !docker.conflict.isEmpty { lines.append(docker.conflict) }
        if !docker.others.isEmpty {
            lines.append("其他容器（含已停止）：" + docker.others.joined(separator: "、") + "。")
        }
        if docker.hasOtherResources {
            lines.append("另有 \(docker.otherVolumes) 个卷、\(docker.otherImages) 个镜像。删除整台虚拟机会一并清除。")
        }
        if docker.sharedVolumes { lines.append("其他容器正在使用本版的卷，已禁用单独删卷。") }
        if docker.imageShared { lines.append("镜像 \(docker.image) 仍有其他容器引用，已禁用单独删除镜像。") }
        if lines.isEmpty { lines.append("未检测到其他容器或数据。建议保留 QQ 登录、工作区和虚拟机。") }
        return lines.joined(separator: "\n")
    }

    public func selectedReclaimBytes(for options: UninstallOptions) -> Int64 {
        let normalized = options.normalized()
        return items.reduce(Int64(0)) { result, item in
            switch item.id {
            case "data" where normalized.removeAppData,
                 "app" where normalized.removeApp,
                 "prefs" where normalized.removePreferences,
                 "vm" where normalized.removeColima:
                return result + item.bytes
            default:
                return result
            }
        }
    }
}

public struct UninstallOptions: Equatable, Sendable {
    public var removeContainer = false
    public var removeVolumes = false
    public var removeImages = false
    public var removeColima = false
    public var removeAppData = false
    public var removeApp = true
    public var removePreferences = false
    public var removeKeychain = false
    public var removeCodeBuddyCLI = false

    public init() {}

    // The UI retains the user's individual choices when they uncheck a parent.
    public func normalized() -> UninstallOptions {
        var copy = self
        if copy.removeColima { copy.removeVolumes = true; copy.removeImages = true }
        if copy.removeVolumes || copy.removeImages { copy.removeContainer = true }
        return copy
    }

    public var hasAnySelection: Bool {
        removeContainer || removeVolumes || removeImages || removeColima ||
        removeAppData || removeApp || removePreferences || removeKeychain || removeCodeBuddyCLI
    }
}

public final class UninstallService: Sendable {
    private nonisolated(unsafe) let fileManager: FileManager
    private let homeDirectory: URL
    private let appBundleURL: URL
    private let bundleResourceURL: URL?

    public init(
        fileManager: FileManager = .default,
        homeDirectory: URL = FileManager.default.homeDirectoryForCurrentUser,
        appBundleURL: URL = URL(fileURLWithPath: "/Applications/WorkBuddyQQGateway.app"),
        bundleResourceURL: URL? = Bundle.main.resourceURL
    ) {
        self.fileManager = fileManager
        self.homeDirectory = homeDirectory
        self.appBundleURL = appBundleURL
        self.bundleResourceURL = bundleResourceURL
    }

    public func scan() async -> UninstallScanReport {
        let supportDir = homeDirectory.appendingPathComponent("Library/Application Support/WorkBuddyQQGateway")
        let cacheDir = homeDirectory.appendingPathComponent("Library/Caches/local.workbuddy.qq-agent-gateway")
        let prefsFile = homeDirectory.appendingPathComponent("Library/Preferences/local.workbuddy.qq-agent-gateway.plist")
        let runnerDir = homeDirectory.appendingPathComponent(".workbuddy-qq-gateway")
        let dataBytes = Self.measureBytes(at: supportDir, fileManager: fileManager)
            + Self.measureBytes(at: cacheDir, fileManager: fileManager)
        let appBytes = Self.measureBytes(at: appBundleURL, fileManager: fileManager)
        let prefsBytes = Self.measureBytes(at: prefsFile, fileManager: fileManager)
            + Self.measureBytes(at: runnerDir, fileManager: fileManager)
        let vmPaths = [".colima/_lima/_disks/colima-snowluma", ".colima/_lima/colima-snowluma", ".colima/snowluma"]
            .map { homeDirectory.appendingPathComponent($0) }
        let hasVM = vmPaths.contains { fileManager.fileExists(atPath: $0.path) }
        let hasPeer = fileManager.fileExists(atPath: "/Applications/DoubaoQQGateway.app")
            || fileManager.fileExists(atPath: homeDirectory.appendingPathComponent("Library/Application Support/DoubaoQQGateway").path)
        let docker = await inspectDocker()
        let items = [
            UninstallScannedItem(
                id: "vm",
                title: "整个 snowluma 虚拟机及 Docker 数据",
                detail: "永久删除这台虚拟机内所有应用的容器、镜像、卷和文件。",
                bytes: vmPaths.reduce(0) { $0 + Self.measureBytes(at: $1, fileManager: fileManager) },
                paths: vmPaths.map(\.path)
            ),
            UninstallScannedItem(
                id: "data",
                title: "网关数据、工作区与临时缓存",
                detail: "包含会话索引、表情、人格、Skills、MCP 配置和所有WB 网关工作区文件。",
                bytes: dataBytes,
                paths: [supportDir.path, cacheDir.path]
            ),
            UninstallScannedItem(
                id: "app",
                title: "主应用与登录启动项",
                detail: "移除 /Applications/WorkBuddyQQGateway.app 和本版启动项。",
                bytes: appBytes,
                paths: [appBundleURL.path]
            ),
            UninstallScannedItem(
                id: "prefs",
                title: "桌面偏好设置与启动脚本",
                detail: "移除本版偏好设置和主目录下的 .workbuddy-qq-gateway。",
                bytes: prefsBytes,
                paths: [prefsFile.path, runnerDir.path]
            ),
        ]

        let total = items.reduce(Int64(0)) { $0 + $1.bytes }
        return UninstallScanReport(items: items, totalBytes: total, docker: docker, hasPeer: hasPeer, hasVM: hasVM)
    }

    private var dockerHelper: URL? {
        bundleResourceURL?.appendingPathComponent("gateway/src/qq/docker-cleanup.js")
    }

    private func inspectDocker() async -> UninstallDockerScan? {
        guard let helper = dockerHelper, fileManager.fileExists(atPath: helper.path),
              let result = try? await ShellRunner().run(executable: "/usr/bin/env",
                  arguments: ["node", helper.path, "--inspect"], timeoutSeconds: 12),
              result.succeeded else { return nil }
        return try? JSONDecoder().decode(UninstallDockerScan.self, from: Data(result.stdout.utf8))
    }

    public func startExistingVMForScan() async throws {
        let required = [".colima/snowluma/colima.yaml", ".colima/_lima/colima-snowluma/lima.yaml"]
        guard homeDirectory.standardizedFileURL == fileManager.homeDirectoryForCurrentUser.standardizedFileURL,
              required.allSatisfy({ fileManager.fileExists(atPath: homeDirectory.appendingPathComponent($0).path) }) else {
            throw NSError(domain: "UninstallService", code: 3, userInfo: [NSLocalizedDescriptionKey: "没有找到完整的 snowluma 配置，已取消启动。"])
        }
        let result = try await ShellRunner().run(executable: "/usr/bin/env",
            arguments: ["colima", "start", "--profile", "snowluma"], timeoutSeconds: 120)
        if !result.succeeded {
            throw NSError(domain: "UninstallService", code: 4, userInfo: [NSLocalizedDescriptionKey:
                result.stderr.isEmpty ? "无法启动已有的 snowluma 虚拟机。" : result.stderr])
        }
    }

    public func locateBundledUninstallScript() -> URL? {
        if let bundled = bundleResourceURL?.appendingPathComponent("uninstall.command"),
           fileManager.isExecutableFile(atPath: bundled.path) {
            return bundled
        }
        let repoFallback = URL(fileURLWithPath: fileManager.currentDirectoryPath)
            .appendingPathComponent("modules/macos-app/Scripts/uninstall.command")
        if fileManager.isExecutableFile(atPath: repoFallback.path) {
            return repoFallback
        }
        return nil
    }

    public static func buildScriptArguments(for options: UninstallOptions) -> [String] {
        let normalized = options.normalized()
        var args = ["--yes"]
        if normalized.removeContainer { args.append("--remove-container") }
        if normalized.removeVolumes { args.append("--remove-volumes") }
        if normalized.removeImages { args.append("--remove-images") }
        if normalized.removeColima { args += ["--remove-colima", "--acknowledge-shared-vm"] }
        if normalized.removeAppData { args.append("--remove-app-data") }
        if normalized.removeApp { args.append("--remove-app") }
        if normalized.removePreferences { args.append("--remove-preferences") }
        if normalized.removeCodeBuddyCLI { args.append("--remove-codebuddy") }
        if normalized.removeKeychain { args.append("--remove-keychain") }
        return args
    }

    @MainActor
    public func launchDetachedUninstall(options: UninstallOptions, appState: AppState) throws {
        guard let sourceScript = locateBundledUninstallScript() else {
            throw NSError(domain: "UninstallService", code: 1, userInfo: [
                NSLocalizedDescriptionKey: "未找到卸载脚本 uninstall.command，请从安装包 .dmg 根目录直接双击「卸载 WorkBuddy QQ Gateway.command」。"
            ])
        }

        let normalized = options.normalized()
        let stamp = UUID().uuidString
        let stagedScript = URL(fileURLWithPath: "/tmp/workbuddy-qq-uninstall-\(stamp).command")
        let wrapperScript = URL(fileURLWithPath: "/tmp/workbuddy-qq-run-uninstall-\(stamp).command")
        try? fileManager.removeItem(at: stagedScript)
        try? fileManager.removeItem(at: wrapperScript)
        try fileManager.copyItem(at: sourceScript, to: stagedScript)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: stagedScript.path)

        var args = Self.buildScriptArguments(for: normalized)
        if normalized.removeContainer && !normalized.removeColima &&
            !appState.keepColimaRunningOnQuit && !appState.peerIsRunning() {
            args.append("--stop-idle-vm")
        }
        args += ["--wait-pid", String(ProcessInfo.processInfo.processIdentifier)]
        if let helper = dockerHelper { args += ["--docker-helper", helper.path] }
        let escapedArgs = args.map { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }.joined(separator: " ")
        let wrapper = """
        #!/bin/zsh
        /bin/zsh "\(stagedScript.path)" \(escapedArgs)
        exitCode=$?
        /bin/rm -f "\(stagedScript.path)" "\(wrapperScript.path)"
        echo ""
        if [ "$exitCode" = "0" ]; then
          echo "按任意键或直接关闭此终端窗口…"
        fi
        """
        try wrapper.write(to: wrapperScript, atomically: true, encoding: .utf8)
        try fileManager.setAttributes([.posixPermissions: 0o700], ofItemAtPath: wrapperScript.path)

        guard NSWorkspace.shared.open(wrapperScript) else {
            try? fileManager.removeItem(at: stagedScript)
            try? fileManager.removeItem(at: wrapperScript)
            throw NSError(domain: "UninstallService", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法打开终端执行清理。"])
        }

        appState.skipServiceShutdownOnNextQuit = false
        Task { @MainActor in
            await appState.performFullShutdown(stopQQRuntime: true, stopColima: normalized.removeContainer ? false : nil)
            NSApp.terminate(nil)
        }
    }

    public static func measureBytes(at url: URL, fileManager: FileManager = .default) -> Int64 {
        if (try? url.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == true { return 0 }
        var isDir: ObjCBool = false
        guard fileManager.fileExists(atPath: url.path, isDirectory: &isDir) else {
            return 0
        }
        if !isDir.boolValue {
            let attrs = try? fileManager.attributesOfItem(atPath: url.path)
            return (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        }
        guard let enumerator = fileManager.enumerator(
            at: url,
            includingPropertiesForKeys: [.isSymbolicLinkKey, .isRegularFileKey, .totalFileAllocatedSizeKey, .fileSizeKey],
            options: [.skipsHiddenFiles.intersection([])]
        ) else {
            return 0
        }
        var total: Int64 = 0
        for case let fileURL as URL in enumerator {
            guard let vals = try? fileURL.resourceValues(forKeys: [.isSymbolicLinkKey, .isRegularFileKey, .totalFileAllocatedSizeKey, .fileSizeKey]) else {
                continue
            }
            if vals.isSymbolicLink == true {
                enumerator.skipDescendants()
                continue
            }
            if vals.isRegularFile == true {
                total += Int64(vals.totalFileAllocatedSize ?? vals.fileSize ?? 0)
            }
        }
        return total
    }

    public static func formatByteCount(_ bytes: Int64) -> String {
        let formatter = ByteCountFormatter()
        formatter.allowedUnits = [.useKB, .useMB, .useGB]
        formatter.countStyle = .file
        return formatter.string(fromByteCount: max(0, bytes))
    }
}
