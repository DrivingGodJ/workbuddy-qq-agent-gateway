import AppKit
import Foundation

public enum OnboardingStep: Int, CaseIterable, Identifiable, Sendable {
    case detectMode = 1
    case runtimeDependencies = 2
    case workbuddyLogin = 3
    case vmAndContainer = 4
    case qqScanAndOneBot = 5
    case permissionsAndLaunch = 6

    public var id: Int { rawValue }

    public var title: String {
        switch self {
        case .detectMode: return "环境检测"
        case .runtimeDependencies: return "运行依赖"
        case .workbuddyLogin: return "CodeBuddy 登录"
        case .vmAndContainer: return "虚拟机与容器"
        case .qqScanAndOneBot: return "QQ 与 OneBot"
        case .permissionsAndLaunch: return "权限与启动"
        }
    }
}

public enum OnboardingInstallChoice: String, Sendable {
    case pending
    case takeover
    case freshInstall
}

public enum SnowlumaImageSourceMode: String, CaseIterable, Identifiable, Sendable {
    case remoteRegistryPull = "从内置镜像源在线下载（推荐）"
    case existingLocalImage = "本机已有镜像"
    case offlineArchiveTar = "导入离线镜像包 (.tar / .tar.gz)"
    case localProjectFolder = "从本地 / NAS 工程目录构建"

    public var id: String { rawValue }
}

public enum SnowlumaMirrorPreset: String, CaseIterable, Identifiable, Sendable {
    case autoFallback = "自动选择（国内 1ms / chenby 镜像优先，失败自动切官方源）"
    case mirror1ms = "毫秒镜像 1ms.run（国内免代理直连）"
    case mirrorChenby = "Chenby GHCR 镜像（国内备用直连）"
    case ghcrOfficial = "GitHub 官方 GHCR 源（zhx57/SnowLuma）"
    case custom = "自定义镜像地址"

    public var id: String { rawValue }

    public static let mirror1msImageRef = "ghcr.1ms.run/zhx57/snowluma:latest"
    public static let mirrorChenbyImageRef = "ghcr.chenby.cn/zhx57/snowluma:latest"
    public static let officialImageRef = "ghcr.io/zhx57/snowluma:latest"
    public static let builtinImageCandidates: [String] = [mirror1msImageRef, mirrorChenbyImageRef, officialImageRef]
}

@MainActor
@Observable
public final class OnboardingOrchestrator {
    public nonisolated static let pinnedCodeBuddyCLIVersion = "2.189.0"

    public var currentStep: OnboardingStep = .detectMode
    public var detectionMode: DeploymentMode = .freshInstall
    public var capabilities: EnvironmentCapabilities?
    public var installChoice: OnboardingInstallChoice = .pending
    public var dryRun: Bool

    public var isBusy: Bool = false
    public var activeTaskKey: String? = nil
    public var activeTaskStatus: String? = nil
    public var commandLogs: [String] = []
    public var lastError: String?

    // Step 3
    public var selectedLoginSite: CodeBuddyLoginSite = .chinese
    public var workbuddyLoggedIn: Bool = false
    public var workbuddyVersion: String?
    public var workbuddyModelCount: Int = 0
    public var workbuddyStatusDetail: String?
    public var capturedAuthURL: URL?

    // Step 4
    public var colimaRunning: Bool = false
    public var containerReady: Bool = false
    public var containerVerified: Bool = false
    public var generatedVNCPassword: String?
    public var imageSourceMode: SnowlumaImageSourceMode = .remoteRegistryPull
    public var selectedMirrorPreset: SnowlumaMirrorPreset = .autoFallback
    public var customRemoteImageRef: String = SnowlumaMirrorPreset.mirror1msImageRef
    public var allDockerImages: [String] = []
    public var availableDockerImages: [String] = []
    public var showAllDockerImages: Bool = false
    public var selectedImageTag: String = "snowluma-local:v1.14.15"
    public var selectedArchiveURL: URL?
    public var selectedProjectFolderURL: URL?

    public var displayedDockerImages: [String] {
        let filtered = Self.filterSnowlumaImages(from: allDockerImages)
        if showAllDockerImages || filtered.isEmpty {
            return allDockerImages
        }
        return filtered
    }

    // Step 5
    public var ownerQQ: String = ""
    public var botQQ: String = ""
    public var credentialsGenerated: Bool = false
    public var oneBotSynced: Bool = false
    public var twoWayConnectivityOK: Bool = false
    public var twoWayConnectivityMessage: String = ""

    // Step 6
    public var permissionSummary = SystemPermissionSummary(calendar: .notDetermined, reminders: .notDetermined, notifications: .notDetermined)
    public var enableLaunchAtLogin: Bool = true
    public var importedPersonaPreview: String?
    public var importedPersonaBundle: PersonaBundle?

    private let detector: DeploymentDetector
    private let runner: CommandRunning
    private let keychain: KeychainStore
    private let authHelper: CodeBuddyAuthHelper
    private let launchAgents: LaunchAgentManager
    private let permissions: PermissionManager
    private let personaPortability: PersonaPortabilityService

    public init(
        dryRun: Bool = false,
        detector: DeploymentDetector = DeploymentDetector(),
        runner: CommandRunning = ShellRunner(),
        keychain: KeychainStore = KeychainStore(),
        authHelper: CodeBuddyAuthHelper = CodeBuddyAuthHelper(),
        launchAgents: LaunchAgentManager = LaunchAgentManager(),
        permissions: PermissionManager = PermissionManager(),
        personaPortability: PersonaPortabilityService = PersonaPortabilityService()
    ) {
        self.dryRun = dryRun
        self.detector = detector
        self.runner = runner
        self.keychain = keychain
        self.authHelper = authHelper
        self.launchAgents = launchAgents
        self.permissions = permissions
        self.personaPortability = personaPortability
    }

    public func appendLog(_ line: String) {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        commandLogs.append(trimmed)
        if commandLogs.count > 400 {
            commandLogs.removeFirst(commandLogs.count - 400)
        }
    }

    public func runStep1Detection() async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "detect"
        activeTaskStatus = "正在检测本机环境与已安装组件…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        detectionMode = await detector.detect(probeContainers: !dryRun)
        capabilities = await detector.probeCapabilities()

        switch detectionMode {
        case .existingTakeover(let existing):
            installChoice = .takeover
            if let owner = existing.ownerQQ { ownerQQ = owner }
            if let bot = existing.botQQ { botQQ = bot }
            colimaRunning = existing.hasColimaSnowlumaProfile
            containerReady = existing.hasSnowlumaContainer
            containerVerified = colimaRunning && containerReady
            credentialsGenerated = existing.hasHubTokenInKeychain && existing.hasOneBotTokenInKeychain
            oneBotSynced = existing.hasOneBotTokenInKeychain && existing.hasSnowlumaContainer
            appendLog("检测到现有 QQ Gateway 部署：\(existing.projectDirectory?.path ?? "LaunchAgents / SnowLuma")")
        case .freshInstall:
            installChoice = .freshInstall
            appendLog("未检测到已有部署，将引导全新图形化安装。")
        }

