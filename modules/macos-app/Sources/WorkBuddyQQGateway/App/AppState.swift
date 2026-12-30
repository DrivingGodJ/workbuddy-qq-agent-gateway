import AppKit
import Foundation
import SwiftUI

public enum MainWorkspaceSection: String, CaseIterable, Identifiable, Sendable {
    case conversations = "会话"
    case qzone = "动态"
    case stickers = "表情包"

    public var id: String { rawValue }

    public var symbolName: String {
        switch self {
        case .conversations: return "bubble.left.and.bubble.right"
        case .qzone: return "sparkles.rectangle.stack"
        case .stickers: return "face.smiling"
        }
    }
}

public enum SelectedTargetKey: Hashable, Sendable {
    case group(String)
    case privateChat(String)
    case source(String)

    public var targetType: String {
        switch self {
        case .group: return "group"
        case .privateChat: return "private"
        case .source: return "source"
        }
    }

    public var targetId: String {
        switch self {
        case .group(let id), .privateChat(let id), .source(let id):
            return id
        }
    }

    public var storageKey: String {
        "\(targetType):\(targetId)"
    }
}

public enum EmbeddedWebSheetKind: Identifiable, Sendable {
    case noVNC
    case snowlumaWebUI

    public var id: String {
        switch self {
        case .noVNC: return "novnc"
        case .snowlumaWebUI: return "snowluma-webui"
        }
    }

    public var title: String {
        switch self {
        case .noVNC: return "QQ 小号扫码桌面（noVNC 6081）"
        case .snowlumaWebUI: return "SnowLuma 高级管理（5099）"
        }
    }

    public var url: URL {
        switch self {
        case .noVNC: return URL(string: "http://127.0.0.1:6081/")!
        case .snowlumaWebUI: return URL(string: "http://127.0.0.1:5099/")!
        }
    }
}

public enum QQLoginPromptMode: Equatable, Sendable {
    case needsAutoLoginCheck
    case needsQRLogin
}

public enum OverallHealthLevel: Sendable {
    case allHealthy
    case degraded
    case offline

    public var color: Color {
        switch self {
        case .allHealthy: return .green
        case .degraded: return .orange
        case .offline: return .red
        }
    }

    public var symbolName: String {
        switch self {
        case .allHealthy: return "bubble.left.and.bubble.right.fill"
        case .degraded: return "exclamationmark.bubble.fill"
        case .offline: return "bolt.horizontal.circle.fill"
        }
    }

    public var summary: String {
        switch self {
        case .allHealthy: return "服务在线"
        case .degraded: return "部分组件恢复中"
        case .offline: return "网关离线"
        }
    }
}

@MainActor
@Observable
public final class AppState {
    public static let keepColimaRunningOnQuitKey = "keepColimaRunningOnQuit"
    public static let onboardingCompletedKey = "onboardingCompleted"
    public static let onboardingResumeStepKey = "onboardingResumeStep"

    // Public reactive state
    public var gatewayState: GatewayState?
    public var maintenance: MaintenanceState?
    public private(set) var qqLoginStatus: OneBotMaintenanceInfo?
    public var storageUsage: StorageUsageReport?
    public var connectionStatus: GatewayConnectionStatus = .connecting
    public var deploymentMode: DeploymentMode = .freshInstall
    public var runtimePaths: RuntimePaths
    public var capabilities: EnvironmentCapabilities?
    public var colimaSnapshot: ColimaDockerSnapshot?
    public var launchAgentStatus: LaunchAgentStatus?
    public var appLoginAgentInstalled: Bool = false
    public var permissionSummary = SystemPermissionSummary(calendar: .notDetermined, reminders: .notDetermined, notifications: .notDetermined)
    public var keepAwakeEnabled: Bool = false
    public var keepColimaRunningOnQuit: Bool {
        didSet {
            userDefaults.set(keepColimaRunningOnQuit, forKey: Self.keepColimaRunningOnQuitKey)
        }
    }
    public let autoStartServicesOnLaunch: Bool = true
    public let stopAllServicesOnQuit: Bool = true
    public var isShuttingDown: Bool = false
    public var skipServiceShutdownOnNextQuit: Bool = false
    public var hasPerformedShutdown: Bool = false
    public var openMainWindowAction: (() -> Void)?

    // UI navigation state
    public var activeSection: MainWorkspaceSection = .conversations
    public var selectedTarget: SelectedTargetKey?
    public var inspectorPresented: Bool = true
    public var searchQuery: String = ""
    public var embeddedWebSheet: EmbeddedWebSheetKind?
    public var extensionTarget: String?
    public var settingsRequestedTab: String?
    public var pendingDeleteTarget: ConversationTarget?
    public var pendingResetTarget: ConversationTarget?

    // Banners & notices
    public var statusBanner: String?
    public var errorBanner: String?
    public var retryingTargetKeys: Set<String> = []
    public var retryingSubscriptionIds: Set<String> = []
    public var isRefreshingModels: Bool = false
    public var isRefreshingWorkspace: Bool = false
    public var shouldPromptOnboarding: Bool = false
    public var hasCompletedInitialOnboarding: Bool = false
    public var requiresMandatoryOnboarding: Bool = false
    public var onboardingResumeStepRaw: Int = OnboardingStep.detectMode.rawValue
    public var hasBootstrapped: Bool = false
    public var qqLoginPromptMode: QQLoginPromptMode?
    public var qqLoginPromptDismissed: Bool = false
    public var isWaitingForQQAutoLogin: Bool = false
    public private(set) var isCheckingForUpdates = false
    public private(set) var updateCheckMessage: String?

    // Core dependencies
    public let keychain = KeychainStore()
    public let apiClient: GatewayAPIClient
    public let eventStream = GatewayEventStream()
    public let detector = DeploymentDetector()
    public let supervisor: RuntimeSupervisor
    public let launchAgents = LaunchAgentManager()
    public let permissions = PermissionManager()
    public let powerManager = PowerManager()
    public let logsManager = LogDiagnosticsManager()
    public let authHelper = CodeBuddyAuthHelper()
    public let personaPortability = PersonaPortabilityService()
    public let onboarding: OnboardingOrchestrator

    private struct PendingTargetUpdateBatch {
        var targets: [String: ConversationTarget] = [:]
        var activeTargets: [String]?
        var activeGroups: [String]?
    }

    private let userDefaults: UserDefaults
    private var maintenanceTimerTask: Task<Void, Never>?
    private var qqStatusPollingTask: Task<Void, Never>?
    private var qqLoginMonitorTask: Task<Void, Never>?
    private var qqLoginMonitorToken = UUID()
    private var consecutiveOfflineQQChecks: Int = 0
    private var isProbingQQOfflinePrompt: Bool = false
    private var streamCoalesceTask: Task<Void, Never>?
    private var pendingStreamState: GatewayState?
    private var pendingTargetUpdate: PendingTargetUpdateBatch?
    private(set) var streamedStateRevision: UInt64 = 0
    private var started = false

    @ObservationIgnored var peerIsRunning: () -> Bool = {
        !NSRunningApplication.runningApplications(withBundleIdentifier: AppState.peerBundle).isEmpty
    }

    public init(
        userDefaults: UserDefaults = .standard,
        supervisor: RuntimeSupervisor? = nil,
        apiClient: GatewayAPIClient? = nil
    ) {
        self.userDefaults = userDefaults
        self.keepColimaRunningOnQuit = userDefaults.bool(forKey: Self.keepColimaRunningOnQuitKey)
        let storedOnboardingCompleted = userDefaults.object(forKey: Self.onboardingCompletedKey) as? Bool
        self.hasCompletedInitialOnboarding = storedOnboardingCompleted == true
        self.requiresMandatoryOnboarding = storedOnboardingCompleted == false
        let storedResumeStep = userDefaults.integer(forKey: Self.onboardingResumeStepKey)
        self.onboardingResumeStepRaw = (1...OnboardingStep.allCases.count).contains(storedResumeStep)
            ? storedResumeStep
            : OnboardingStep.detectMode.rawValue
        self.apiClient = apiClient ?? GatewayAPIClient()
        self.supervisor = supervisor ?? RuntimeSupervisor(
            detector: detector,
            launchAgents: launchAgents,
            keychain: keychain
        )
        self.runtimePaths = RuntimeSupervisor.defaultStandalonePaths()
        self.onboarding = OnboardingOrchestrator(
            detector: detector,
            keychain: keychain,
            authHelper: authHelper,
            launchAgents: launchAgents,
            permissions: permissions,
            personaPortability: personaPortability
        )
    }

    // Temporary protection never changes the preference saved by the user.
    static let peerBundle = "local.doubao.qq-agent-gateway"
    static let peerContainer = "snowluma-doubao"
    private(set) var sharedServices: [String] = []
    private var requestedSharedStop = false
    var keepingForOtherServices: Bool { !sharedServices.isEmpty && !requestedSharedStop }
    public var shouldStopColimaOnQuit: Bool { !keepColimaRunningOnQuit && !keepingForOtherServices }

    func updateSharedServices(_ services: [String]) {
        if services.isEmpty { requestedSharedStop = false }
        sharedServices = services
    }

    func setKeepEngine(_ enabled: Bool) {
        requestedSharedStop = !enabled && !sharedServices.isEmpty
        keepColimaRunningOnQuit = enabled
    }

    private func serviceNames(_ containers: [String]) -> [String] {
        let peerOpen = peerIsRunning()
        let names = containers.filter { $0 != Self.peerContainer }
        return (peerOpen || containers.contains(Self.peerContainer) ? ["豆包版 QQ 网关"] : []) + names
    }

    func refreshSharedServices() async {
        let containers = await supervisor.otherRunningContainers()
        guard !isShuttingDown, !Task.isCancelled else { return }
        updateSharedServices(serviceNames(containers ?? []))
    }

    private func confirmSharedStop(_ containers: [String]) -> Bool {
        let names = serviceNames(containers)
        guard !names.isEmpty else { return true }
        // The final live probe also covers services started after settings closed.
        guard requestedSharedStop else { return false }
        return askToStopSharedServices(names)
    }

    @ObservationIgnored var askToStopSharedServices: ([String]) -> Bool = { names in
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "退出时也关闭共享虚拟机？"
        alert.informativeText = "将中断 \(names.joined(separator: "、"))。仅退出本版可让它们继续运行。"
        alert.addButton(withTitle: "仅退出本版")
        alert.addButton(withTitle: "仍然关闭虚拟机").hasDestructiveAction = true
        return alert.runModal() == .alertSecondButtonReturn
    }

    public var agentName: String {
        gatewayState?.persona?.name ?? "小伴"
    }