        let cliInfo = await authHelper.inspectCLI()
        workbuddyVersion = cliInfo.version
        workbuddyLoggedIn = cliInfo.loggedIn
        workbuddyModelCount = cliInfo.modelCount
        workbuddyStatusDetail = cliInfo.detail
        permissionSummary = await permissions.currentSummary()
    }

    public var hasValidImageSource: Bool {
        switch imageSourceMode {
        case .remoteRegistryPull:
            return !Self.resolveRemoteImageCandidates(
                preset: selectedMirrorPreset,
                customImageReference: customRemoteImageRef
            ).isEmpty
        case .existingLocalImage:
            return !selectedImageTag.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        case .offlineArchiveTar:
            return selectedArchiveURL != nil
        case .localProjectFolder:
            guard let folderURL = selectedProjectFolderURL else { return false }
            if dryRun { return true }
            return FileManager.default.fileExists(atPath: folderURL.appendingPathComponent("Dockerfile").path)
        }
    }

    public func canAdvance(from step: OnboardingStep, isQQOnline: Bool) -> Bool {
        switch step {
        case .detectMode:
            return capabilities != nil
        case .runtimeDependencies:
            guard let caps = capabilities else { return false }
            return caps.nodePath != nil
                && caps.pythonPath != nil
                && caps.pythonSDKReady
                && caps.colimaPath != nil
                && caps.dockerPath != nil
                && caps.codebuddyPath != nil
        case .workbuddyLogin:
            return workbuddyLoggedIn
        case .vmAndContainer:
            return hasValidImageSource && colimaRunning && (containerReady || containerVerified)
        case .qqScanAndOneBot:
            let qqReady = isQQOnline || (dryRun && twoWayConnectivityOK)
            return credentialsGenerated && oneBotSynced && qqReady
        case .permissionsAndLaunch:
            return true
        }
    }

    // A saved step is a navigation hint, not evidence that a login or a
    // running container survived the restart.
    public func resumeStep(upTo target: OnboardingStep, isQQOnline: Bool) -> OnboardingStep {
        OnboardingStep.allCases.first {
            $0.rawValue < target.rawValue && !canAdvance(from: $0, isQQOnline: isQQOnline)
        } ?? target
    }

    public func canAdvanceConsideringPriorSteps(from step: OnboardingStep, isQQOnline: Bool) -> Bool {
        OnboardingStep.allCases
            .filter { $0.rawValue <= step.rawValue }
            .allSatisfy { canAdvance(from: $0, isQQOnline: isQQOnline) }
    }

    public func stepVerificationHintConsideringPriorSteps(for step: OnboardingStep, isQQOnline: Bool) -> String? {
        for prior in OnboardingStep.allCases where prior.rawValue < step.rawValue {
            if !canAdvance(from: prior, isQQOnline: isQQOnline) {
                return "前置步骤「\(prior.title)」尚未完成或通过检测，请返回该步确认。"
            }
        }
        return stepVerificationHint(for: step, isQQOnline: isQQOnline)
    }

    public func probeStatusForResume(upTo target: OnboardingStep) async {
        if target.rawValue >= OnboardingStep.workbuddyLogin.rawValue && !workbuddyLoggedIn {
            await refreshWorkBuddyLoginStatus()
        }
        if target.rawValue >= OnboardingStep.vmAndContainer.rawValue && !(colimaRunning && (containerReady || containerVerified)) {
            await probeVMAndContainerStatus()
        }
        if target.rawValue >= OnboardingStep.qqScanAndOneBot.rawValue {
            if !credentialsGenerated,
               keychain.read(account: .hubApiToken) != nil,
               keychain.read(account: .oneBotApiToken) != nil,
               !ownerQQ.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
               !botQQ.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                credentialsGenerated = true
            }
        }
    }

    public func stepVerificationHint(for step: OnboardingStep, isQQOnline: Bool) -> String? {
        switch step {
        case .detectMode:
            return capabilities == nil ? "正在等待本机环境扫描完成…" : nil
        case .runtimeDependencies:
            let caps = capabilities
            let readyCount = [
                caps?.nodePath != nil,
                caps?.pythonPath != nil,
                caps?.pythonSDKReady == true,
                caps?.colimaPath != nil,
                caps?.dockerPath != nil,
                caps?.codebuddyPath != nil
            ].filter { $0 }.count
            return readyCount == 6 ? nil : "请先安装并验证全部 6 项必备依赖（当前 \(readyCount) / 6）"
        case .workbuddyLogin:
            return workbuddyLoggedIn ? nil : "请先完成 WorkBuddy / CodeBuddy 账号登录"
        case .vmAndContainer:
            if !hasValidImageSource {
                return "请先选择有效的 SnowLuma 镜像来源"
            }
            if !(colimaRunning && (containerReady || containerVerified)) {
                return "请先点击「一键初始化并启动」并确认虚拟机与容器就绪"
            }
            return nil
        case .qqScanAndOneBot:
            if !credentialsGenerated {
                return "请先在第 1 步填写 QQ 号并生成钥匙串凭据"
            }
            if !oneBotSynced {
                return "请先在第 2 步一键写入并同步 SnowLuma OneBot 配置"
            }
            let qqReady = isQQOnline || (dryRun && twoWayConnectivityOK)
            return qqReady ? nil : "请先在第 3 步扫码登录机器人 QQ 并确认状态已上线"
        case .permissionsAndLaunch:
            return nil
        }
    }

    public func probeVMAndContainerStatus(
        colimaProfile: String = "snowluma",
        dockerContext: String = "colima-snowluma",
        containerName: String = "snowluma"
    ) async {
        guard !dryRun else { return }
        guard let docker = detector.findExecutable(named: "docker") else {
            colimaRunning = false
            containerReady = false
            containerVerified = false
            return
        }

        if let infoRes = try? await runner.run(
            executable: docker,
            arguments: ["--context", dockerContext, "info", "--format", "{{.OSType}}"],
            currentDirectory: nil,
            extraEnv: [:],
            timeoutSeconds: 6
        ), infoRes.succeeded,
           infoRes.stdout.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "linux" {
            colimaRunning = true
        } else if let colima = detector.findExecutable(named: "colima"),
                  let colimaRes = try? await runner.run(
                      executable: colima,
                      arguments: ["status", "--profile", colimaProfile],
                      currentDirectory: nil,
                      extraEnv: [:],
                      timeoutSeconds: 6
                  ), colimaRes.succeeded {
            colimaRunning = true
        } else {
            colimaRunning = false
        }

        if colimaRunning,
           let inspectRes = try? await runner.run(
               executable: docker,
               arguments: ["--context", dockerContext, "inspect", "-f", DeploymentDetector.containerProbe, containerName],
               currentDirectory: nil,
               extraEnv: [:],
               timeoutSeconds: 6
           ), inspectRes.succeeded,
           DeploymentDetector.ownedState(inspectRes) == true {
            containerReady = true
            containerVerified = true
        } else {
            containerReady = false
            containerVerified = false
        }
    }

    public func chooseTakeover() {
        installChoice = .takeover
        appendLog("已选择「无损接管现有部署」模式，严禁重建容器或覆盖数据。")
    }

    public func chooseFreshInstall() {
        installChoice = .freshInstall
        currentStep = .runtimeDependencies
    }

    public func openTerminalToInstallHomebrew() async {
        lastError = nil
        if dryRun {
            appendLog("[Dry-Run] 模拟在终端打开 Homebrew 安装脚本（清华镜像优先）。")
            return
        }
        let bashCmd = #"export HOMEBREW_INSTALL_FROM_API=1 HOMEBREW_API_DOMAIN=https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles/api HOMEBREW_BOTTLE_DOMAIN=https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles HOMEBREW_BREW_GIT_REMOTE=https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/brew.git HOMEBREW_CORE_GIT_REMOTE=https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/homebrew-core.git; rm -rf /tmp/brew-install; (git clone --depth=1 https://mirrors.tuna.tsinghua.edu.cn/git/homebrew/install.git /tmp/brew-install && /bin/bash /tmp/brew-install/install.sh) || /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"; rm -rf /tmp/brew-install"#
        let escaped = bashCmd
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "\"", with: "\\\"")
        let script = """
        tell application "Terminal"
          activate
          do script "\(escaped)"
        end tell
        """
        _ = try? await runner.run(
            executable: "/usr/bin/osascript",
            arguments: ["-e", script],
            currentDirectory: nil,
            extraEnv: [:],
            timeoutSeconds: 10
        )
        appendLog("已打开「终端」执行 Homebrew 安装（清华镜像优先，失败自动回退官方源）；安装完成后请点击「刷新检测」。")
    }

    public func setupPythonSDKVenv() async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "python-sdk"
        activeTaskStatus = "正在准备 WorkBuddy Python SDK 虚拟环境…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            appendLog("[Dry-Run] 模拟创建 Python venv 并安装 codebuddy-agent-sdk 与 anyio。")
            capabilities = await detector.probeCapabilities()
            return
        }

        guard let basePython = await detector.findSupportedBasePython() else {
            lastError = "未找到 Python 3.10 及以上版本（macOS 自带的 Python 3.9 不兼容 codebuddy-agent-sdk）。请先点击上方「Python 3 (>= 3.10)」右侧的「一键安装」，或先安装 python@3.12 后重试。"
            return
        }

        let venvDir = detector.standaloneVenvPath
        let venvPip = venvDir.appendingPathComponent("bin/pip").path
        let venvPython = venvDir.appendingPathComponent("bin/python").path

        do {
            try FileManager.default.createDirectory(at: venvDir.deletingLastPathComponent(), withIntermediateDirectories: true)
            if FileManager.default.isExecutableFile(atPath: venvPython),
               !(await detector.isPythonSupported(at: venvPython)) {
                appendLog("检测到已有虚拟环境 Python 版本低于 3.10，正在删除并使用 \(basePython) 重建…")
                try? FileManager.default.removeItem(at: venvDir)
            }
            if !FileManager.default.isExecutableFile(atPath: venvPython) {
                appendLog("检测到可用 Python：\(basePython)")
                appendLog("正在创建独立 Python 虚拟环境：\(venvDir.path)…")
                let createRes = try await runner.run(
                    executable: basePython,
                    arguments: ["-m", "venv", venvDir.path],
                    currentDirectory: nil,
                    extraEnv: [:],
                    timeoutSeconds: 60
                )
                appendLog(createRes.stdout)
                guard createRes.succeeded else {
                    throw NSError(domain: "Onboarding", code: Int(createRes.exitCode), userInfo: [
                        NSLocalizedDescriptionKey: createRes.stderr.isEmpty ? "创建虚拟环境失败" : createRes.stderr
                    ])
                }
            }

            let proxyEnv = ShellRunner.systemProxyEnvironment()
            let sources: [(label: String, indexURL: String?, timeout: Double)] = [
                ("清华 PyPI 镜像", "https://pypi.tuna.tsinghua.edu.cn/simple", 600),
                ("阿里云 PyPI 镜像", "https://mirrors.aliyun.com/pypi/simple", 600),
                ("PyPI 官方源", nil, 900)
            ]

            var installed = false
            var lastFailureMessage = "安装 Python SDK 失败"
            var lastFailureCode: Int32 = 1

            for source in sources {
                let statusText = "正在从\(source.label)安装 codebuddy-agent-sdk 与 anyio…"
                activeTaskStatus = statusText
                appendLog(statusText)
                var pipArgs = ["install", "--disable-pip-version-check", "--no-input"]
                if let indexURL = source.indexURL {
                    pipArgs.append(contentsOf: ["-i", indexURL])
                }
                if let requirements = Bundle.main.resourceURL?.appendingPathComponent("gateway/modules/workbuddy-agent/requirements.txt"),
                   FileManager.default.fileExists(atPath: requirements.path) {
                    pipArgs.append(contentsOf: ["-r", requirements.path])
                } else {
                    pipArgs.append(contentsOf: ["codebuddy-agent-sdk", "anyio"])
                }

                let pipRes = try await runner.run(
                    executable: venvPip,
                    arguments: pipArgs,
                    currentDirectory: nil,
                    extraEnv: proxyEnv,
                    timeoutSeconds: source.timeout
                )
                appendLog(pipRes.stdout)
                if pipRes.succeeded {
                    installed = true
                    break
                }
                lastFailureCode = pipRes.exitCode
                let detail = pipRes.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
                lastFailureMessage = detail.isEmpty ? "安装 Python SDK 失败（退出码 \(pipRes.exitCode)）" : detail
                appendLog("\(source.label)安装未成功：\(lastFailureMessage)")
            }

            guard installed else {
                throw NSError(domain: "Onboarding", code: Int(lastFailureCode), userInfo: [
                    NSLocalizedDescriptionKey: lastFailureMessage
                ])
            }
            capabilities = await detector.probeCapabilities()
            appendLog("WorkBuddy Python SDK 虚拟环境已就绪。")
        } catch {
            lastError = error.localizedDescription
            appendLog("错误：\(error.localizedDescription)")
        }
    }

    public func installMissingDependency(_ toolName: String) async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = toolName
        activeTaskStatus = "正在安装 \(toolName)…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            appendLog("[Dry-Run] 模拟安装 \(toolName) 完成。")
            capabilities = await detector.probeCapabilities()
            return
        }

        let proxyEnv = ShellRunner.systemProxyEnvironment()

        do {
            switch toolName {
            case "codebuddy":
                let cliVersion = Self.pinnedCodeBuddyCLIVersion
                let cliSources: [(label: String, script: String)] = [
                    ("CodeBuddy 官方国内加速源 (codebuddy.cn)", "curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash -s -- \(cliVersion)"),
                    ("CodeBuddy 官方备用源 (copilot.tencent.com)", "curl -fsSL https://copilot.tencent.com/cli/install.sh | bash -s -- \(cliVersion)")
                ]
                var installed = false
                var lastErr = "安装 CodeBuddy CLI v\(cliVersion) 失败"
                var lastCode: Int32 = 1

                for source in cliSources {
                    let statusText = "正在从\(source.label)安装独立版 CodeBuddy CLI v\(cliVersion)…"
                    activeTaskStatus = statusText
                    appendLog(statusText)
                    let res = try await runner.run(
                        executable: "/bin/zsh",
                        arguments: ["-lc", source.script],
                        currentDirectory: nil,
                        extraEnv: proxyEnv,
                        timeoutSeconds: 600
                    )
                    appendLog(res.stdout)
                    if res.succeeded {
                        installed = true
                        break
                    }
                    lastCode = res.exitCode
                    let detail = res.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
                    lastErr = detail.isEmpty ? "退出码 \(res.exitCode)" : detail
                    appendLog("\(source.label)安装 CodeBuddy CLI v\(cliVersion) 未成功：\(lastErr)")
                }

                if !installed, let npm = detector.findExecutable(named: "npm") {
                    let npmPkg = "@tencent-ai/codebuddy-code@\(cliVersion)"
                    activeTaskStatus = "正在通过淘宝 npmmirror 镜像安装 \(npmPkg)（v\(cliVersion)）…"
                    appendLog("尝试通过淘宝 npmmirror 镜像安装 \(npmPkg)（v\(cliVersion)）…")
                    let npmRes = try await runner.run(
                        executable: npm,
                        arguments: ["install", "-g", npmPkg, "--registry=https://registry.npmmirror.com"],
                        currentDirectory: nil,
                        extraEnv: proxyEnv,
                        timeoutSeconds: 600
                    )
                    appendLog(npmRes.stdout)
                    if npmRes.succeeded {
                        installed = true
                    } else {
                        lastCode = npmRes.exitCode
                        let detail = npmRes.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
                        lastErr = detail.isEmpty ? lastErr : detail
                    }
                }

                if !installed {
                    throw NSError(domain: "Onboarding", code: Int(lastCode), userInfo: [
                        NSLocalizedDescriptionKey: lastErr
                    ])
                }
            default:
                guard let brew = detector.findExecutable(named: "brew") else {
                    throw NSError(domain: "Onboarding", code: 2, userInfo: [
                        NSLocalizedDescriptionKey: "未找到 Homebrew，请先点击上方的「在终端中安装 Homebrew」。"
                    ])
                }
                var tunaEnv = proxyEnv
                tunaEnv["HOMEBREW_NO_AUTO_UPDATE"] = "1"
                tunaEnv["HOMEBREW_INSTALL_FROM_API"] = "1"
                tunaEnv["HOMEBREW_API_DOMAIN"] = "https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles/api"
                tunaEnv["HOMEBREW_BOTTLE_DOMAIN"] = "https://mirrors.tuna.tsinghua.edu.cn/homebrew-bottles"

                activeTaskStatus = "正在通过清华 Homebrew 镜像安装 \(toolName)…"
                appendLog("正在通过清华 Homebrew 镜像安装 \(toolName)…")
                let tunaRes = try await runner.run(
                    executable: brew,
                    arguments: ["install", toolName],
                    currentDirectory: nil,
                    extraEnv: tunaEnv,
                    timeoutSeconds: 600
                )
                appendLog(tunaRes.stdout)
                if !tunaRes.succeeded {
                    let tunaErr = tunaRes.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
                    activeTaskStatus = "清华镜像未成功，正在回退 Homebrew 官方源安装 \(toolName)…"
                    appendLog("清华镜像安装 \(toolName) 未成功（\(tunaErr)），回退 Homebrew 官方源重试…")
                    var officialEnv = proxyEnv
                    officialEnv["HOMEBREW_NO_AUTO_UPDATE"] = "1"
                    let res = try await runner.run(
                        executable: brew,
                        arguments: ["install", toolName],
                        currentDirectory: nil,
                        extraEnv: officialEnv,
                        timeoutSeconds: 600
                    )
                    appendLog(res.stdout)
                    if !res.succeeded {
                        throw NSError(domain: "Onboarding", code: Int(res.exitCode), userInfo: [
                            NSLocalizedDescriptionKey: res.stderr.isEmpty ? "安装 \(toolName) 失败" : res.stderr
                        ])
                    }
                }
                if toolName == "docker-buildx" {
                    ensureDockerBuildxPluginSymlink()
                }
            }
            capabilities = await detector.probeCapabilities()
        } catch {
            lastError = error.localizedDescription
            appendLog("错误：\(error.localizedDescription)")
        }
    }

    private func ensureDockerBuildxPluginSymlink() {
        let fm = FileManager.default
        let pluginDir = fm.homeDirectoryForCurrentUser.appendingPathComponent(".docker/cli-plugins", isDirectory: true)
        let dest = pluginDir.appendingPathComponent("docker-buildx")
        if fm.fileExists(atPath: dest.path) { return }
        let candidates = [
            "/opt/homebrew/opt/docker-buildx/bin/docker-buildx",
            "/usr/local/opt/docker-buildx/bin/docker-buildx"
        ]
        for src in candidates where fm.isExecutableFile(atPath: src) {
            try? fm.createDirectory(at: pluginDir, withIntermediateDirectories: true)
            try? fm.createSymbolicLink(atPath: dest.path, withDestinationPath: src)
            break
        }
    }

    private var defaultLoginWorkspaceURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support/WorkBuddyQQGateway/runtime", isDirectory: true)
    }

    public func refreshWorkBuddyLoginStatus() async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "workbuddy-probe"
        activeTaskStatus = "正在检测 WorkBuddy / CodeBuddy 账号登录状态…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            workbuddyLoggedIn = true
            workbuddyModelCount = 16
            workbuddyStatusDetail = "已登录（16 个模拟模型）"
            return
        }

        let cliInfo = await authHelper.inspectCLI()
        workbuddyVersion = cliInfo.version
        workbuddyLoggedIn = cliInfo.loggedIn
        workbuddyModelCount = cliInfo.modelCount
        workbuddyStatusDetail = cliInfo.detail

        if cliInfo.loggedIn {
            appendLog("WorkBuddy 登录已就绪：\(cliInfo.detail ?? "已登录")")
        } else {
            appendLog("WorkBuddy 账号探测结果：\(cliInfo.detail ?? "尚未登录")")
        }
    }

    public func cancelWorkBuddyLogin() {
        authHelper.cancelActiveLogin()
        appendLog("已取消 WorkBuddy 登录。")
    }

    public func startWorkBuddyLogin() async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "workbuddy-login"
        activeTaskStatus = "正在准备\(selectedLoginSite.rawValue)浏览器登录…"
        lastError = nil
        capturedAuthURL = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            workbuddyLoggedIn = true
            workbuddyModelCount = 16
            workbuddyStatusDetail = "已登录（模拟）"
            return
        }

        do {
            let status = try await authHelper.startAutomatedBrowserLogin(
                site: selectedLoginSite,
                workingDirectory: defaultLoginWorkspaceURL,
                wasAlreadyLoggedIn: workbuddyLoggedIn,
                onStage: { [weak self] stage in
                    Task { @MainActor [weak self] in
                        self?.activeTaskStatus = stage
                    }
                },
                onAuthURL: { [weak self] url in
                    Task { @MainActor [weak self] in
                        self?.capturedAuthURL = url
                    }
                },
                onLog: { [weak self] chunk in
                    Task { @MainActor [weak self] in
                        self?.appendLog(chunk)
                    }
                }
            )
            workbuddyVersion = status.version
            workbuddyLoggedIn = status.loggedIn
            workbuddyModelCount = status.modelCount
            workbuddyStatusDetail = status.detail
            if status.loggedIn {
                appendLog("WorkBuddy 账号登录成功：\(status.detail ?? "已登录")")
            }
        } catch is CancellationError {
            appendLog("已取消 WorkBuddy 账号登录。")
        } catch {
            lastError = error.localizedDescription
            appendLog("WorkBuddy 登录未完成：\(error.localizedDescription)")
        }
    }

    public func logoutWorkBuddy() async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "workbuddy-logout"
        activeTaskStatus = "正在退出当前 WorkBuddy / CodeBuddy 账号…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            workbuddyLoggedIn = false
            workbuddyModelCount = 0
            workbuddyStatusDetail = "尚未登录"
            capturedAuthURL = nil
            return
        }

        do {
            let status = try await authHelper.logout(workingDirectory: defaultLoginWorkspaceURL)
            workbuddyVersion = status.version
            workbuddyLoggedIn = status.loggedIn
            workbuddyModelCount = status.modelCount
            workbuddyStatusDetail = status.detail
            capturedAuthURL = nil
            appendLog(status.loggedIn ? "退出登录未生效：\(status.detail ?? "")" : "已退出 WorkBuddy 账号。")
        } catch {
            lastError = error.localizedDescription
            appendLog("退出登录失败：\(error.localizedDescription)")
        }
    }

    public func openTerminalFallbackLogin() async {
        guard !isBusy else { return }
        lastError = nil
        do {
            let cli = try await authHelper.openTerminalForInteractiveLogin()
            appendLog("已打开「终端」手动执行 \(cli)；完成登录后请点击「刷新登录状态」。")
        } catch {
            lastError = error.localizedDescription
        }
    }

    public nonisolated static func filterSnowlumaImages(from images: [String]) -> [String] {
        let keywords = ["snowluma", "qq", "napcat", "llonebot", "onebot"]
        return images
            .filter { image in
                let lower = image.lowercased()
                return keywords.contains { lower.contains($0) }
            }
            .sorted { lhs, rhs in
                let lMatch = lhs.lowercased().contains("snowluma")
                let rMatch = rhs.lowercased().contains("snowluma")
                if lMatch != rMatch { return lMatch }
                return lhs < rhs
            }
    }

    public nonisolated static func parseLoadedDockerImage(from output: String) -> String? {
        for rawLine in output.split(whereSeparator: \.isNewline) {
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.hasPrefix("Loaded image:") {
                let tag = line.replacingOccurrences(of: "Loaded image:", with: "").trimmingCharacters(in: .whitespaces)
                if !tag.isEmpty { return tag }
            }
            if line.hasPrefix("Loaded image ID:") {
                let id = line.replacingOccurrences(of: "Loaded image ID:", with: "").trimmingCharacters(in: .whitespaces)
                if !id.isEmpty { return id }
            }
        }
        return nil
    }

    public func refreshLocalDockerImages(dockerContext: String = "colima-snowluma") async {
        guard let docker = detector.findExecutable(named: "docker") else { return }
        guard let res = try? await runner.run(
            executable: docker,
            arguments: ["--context", dockerContext, "images", "--format", "{{.Repository}}:{{.Tag}}"],
            currentDirectory: nil,
            extraEnv: [:],
            timeoutSeconds: 8
        ), res.succeeded else {
            return
        }
        let images = res.stdout
            .split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && !$0.contains("<none>") }
            .sorted { lhs, rhs in
                let lMatch = lhs.lowercased().contains("snowluma")
                let rMatch = rhs.lowercased().contains("snowluma")
                if lMatch != rMatch { return lMatch }
                return lhs < rhs
            }
        allDockerImages = images
        let filtered = Self.filterSnowlumaImages(from: images)
        availableDockerImages = filtered.isEmpty ? images : filtered
        if !displayedDockerImages.contains(selectedImageTag), let first = displayedDockerImages.first {
            selectedImageTag = first
        }
    }

    public nonisolated static func resolveRemoteImageCandidates(
        preset: SnowlumaMirrorPreset,
        customImageReference: String
    ) -> [String] {
        switch preset {
        case .autoFallback:
            return SnowlumaMirrorPreset.builtinImageCandidates
        case .mirror1ms:
            return [SnowlumaMirrorPreset.mirror1msImageRef]
        case .mirrorChenby:
            return [SnowlumaMirrorPreset.mirrorChenbyImageRef]
        case .ghcrOfficial:
            return [SnowlumaMirrorPreset.officialImageRef]
        case .custom:
            let trimmed = customImageReference.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, trimmed.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
                return []
            }
            return [trimmed]
        }
    }

    public func pullSnowlumaImage(
        dockerExecutable: String,
        dockerContext: String,
        candidates: [String]
    ) async throws -> String {
        guard !candidates.isEmpty else {
            throw NSError(domain: "Onboarding", code: 14, userInfo: [
                NSLocalizedDescriptionKey: "请输入有效的 Docker 镜像地址（不能包含空格，例如 ghcr.1ms.run/zhx57/snowluma:latest）。"
            ])
        }

        var lastFailure = "未知错误"
        for (index, imageRef) in candidates.enumerated() {
            activeTaskStatus = "2/4 正在拉取 SnowLuma ARM64 镜像（\(index + 1)/\(candidates.count)）：\(imageRef)（首次约需 1–5 分钟）…"
            appendLog("2/4 正在从镜像源拉取 linux/arm64 镜像：\(imageRef)…")
            let pullRes = try await runner.run(
                executable: dockerExecutable,
                arguments: ["--context", dockerContext, "pull", "--platform", "linux/arm64", imageRef],
                currentDirectory: nil,
                extraEnv: ShellRunner.systemProxyEnvironment(),
                timeoutSeconds: 1800
            )
            if !pullRes.stdout.isEmpty {
                appendLog(pullRes.stdout)
            }
            if pullRes.succeeded {
                appendLog("镜像拉取成功：\(imageRef)")
                return imageRef
            }

            let detail = pullRes.stderr.isEmpty ? pullRes.stdout : pullRes.stderr
            lastFailure = detail.trimmingCharacters(in: .whitespacesAndNewlines)
            if lastFailure.isEmpty {
                lastFailure = "exit code \(pullRes.exitCode)"
            }
            appendLog("拉取失败（\(imageRef)）：\(lastFailure)")
            if index + 1 < candidates.count {
                appendLog("镜像源 \(imageRef) 拉取失败，自动回退到下一个备用源…")
            }
        }

        throw NSError(domain: "Onboarding", code: 15, userInfo: [
            NSLocalizedDescriptionKey: "所有镜像源拉取均失败（已尝试：\(candidates.joined(separator: ", "))）。最后错误：\(lastFailure)。建议检查网络/代理，或切换为自定义镜像地址、导入离线镜像包。"
        ])
    }

    public func readKeychainSecretForCopy(_ account: KeychainAccount) -> String? {
        keychain.read(account: account)
    }

    public func initializeColimaAndSnowluma(
        colimaProfile: String = "snowluma",
        dockerContext: String = "colima-snowluma",
        containerName: String = "snowluma",
        imageTag: String? = nil
    ) async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "vm-init"
        activeTaskStatus = "1/4 正在启动 Colima ARM64 虚拟机…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        // Always inspect the current mounts. A previously detected container may
        // have been stopped or replaced while the setup window was open.
        containerReady = false
        containerVerified = false

        if dryRun {
            generatedVNCPassword = "dryrun-vnc-password"
            colimaRunning = true
            containerReady = true
            containerVerified = true
            appendLog("[Dry-Run] 模拟以「\(imageSourceMode.rawValue)」模式初始化 Colima(\(colimaProfile)) 与容器(\(containerName))。")
            return
        }

        guard let colima = detector.findExecutable(named: "colima"),
              let docker = detector.findExecutable(named: "docker") else {
            lastError = "缺少 Colima 或 Docker CLI，请返回 Step 2 安装。"
            return
        }

        do {
            appendLog("1/4 启动 Colima ARM64 虚拟机（profile: \(colimaProfile)）…")
            let check = try await runner.run(executable: docker, arguments: ["--context", dockerContext, "info"],
                currentDirectory: nil, extraEnv: [:], timeoutSeconds: 8)
            if !check.succeeded {
                let profile = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".colima/\(colimaProfile)/colima.yaml")
                let options = FileManager.default.fileExists(atPath: profile.path) ? [] :
                    ["--runtime", "docker", "--arch", "aarch64", "--vm-type", "vz", "--mount-type", "virtiofs", "--cpus", "4", "--memory", "6", "--disk", "20"]
                let vmRes = try await runner.run(executable: colima, arguments: ["start", "--profile", colimaProfile] + options,
                    currentDirectory: nil, extraEnv: ShellRunner.systemProxyEnvironment(), timeoutSeconds: 900)
                guard vmRes.succeeded else {
                    throw NSError(domain: "Onboarding", code: Int(vmRes.exitCode), userInfo: [NSLocalizedDescriptionKey: "Colima 启动失败"])
                }
            } else {
                appendLog("共用当前运行的 Colima，保留现有配置。")
            }
            colimaRunning = true

            // Guard against overwriting an existing container
            let inspectRes = try await runner.run(
                executable: docker,
                arguments: ["--context", dockerContext, "inspect", "-f", DeploymentDetector.containerProbe, containerName],
                currentDirectory: nil,
                extraEnv: [:],
                timeoutSeconds: 6
            )
            if inspectRes.succeeded {
                guard DeploymentDetector.ownedState(inspectRes) != nil else {
                    lastError = "同名容器归属或数据卷挂载不符，已停止初始化，未修改已有容器。"
                    return
                }
                appendLog("容器 \(containerName) 已存在，直接启动而不重建。")
                let started = try await runner.run(
                    executable: docker,
                    arguments: ["--context", dockerContext, "start", containerName],
                    currentDirectory: nil,
                    extraEnv: [:],
                    timeoutSeconds: 30
                )
                guard started.succeeded else { lastError = "启动WB 版容器失败 " + started.stderr; return }
                containerReady = true
                containerVerified = true
                return
            }

            // 2/4 Prepare SnowLuma image from selected source
            var resolvedImageTag = imageTag ?? selectedImageTag
            switch imageSourceMode {
            case .remoteRegistryPull:
                let candidates = Self.resolveRemoteImageCandidates(
                    preset: selectedMirrorPreset,
                    customImageReference: customRemoteImageRef
                )
                let pulled = try await pullSnowlumaImage(
                    dockerExecutable: docker,
                    dockerContext: dockerContext,
                    candidates: candidates
                )
                resolvedImageTag = pulled
                selectedImageTag = pulled

            case .existingLocalImage:
                await refreshLocalDockerImages(dockerContext: dockerContext)
                if !displayedDockerImages.isEmpty && !displayedDockerImages.contains(resolvedImageTag) {
                    resolvedImageTag = displayedDockerImages.first ?? resolvedImageTag
                }
                let imgCheck = try await runner.run(
                    executable: docker,
                    arguments: ["--context", dockerContext, "image", "inspect", resolvedImageTag],
                    currentDirectory: nil,
                    extraEnv: [:],
                    timeoutSeconds: 6
                )
                guard imgCheck.succeeded else {
                    throw NSError(domain: "Onboarding", code: 10, userInfo: [
                        NSLocalizedDescriptionKey: "本机未找到镜像 \(resolvedImageTag)，请切换为「从内置镜像源在线下载」、「导入离线镜像包」或「从本地 / NAS 工程目录构建」。"
                    ])
                }
                appendLog("2/4 使用本机已有镜像：\(resolvedImageTag)")

            case .offlineArchiveTar:
                guard let archiveURL = selectedArchiveURL else {
                    throw NSError(domain: "Onboarding", code: 11, userInfo: [
                        NSLocalizedDescriptionKey: "请先选择 SnowLuma 离线镜像包（.tar 或 .tar.gz）。"
                    ])
                }
                activeTaskStatus = "2/4 正在导入离线镜像包：\(archiveURL.lastPathComponent)（解压约需 1–3 分钟）…"
                appendLog("2/4 正在导入离线镜像包：\(archiveURL.lastPathComponent)…")
                let loadRes = try await runner.run(
                    executable: docker,
                    arguments: ["--context", dockerContext, "load", "-i", archiveURL.path],
                    currentDirectory: nil,
                    extraEnv: [:],
                    timeoutSeconds: 600
                )
                appendLog(loadRes.stdout)
                guard loadRes.succeeded else {
                    throw NSError(domain: "Onboarding", code: Int(loadRes.exitCode), userInfo: [
                        NSLocalizedDescriptionKey: loadRes.stderr.isEmpty ? "导入离线镜像包失败" : loadRes.stderr
                    ])
                }
                if let loaded = Self.parseLoadedDockerImage(from: loadRes.stdout) {
                    resolvedImageTag = loaded
                    selectedImageTag = loaded
                } else {
                    await refreshLocalDockerImages(dockerContext: dockerContext)
                    if let first = availableDockerImages.first {
                        resolvedImageTag = first
                        selectedImageTag = first
                    }
                }
                appendLog("离线镜像导入完成：\(resolvedImageTag)")

            case .localProjectFolder:
                guard let folderURL = selectedProjectFolderURL else {
                    throw NSError(domain: "Onboarding", code: 12, userInfo: [
                        NSLocalizedDescriptionKey: "请先选择包含 Dockerfile 的 SnowLuma 工程目录（本地或已挂载 NAS）。"
                    ])
                }
                let dockerfile = folderURL.appendingPathComponent("Dockerfile")
                guard FileManager.default.fileExists(atPath: dockerfile.path) else {
                    throw NSError(domain: "Onboarding", code: 13, userInfo: [
                        NSLocalizedDescriptionKey: "所选目录下未找到 Dockerfile：\(folderURL.path)"
                    ])
                }
                resolvedImageTag = "snowluma-local:custom"
                activeTaskStatus = "2/4 正在从工程目录构建 linux/arm64 镜像（可能需要数分钟）…"
                appendLog("2/4 正在从工程目录构建 linux/arm64 镜像（可能需要数分钟）：\(folderURL.path)…")
                let buildxRes = try await runner.run(
                    executable: docker,
                    arguments: [
                        "--context", dockerContext, "buildx", "build",
                        "--platform", "linux/arm64", "-t", resolvedImageTag, "--load", folderURL.path
                    ],
                    currentDirectory: folderURL,
                    extraEnv: [:],
                    timeoutSeconds: 1800
                )
                appendLog(buildxRes.stdout)
                if !buildxRes.succeeded {
                    appendLog("buildx 构建未成功，尝试使用标准 docker build…")
                    let fallbackBuild = try await runner.run(
                        executable: docker,
                        arguments: [
                            "--context", dockerContext, "build",
                            "--platform", "linux/arm64", "-t", resolvedImageTag, folderURL.path
                        ],
                        currentDirectory: folderURL,
                        extraEnv: [:],
                        timeoutSeconds: 1800
                    )
                    appendLog(fallbackBuild.stdout)
                    guard fallbackBuild.succeeded else {
                        throw NSError(domain: "Onboarding", code: Int(fallbackBuild.exitCode), userInfo: [
                            NSLocalizedDescriptionKey: fallbackBuild.stderr.isEmpty ? "构建 SnowLuma 镜像失败" : fallbackBuild.stderr
                        ])
                    }
                }
                selectedImageTag = resolvedImageTag
            }

            activeTaskStatus = "3/4 正在生成 VNC 密码并写入钥匙串…"
            appendLog("3/4 生成随机 VNC 密码并写入 macOS 钥匙串…")
            let vncPass = String((try KeychainStore.generateHexSecret(byteCount: 8)).prefix(16))
            try keychain.write(vncPass, account: .snowlumaVncPassword)
            generatedVNCPassword = vncPass

            activeTaskStatus = "4/4 正在创建数据卷并启动 \(containerName) 容器…"
            appendLog("4/4 创建持久化数据卷与 \(containerName) 容器（仅绑定 127.0.0.1）…")
            let volumes = DeploymentDetector.volumeBindings.map { String($0.prefix { $0 != ":" }) }
            var unlabelled = [String]()
            for volume in volumes {
                let existing = try await runner.run(executable: docker,
                    arguments: ["--context", dockerContext, "volume", "inspect", "-f", "{{if .Labels}}{{index .Labels \"local.workbuddy.qq-agent-gateway.owner\"}}{{end}}", volume],
                    currentDirectory: nil, extraEnv: [:], timeoutSeconds: 8)
                guard existing.succeeded else { continue }
                let owner = existing.stdout.trimmingCharacters(in: .whitespacesAndNewlines)
                if owner.isEmpty { unlabelled.append(volume) }
                else if owner != "1" { lastError = "同名数据卷归属不符，未挂载。"; return }
            }
            if !unlabelled.isEmpty {
                // Old deployments may have kept only the three pre-label volumes.
                // Never infer ownership from a single volume name.
                guard unlabelled == volumes else { lastError = "旧版 QQ 数据卷不完整，已保留，请核实后重试。"; return }
                let refs = try await runner.run(executable: docker,
                    arguments: ["--context", dockerContext, "ps", "-aq"] + volumes.flatMap { ["--filter", "volume=" + $0] },
                    currentDirectory: nil, extraEnv: [:], timeoutSeconds: 8)
                guard refs.succeeded, refs.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                    lastError = "旧版 QQ 数据卷仍被使用或无法核对，已保留。"; return
                }
                let alert = NSAlert()
                alert.messageText = "继续使用旧版 WorkBuddy 的 QQ 登录数据？"
                alert.informativeText = "找到三个没有归属标记的旧数据卷。请核实它们属于本版网关后再连接。\n" + volumes.joined(separator: "、")
                alert.addButton(withTitle: "暂不连接")
                alert.addButton(withTitle: "确认并复用")
                guard alert.runModal() == .alertSecondButtonReturn else {
                    lastError = "已保留原有数据卷。确认来源后可以重试。"; return
                }
            }
            for volume in volumes where !unlabelled.contains(volume) {
                let created = try await runner.run(
                    executable: docker,
                    arguments: ["--context", dockerContext, "volume", "create", "--label", "local.workbuddy.qq-agent-gateway.owner=1", volume],
                    currentDirectory: nil,
                    extraEnv: [:],
                    timeoutSeconds: 10
                )
                guard created.succeeded else { lastError = "创建本版 QQ 数据卷失败"; return }
            }

            let runRes = try await runner.run(
                executable: docker,
                arguments: [
                    "--context", dockerContext, "run", "-d",
                    "--name", containerName,
                    "--restart", "unless-stopped",
                    "--shm-size=1g",
                    "--cap-add=SYS_PTRACE",
                    "--security-opt", "seccomp=unconfined",
                    "--ulimit", "core=0:0",
                    "-e", "VNC_PASSWD",
                    "--label", "local.workbuddy.qq-agent-gateway.owner=1"
                ] + DeploymentDetector.volumeBindings.flatMap { ["-v", $0] } + [
                    "-p", "127.0.0.1:3000:3000",
                    "-p", "127.0.0.1:3001:3001",
                    "-p", "127.0.0.1:5099:5099",
                    "-p", "127.0.0.1:6081:6081",
                    "--add-host", "host.docker.internal:host-gateway",
                    resolvedImageTag
                ],
                currentDirectory: nil,
                extraEnv: ["VNC_PASSWD": vncPass],
                timeoutSeconds: 120
            )
            appendLog(runRes.stdout)
            guard runRes.succeeded else {
                throw NSError(domain: "Onboarding", code: Int(runRes.exitCode), userInfo: [
                    NSLocalizedDescriptionKey: runRes.stderr.isEmpty ? "创建 SnowLuma 容器失败" : runRes.stderr
                ])
            }
            let mounted = try await runner.run(executable: docker,
                arguments: ["--context", dockerContext, "inspect", "-f", DeploymentDetector.containerProbe, containerName],
                currentDirectory: nil, extraEnv: [:], timeoutSeconds: 8)
            guard DeploymentDetector.ownedState(mounted) == true else {
                lastError = "新容器未运行或挂载与WB 版不符，已停止后续配置。"
                return
            }
            containerReady = true
            containerVerified = true
        } catch {
            lastError = error.localizedDescription
            appendLog("错误：\(error.localizedDescription)")
        }
    }

    public func validateQQInputs() -> String? {
        let pattern = #"^[1-9][0-9]{4,13}$"#
        let owner = ownerQQ.trimmingCharacters(in: .whitespacesAndNewlines)
        let bot = botQQ.trimmingCharacters(in: .whitespacesAndNewlines)
        guard owner.range(of: pattern, options: .regularExpression) != nil else {
            return "管理员 QQ 号须为 5–14 位数字"
        }
        guard bot.range(of: pattern, options: .regularExpression) != nil else {
            return "机器人小号 QQ 号须为 5–14 位数字"
        }
        guard owner != bot else {
            return "管理员 QQ 号与机器人小号 QQ 号不能相同"
        }
        return nil
    }

    public nonisolated static func buildMergedOneBotConfigJSON(
        existingJSON: String?,
        accessToken: String,
        hubPort: Int
    ) throws -> String {
        var root: [String: Any] = [
            "mode": "snapshot",
            "networks": [
                "httpServers": [] as [[String: Any]],
                "httpClients": [] as [[String: Any]],
                "wsServers": [] as [[String: Any]],
                "wsClients": [] as [[String: Any]]
            ]
        ]

        if let existingJSON,
           let data = existingJSON.data(using: .utf8),
           let parsed = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            for (k, v) in parsed {
                root[k] = v
            }
        }

        var networks = (root["networks"] as? [String: Any]) ?? [:]
        var httpServers = (networks["httpServers"] as? [[String: Any]]) ?? []
        var httpClients = (networks["httpClients"] as? [[String: Any]]) ?? []
        if networks["wsServers"] == nil { networks["wsServers"] = [] as [[String: Any]] }
        if networks["wsClients"] == nil { networks["wsClients"] = [] as [[String: Any]] }

        if let idx = httpServers.firstIndex(where: {
            ($0["name"] as? String) == "http-default" || ($0["port"] as? Int) == 3000
        }) {
            var item = httpServers[idx]
            item["name"] = (item["name"] as? String) ?? "http-default"
            item["accessToken"] = accessToken
            item["messageFormat"] = "array"
            item["reportSelfMessage"] = false
            item["host"] = "0.0.0.0"
            item["port"] = 3000
            item["path"] = "/"
            item["enableWebSocket"] = false
            httpServers[idx] = item
        } else {
            httpServers.append([
                "name": "http-default",
                "accessToken": accessToken,
                "messageFormat": "array",
                "reportSelfMessage": false,
                "host": "0.0.0.0",
                "port": 3000,
                "path": "/",
                "enableWebSocket": false
            ])
        }

        let callbackURL = "http://host.docker.internal:\(String(hubPort))/api/onebot/event"
        if let idx = httpClients.firstIndex(where: {
            ($0["name"] as? String) == "workbuddy-qq-gateway"
                || (($0["url"] as? String)?.contains("/api/onebot/event") == true)
        }) {
            var item = httpClients[idx]
            item["name"] = "workbuddy-qq-gateway"
            item["accessToken"] = accessToken
            item["messageFormat"] = "array"
            item["reportSelfMessage"] = false
            item["url"] = callbackURL
            httpClients[idx] = item
        } else {
            httpClients.append([
                "name": "workbuddy-qq-gateway",
                "accessToken": accessToken,
                "messageFormat": "array",
                "reportSelfMessage": false,
                "url": callbackURL
            ])
        }

        networks["httpServers"] = httpServers
        networks["httpClients"] = httpClients
        root["networks"] = networks

        let encoded = try JSONSerialization.data(
            withJSONObject: root,
            options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        )
        guard let str = String(data: encoded, encoding: .utf8) else {
            throw NSError(domain: "Onboarding", code: 40, userInfo: [
                NSLocalizedDescriptionKey: "序列化 OneBot 配置失败"
            ])
        }
        return str + "\n"
    }

    public func generateAndSaveCredentials(runtimePaths: RuntimePaths) async {
        lastError = nil
        do {
            _ = try saveCredentialsInternal(runtimePaths: runtimePaths)
            credentialsGenerated = true
            appendLog("已生成高熵凭据并写入 macOS 钥匙串与配置文件。")
        } catch {
            lastError = error.localizedDescription
        }
    }

    private func saveCredentialsInternal(runtimePaths: RuntimePaths) throws -> (hubToken: String, oneBotToken: String) {
        if let err = validateQQInputs() {
            throw NSError(domain: "Onboarding", code: 41, userInfo: [NSLocalizedDescriptionKey: err])
        }
        if dryRun {
            return ("dryrun-hub", "dryrun-onebot")
        }
        let hubToken: String
        if let existing = keychain.read(account: .hubApiToken), !existing.isEmpty {
            hubToken = existing
        } else {
            hubToken = try KeychainStore.generateHexSecret(byteCount: 32)
        }
        let oneBotToken: String
        if let existing = keychain.read(account: .oneBotApiToken), !existing.isEmpty {
            oneBotToken = existing
        } else {
            oneBotToken = try KeychainStore.generateHexSecret(byteCount: 32)
        }
        try keychain.write(hubToken, account: .hubApiToken)
        try keychain.write(oneBotToken, account: .oneBotApiToken)

        if let envFile = runtimePaths.envFileURL {
            try FileManager.default.createDirectory(at: envFile.deletingLastPathComponent(), withIntermediateDirectories: true)
            var lines = (try? String(contentsOf: envFile, encoding: .utf8))?
                .split(separator: "\n", omittingEmptySubsequences: false)
                .map(String.init) ?? []
            if lines.count == 1 && lines[0].isEmpty { lines = [] }
            let updates: [(String, String)] = [
                ("WORKBUDDY_QQ_OWNER_QQ_ID", ownerQQ.trimmingCharacters(in: .whitespacesAndNewlines)),
                ("WORKBUDDY_QQ_BOT_QQ_ID", botQQ.trimmingCharacters(in: .whitespacesAndNewlines)),
                ("WORKBUDDY_QQ_HOST", "127.0.0.1"),
                ("WORKBUDDY_QQ_PORT", "\(String(runtimePaths.hubPort))"),
                ("WORKBUDDY_QQ_DISABLE_AUTH", "0"),
                ("ONEBOT_API_BASE", "http://127.0.0.1:3000")
            ]
            for (key, value) in updates {
                if let idx = lines.firstIndex(where: { $0.hasPrefix("\(key)=") }) {
                    lines[idx] = "\(key)=\(value)"
                } else {
                    lines.append("\(key)=\(value)")
                }
            }
            let serialized = lines.joined(separator: "\n") + "\n"
            try serialized.write(to: envFile, atomically: true, encoding: .utf8)
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: envFile.path)
        }
        return (hubToken, oneBotToken)
    }

    public func syncSnowlumaOneBotConfig(
        runtimePaths: RuntimePaths,
        containerName: String = "snowluma",
        dockerContext: String = "colima-snowluma"
    ) async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "onebot-sync"
        activeTaskStatus = "正在生成凭据并写入 SnowLuma OneBot 配置…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            credentialsGenerated = true
            oneBotSynced = true
            twoWayConnectivityOK = true
            twoWayConnectivityMessage = "已自动同步 OneBot 配置（模拟）。"
            return
        }

        do {
            let (_, oneBotToken) = try saveCredentialsInternal(runtimePaths: runtimePaths)
            credentialsGenerated = true
            let cleanBotQQ = botQQ.trimmingCharacters(in: .whitespacesAndNewlines)

            guard let docker = detector.findExecutable(named: "docker") else {
                throw NSError(domain: "Onboarding", code: 42, userInfo: [
                    NSLocalizedDescriptionKey: "未找到 Docker CLI，请确认 Step 2/4 已就绪。"
                ])
            }

            let owned = try await runner.run(executable: docker,
                arguments: ["--context", dockerContext, "inspect", "-f", DeploymentDetector.containerProbe, containerName],
                currentDirectory: nil, extraEnv: [:], timeoutSeconds: 6)
            guard DeploymentDetector.ownedState(owned) == true else {
                lastError = "请先核对WB 版容器的运行状态、归属和三个专用数据卷。未写入 QQ 配置。"
                return
            }
            let configPath = "/app/data/config/onebot_\(cleanBotQQ).json"
            let readRes = try? await runner.run(
                executable: docker,
                arguments: ["--context", dockerContext, "exec", "-u", "node", containerName, "cat", configPath],
                currentDirectory: nil,
                extraEnv: [:],
                timeoutSeconds: 10
            )
            let existingJSON = (readRes?.succeeded == true) ? readRes?.stdout : nil
            let mergedJSON = try Self.buildMergedOneBotConfigJSON(
                existingJSON: existingJSON,
                accessToken: oneBotToken,
                hubPort: runtimePaths.hubPort
            )

            activeTaskStatus = "正在把新令牌与回调地址写入容器 (\(configPath))…"
            let writerJS = "const fs=require('fs');const p='/app/data/config/onebot_'+process.argv[1]+'.json';fs.mkdirSync('/app/data/config',{recursive:true});const data=fs.readFileSync(0,'utf8');fs.writeFileSync(p,data,{mode:0o600});"
            let writeRes = try await ShellRunner().runWithStdin(
                executable: docker,
                arguments: ["--context", dockerContext, "exec", "-i", "-u", "node", containerName, "node", "-e", writerJS, cleanBotQQ],
                stdinData: Data(mergedJSON.utf8),
                currentDirectory: nil,
                extraEnv: [:],
                timeoutSeconds: 15
            )
            guard writeRes.succeeded else {
                throw NSError(domain: "Onboarding", code: Int(writeRes.exitCode), userInfo: [
                    NSLocalizedDescriptionKey: writeRes.stderr.isEmpty ? "写入 SnowLuma 配置失败，请确认容器处于运行状态。" : writeRes.stderr
                ])
            }
            oneBotSynced = true

            activeTaskStatus = "正在检测 OneBot 3000 端口当前状态…"
            var req = URLRequest(url: URL(string: "http://127.0.0.1:3000/get_login_info")!)
            req.httpMethod = "GET"
            req.timeoutInterval = 3
            req.setValue("Bearer \(oneBotToken)", forHTTPHeaderField: "Authorization")

            let pendingLoginMessage = "OneBot 配置已写入容器。请打开下方扫码桌面登录，向导会自动检测 QQ 状态。"
            if let (data, resp) = try? await URLSession.shared.data(for: req),
               let http = resp as? HTTPURLResponse {
                if (200..<300).contains(http.statusCode) {
                    if let login = Self.parseOneBotLoginInfo(from: data) {
                        let suffix = login.uid.map { " (\($0))" } ?? ""
                        twoWayConnectivityOK = true
                        twoWayConnectivityMessage = "OneBot 配置已同步！QQ 小号「\(login.nickname)」\(suffix) 已在线连通，无需重启容器。"
                    } else {
                        twoWayConnectivityOK = false
                        twoWayConnectivityMessage = pendingLoginMessage
                    }
                } else if http.statusCode == 401 || http.statusCode == 403 {
                    activeTaskStatus = "检测到容器正在使用旧令牌，正在重启 \(containerName) 加载新令牌…"
                    appendLog("已写入 \(configPath)，检测到旧令牌仍在生效，正在重启 \(containerName) 容器…")
                    let restartRes = try await runner.run(
                        executable: docker,
                        arguments: ["--context", dockerContext, "restart", containerName],
                        currentDirectory: nil,
                        extraEnv: [:],
                        timeoutSeconds: 60
                    )
                    guard restartRes.succeeded else {
                        throw NSError(domain: "Onboarding", code: Int(restartRes.exitCode), userInfo: [
                            NSLocalizedDescriptionKey: restartRes.stderr.isEmpty ? "重启 SnowLuma 容器失败。" : restartRes.stderr
                        ])
                    }
                    twoWayConnectivityOK = false
                    twoWayConnectivityMessage = "新令牌已写入并重启 SnowLuma 容器。请打开下方扫码桌面重新登录，向导会自动检测 QQ 状态。"
                } else {
                    twoWayConnectivityOK = false
                    twoWayConnectivityMessage = pendingLoginMessage
                }
            } else {
                twoWayConnectivityOK = false
                twoWayConnectivityMessage = pendingLoginMessage
            }
            appendLog(twoWayConnectivityMessage)
        } catch {
            lastError = error.localizedDescription
            appendLog("同步 SnowLuma 配置失败：\(error.localizedDescription)")
        }
    }

    private nonisolated static func parseOneBotLoginInfo(from data: Data) -> (nickname: String, uid: String?)? {
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let payload = obj["data"] as? [String: Any] else {
            return nil
        }
        let status = (obj["status"] as? String)?.lowercased()
        let retcode = obj["retcode"] as? Int
        let nick = (payload["nickname"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let uid: String? = {
            if let n = payload["user_id"] as? Int64 { return String(n) }
            if let n = payload["user_id"] as? Int { return String(n) }
            if let s = payload["user_id"] as? String { return s }
            return nil
        }()
        guard status != "failed", retcode == nil || retcode == 0,
              let uid, let userId = Int64(uid), userId > 0 else {
            return nil
        }
        return (nickname: (nick?.isEmpty == false) ? nick! : "已登录", uid: uid)
    }

    private func requestLocalOneBotLogin() async throws -> (Data, URLResponse) {
        var request = URLRequest(url: URL(string: "http://127.0.0.1:3000/get_login_info")!)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 3
        if let oneBotToken = keychain.read(account: .oneBotApiToken), !oneBotToken.isEmpty {
            request.setValue("Bearer \(oneBotToken)", forHTTPHeaderField: "Authorization")
        }
        return try await URLSession.shared.data(for: request)
    }

    func probeLocalQQLogin() async -> OneBotMaintenanceInfo? {
        guard !dryRun,
              let (data, response) = try? await requestLocalOneBotLogin(),
              let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
              let login = Self.parseOneBotLoginInfo(from: data), let userId = login.uid.flatMap(Int64.init)
        else { return nil }
        return OneBotMaintenanceInfo(ok: true, login: .init(user_id: userId, nickname: login.nickname), status: nil, error: nil)
    }

    public func testTwoWayConnectivity(supervisor: RuntimeSupervisor) async {
        guard !isBusy else { return }
        isBusy = true
        activeTaskKey = "connectivity"
        activeTaskStatus = "正在检测 OneBot 与 QQ 小号连通状态…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        if dryRun {
            twoWayConnectivityOK = true
            twoWayConnectivityMessage = "[Dry-Run] 双向连通校验通过（Hub ⇄ OneBot）。"
            appendLog(twoWayConnectivityMessage)
            return
        }

        do {
            if await supervisor.checkHubHealth()?.ok == true {
                let token = keychain.read(account: .hubApiToken) ?? ""
                let client = GatewayAPIClient(baseURL: await supervisor.hubBaseURL(), token: token)
                let status = try await client.fetchQQLoginStatus()
                if status?.isOnline == true {
                    let nick = status?.login?.nickname ?? "已登录"
                    twoWayConnectivityOK = true
                    twoWayConnectivityMessage = "双向连通正常：QQ 小号「\(nick)」在线。"
                } else {
                    twoWayConnectivityOK = false
                    twoWayConnectivityMessage = status?.error ?? "OneBot 尚未就绪，请确认已完成扫码并开启 HTTP 3000。"
                }
                return
            }

            // During Step 5 of a fresh install the Hub starts in Step 6, so probe OneBot HTTP directly.
            let (data, response) = try await requestLocalOneBotLogin()
            guard let http = response as? HTTPURLResponse else {
                twoWayConnectivityOK = false
                twoWayConnectivityMessage = "OneBot 返回了无效响应，请确认 SnowLuma 容器正在运行。"
                return
            }
            if http.statusCode == 401 || http.statusCode == 403 {
                twoWayConnectivityOK = false
                twoWayConnectivityMessage = "OneBot 令牌不匹配（HTTP \(http.statusCode)），请点击上方第 2 步「一键写入 SnowLuma 配置」（或在 5099 手动更新令牌）。"
                return
            }
            guard (200..<300).contains(http.statusCode) else {
                twoWayConnectivityOK = false
                twoWayConnectivityMessage = "OneBot 暂未就绪（HTTP \(http.statusCode)），请确认已在 noVNC (6081) 扫码登录 QQ 并在 5099 开启 HTTP 3000。"
                return
            }
            if let login = Self.parseOneBotLoginInfo(from: data) {
                let uidSuffix = login.uid.map { " (\($0))" } ?? ""
                twoWayConnectivityOK = true
                twoWayConnectivityMessage = "OneBot 正向连通正常：QQ 小号「\(login.nickname)」\(uidSuffix) 在线。进入 Step 6 启动网关后将自动完成双向对接。"
                appendLog(twoWayConnectivityMessage)
                return
            }
            twoWayConnectivityOK = false
            twoWayConnectivityMessage = "OneBot 已响应但尚未检测到 QQ 登录态，请先点击第 3 步「打开 QQ 扫码桌面 (noVNC 6081)」扫码登录机器人小号。"
        } catch {
            twoWayConnectivityOK = false
            var webUIReq = URLRequest(url: URL(string: "http://127.0.0.1:5099/")!)
            webUIReq.httpMethod = "GET"
            webUIReq.timeoutInterval = 2
            if let (_, resp) = try? await URLSession.shared.data(for: webUIReq),
               resp is HTTPURLResponse {
                twoWayConnectivityMessage = "SnowLuma 容器与管理页 (5099) 正常，但 OneBot 3000 端口尚未开启——通常是因为机器人 QQ 小号还未在 noVNC (6081) 完成登录。请先点击上方第 3 步登录 QQ 后再测试。"
            } else {
                twoWayConnectivityMessage = "连通性检测失败（\(error.localizedDescription)）。请确认 Step 4 容器已启动，并在 SnowLuma 管理页 (5099) 开启了正向 HTTP 3000 与反向 HTTP 上报。"
            }
        }
    }

    public func stagePersonaFileFromURL(_ url: URL) {
        do {
            let bundle = try personaPortability.loadBundle(from: url)
            importedPersonaBundle = bundle
            importedPersonaPreview = "已选择人格「\(bundle.effectiveName)」（\(bundle.examples.examples.count) 条情境示例，\(bundle.effectiveCatchphrases.count) 条口头禅）"
            appendLog(importedPersonaPreview ?? "")
        } catch {
            lastError = error.localizedDescription
        }
    }

    public func finishOnboarding(supervisor: RuntimeSupervisor, appState: AppState) async -> Bool {
        guard !isBusy else { return false }
        if !dryRun && currentStep == .permissionsAndLaunch {
            let required = resumeStep(upTo: currentStep, isQQOnline: appState.isQQOneBotOnline)
            if required != currentStep {
                currentStep = required
                lastError = "请重新检查「\(required.title)」，完成后再启动。"
                return false
            }
        }
        isBusy = true
        activeTaskKey = "finish"
        activeTaskStatus = "正在启动后台网关并连接主界面…"
        lastError = nil
        defer {
            isBusy = false
            activeTaskKey = nil
            activeTaskStatus = nil
        }

        let paths = await supervisor.currentPaths()
        do {
            if let bundle = importedPersonaBundle, !dryRun {
                try personaPortability.writeBundleOffline(bundle, intoDataDirectory: paths.dataDir)
                appendLog("已将人格「\(bundle.effectiveName)」导入数据目录。")
            }
            if !dryRun {
                if !paths.isTakeover {
                    await launchAgents.removePlist(label: DeploymentDetector.hubPlistLabel, plistURL: launchAgents.hubPlistURL)
                    await launchAgents.removePlist(label: DeploymentDetector.qqRuntimePlistLabel, plistURL: launchAgents.qqRuntimePlistURL)
                    if enableLaunchAtLogin {
                        try await launchAgents.installAppLoginAgent()
                    } else {
                        await launchAgents.removeAppLoginAgent()
                    }
                }
                try await supervisor.startHub()
                appendLog(enableLaunchAtLogin && !paths.isTakeover ? "已开启随开机启动应用，网关已就绪。" : "本地网关已就绪。")
            }
            await appState.reconnectAfterOnboarding()
            return true
        } catch {
            lastError = error.localizedDescription
            appendLog("启动网关失败：\(error.localizedDescription)")
            return false
        }
    }
}