    public func recordOnboardingStep(_ step: OnboardingStep) {
        guard requiresMandatoryOnboarding else { return }
        onboardingResumeStepRaw = step.rawValue
        userDefaults.set(step.rawValue, forKey: Self.onboardingResumeStepKey)
    }

    public func beginMandatoryOnboarding() {
        hasCompletedInitialOnboarding = false
        requiresMandatoryOnboarding = true
        shouldPromptOnboarding = true
        userDefaults.set(false, forKey: Self.onboardingCompletedKey)
    }

    public func markOnboardingCompleted() {
        hasCompletedInitialOnboarding = true
        requiresMandatoryOnboarding = false
        shouldPromptOnboarding = false
        onboardingResumeStepRaw = OnboardingStep.detectMode.rawValue
        userDefaults.set(true, forKey: Self.onboardingCompletedKey)
        userDefaults.set(OnboardingStep.detectMode.rawValue, forKey: Self.onboardingResumeStepKey)
    }

    public func prepareOnboardingForDisplay(isManualRerun: Bool) {
        if !isManualRerun && requiresMandatoryOnboarding {
            onboarding.currentStep = OnboardingStep(rawValue: onboardingResumeStepRaw) ?? .detectMode
        } else {
            onboarding.currentStep = .detectMode
        }
    }

    public var isQQOneBotOnline: Bool {
        qqLoginStatus?.isOnline == true
    }

    public var homeAssistantReadiness: HomeAssistantReadiness? {
        guard case .connected = connectionStatus else { return nil }
        return maintenance?.homeAssistant
    }

    public var overallHealth: OverallHealthLevel {
        guard case .connected = connectionStatus else {
            return .offline
        }
        let oneBotOK = isQQOneBotOnline
        let engineOK = (maintenance?.engine?.engineReady ?? true)
        if oneBotOK && engineOK {
            return .allHealthy
        }
        return .degraded
    }

    public var sortedGroups: [ConversationTarget] {
        let all = Array((gatewayState?.qq?.groups ?? [:]).values)
        return filterAndSort(all)
    }

    public var sortedPrivateChats: [ConversationTarget] {
        let all = Array((gatewayState?.qq?.privateChats ?? [:]).values)
        return filterAndSort(all)
    }

    public var sortedSourceGroups: [SourceGroupState] {
        let all = Array((gatewayState?.qq?.sourceGroups ?? [:]).values)
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return all.filter { source in
            if q.isEmpty { return true }
            return source.groupId.lowercased().contains(q)
                || (source.groupName?.lowercased().contains(q) ?? false)
        }.sorted {
            ($0.groupName ?? $0.groupId) < ($1.groupName ?? $1.groupId)
        }
    }

    public var currentConversation: ConversationTarget? {
        guard let selectedTarget else { return nil }
        switch selectedTarget {
        case .group(let id):
            return gatewayState?.qq?.groups?[id]
        case .privateChat(let id):
            return gatewayState?.qq?.privateChats?[id]
        case .source:
            return nil
        }
    }

    public var currentSourceGroup: SourceGroupState? {
        guard case .source(let id) = selectedTarget else { return nil }
        return gatewayState?.qq?.sourceGroups?[id]
    }

    public func bootstrapOnLaunch() async {
        guard !started else { return }
        started = true
        Task { [weak self] in await self?.checkForAppUpdates() }

        deploymentMode = await detector.detect(probeContainers: true)
        runtimePaths = await supervisor.configure(from: deploymentMode)
        capabilities = await detector.probeCapabilities()
        launchAgentStatus = await launchAgents.status()
        appLoginAgentInstalled = launchAgents.isAppLoginAgentInstalled()
        permissionSummary = await permissions.currentSummary()
        colimaSnapshot = await supervisor.inspectColimaAndDocker()

        let baseURL = URL(string: "http://127.0.0.1:\(runtimePaths.hubPort)")!
        let token = keychain.read(account: .hubApiToken) ?? ""
        await apiClient.configure(baseURL: baseURL, token: token)
        startQQStatusPolling()

        let health = await supervisor.checkHubHealth()
        let storedCompleted = userDefaults.object(forKey: Self.onboardingCompletedKey) as? Bool
        if storedCompleted == false {
            beginMandatoryOnboarding()
            if health?.ok == true {
                await connectStreamsAndRefresh()
            } else if case .existingTakeover(let existing) = deploymentMode,
                      existing.envFileURL != nil || existing.hasHubLaunchAgent {
                await connectStreamsAndRefresh()
            }
        } else if health?.ok == true {
            markOnboardingCompleted()
            await connectStreamsAndRefresh()
        } else if case .existingTakeover(let existing) = deploymentMode,
                  existing.envFileURL != nil || existing.hasHubLaunchAgent {
            markOnboardingCompleted()
            if autoStartServicesOnLaunch {
                statusBanner = "正在启动本地网关服务…"
                do {
                    try await supervisor.startHub()
                    statusBanner = nil
                } catch {
                    errorBanner = "自动启动 Hub 失败：\(error.localizedDescription)"
                }
            }
            await connectStreamsAndRefresh()
        } else {
            beginMandatoryOnboarding()
        }
        hasBootstrapped = true

        if autoStartServicesOnLaunch,
           case .existingTakeover(let existing) = deploymentMode,
           (existing.envFileURL != nil || existing.hasHubLaunchAgent),
           (existing.hasColimaSnowlumaProfile || existing.hasSnowlumaContainer),
           colimaSnapshot?.containerRunning != true {
            isWaitingForQQAutoLogin = true
            Task { [weak self] in
                guard let self else { return }
                self.statusBanner = "正在后台唤醒 Colima 虚拟机与 QQ 容器…"
                do {
                    _ = try await self.supervisor.ensureQQRuntimeRunning()
                    self.colimaSnapshot = await self.supervisor.inspectColimaAndDocker()
                    await self.refreshNow()
                    if self.colimaSnapshot?.containerRunning == true && !self.isQQOneBotOnline {
                        self.scheduleQQLoginCheckAfterStartup(graceSeconds: 18, autoOpenNoVNC: true)
                    } else {
                        self.isWaitingForQQAutoLogin = false
                        if self.statusBanner?.contains("Colima") == true {
                            self.statusBanner = nil
                        }
                    }
                } catch {
                    self.isWaitingForQQAutoLogin = false
                    self.errorBanner = "自动启动 QQ 容器失败：\(error.localizedDescription)"
                }
            }
        } else if !shouldPromptOnboarding,
                  colimaSnapshot?.containerRunning == true,
                  !isQQOneBotOnline {
            scheduleQQLoginCheckAfterStartup(graceSeconds: 12, autoOpenNoVNC: true)
        }

        Task { [weak self] in
            await self?.refreshStorageUsage()
        }

        startMaintenancePolling()
    }

    public func checkForAppUpdates(manual: Bool = false) async {
        guard !isCheckingForUpdates else { return }
        isCheckingForUpdates = true
        if manual { updateCheckMessage = nil }
        defer { isCheckingForUpdates = false }

        do {
            let result = try await GitHubReleaseChecker.check()
            guard !Task.isCancelled, !isShuttingDown else { return }
            switch result {
            case .noRelease:
                if manual { updateCheckMessage = "GitHub 暂无正式发布版本。" }
            case .upToDate:
                if manual { updateCheckMessage = "当前已是最新版本。" }
            case .available(let release):
                let alert = NSAlert()
                alert.messageText = "发现新版本 \(release.version)"
                alert.informativeText = "当前版本为 \(GitHubReleaseChecker.installedVersion)。你可以前往 GitHub 查看发布说明并下载安装包。"
                alert.alertStyle = .informational
                alert.addButton(withTitle: "前往下载")
                alert.addButton(withTitle: "稍后")
                NSApp.activate(ignoringOtherApps: true)
                if alert.runModal() == .alertFirstButtonReturn {
                    NSWorkspace.shared.open(release.pageURL)
                }
            }
        } catch {
            if manual, !Task.isCancelled { updateCheckMessage = "暂时无法检查更新，请稍后再试。" }
        }
    }

    public func reconnectAfterOnboarding() async {
        deploymentMode = await detector.detect(probeContainers: true)
        runtimePaths = await supervisor.configure(from: deploymentMode)
        appLoginAgentInstalled = launchAgents.isAppLoginAgentInstalled()
        launchAgentStatus = await launchAgents.status()
        let baseURL = URL(string: "http://127.0.0.1:\(runtimePaths.hubPort)")!
        let token = keychain.read(account: .hubApiToken) ?? ""
        await apiClient.configure(baseURL: baseURL, token: token)
        await connectStreamsAndRefresh()
        await refreshStorageUsage()
    }

    public func connectStreamsAndRefresh() async {
        resetPendingStreamUpdates()
        let baseURL = URL(string: "http://127.0.0.1:\(runtimePaths.hubPort)")!
        let token = keychain.read(account: .hubApiToken) ?? ""
        await apiClient.configure(baseURL: baseURL, token: token)

        await eventStream.start(
            baseURL: baseURL,
            token: token,
            onStatus: { [weak self] status in
                Task { @MainActor [weak self] in
                    self?.connectionStatus = status
                }
            },
            onPayload: { [weak self] payload in
                Task { @MainActor [weak self] in
                    self?.handleStreamPayload(payload)
                }
            }
        )
        await refreshNow()
    }

    public func refreshNow(forceMetadata: Bool = false) async {
        guard !isRefreshingWorkspace else { return }
        isRefreshingWorkspace = true
        defer { isRefreshingWorkspace = false }

        let revision = streamedStateRevision
        do {
            async let stateTask = apiClient.fetchState(refreshMetadata: forceMetadata)
            async let maintTask = apiClient.fetchMaintenance()
            let (newState, newMaint) = try await (stateTask, maintTask)
            if streamedStateRevision == revision && !hasPendingStreamUpdates {
                applyState(newState)
            }
            maintenance = newMaint
            errorBanner = nil
        } catch {
            maintenance?.homeAssistant = nil
            // Keep UI readable if Hub is offline; SSE status shows offline/reconnecting
            if case .offline = connectionStatus {
                errorBanner = error.localizedDescription
            }
        }
        launchAgentStatus = await launchAgents.status()
        colimaSnapshot = await supervisor.inspectColimaAndDocker()
        await refreshPermissions()

        if forceMetadata {
            qqLoginMonitorTask?.cancel()
            qqLoginMonitorToken = UUID()
            isWaitingForQQAutoLogin = false
            qqLoginPromptDismissed = false
            await checkQQLoginStateNow(announceRefresh: true)
        } else {
            await refreshQQLoginStatus()
        }
    }

    public func refreshPermissions() async {
        permissionSummary = await permissions.currentSummary()
    }

    public func scheduleQQLoginCheckAfterStartup(graceSeconds: Int = 18, autoOpenNoVNC: Bool = true) {
        qqLoginMonitorTask?.cancel()
        if isQQOneBotOnline {
            clearQQLoginPrompt()
            return
        }

        let monitorToken = UUID()
        qqLoginMonitorToken = monitorToken
        isWaitingForQQAutoLogin = true
        if statusBanner?.contains("自动登录") == true || statusBanner?.contains("正在后台唤醒 Colima") == true {
            statusBanner = nil
        }

        let clampedGrace = max(0, graceSeconds)
        qqLoginMonitorTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if self.qqLoginMonitorToken == monitorToken {
                    self.isWaitingForQQAutoLogin = false
                }
            }

            let deadline = ContinuousClock.now + .seconds(clampedGrace)
            while !Task.isCancelled && !self.shouldPromptOnboarding && !self.isQQOneBotOnline {
                await self.refreshQQLoginStatus()
                if Task.isCancelled || self.shouldPromptOnboarding || self.isQQOneBotOnline {
                    break
                }
                let now = ContinuousClock.now
                if now >= deadline {
                    break
                }
                let remaining = now.duration(to: deadline)
                let step = remaining < .milliseconds(1500) ? remaining : .milliseconds(1500)
                do {
                    try await Task.sleep(for: step)
                } catch {
                    return
                }
            }

            if Task.isCancelled || self.shouldPromptOnboarding || self.isQQOneBotOnline {
                return
            }

            let probe = await self.supervisor.inspectQQSavedLoginState()
            guard probe.containerRunning else {
                if self.statusBanner?.contains("自动登录") == true {
                    self.statusBanner = nil
                }
                return
            }

            guard !Task.isCancelled, !self.isQQOneBotOnline else { return }

            self.qqLoginPromptMode = probe.hasSavedLoginProfile ? .needsAutoLoginCheck : .needsQRLogin
            self.qqLoginPromptDismissed = false
            if self.statusBanner?.contains("自动登录") == true {
                self.statusBanner = nil
            }
            if autoOpenNoVNC && self.embeddedWebSheet == nil {
                self.embeddedWebSheet = .noVNC
            }
        }
    }

    public func checkQQLoginStateNow() async {
        await checkQQLoginStateNow(announceRefresh: false)
    }

    private func checkQQLoginStateNow(announceRefresh: Bool) async {
        qqLoginMonitorTask?.cancel()
        qqLoginMonitorToken = UUID()
        isWaitingForQQAutoLogin = false
        qqLoginPromptDismissed = false
        await refreshQQLoginStatus()
        if isQQOneBotOnline {
            let nickname = qqLoginStatus?.login?.nickname.flatMap { $0.isEmpty ? nil : $0 } ?? "在线"
            statusBanner = announceRefresh
                ? "已刷新状态，QQ 小号已在线（\(nickname)）。"
                : "QQ 小号已上线（\(nickname)）。"
            return
        }
        let probe = await supervisor.inspectQQSavedLoginState()
        guard !Task.isCancelled else { return }
        if isQQOneBotOnline {
            let nickname = qqLoginStatus?.login?.nickname.flatMap { $0.isEmpty ? nil : $0 } ?? "在线"
            statusBanner = announceRefresh
                ? "已刷新状态，QQ 小号已在线（\(nickname)）。"
                : "QQ 小号已上线（\(nickname)）。"
            return
        }
        if statusBanner?.contains("自动登录") == true || statusBanner?.contains("正在后台唤醒 Colima") == true {
            statusBanner = nil
        }
        if probe.containerRunning {
            qqLoginPromptMode = probe.hasSavedLoginProfile ? .needsAutoLoginCheck : .needsQRLogin
            qqLoginPromptDismissed = false
            if announceRefresh {
                statusBanner = probe.hasSavedLoginProfile
                    ? "已刷新状态，检测到 QQ 尚未登录（请勾选「自动登录」并登录）。"
                    : "已刷新状态，检测到 QQ 小号尚未登录（请打开 QQ 登录桌面扫码）。"
            }
        } else {
            qqLoginPromptMode = nil
            if announceRefresh {
                statusBanner = "已刷新状态，SnowLuma QQ 容器尚未运行。"
            }
        }
    }

    private func syncQQLoginPrompt() async {
        if isQQOneBotOnline {
            consecutiveOfflineQQChecks = 0
            clearQQLoginPrompt()
            if statusBanner?.contains("自动登录") == true
                || statusBanner?.contains("正在后台唤醒 Colima") == true
                || statusBanner?.contains("尚未登录") == true {
                statusBanner = nil
            }
            return
        }

        let isHubConnected: Bool
        if case .connected = connectionStatus {
            isHubConnected = true
        } else {
            isHubConnected = false
        }

        guard !shouldPromptOnboarding,
              !isWaitingForQQAutoLogin,
              (colimaSnapshot?.containerRunning == true || isHubConnected) else {
            consecutiveOfflineQQChecks = 0
            return
        }

        consecutiveOfflineQQChecks += 1
        guard consecutiveOfflineQQChecks >= 3,
              !qqLoginPromptDismissed,
              qqLoginPromptMode == nil,
              !isProbingQQOfflinePrompt else {
            return
        }

        isProbingQQOfflinePrompt = true
        defer { isProbingQQOfflinePrompt = false }

        let probe = await supervisor.inspectQQSavedLoginState()
        guard !Task.isCancelled,
              !isQQOneBotOnline,
              !shouldPromptOnboarding,
              !isWaitingForQQAutoLogin,
              !qqLoginPromptDismissed,
              qqLoginPromptMode == nil else {
            return
        }
        if probe.containerRunning {
            qqLoginPromptMode = probe.hasSavedLoginProfile ? .needsAutoLoginCheck : .needsQRLogin
        } else {
            consecutiveOfflineQQChecks = 0
        }
    }

    private func clearQQLoginPrompt() {
        qqLoginPromptMode = nil
        qqLoginPromptDismissed = false
        isWaitingForQQAutoLogin = false
    }

    public func setAgentDispatch(_ enabled: Bool) async {
        do {
            let updated = try await apiClient.setAgentDispatch(enabled: enabled)
            gatewayState?.agentDispatch = updated
            await refreshNow()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    public func sendOwnerMessage(text: String) async {
        guard let target = currentConversation else { return }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        do {
            try await apiClient.sendAgentMessage(targetType: target.targetType, targetId: target.targetId, text: trimmed)
            await refreshNow()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    public func cancelCurrentTurn() async {
        guard let target = currentConversation else { return }
        do {
            try await apiClient.cancelAgent(targetType: target.targetType, targetId: target.targetId)
            await refreshNow()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    public func isTargetBusy(_ target: ConversationTarget) -> Bool {
        target.busy == true
            || target.activeReply?.running == true
            || target.qzoneActivity != nil
            || target.contextQueue?.active != nil
            || !(target.contextQueue?.queued?.isEmpty ?? true)
    }

    public func isRetryingConversation(_ target: ConversationTarget) -> Bool {
        retryingTargetKeys.contains(target.id)
    }

    public func isRetryingSubscription(_ subscriptionId: String) -> Bool {
        retryingSubscriptionIds.contains(subscriptionId)
    }

    public func retryConversation(_ target: ConversationTarget) async {
        let key = target.id
        guard !retryingTargetKeys.contains(key) else { return }
        retryingTargetKeys.insert(key)
        errorBanner = nil
        defer { retryingTargetKeys.remove(key) }
        do {
            try await apiClient.performTargetAction(
                targetType: target.targetType,
                targetId: target.targetId,
                action: "retry"
            )
            statusBanner = "已提交「\(target.resolvedTitle)」的重试请求，正在重新处理…"
            await refreshNow()
        } catch {
            errorBanner = "重试失败：\(error.localizedDescription)"
        }
    }

    public func retrySubscription(_ sub: SubscriptionItem) async {
        guard !retryingSubscriptionIds.contains(sub.id) else { return }
        retryingSubscriptionIds.insert(sub.id)
        errorBanner = nil
        defer { retryingSubscriptionIds.remove(sub.id) }
        do {
            try await apiClient.retrySubscription(id: sub.id)
            statusBanner = "已提交消息订阅「\(sub.resolvedSourceName)」的重试请求…"
            await refreshNow()
        } catch {
            errorBanner = "重试订阅失败：\(error.localizedDescription)"
        }
    }

    public func refreshModelCatalog(silent: Bool = false) async {
        guard !isRefreshingModels else { return }
        isRefreshingModels = true
        defer { isRefreshingModels = false }
        do {
            let response = try await apiClient.refreshAvailableModels()
            await refreshNow()
            if !silent {
                let count = response.count ?? gatewayState?.ai?.availableModels?.count ?? 0
                statusBanner = "模型列表已刷新（\(count) 个可用模型）。"
                errorBanner = nil
            }
        } catch {
            if !silent {
                errorBanner = "刷新模型列表失败：\(error.localizedDescription)"
            }
        }
    }

    public func toggleReplyEnabled(_ enabled: Bool, target explicitTarget: ConversationTarget? = nil) async {
        guard let target = explicitTarget ?? currentConversation else { return }
        do {
            try await apiClient.setReplyEnabled(targetType: target.targetType, targetId: target.targetId, enabled: enabled)
            await refreshNow()
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    public func deleteConversation(_ target: ConversationTarget) async throws {
        try await apiClient.deleteTarget(
            targetType: target.targetType,
            targetId: target.targetId,
            confirmTargetId: target.targetId
        )
        if selectedTarget?.targetType == target.targetType && selectedTarget?.targetId == target.targetId {
            selectedTarget = nil
        }
        statusBanner = "已删除会话「\(target.resolvedTitle)」，并清理工作目录与聊天记录。"
        errorBanner = nil
        await refreshNow()
    }

    public func resetConversation(_ target: ConversationTarget) async throws {
        try await apiClient.performTargetAction(
            targetType: target.targetType,
            targetId: target.targetId,
            action: "reset"
        )
        statusBanner = "已提交新建会话指令，正在清理「\(target.resolvedTitle)」的旧工作目录与聊天记录…"
        errorBanner = nil
        await refreshNow()
    }

    // MARK: - Persona Portability (Export / Import / Reset)

    public func exportPersonaToPanel() async {
        let panel = NSSavePanel()
        panel.title = "导出人格配置文件"
        panel.message = "将完整人格（核心规则、情境示例、昵称与口头禅）保存为可跨版本导入的文件"
        let stamp = Self.dateStamp()
        let safeName = agentName.replacingOccurrences(of: "/", with: "_")
        panel.nameFieldStringValue = "\(safeName)-persona-\(stamp).laodai-persona.json"
        panel.allowedContentTypes = [.json]

        guard panel.runModal() == .OK, let destination = panel.url else { return }

        do {
            let bundle: PersonaBundle
            do {
                bundle = try await apiClient.exportPersona()
            } catch let err as GatewayAPIError where err.statusCode == 404 || err.statusCode == nil {
                // Fallback for legacy production Hub that doesn't have /api/qq/persona/export yet
                bundle = try personaPortability.assembleReadOnlyBundle(
                    fromDirectory: runtimePaths.gatewayRoot,
                    dataDirectory: runtimePaths.dataDir
                )
            }
            try personaPortability.writeBundle(bundle, to: destination)
            statusBanner = "已导出人格「\(bundle.effectiveName)」（\(bundle.examples.examples.count) 条情境示例）到 \(destination.lastPathComponent)"
            errorBanner = nil
        } catch {
            errorBanner = "导出人格失败：\(error.localizedDescription)"
        }
    }

    public func pickPersonaBundleForImport() -> (url: URL, bundle: PersonaBundle)? {
        let panel = NSOpenPanel()
        panel.title = "选择要导入的人格文件或人格目录"
        panel.message = "支持人格备份文件（.json / .laodai-persona.json），或包含 core.json 与 examples.json 的目录"
        panel.canChooseFiles = true
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false

        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        do {
            let bundle = try personaPortability.loadBundle(from: url)
            return (url, bundle)
        } catch {
            errorBanner = error.localizedDescription
            return nil
        }
    }

    public func importPersonaBundle(_ bundle: PersonaBundle) async -> Bool {
        do {
            do {
                let res = try await apiClient.importPersona(bundle)
                gatewayState?.persona = res.persona
                statusBanner = "已导入人格「\(res.name ?? bundle.effectiveName)」（\(res.exampleCount ?? bundle.examples.examples.count) 条示例），下一轮回复生效。"
            } catch let err as GatewayAPIError where err.statusCode == nil {
                // Hub is offline; write directly to local data directory
                try personaPortability.writeBundleOffline(bundle, intoDataDirectory: runtimePaths.dataDir)
                statusBanner = "Hub 当前未运行，已将人格「\(bundle.effectiveName)」写入数据目录，下次启动生效。"
            }
            errorBanner = nil
            await refreshNow()
            return true
        } catch {
            errorBanner = "导入人格失败：\(error.localizedDescription)"
            return false
        }
    }

    public func resetImportedPersona() async {
        do {
            let res = try await apiClient.resetImportedPersona()
            gatewayState?.persona = res.persona
            statusBanner = "已移除自定义导入，恢复基础默认人格。"
            errorBanner = nil
            await refreshNow()
        } catch {
            errorBanner = "恢复默认人格失败：\(error.localizedDescription)"
        }
    }

    public func setKeepAwake(_ enabled: Bool) {
        powerManager.setKeepAwake(enabled)
        keepAwakeEnabled = powerManager.isKeepAwakeActive
    }

    public func refreshStorageUsage() async {
        if let report = try? await apiClient.fetchStorageUsage() {
            storageUsage = report
        }
    }

    public func runStorageCleanup() async throws -> StorageCleanupResult {
        let result = try await apiClient.cleanupStorage()
        if let updated = result.storage {
            storageUsage = updated
        } else {
            await refreshStorageUsage()
        }
        return result
    }

    public func updateWorkspaceMaxMb(_ maxMb: Int) async throws -> WorkspaceLimitUpdateResult {
        let result = try await apiClient.updateWorkspaceMaxMb(maxMb)
        if let updated = result.storage {
            storageUsage = updated
        } else {
            await refreshStorageUsage()
        }
        return result
    }

    public func performFullShutdown(stopQQRuntime: Bool = true, stopColima: Bool? = nil) async {
        guard !hasPerformedShutdown else { return }
        hasPerformedShutdown = true
        isShuttingDown = true
        maintenanceTimerTask?.cancel()
        qqStatusPollingTask?.cancel()
        qqLoginMonitorTask?.cancel()
        resetPendingStreamUpdates()
        powerManager.stopKeepAwake()
        await eventStream.stop()
        let effectiveStopColima = stopColima ?? !keepColimaRunningOnQuit
        await supervisor.stopAllServices(stopQQRuntime: stopQQRuntime, stopColima: effectiveStopColima) { [weak self] names in
            self?.confirmSharedStop(names) ?? false
        }
    }

    public func shutdownAllServicesAndQuit(stopQQRuntime: Bool = true, stopColima: Bool? = nil) async {
        let effectiveStopColima = stopColima ?? !keepColimaRunningOnQuit
        if stopQQRuntime && (!effectiveStopColima || keepingForOtherServices) {
            statusBanner = "正在停止网关与 SnowLuma 容器（保留 Colima 运行）…"
        } else if stopQQRuntime && effectiveStopColima {
            statusBanner = "正在停止本版网关和 QQ 容器，检查虚拟机是否仍在使用…"
        } else {
            statusBanner = "正在停止网关服务…"
        }
        await performFullShutdown(stopQQRuntime: stopQQRuntime, stopColima: effectiveStopColima)
        NSApp.terminate(nil)
    }

    private func startMaintenancePolling() {
        maintenanceTimerTask?.cancel()
        maintenanceTimerTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 15_000_000_000)
                if Task.isCancelled { break }
                guard let self else { break }
                if let maint = try? await self.apiClient.fetchMaintenance() {
                    self.maintenance = maint
                } else {
                    self.maintenance?.homeAssistant = nil
                }
                self.colimaSnapshot = await self.supervisor.inspectColimaAndDocker()
                self.launchAgentStatus = await self.launchAgents.status()
            }
        }
    }

    private func startQQStatusPolling() {
        qqStatusPollingTask?.cancel()
        qqStatusPollingTask = Task { [weak self] in
            while !Task.isCancelled, let self {
                await self.refreshQQLoginStatus()
                try? await Task.sleep(for: .seconds(self.isQQOneBotOnline ? 10 : 2))
            }
        }
    }

    func refreshQQLoginStatus() async {
        var status = try? await apiClient.fetchQQLoginStatus()
        if status == nil, case .freshInstall = deploymentMode, onboarding.currentStep == .qqScanAndOneBot {
            status = await onboarding.probeLocalQQLogin()
        }
        guard !Task.isCancelled else { return }
        qqLoginStatus = status
        await syncQQLoginPrompt()
    }

    private var hasPendingStreamUpdates: Bool {
        streamCoalesceTask != nil || pendingStreamState != nil || pendingTargetUpdate != nil
    }

    private func resetPendingStreamUpdates() {
        streamCoalesceTask?.cancel()
        streamCoalesceTask = nil
        pendingStreamState = nil
        pendingTargetUpdate = nil
    }

    func handleStreamPayload(_ payload: GatewayStreamPayload) {
        switch payload {
        case .snapshot(let state):
            resetPendingStreamUpdates()
            applyState(state)
        case .targetUpdate(let targets, let activeTargets, let activeGroups):
            guard gatewayState != nil || pendingStreamState != nil else { return }
            var batch = pendingTargetUpdate ?? PendingTargetUpdateBatch()
            for (key, target) in targets {
                batch.targets[key] = target
            }
            if let activeTargets {
                batch.activeTargets = activeTargets
            }
            if let activeGroups {
                batch.activeGroups = activeGroups
            }
            pendingTargetUpdate = batch
            scheduleStreamFlushIfNeeded()
        case .event(_, let state), .stateRefresh(_, let state):
            if gatewayState == nil {
                resetPendingStreamUpdates()
                applyState(state)
            } else {
                pendingStreamState = state
                pendingTargetUpdate = nil
                scheduleStreamFlushIfNeeded()
            }
        }
    }

    private func scheduleStreamFlushIfNeeded() {
        guard streamCoalesceTask == nil else { return }
        streamCoalesceTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(60))
            guard !Task.isCancelled, let self else { return }
            self.flushPendingStreamUpdates()
        }
    }

    func flushPendingStreamUpdates() {
        streamCoalesceTask = nil
        if let fullState = pendingStreamState {
            pendingStreamState = nil
            applyState(fullState)
        }
        if let batch = pendingTargetUpdate {
            pendingTargetUpdate = nil
            applyTargetUpdate(
                targets: batch.targets,
                activeTargets: batch.activeTargets,
                activeGroups: batch.activeGroups
            )
        }
    }

    private func applyTargetUpdate(
        targets: [String: ConversationTarget],
        activeTargets: [String]?,
        activeGroups: [String]?
    ) {
        guard var current = gatewayState else { return }
        var qq = current.qq ?? QQStatePayload()
        var groups = qq.groups ?? [:]
        var privates = qq.privateChats ?? [:]
        var changed = false

        for (key, target) in targets {
            if key.hasPrefix("private:") {
                if privates[target.targetId] != target {
                    privates[target.targetId] = target
                    changed = true
                }
            } else {
                if groups[target.targetId] != target {
                    groups[target.targetId] = target
                    changed = true
                }
            }
        }

        if let activeTargets, qq.activeTargets != activeTargets {
            qq.activeTargets = activeTargets
            changed = true
        }
        if let activeGroups, qq.activeGroups != activeGroups {
            qq.activeGroups = activeGroups
            changed = true
        }

        guard changed else { return }
        qq.groups = groups
        qq.privateChats = privates
        current.qq = qq
        streamedStateRevision &+= 1
        gatewayState = current
    }

    private func applyState(_ state: GatewayState) {
        if gatewayState != state {
            streamedStateRevision &+= 1
            gatewayState = state
        }
        if selectedTarget == nil {
            if let firstGroup = sortedGroups.first {
                selectedTarget = .group(firstGroup.targetId)
            } else if let firstPrivate = sortedPrivateChats.first {
                selectedTarget = .privateChat(firstPrivate.targetId)
            } else if let firstSource = sortedSourceGroups.first {
                selectedTarget = .source(firstSource.groupId)
            }
        }
    }

    private func filterAndSort(_ items: [ConversationTarget]) -> [ConversationTarget] {
        let q = searchQuery.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let filtered = items.filter { item in
            if q.isEmpty { return true }
            return item.targetId.lowercased().contains(q)
                || item.resolvedTitle.lowercased().contains(q)
        }
        return filtered.sorted { lhs, rhs in
            let lTime = lhs.lastActivityAt ?? ""
            let rTime = rhs.lastActivityAt ?? ""
            if lTime != rTime { return lTime > rTime }
            return lhs.resolvedTitle < rhs.resolvedTitle
        }
    }

    private static func dateStamp() -> String {
        let fmt = DateFormatter()
        fmt.dateFormat = "yyyyMMdd"
        return fmt.string(from: Date())
    }
}
