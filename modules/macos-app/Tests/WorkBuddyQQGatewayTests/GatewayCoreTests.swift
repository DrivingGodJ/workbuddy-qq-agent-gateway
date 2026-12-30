import Foundation
import os
import Testing
@testable import WorkBuddyQQGateway

let testVolumeMounts = "|volume:snowluma-qq-config:/app/.config|volume:snowluma-qq-data:/app/.local/share|volume:snowluma-data:/app/data|"

@Test("只接管本版标记、三个独立卷及其目标目录全部匹配的容器")
func verifyContainerOwner() {
    func probe(_ value: String) -> Bool? {
        DeploymentDetector.ownedState(CommandResult(exitCode: 0, stdout: value, stderr: ""))
    }
    for state in ["true", "0:true", "<no value>:true"] {
        #expect(probe(state + testVolumeMounts) == nil)
    }
    #expect(probe(":true" + testVolumeMounts) == true)
    #expect(probe(":false" + testVolumeMounts) == false)
    #expect(probe("1:true") == nil)
    #expect(probe("1:true" + testVolumeMounts.replacingOccurrences(of: "-data", with: "-doubao-data")) == nil)
    #expect(probe("1:true" + testVolumeMounts.replacingOccurrences(of: "volume:", with: "bind:")) == nil)
    #expect(probe("1:true" + testVolumeMounts.replacingOccurrences(of: "/app/data", with: "/app/other")) == nil)
    #expect(probe("1:true" + testVolumeMounts + "volume:snowluma-data:/other|") == nil)
    #expect(probe("1:false" + testVolumeMounts) == false)
    #expect(probe("1:true" + testVolumeMounts) == true)
}

@Suite("WorkBuddy QQ Gateway Core Tests")
struct GatewayCoreTests {
    @Test("One SSE data line delivers a chat update without an empty separator")
    func gatewayStreamReadsChatDelta() throws {
        let line = #"data: {"type":"target-update","targets":{"group:10001":{"groupId":"10001","targetType":"group","targetId":"10001","replyEnabled":true,"activeReply":{"running":true,"text":"实时输出"}}},"activeTargets":["group:10001"]}"#
        let payload = try #require(GatewayEventStream.payload(fromDataLine: line))
        guard case .targetUpdate(let targets, let activeTargets, _) = payload else {
            Issue.record("Expected a conversation update")
            return
        }
        #expect(targets["group:10001"]?.activeReply?.text == "实时输出")
        #expect(activeTargets == ["group:10001"])
        #expect(GatewayEventStream.payload(fromDataLine: ": heartbeat") == nil)
        #expect(GatewayEventStream.payload(fromDataLine: "data: invalid") == nil)
    }

    @Test("GitHub update check recognizes only newer stable releases of this app")
    func githubReleaseCheck() throws {
        let releases = try #require(URL(string: "https://github.com/DrivingGodJ/workbuddy-qq-agent-gateway/releases"))
        let newer = releases.appendingPathComponent("tag").appendingPathComponent("v0.2.10")
        #expect(try GitHubReleaseChecker.result(for: newer, installedVersion: "0.2.9") ==
            .available(AppRelease(version: "0.2.10", pageURL: newer)))
        #expect(try GitHubReleaseChecker.result(for: newer, installedVersion: "0.2.10") == .upToDate)
        #expect(try GitHubReleaseChecker.result(for: newer, installedVersion: "0.3.0") == .upToDate)
        #expect(try GitHubReleaseChecker.result(for: releases, installedVersion: "0.2.6") == .noRelease)

        let preview = releases.appendingPathComponent("tag").appendingPathComponent("v0.3.0-beta.1")
        #expect(try GitHubReleaseChecker.result(for: preview, installedVersion: "0.2.6") == .noRelease)

        let unrelated = try #require(URL(string: "https://github.com/example/another-repo/releases/tag/v9.0.0"))
        #expect(throws: URLError.self) {
            try GitHubReleaseChecker.result(for: unrelated, installedVersion: "0.2.6")
        }
    }

    @Test("Speaker schedules preserve Chinese local time and independent weekdays")
    func speakerScheduleEditing() throws {
        var plan = SpeakerGreetingPlan(id: "weekly", time: "00:05", days: [1, 5], enabled: true, weather: false)
        let original = plan.timeSelection
        #expect(ISO8601DateFormatter().string(from: original) == "2000-12-31T16:05:00Z")
        plan.timeSelection = original.addingTimeInterval(1430 * 60)
        plan.setWeekday(0, selected: true)
        plan.setWeekday(1, selected: false)
        plan.setWeekday(5, selected: true)
        let decoded = try JSONDecoder().decode(SpeakerGreetingPlan.self, from: JSONEncoder().encode(plan))
        #expect(decoded.time == "23:55")
        #expect(decoded.days == [0, 5])
    }

    @Test("Calendar and Reminders must both have full access")
    func automationPermissions() {
        var state = SystemPermissionSummary(calendar: .writeOnly, reminders: .granted, notifications: .denied)
        #expect(!state.calendarRemindersReady)
        state.calendar = .granted
        state.reminders = .denied
        #expect(!state.calendarRemindersReady)
        state.reminders = .granted
        #expect(state.calendarRemindersReady)
    }

    @Test("Python version check requires 3.10 or newer")
    func pythonVersionSupport() {
        #expect(!DeploymentDetector.isSupportedPythonVersion("Python 3.9.6"))
        #expect(!DeploymentDetector.isSupportedPythonVersion("3.9"))
        #expect(!DeploymentDetector.isSupportedPythonVersion("2.7.18"))
        #expect(!DeploymentDetector.isSupportedPythonVersion(""))
        #expect(DeploymentDetector.isSupportedPythonVersion("3.10"))
        #expect(DeploymentDetector.isSupportedPythonVersion("Python 3.12.13"))
        #expect(DeploymentDetector.isSupportedPythonVersion("3.14.0"))
    }

    @Test("ContextTokenLimit decodes both auto and integer token limits")
    func contextTokenLimitCoding() throws {
        let autoJSON = Data(#""auto""#.utf8)
        let intJSON = Data("200000".utf8)
        let decodedAuto = try JSONDecoder().decode(ContextTokenLimit.self, from: autoJSON)
        let decodedInt = try JSONDecoder().decode(ContextTokenLimit.self, from: intJSON)
        #expect(decodedAuto == .auto)
        #expect(decodedInt == .tokens(200000))

        let reencoded = try JSONEncoder().encode(decodedInt)
        #expect(String(data: reencoded, encoding: .utf8) == "200000")
    }

    @Test("GatewayState and MaintenanceState decode full JSON snapshots cleanly")
    func gatewayAndMaintenanceDecoding() throws {
        let stateJSON = """
        {
          "version": 5,
          "architecture": "target-owned-read-only-source-subscriptions",
          "agentDispatch": { "enabled": true },
          "persona": {
            "version": 1,
            "name": "老代",
            "isImported": false,
            "catchphrases": [{ "text": "这么好", "when": "意外不错" }]
          },
          "ai": {
            "provider": "workbuddy-agent-sdk",
            "model": "auto",
            "availableModels": [
              {
                "model": "auto",
                "displayName": "auto",
                "supportedReasoningEfforts": [{ "reasoningEffort": "auto", "description": "自动" }]
              }
            ],
            "contextTokenOptions": [
              { "value": "auto", "label": "自动" },
              { "value": 200000, "label": "轻量 · 200K" }
            ]
          },
          "qq": {
            "ownerId": "100000001",
            "groups": {
              "999999": {
                "groupId": "999999",
                "replyEnabled": true,
                "targetType": "group",
                "targetId": "999999",
                "agentConfig": { "model": "auto", "contextTokenLimit": "auto" }
              }
            },
            "privateChats": {},
            "sourceGroups": {},
            "stickers": { "total": 2, "ready": 2 },
            "qzone": { "autoPostEnabled": false, "autoEngageEnabled": false }
          }
        }
        """
        let state = try JSONDecoder().decode(GatewayState.self, from: Data(stateJSON.utf8))
        #expect(state.persona?.name == "老代")
        #expect(state.qq?.groups?["999999"]?.effectiveConfig.contextTokenLimit == .auto)
        #expect(state.ai?.contextTokenOptions?.last?.value == .tokens(200000))

        let maintJSON = """
        {
          "ok": true,
          "hub": { "host": "127.0.0.1", "port": 3789, "authDisabled": false },
          "oneBot": { "ok": true, "login": { "user_id": 100000002, "nickname": "Bot" } },
          "engine": {
            "engine": "workbuddy",
            "engineReady": true,
            "sdkVersion": "0.3.261",
            "account": { "probed": true, "loggedIn": true, "modelCount": 17 }
          },
          "storage": { "personaImported": true }
        }
        """
        let maint = try JSONDecoder().decode(MaintenanceState.self, from: Data(maintJSON.utf8))
        #expect(maint.ok == true)
        #expect(maint.oneBot?.login?.userIdString == "100000002")
        #expect(maint.engine?.account?.loggedIn == true)
        #expect(maint.storage?.personaImported == true)
    }

    @Test("PersonaPortabilityService exports, loads, validates, and writes offline persona files")
    func personaPortabilityRoundTrip() throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-persona-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let deployDir = tempRoot.appendingPathComponent("deploy", isDirectory: true)
        let privatePersonaDir = deployDir.appendingPathComponent("config/private/persona", isDirectory: true)
        let dataDir = deployDir.appendingPathComponent("runtime/qq-only-data", isDirectory: true)
        try fm.createDirectory(at: privatePersonaDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: dataDir, withIntermediateDirectories: true)

        try """
        {
          "version": 2,
          "name": "老代测试",
          "source": "测试问卷",
          "identity": ["你是老代测试"],
          "baseline": { "energy": 0.7, "patience": 0.8 }
        }
        """.write(to: privatePersonaDir.appendingPathComponent("core.json"), atomically: true, encoding: .utf8)

        try """
        {
          "version": 1,
          "examples": [
            { "id": "e1", "tags": ["日常"], "situation": "打招呼", "behavior": "简短回应", "examples": ["早"], "avoid": ["您好请问有什么可以帮助您"] }
          ]
        }
        """.write(to: privatePersonaDir.appendingPathComponent("examples.json"), atomically: true, encoding: .utf8)

        try """
        {
          "agentName": "小代代",
          "activeCatchphrases": [{ "text": "这么好", "when": "惊喜时" }]
        }
        """.write(to: dataDir.appendingPathComponent("persona-owner-style.json"), atomically: true, encoding: .utf8)

        let service = PersonaPortabilityService()
        let assembled = try service.assembleReadOnlyBundle(fromDirectory: deployDir, dataDirectory: dataDir)
        #expect(assembled.effectiveName == "小代代")
        #expect(assembled.core.baseline?["energy"] == 0.7)
        #expect(assembled.examples.examples.count == 1)

        let bundleFile = tempRoot.appendingPathComponent("backup.laodai-persona.json")
        try service.writeBundle(assembled, to: bundleFile)

        let loaded = try service.loadBundle(from: bundleFile)
        #expect(loaded == assembled)

        let newDataDir = tempRoot.appendingPathComponent("new-data", isDirectory: true)
        try service.writeBundleOffline(loaded, intoDataDirectory: newDataDir)
        #expect(fm.fileExists(atPath: newDataDir.appendingPathComponent("persona/core.json").path))
        #expect(fm.fileExists(atPath: newDataDir.appendingPathComponent("persona/examples.json").path))
        #expect(fm.fileExists(atPath: newDataDir.appendingPathComponent("persona-owner-style.json").path))
    }

    @Test("DeploymentDetector detects fresh install vs existing takeover strictly in isolated temp dirs")
    func deploymentDetectorIsolation() async throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-detect-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let fakeHome = tempRoot.appendingPathComponent("home", isDirectory: true)
        let fakeLaunchAgents = fakeHome.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        try fm.createDirectory(at: fakeLaunchAgents, withIntermediateDirectories: true)

        let keychain = KeychainStore(serviceName: "WorkBuddy QQ Gateway Test \(UUID().uuidString)")
        let freshDetector = DeploymentDetector(
            fileManager: fm,
            homeDirectory: fakeHome,
            launchAgentsDirectory: fakeLaunchAgents,
            keychain: keychain,
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let freshResult = await freshDetector.detect(probeContainers: false)
        #expect(freshResult == .freshInstall)

        // Create synthetic deployment + LaunchAgent plist
        let fakeProject = tempRoot.appendingPathComponent("legacy-deploy", isDirectory: true)
        try fm.createDirectory(at: fakeProject.appendingPathComponent("src"), withIntermediateDirectories: true)
        try fm.createDirectory(at: fakeProject.appendingPathComponent("config"), withIntermediateDirectories: true)
        try fm.createDirectory(at: fakeProject.appendingPathComponent("runtime/qq-only-data"), withIntermediateDirectories: true)
        try "// server".write(to: fakeProject.appendingPathComponent("src/server.js"), atomically: true, encoding: .utf8)
        try """
        WORKBUDDY_QQ_OWNER_QQ_ID=100000001
        WORKBUDDY_QQ_BOT_QQ_ID=100000002
        WORKBUDDY_QQ_PORT=13789
        """.write(to: fakeProject.appendingPathComponent("config/qq-only.env"), atomically: true, encoding: .utf8)

        let plistDict: [String: Any] = [
            "Label": DeploymentDetector.hubPlistLabel,
            "WorkingDirectory": fakeProject.path
        ]
        let plistData = try PropertyListSerialization.data(fromPropertyList: plistDict, format: .xml, options: 0)
        try plistData.write(to: fakeLaunchAgents.appendingPathComponent("\(DeploymentDetector.hubPlistLabel).plist"))

        let takeoverDetector = DeploymentDetector(
            fileManager: fm,
            homeDirectory: fakeHome,
            launchAgentsDirectory: fakeLaunchAgents,
            keychain: keychain,
            bundleResourceURL: nil,
            candidateProjectDirectories: [fakeProject]
        )
        let takeoverResult = await takeoverDetector.detect(probeContainers: false)
        if case .existingTakeover(let existing) = takeoverResult {
            #expect(existing.projectDirectory == fakeProject)
            #expect(existing.hubPort == 13789)
            #expect(existing.ownerQQ == "100000001")
            #expect(existing.botQQ == "100000002")
            #expect(existing.hasHubLaunchAgent == true)
        } else {
            Issue.record("Expected existingTakeover deployment mode")
        }
    }

    @Test("OnboardingOrchestrator validates QQ IDs and handles dry-run flow safely")
    @MainActor
    func onboardingDryRunFlow() async {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-onboard-test-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let detector = DeploymentDetector(
            homeDirectory: tempRoot,
            launchAgentsDirectory: tempRoot.appendingPathComponent("LaunchAgents"),
            keychain: KeychainStore(serviceName: "TestOnboard-\(UUID().uuidString)"),
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let orchestrator = OnboardingOrchestrator(dryRun: true, detector: detector)
        await orchestrator.runStep1Detection()
        #expect(orchestrator.installChoice == .freshInstall)

        orchestrator.ownerQQ = "100000001"
        orchestrator.botQQ = "100000001"
        #expect(orchestrator.validateQQInputs() != nil)

        orchestrator.botQQ = "100000002"
        #expect(orchestrator.validateQQInputs() == nil)

        await orchestrator.startWorkBuddyLogin()
        #expect(orchestrator.workbuddyLoggedIn == true)

        await orchestrator.initializeColimaAndSnowluma()
        #expect(orchestrator.colimaRunning == true)
        #expect(orchestrator.containerReady == true)

        await orchestrator.setupPythonSDKVenv()
        orchestrator.imageSourceMode = .existingLocalImage
        await orchestrator.initializeColimaAndSnowluma()
        orchestrator.imageSourceMode = .offlineArchiveTar
        await orchestrator.initializeColimaAndSnowluma()
        orchestrator.imageSourceMode = .localProjectFolder
        await orchestrator.initializeColimaAndSnowluma()
        #expect(orchestrator.containerReady == true)
        #expect(orchestrator.containerVerified == true)
        #expect(orchestrator.isBusy == false)
        #expect(orchestrator.activeTaskKey == nil)
        #expect(orchestrator.activeTaskStatus == nil)

        // Verify per-step gating
        #expect(orchestrator.canAdvance(from: .detectMode, isQQOnline: false) == true)
        #expect(orchestrator.canAdvance(from: .workbuddyLogin, isQQOnline: false) == true)
        #expect(orchestrator.canAdvance(from: .vmAndContainer, isQQOnline: false) == false) // localProjectFolderURL is nil
        orchestrator.imageSourceMode = .remoteRegistryPull
        #expect(orchestrator.canAdvance(from: .vmAndContainer, isQQOnline: false) == true)
        #expect(orchestrator.canAdvance(from: .qqScanAndOneBot, isQQOnline: false) == false)
        orchestrator.credentialsGenerated = true
        #expect(orchestrator.canAdvance(from: .qqScanAndOneBot, isQQOnline: false) == false)
        orchestrator.oneBotSynced = true
        #expect(orchestrator.canAdvance(from: .qqScanAndOneBot, isQQOnline: false) == false)
        #expect(orchestrator.canAdvance(from: .qqScanAndOneBot, isQQOnline: true) == true)
        #expect(orchestrator.resumeStep(upTo: .permissionsAndLaunch, isQQOnline: false).rawValue <= OnboardingStep.qqScanAndOneBot.rawValue)
        #expect(orchestrator.resumeStep(upTo: .detectMode, isQQOnline: true) == .detectMode)
    }

    @Test("OnboardingOrchestrator resolves SnowLuma mirror presets and falls back on pull failure")
    @MainActor
    func snowlumaMirrorPresetsAndFallback() async throws {
        #expect(
            OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .autoFallback, customImageReference: "")
                == [
                    SnowlumaMirrorPreset.mirror1msImageRef,
                    SnowlumaMirrorPreset.mirrorChenbyImageRef,
                    SnowlumaMirrorPreset.officialImageRef
                ]
        )
        #expect(
            OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .mirror1ms, customImageReference: "")
                == [SnowlumaMirrorPreset.mirror1msImageRef]
        )
        #expect(
            OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .mirrorChenby, customImageReference: "")
                == [SnowlumaMirrorPreset.mirrorChenbyImageRef]
        )
        #expect(
            OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .ghcrOfficial, customImageReference: "")
                == [SnowlumaMirrorPreset.officialImageRef]
        )
        #expect(
            OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .custom, customImageReference: "  ghcr.io/example/snowluma:v1  ")
                == ["ghcr.io/example/snowluma:v1"]
        )
        #expect(OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .custom, customImageReference: "   ").isEmpty)
        #expect(OnboardingOrchestrator.resolveRemoteImageCandidates(preset: .custom, customImageReference: "ghcr.io/bad image:latest").isEmpty)

        actor MockPullRunner: CommandRunning {
            var recordedCalls: [[String]] = []
            private let failAll: Bool

            init(failAll: Bool = false) {
                self.failAll = failAll
            }

            func run(
                executable: String,
                arguments: [String],
                currentDirectory: URL?,
                extraEnv: [String: String],
                timeoutSeconds: TimeInterval?
            ) async throws -> CommandResult {
                recordedCalls.append(arguments)
                let callIndex = recordedCalls.count

                if failAll || callIndex < 3 {
                    return CommandResult(exitCode: 1, stdout: "", stderr: "timeout connecting mirror \(callIndex)")
                }
                return CommandResult(exitCode: 0, stdout: "Status: Downloaded newer image", stderr: "")
            }
        }

        let runner = MockPullRunner()
        let orchestrator = OnboardingOrchestrator(dryRun: false, runner: runner)
        let pulled = try await orchestrator.pullSnowlumaImage(
            dockerExecutable: "/usr/bin/docker",
            dockerContext: "colima-snowluma",
            candidates: SnowlumaMirrorPreset.builtinImageCandidates
        )
        let calls = await runner.recordedCalls
        #expect(pulled == SnowlumaMirrorPreset.officialImageRef)
        #expect(calls.count == 3)
        #expect(calls[0] == ["--context", "colima-snowluma", "pull", "--platform", "linux/arm64", SnowlumaMirrorPreset.mirror1msImageRef])
        #expect(calls[1] == ["--context", "colima-snowluma", "pull", "--platform", "linux/arm64", SnowlumaMirrorPreset.mirrorChenbyImageRef])
        #expect(calls[2] == ["--context", "colima-snowluma", "pull", "--platform", "linux/arm64", SnowlumaMirrorPreset.officialImageRef])
        #expect(orchestrator.commandLogs.contains { $0.contains("自动回退到下一个备用源") })

        let failingRunner = MockPullRunner(failAll: true)
        let failingOrchestrator = OnboardingOrchestrator(dryRun: false, runner: failingRunner)
        var capturedMessage = ""
        do {
            _ = try await failingOrchestrator.pullSnowlumaImage(
                dockerExecutable: "/usr/bin/docker",
                dockerContext: "colima-snowluma",
                candidates: SnowlumaMirrorPreset.builtinImageCandidates
            )
            Issue.record("Expected pullSnowlumaImage to throw when all mirrors fail")
        } catch {
            capturedMessage = error.localizedDescription
        }
        #expect(capturedMessage.contains(SnowlumaMirrorPreset.mirror1msImageRef))
        #expect(capturedMessage.contains(SnowlumaMirrorPreset.mirrorChenbyImageRef))
        #expect(capturedMessage.contains(SnowlumaMirrorPreset.officialImageRef))
    }

    @Test("OnboardingOrchestrator parses docker load output and DeploymentDetector resolves standalone venv path")
    func offlineImageParsingAndVenvPath() {
        let parsed = OnboardingOrchestrator.parseLoadedDockerImage(from: "Loaded image: snowluma-local:v1.14.15\n")
        #expect(parsed == "snowluma-local:v1.14.15")

        let fakeHome = URL(fileURLWithPath: "/tmp/test-home", isDirectory: true)
        let venv = DeploymentDetector.standaloneVenvDirectory(homeDirectory: fakeHome)
        #expect(venv.path == "/tmp/test-home/Library/Application Support/WorkBuddyQQGateway/runtime/venv")
    }

    @Test("LogDiagnosticsManager scrubs sensitive tokens, QQ IDs, and local user paths")
    func diagnosticsRedaction() {
        let fakeBearer = ["Bearer", "token_" + String(repeating: "x", count: 24)].joined(separator: " ")
        let fakeUserPath = ["", "Users", "alice", "Documents", "secret", "config.json"].joined(separator: "/")
        let raw = """
        Authorization: \(fakeBearer)
        ONEBOT_ACCESS_TOKEN=abcdef1234567890
        Path: \(fakeUserPath)
        Sender QQ 1999999999 sent message
        Hash: 0123456789abcdef0123456789abcdef
        """
        let clean = LogDiagnosticsManager.redact(raw)
        #expect(!clean.contains(String(repeating: "x", count: 24)))
        #expect(!clean.contains("abcdef1234567890"))
        #expect(!clean.contains("alice"))
        #expect(!clean.contains("1999999999"))
        #expect(!clean.contains("0123456789abcdef0123456789abcdef"))
        #expect(clean.contains("[REDACTED]"))
        #expect(clean.contains("[USER]"))
        #expect(clean.contains("[QQ_ID]"))
    }

    @Test("LanPanelStatus decodes LAN broadcast state")
    func lanPanelStatusDecoding() throws {
        let json = """
        {
          "enabled": true,
          "running": true,
          "port": 3790,
          "bonjourEnabled": true,
          "bonjourActive": true,
          "hasPassword": true,
          "activeSessions": 2,
          "urls": [{ "interface": "en0", "address": "192.168.1.50", "url": "http://192.168.1.50:3790" }],
          "bonjourHost": "http://my-mac.local:3790",
          "lastError": null
        }
        """
        let status = try JSONDecoder().decode(LanPanelStatus.self, from: Data(json.utf8))
        #expect(status.enabled == true)
        #expect(status.running == true)
        #expect(status.port == 3790)
        #expect(status.activeSessions == 2)
        #expect(status.urls.first?.url == "http://192.168.1.50:3790")
        #expect(status.bonjourHost == "http://my-mac.local:3790")
    }

    @Test("HomeAssistantService normalizes LAN addresses and rejects invalid URLs")
    func homeAssistantURLNormalization() throws {
        #expect(try HomeAssistantService.normalizeBaseURL("192.168.1.10").absoluteString == "http://192.168.1.10:8123")
        #expect(try HomeAssistantService.normalizeBaseURL("192.168.1.10:8123").absoluteString == "http://192.168.1.10:8123")
        #expect(try HomeAssistantService.normalizeBaseURL("http://192.168.1.10:8123/").absoluteString == "http://192.168.1.10:8123")
        #expect(try HomeAssistantService.normalizeBaseURL("https://ha.local/").absoluteString == "https://ha.local")

        #expect(throws: Error.self) { _ = try HomeAssistantService.normalizeBaseURL("") }
        #expect(throws: Error.self) { _ = try HomeAssistantService.normalizeBaseURL("ftp://192.168.1.10") }
        #expect(throws: Error.self) { _ = try HomeAssistantService.normalizeBaseURL("http://192.168.1.10:8123/lovelace") }
        #expect(throws: Error.self) { _ = try HomeAssistantService.normalizeBaseURL("http://user:pass@192.168.1.10:8123") }
    }

    @Test("HomeAssistantService filters XiaoAi speakers, buttons, and readable devices")
    func homeAssistantEntityCategorization() {
        let states = [
            HARawState(entityId: "notify.xiaomi_demo_l05c_play_text_a_5_3", state: "unknown", attributes: HARawAttributes(friendlyName: "客厅小爱 播放文本")),
            HARawState(entityId: "notify.mobile_app_phone", state: "unknown", attributes: HARawAttributes(friendlyName: "手机通知")),
            HARawState(entityId: "button.miir_demo_fan_power", state: "unknown", attributes: HARawAttributes(friendlyName: "风扇开关")),
            HARawState(entityId: "light.living_room", state: "on", attributes: HARawAttributes(friendlyName: "客厅主灯")),
            HARawState(entityId: "sensor.temp_living", state: "24.5", attributes: HARawAttributes(friendlyName: "客厅温度"))
        ]
        let catalog = HomeAssistantService.categorizeStates(states)
        #expect(catalog.speakers.count == 1)
        #expect(catalog.speakers.first?.entityId == "notify.xiaomi_demo_l05c_play_text_a_5_3")
        #expect(catalog.buttons.count == 1)
        #expect(catalog.buttons.first?.entityId == "button.miir_demo_fan_power")
        #expect(catalog.otherDeviceCount == 2)
        #expect(catalog.totalStatesCount == 5)
    }

    @Test("LaunchAgentManager writes structural standalone paths without freezing qq-only.env values and DeploymentDetector restores them")
    func standaloneLaunchAgentAndDetectorRoundTrip() async throws {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-standalone-agent-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let fakeHome = tempRoot.appendingPathComponent("home", isDirectory: true)
        let launchAgentsDir = fakeHome.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        let fakeAppGateway = tempRoot.appendingPathComponent("Applications/WorkBuddyQQGateway.app/Contents/Resources/gateway", isDirectory: true)
        let appSupport = fakeHome.appendingPathComponent("Library/Application Support/WorkBuddyQQGateway", isDirectory: true)
        let runtimeDir = appSupport.appendingPathComponent("runtime", isDirectory: true)
        let dataDir = runtimeDir.appendingPathComponent("qq-only-data", isDirectory: true)
        let envFile = appSupport.appendingPathComponent("config/qq-only.env")
        let binDir = tempRoot.appendingPathComponent("bin", isDirectory: true)

        try fm.createDirectory(at: fakeAppGateway.appendingPathComponent("modules"), withIntermediateDirectories: true)
        try fm.createDirectory(at: envFile.deletingLastPathComponent(), withIntermediateDirectories: true)
        try fm.createDirectory(at: binDir, withIntermediateDirectories: true)
        try "#!/bin/zsh\n".write(to: fakeAppGateway.appendingPathComponent("modules/run-qq-only.command"), atomically: true, encoding: .utf8)
        try "#!/bin/zsh\n".write(to: fakeAppGateway.appendingPathComponent("modules/run-qq-runtime.command"), atomically: true, encoding: .utf8)
        try """
        WORKBUDDY_QQ_OWNER_QQ_ID=100000001
        WORKBUDDY_QQ_BOT_QQ_ID=100000002
        WORKBUDDY_QQ_PORT=13799
        WORKBUDDY_QQ_HA_ENABLED=1
        """.write(to: envFile, atomically: true, encoding: .utf8)

        let fakeExecs = ["node", "python", "codebuddy", "colima", "docker"].map { name -> String in
            let url = binDir.appendingPathComponent(name)
            try? "#!/bin/sh\nexit 0\n".write(to: url, atomically: true, encoding: .utf8)
            try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            return url.path
        }

        let manager = LaunchAgentManager(fileManager: fm, homeDirectory: fakeHome, launchAgentsDirectory: launchAgentsDir)
        try await manager.installStandaloneAgents(
            runnerExecutable: fakeExecs[0],
            projectDirectory: fakeAppGateway,
            runtimeDirectory: runtimeDir,
            dataDirectory: dataDir,
            envFileURL: envFile,
            pythonExecutable: fakeExecs[1],
            codebuddyCLIPath: fakeExecs[2],
            colimaExecutable: fakeExecs[3],
            dockerExecutable: fakeExecs[4]
        )

        let plistData = try Data(contentsOf: manager.hubPlistURL)
        let plist = try #require(PropertyListSerialization.propertyList(from: plistData, format: nil) as? [String: Any])
        let envVars = try #require(plist["EnvironmentVariables"] as? [String: String])
        #expect(envVars["WORKBUDDY_QQ_ENV_FILE"] == envFile.path)
        #expect(envVars["WORKBUDDY_QQ_WB_PYTHON"] == fakeExecs[1])
        #expect(envVars["WB_AGENT_CLI"] == fakeExecs[2])
        #expect(envVars["WORKBUDDY_QQ_WORKSPACE_DIR"] == runtimeDir.appendingPathComponent("workspace").path)
        #expect(envVars["WORKBUDDY_QQ_COLIMA_PATH"] == fakeExecs[3])
        #expect(envVars["WORKBUDDY_QQ_DOCKER_PATH"] == fakeExecs[4])
        #expect(envVars["WORKBUDDY_QQ_HA_ENABLED"] == nil)

        let detector = DeploymentDetector(
            fileManager: fm,
            homeDirectory: fakeHome,
            launchAgentsDirectory: launchAgentsDir,
            keychain: KeychainStore(serviceName: "TestStandalone-\(UUID().uuidString)"),
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let mode = await detector.detect(probeContainers: false)
        if case .existingTakeover(let existing) = mode {
            #expect(existing.isStandaloneInstall == true)
            #expect(existing.runtimeDirectory == runtimeDir)
            #expect(existing.envFileURL == envFile)
            #expect(existing.dataDirectory == dataDir)
            #expect(existing.hubPort == 13799)
        } else {
            Issue.record("Expected standalone DeploymentDetector result")
        }
    }

    @Test("ShellRunner parses macOS system proxy settings cleanly and respects host state")
    func systemProxyEnvironmentParsing() {
        let parsed = ShellRunner.parseSystemProxySettings([
            "HTTPEnable": 1,
            "HTTPProxy": "127.0.0.1",
            "HTTPPort": 7890,
            "HTTPSEnable": 1,
            "HTTPSProxy": "127.0.0.1",
            "HTTPSPort": 7890,
            "SOCKSEnable": 1,
            "SOCKSProxy": "127.0.0.1",
            "SOCKSPort": 7891
        ])
        #expect(parsed["HTTP_PROXY"] == "http://127.0.0.1:7890")
        #expect(parsed["HTTPS_PROXY"] == "http://127.0.0.1:7890")
        #expect(parsed["ALL_PROXY"] == "socks5h://127.0.0.1:7891")
        #expect(parsed["NO_PROXY"] == "127.0.0.1,localhost,::1,.local")

        let disabled = ShellRunner.parseSystemProxySettings(["HTTPEnable": 0, "HTTPProxy": "127.0.0.1", "HTTPPort": 7890])
        #expect(disabled.isEmpty)

        let hostEnv = ShellRunner.systemProxyEnvironment()
        if !hostEnv.isEmpty {
            #expect(hostEnv["NO_PROXY"] != nil)
        }
    }

    @Test("CodeBuddyAuthHelper parses model probe output accurately and skips docs URLs")
    func codeBuddyAuthProbeAndURLFilter() {
        let loggedInOutput = """
        400 model [__probe__] service info not found
        Currently supported models for your account:
          - hy4std
          - deepseek-v4.1-flash
        Please use --model <model_id> to specify a valid model.
        """
        let parsedOK = CodeBuddyAuthHelper.parseAuthProbeOutput(loggedInOutput)
        #expect(parsedOK.loggedIn == true)
        #expect(parsedOK.modelCount == 2)

        let unauthOutput = "Error: Authentication required. Please run /login."
        let parsedFail = CodeBuddyAuthHelper.parseAuthProbeOutput(unauthOutput)
        #expect(parsedFail.loggedIn == false)
        #expect(parsedFail.modelCount == 0)

        let genericErr = CodeBuddyAuthHelper.parseAuthProbeOutput("Usage: codebuddy [options]")
        #expect(genericErr.loggedIn == false)
        #expect(genericErr.modelCount == 0)

        let docsOnly = "Docs: https://copilot.tencent.com/docs/cli\n"
        #expect(CodeBuddyAuthHelper.extractAuthURL(from: docsOnly) == nil)

        let wrappedLoginPTY = """
        \u{1b}[2K\u{1b}[1GBrowser didn't open? Use the url below to sign in:
        \u{1b}[36mhttps://copilot.tencent.com/login?platform=CLI&state=abc123
        def456&version=2.186.0\u{1b}[0m
        Also ignore http://127.0.0.1:61340 and https://copilot.tencent.com/docs/cli
        """
        let cleanText = CodeBuddyAuthHelper.stripANSI(wrappedLoginPTY)
        #expect(!cleanText.contains("\u{1b}[36m"))
        let extracted = CodeBuddyAuthHelper.extractLoginURL(from: wrappedLoginPTY)
        #expect(extracted?.absoluteString == "https://copilot.tencent.com/login?platform=CLI&state=abc123def456&version=2.186.0")
    }

    @Test("OnboardingOrchestrator filters SnowLuma images and merges OneBot config cleanly")
    func imageFilteringAndOneBotConfigMerge() throws {
        let mixed = [
            "other-project-ci:latest",
            "mcr.microsoft.com/devcontainers/javascript-node:1-22-bookworm",
            "snowluma-local:v1.14.15",
            "napcat-qq:latest"
        ]
        let filtered = OnboardingOrchestrator.filterSnowlumaImages(from: mixed)
        #expect(filtered == ["snowluma-local:v1.14.15", "napcat-qq:latest"])

        let existing = """
        {
          "mode": "snapshot",
          "networks": {
            "httpServers": [
              { "name": "http-default", "host": "0.0.0.0", "port": 3000, "accessToken": "old_token" }
            ],
            "httpClients": [
              { "name": "workbuddy-qq-gateway", "url": "http://host.docker.internal:3789/api/onebot/event", "accessToken": "old_token" }
            ],
            "wsServers": [
              { "name": "ws-default", "port": 3001 }
            ]
          },
          "statusCommand": { "enabled": true, "trigger": "#sl" }
        }
        """
        let merged = try OnboardingOrchestrator.buildMergedOneBotConfigJSON(
            existingJSON: existing,
            accessToken: "fresh_secret_token_xyz",
            hubPort: 3789
        )
        let data = try #require(merged.data(using: .utf8))
        let json = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let networks = try #require(json["networks"] as? [String: Any])
        let servers = try #require(networks["httpServers"] as? [[String: Any]])
        let clients = try #require(networks["httpClients"] as? [[String: Any]])
        let wsServers = try #require(networks["wsServers"] as? [[String: Any]])

        #expect((servers.first?["accessToken"] as? String) == "fresh_secret_token_xyz")
        #expect((clients.first?["accessToken"] as? String) == "fresh_secret_token_xyz")
        #expect((clients.first?["url"] as? String) == "http://host.docker.internal:3789/api/onebot/event")
        #expect(wsServers.count == 1)
        #expect((json["statusCommand"] as? [String: Any])?["trigger"] as? String == "#sl")
    }

    @Test("QzoneState decodes todayFeeds & bot comments and StorageUsageReport decodes metrics")
    func qzoneTodayAndStorageDecoding() throws {
        let qzoneJSON = """
        {
          "targetType": "group",
          "targetId": "10001",
          "autoPostEnabled": true,
          "autoEngageEnabled": true,
          "todayDate": "2026-11-24",
          "todayFeeds": [
            {
              "id": "100000001:tid_1",
              "uin": "100000001",
              "tid": "tid_1",
              "nickname": "好友A",
              "timeMs": 1795514400000,
              "text": "测试动态",
              "imageCount": 2,
              "likeCount": 5,
              "botLiked": true,
              "isBotPost": false,
              "comments": [
                {
                  "id": "c:1",
                  "uin": "100000002",
                  "nickname": "老代",
                  "content": "我也这么觉得",
                  "timeText": "13:05",
                  "isBot": true
                }
              ]
            }
          ]
        }
        """
        let qzone = try JSONDecoder().decode(QzoneState.self, from: Data(qzoneJSON.utf8))
        #expect(qzone.todayDate == "2026-11-24")
        #expect(qzone.todayFeeds?.count == 1)
        #expect(qzone.todayFeeds?.first?.comments?.first?.isBot == true)
        #expect(qzone.todayFeeds?.first?.comments?.first?.content == "我也这么觉得")

        let storageJSON = """
        {
          "updatedAt": "2026-11-24T12:00:00Z",
          "totalBytes": 1572864,
          "ephemeralBytes": 262144,
          "categories": {
            "media": { "label": "QQ 临时图片缓存", "bytes": 131072 },
            "workspaces": { "label": "会话工作区文件（长期保留）", "bytes": 524288 },
            "logs": { "label": "网关运行日志", "bytes": 131072 }
          },
          "policy": {
            "mediaTtlHours": 24,
            "mediaMaxMb": 200,
            "workspaceMaxMb": 2048,
            "workspaceMinMb": 512,
            "workspaceMaxLimitMb": 51200,
            "chatQueueTtlHours": 72,
            "chatQueueMaxPerTarget": 120,
            "qzoneRetention": "today-only",
            "logMaxMb": 5
          }
        }
        """
        let storage = try JSONDecoder().decode(StorageUsageReport.self, from: Data(storageJSON.utf8))
        #expect(storage.totalBytes == 1572864)
        #expect(storage.ephemeralBytes == 262144)
        #expect(storage.categories.media?.bytes == 131072)
        #expect(storage.categories.workspaces?.bytes == 524288)
        #expect(storage.policy?.qzoneRetention == "today-only")
        #expect(storage.policy?.workspaceMaxMb == 2048)
        #expect(storage.policy?.workspaceMinMb == 512)
        #expect(storage.policy?.workspaceMaxLimitMb == 51200)

        let updateJSON = """
        {
          "ok": true,
          "maxMb": 4096,
          "maxBytes": 4294967296,
          "storage": \(storageJSON)
        }
        """
        let updateResult = try JSONDecoder().decode(WorkspaceLimitUpdateResult.self, from: Data(updateJSON.utf8))
        #expect(updateResult.ok == true)
        #expect(updateResult.maxMb == 4096)
        #expect(updateResult.maxBytes == 4294967296)
        #expect(updateResult.storage?.categories.workspaces?.bytes == 524288)
    }

    @Test("LaunchAgentManager installs/removes app login plist and UninstallService scans isolated temp tree")
    func appLoginAgentAndUninstallScan() async throws {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("uninstall-scan-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let launchDir = root.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        let manager = LaunchAgentManager(homeDirectory: root, launchAgentsDirectory: launchDir)
        try await manager.installAppLoginAgent(appBundlePath: "/Applications/WorkBuddyQQGateway.app")
        #expect(manager.isAppLoginAgentInstalled() == true)
        let plistData = try Data(contentsOf: manager.appLoginPlistURL)
        let plistText = String(data: plistData, encoding: .utf8) ?? ""
        #expect(plistText.contains("/usr/bin/open"))
        #expect(plistText.contains("WorkBuddyQQGateway.app"))

        let vmDisk = root.appendingPathComponent(".colima/_lima/_disks/colima-snowluma", isDirectory: true)
        let appSupport = root.appendingPathComponent("Library/Application Support/WorkBuddyQQGateway", isDirectory: true)
        let fakeApp = root.appendingPathComponent("WorkBuddyQQGateway.app", isDirectory: true)
        try FileManager.default.createDirectory(at: vmDisk, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: appSupport, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: fakeApp, withIntermediateDirectories: true)
        try Data(repeating: 0xAA, count: 4096).write(to: vmDisk.appendingPathComponent("diffdisk"))
        try Data(repeating: 0xBB, count: 2048).write(to: appSupport.appendingPathComponent("db.json"))

        let uninstall = UninstallService(homeDirectory: root, appBundleURL: fakeApp, bundleResourceURL: nil)
        let report = await uninstall.scan()
        #expect(report.items.count == 4)
        let vmItem = try #require(report.items.first { $0.id == "vm" })
        let dataItem = try #require(report.items.first { $0.id == "data" })
        #expect(vmItem.bytes >= 4096)
        #expect(dataItem.bytes >= 2048)
    }

    @Test("AgentConfig and ConversationTarget decode group admin role and permission toggles")
    func groupAdminPermissionsDecoding() throws {
        let json = """
        {
          "groupId": "999999",
          "replyEnabled": true,
          "groupName": "测试群",
          "botRole": "admin",
          "isBotGroupAdmin": true,
          "targetType": "group",
          "targetId": "999999",
          "agentConfig": {
            "model": "auto",
            "groupEssenceEnabled": true,
            "groupMuteEnabled": false
          }
        }
        """
        let target = try JSONDecoder().decode(ConversationTarget.self, from: Data(json.utf8))
        #expect(target.botRole == "admin")
        #expect(target.isBotGroupAdmin == true)
        #expect(target.botIsGroupAdmin == true)
        #expect(target.botRoleLabel == "管理员")
        #expect(target.effectiveConfig.groupEssenceEnabled == true)
        #expect(target.effectiveConfig.groupMuteEnabled == false)
    }

    @Test("AvailableFriendCandidate decodes and formats remark and nickname cleanly")
    func availableFriendCandidateFormatting() throws {
        let json = """
        {
          "friends": [
            { "userId": "100000001", "nickname": "原昵称", "remark": "备注名", "displayName": "备注名" },
            { "userId": "100000002", "nickname": "只有昵称", "remark": null, "displayName": "只有昵称" },
            { "userId": "100000003", "nickname": null, "remark": "只有备注", "displayName": "只有备注" },
            { "userId": "100000004" }
          ]
        }
        """
        struct Envelope: Decodable { let friends: [AvailableFriendCandidate] }
        let decoded = try JSONDecoder().decode(Envelope.self, from: Data(json.utf8)).friends
        #expect(decoded.count == 4)
        #expect(decoded[0].resolvedLabel == "备注名（原昵称）")
        #expect(decoded[1].resolvedLabel == "只有昵称")
        #expect(decoded[2].resolvedLabel == "只有备注")
        #expect(decoded[3].resolvedLabel == "QQ 100000004")
    }

    @Test("AIStateConfig and ModelCatalogRefreshResponse decode model catalog sync metadata")
    func modelCatalogMetadataDecoding() throws {
        let json = """
        {
          "provider": "workbuddy-agent-sdk",
          "model": "auto",
          "modelCatalogSource": "live",
          "modelCatalogUpdatedAt": "2026-12-02T12:40:00Z",
          "modelCatalogAutoRefreshMinutes": 30,
          "availableModels": [
            { "model": "hy4std", "displayName": "hy4std", "isDefault": true }
          ]
        }
        """
        let ai = try JSONDecoder().decode(AIStateConfig.self, from: Data(json.utf8))
        #expect(ai.modelCatalogSource == "live")
        #expect(ai.modelCatalogUpdatedAt == "2026-12-02T12:40:00Z")
        #expect(ai.modelCatalogAutoRefreshMinutes == 30)
        #expect(ai.availableModels?.map(\.model) == ["hy4std"])

        let refreshJson = """
        {
          "ok": true,
          "count": 2,
          "source": "live",
          "updatedAt": "2026-12-02T12:45:00Z",
          "availableModels": [
            { "model": "hy4std" },
            { "model": "glm-5.4" }
          ]
        }
        """
        let refreshed = try JSONDecoder().decode(ModelCatalogRefreshResponse.self, from: Data(refreshJson.utf8))
        #expect(refreshed.ok == true)
        #expect(refreshed.count == 2)
        #expect(refreshed.source == "live")
        #expect(refreshed.availableModels?.map(\.model) == ["hy4std", "glm-5.4"])
    }

    @Test("ConversationConfigDraft tracks dirty fields accurately and isolates context-link changes")
    func conversationConfigDraftDirtyDetection() throws {
        let groupJson = """
        {
          "groupId": "999999",
          "replyEnabled": true,
          "targetType": "group",
          "targetId": "999999",
          "agentConfig": {
            "model": "hy4std",
            "reasoningEffort": "auto",
            "contextTokenLimit": "auto",
            "permissionMode": "workspaceWrite",
            "calendarRemindersEnabled": true,
            "homeAssistantPermission": "owner",
            "groupEssenceEnabled": false,
            "groupMuteEnabled": false,
            "speakerGreetings": [
              { "id": "p1", "time": "08:00", "days": [5, 1], "enabled": true, "weather": false }
            ]
          }
        }
        """
        let groupTarget = try JSONDecoder().decode(ConversationTarget.self, from: Data(groupJson.utf8))
        let baseline = ConversationConfigDraft(target: groupTarget, aiDefaults: nil)
        var draft = baseline
        #expect(!draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: true))

        // Unsorted weekdays in greeting compare equal after normalization.
        draft.greetings[0].days = [1, 5]
        #expect(!draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: true))

        draft.model = "glm-5.4"
        #expect(draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: true))
        draft.model = "hy4std"
        #expect(!draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: true))

        draft.groupEssenceEnabled = true
        #expect(draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: true))
        // Non-group targets ignore group-only flags.
        #expect(!draft.hasChanges(comparedTo: baseline, isSharedPrivate: false, isGroup: false))

        let privateJson = """
        {
          "groupId": "10001",
          "replyEnabled": true,
          "targetType": "private",
          "targetId": "10001",
          "contextLink": { "groupId": "999999", "groupName": "测试群" },
          "agentConfig": {
            "model": "hy4std",
            "reasoningEffort": "auto",
            "contextTokenLimit": "auto",
            "permissionMode": "workspaceWrite"
          }
        }
        """
        let privateTarget = try JSONDecoder().decode(ConversationTarget.self, from: Data(privateJson.utf8))
        let privateBaseline = ConversationConfigDraft(target: privateTarget, aiDefaults: nil)
        var privateDraft = privateBaseline
        privateDraft.model = "other-model"
        // Shared private ignores inherited model/effort/context differences.
        #expect(!privateDraft.hasChanges(comparedTo: privateBaseline, isSharedPrivate: true, isGroup: false))

        #expect(!ConversationConfigDraft.hasContextLinkChanges(draftGroupId: "999999", target: privateTarget))
        #expect(ConversationConfigDraft.hasContextLinkChanges(draftGroupId: "", target: privateTarget))
        #expect(ConversationConfigDraft.hasContextLinkChanges(draftGroupId: "888888", target: privateTarget))
        #expect(!ConversationConfigDraft.hasContextLinkChanges(draftGroupId: "888888", target: groupTarget))
    }

    @Test("AppState persists mandatory onboarding progress and allows free exit on rerun")
    @MainActor
    func mandatoryOnboardingPersistenceAndResume() async throws {
        let suiteName = "WorkBuddyQQGatewayTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let state1 = AppState(userDefaults: defaults)
        state1.beginMandatoryOnboarding()
        #expect(state1.requiresMandatoryOnboarding)
        #expect(!state1.hasCompletedInitialOnboarding)

        state1.recordOnboardingStep(.vmAndContainer)
        #expect(state1.onboardingResumeStepRaw == OnboardingStep.vmAndContainer.rawValue)

        // Simulate restart / reboot mid-onboarding
        let state2 = AppState(userDefaults: defaults)
        #expect(state2.requiresMandatoryOnboarding)
        #expect(state2.onboardingResumeStepRaw == OnboardingStep.vmAndContainer.rawValue)
        state2.prepareOnboardingForDisplay(isManualRerun: false)
        #expect(state2.onboarding.currentStep == .vmAndContainer)

        // Completing onboarding clears mandatory gate
        state2.markOnboardingCompleted()
        let state3 = AppState(userDefaults: defaults)
        #expect(!state3.requiresMandatoryOnboarding)
        #expect(state3.hasCompletedInitialOnboarding)
        state3.prepareOnboardingForDisplay(isManualRerun: true)
        #expect(state3.onboarding.currentStep == .detectMode)
    }

    @Test("DateFormatting caches formatters and formats ISO-8601 and epoch ms timestamps")
    func dateFormattingBehavior() {
        #expect(DateFormatting.shortTime(nil) == "—")
        #expect(DateFormatting.shortTime("") == "—")
        #expect(DateFormatting.shortTime("not-a-timestamp") == "not-a-timestamp")

        let fractional = DateFormatting.shortTime("2026-12-06T12:34:56.789Z")
        let standard = DateFormatting.shortTime("2026-12-06T12:34:56Z")
        #expect(fractional == standard)
        #expect(fractional.count == 14)

        #expect(DateFormatting.shortTimestampMs(nil) == "尚无")
        #expect(DateFormatting.shortTimestampMs(0) == "尚无")
        #expect(DateFormatting.shortTimestampMs(1_765_024_496_000).count == 14)
    }

    @Test("GatewayEventStream decodes event frames with targets fallback when state is omitted")
    func gatewayStreamEventTargetsFallback() throws {
        let line = #"data: {"type":"event","event":{"type":"message","groupId":"10001"},"targets":{"group:10001":{"groupId":"10001","targetType":"group","targetId":"10001","replyEnabled":true,"activeReply":{"running":true,"text":"新消息"}}},"activeTargets":["group:10001"]}"#
        let payload = try #require(GatewayEventStream.payload(fromDataLine: line))
        guard case .targetUpdate(let targets, let activeTargets, _) = payload else {
            Issue.record("Expected targetUpdate fallback for target-scoped event frame")
            return
        }
        #expect(targets["group:10001"]?.activeReply?.text == "新消息")
        #expect(activeTargets == ["group:10001"])
    }

    @Test("AppState coalesces rapid SSE target updates and skips no-op updates")
    @MainActor
    func appStateCoalescesStreamUpdatesAndSkipsNoOps() async throws {
        let suiteName = "WorkBuddyQQGatewayTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let appState = AppState(userDefaults: defaults)
        let snapshotJSON = """
        {
          "version": 5,
          "qq": {
            "groups": {
              "10001": {
                "groupId": "10001",
                "replyEnabled": true,
                "targetType": "group",
                "targetId": "10001",
                "activeReply": { "running": true, "text": "init" }
              }
            },
            "privateChats": {
              "20002": {
                "groupId": "20002",
                "replyEnabled": true,
                "targetType": "private",
                "targetId": "20002",
                "activeReply": { "running": false, "text": "" }
              }
            },
            "activeTargets": ["group:10001"]
          }
        }
        """
        let initialState = try JSONDecoder().decode(GatewayState.self, from: Data(snapshotJSON.utf8))
        appState.handleStreamPayload(.snapshot(initialState))
        #expect(appState.gatewayState?.qq?.groups?["10001"]?.activeReply?.text == "init")
        let revAfterSnapshot = appState.streamedStateRevision

        let groupChunk1 = try JSONDecoder().decode(
            ConversationTarget.self,
            from: Data(#"{"groupId":"10001","replyEnabled":true,"targetType":"group","targetId":"10001","activeReply":{"running":true,"text":"chunk1"}}"#.utf8)
        )
        let privateChunk = try JSONDecoder().decode(
            ConversationTarget.self,
            from: Data(#"{"groupId":"20002","replyEnabled":true,"targetType":"private","targetId":"20002","activeReply":{"running":true,"text":"dm1"}}"#.utf8)
        )
        let groupChunk2 = try JSONDecoder().decode(
            ConversationTarget.self,
            from: Data(#"{"groupId":"10001","replyEnabled":true,"targetType":"group","targetId":"10001","activeReply":{"running":true,"text":"chunk2"}}"#.utf8)
        )

        appState.handleStreamPayload(.targetUpdate(
            targets: ["group:10001": groupChunk1],
            activeTargets: ["group:10001"],
            activeGroups: nil
        ))
        appState.handleStreamPayload(.targetUpdate(
            targets: ["private:20002": privateChunk],
            activeTargets: ["group:10001", "private:20002"],
            activeGroups: nil
        ))
        appState.handleStreamPayload(.targetUpdate(
            targets: ["group:10001": groupChunk2],
            activeTargets: ["group:10001", "private:20002"],
            activeGroups: nil
        ))

        // Queued into the 60ms coalescing batch rather than mutated synchronously on every frame.
        #expect(appState.streamedStateRevision == revAfterSnapshot)

        for _ in 0..<50 {
            if appState.streamedStateRevision > revAfterSnapshot { break }
            try await Task.sleep(for: .milliseconds(20))
        }

        #expect(appState.streamedStateRevision == revAfterSnapshot + 1)
        #expect(appState.gatewayState?.qq?.groups?["10001"]?.activeReply?.text == "chunk2")
        #expect(appState.gatewayState?.qq?.privateChats?["20002"]?.activeReply?.text == "dm1")
        #expect(appState.gatewayState?.qq?.activeTargets == ["group:10001", "private:20002"])

        let revAfterMerge = appState.streamedStateRevision
        appState.handleStreamPayload(.targetUpdate(
            targets: ["group:10001": groupChunk2],
            activeTargets: ["group:10001", "private:20002"],
            activeGroups: nil
        ))
        try await Task.sleep(for: .milliseconds(120))
        #expect(appState.streamedStateRevision == revAfterMerge)
    }

    @Test("StickerCollectionState decodes mirror sync summary, all favoriteStatus variants, and 7-day trash")
    func stickerCollectionMirrorAndTrashDecoding() throws {
        let json = """
        {
          "total": 7,
          "collectionLimit": 110,
          "collectionFull": false,
          "ready": 7,
          "awaitingAi": 0,
          "awaitingCommit": 0,
          "needsReview": 0,
          "favoritePending": 5,
          "cleanupPending": 1,
          "excludedCount": 1,
          "trashCount": 1,
          "trashRetentionDays": 7,
          "strictMirrorAutoPruneRemote": true,
          "favoriteSync": {
            "total": 7,
            "synced": 2,
            "added": 2,
            "pending": 1,
            "syncing": 1,
            "retryWait": 1,
            "failed": 1,
            "skippedUnsupported": 1,
            "marketNative": 1,
            "trashed": 1,
            "blacklisted": 1,
            "reconciling": true,
            "oneBotOnline": true,
            "lastReconcileAt": "2026-12-07T01:00:00.000Z",
            "lastReconcileReason": "manual",
            "lastReconcileSummary": {
              "claimed": 2,
              "healed": 1,
              "descSynced": 1,
              "prunedExcluded": 1,
              "prunedUnregistered": 3,
              "failed": 0,
              "skippedProtected": 5,
              "skippedAmbiguous": 0,
              "trashPurged": 1,
              "blacklistFilesCleaned": 0,
              "circuitBroken": false
            },
            "nextScheduledRetryAt": "2026-12-07T01:05:00.000Z",
            "lastError": null,
            "circuitBroken": false,
            "circuitBreakerReason": null
          },
          "trash": [
            {
              "id": "st_trash00000001",
              "usage": "误删测试表情",
              "trashedAt": "2026-12-06T01:00:00.000Z",
              "purgeAt": "2026-12-13T01:00:00.000Z",
              "remainingMs": 518400000,
              "remainingDays": 6,
              "reason": "manual",
              "previousFavoriteStatus": "added",
              "favoriteCleanupStatus": "deleted",
              "favoriteCleanupError": null,
              "size": 102400,
              "mimeType": "image/gif",
              "hasPreview": true,
              "canRestore": true
            }
          ],
          "excludedItems": [
            {
              "id": "st_excl00000001",
              "reason": "manual",
              "excludedAt": "2026-12-01T00:00:00.000Z",
              "autoCleanPreviewAt": "2026-12-31T00:00:00.000Z",
              "favoriteCleanupStatus": "absent",
              "favoriteCleanupCheckedAt": "2026-12-07T01:00:00.000Z",
              "hasPreview": true,
              "canRestore": true
            }
          ],
          "items": [
            {
              "id": "st_111111111111",
              "usage": "开心点赞",
              "favoriteStatus": "added",
              "favoriteEmojiId": "emoji_1",
              "favoriteOptimizedMd5": "0123456789abcdef0123456789abcdef",
              "favoriteOptimizedSize": 1800000,
              "favoriteAutoHealCount": 2,
              "favoriteDescDirty": false,
              "size": 5800000,
              "mimeType": "image/gif"
            },
            {
              "id": "st_222222222222",
              "usage": "兼容已同步",
              "favoriteStatus": "synced"
            },
            {
              "id": "st_333333333333",
              "usage": "待上传",
              "favoriteStatus": "pending"
            },
            {
              "id": "st_444444444444",
              "usage": "上传中",
              "favoriteStatus": "syncing"
            },
            {
              "id": "st_555555555555",
              "usage": "退避重试中",
              "favoriteStatus": "retry_wait",
              "favoriteError": "OneBot 暂时超时",
              "favoriteRetryCount": 2,
              "favoriteNextRetryAt": "2026-12-07T01:05:00.000Z"
            },
            {
              "id": "st_666666666666",
              "usage": "失败表情",
              "favoriteStatus": "failed",
              "favoriteError": "远程拒绝上传",
              "favoriteErrorCode": "REMOTE_REJECTED",
              "favoriteRetryCount": 5
            },
            {
              "id": "st_777777777777",
              "usage": "超大动图",
              "favoriteStatus": "skipped_unsupported",
              "favoriteError": "压缩后仍超过 4.5 MB",
              "favoriteErrorCode": "FILE_TOO_LARGE"
            },
            {
              "id": "st_888888888888",
              "usage": "商城表情",
              "favoriteStatus": "market_native",
              "isMarketEmoji": true
            }
          ]
        }
        """

        let decoded = try JSONDecoder().decode(StickerCollectionState.self, from: Data(json.utf8))
        #expect(decoded.resolvedTrashCount == 1)
        #expect(decoded.resolvedTrashRetentionDays == 7)
        #expect(decoded.strictMirrorAutoPruneRemote == true)
        #expect(decoded.resolvedTrashItems.first?.resolvedRemainingDays == 6)
        #expect(decoded.resolvedFavoriteSync.reconciling == true)
        #expect(decoded.resolvedFavoriteSync.resolvedSyncedCount == 2)
        #expect(decoded.resolvedFavoriteSync.resolvedPendingCount == 3)
        #expect(decoded.resolvedFavoriteSync.resolvedFailedCount == 1)
        #expect(decoded.resolvedFavoriteSync.resolvedSkippedCount == 1)
        #expect(decoded.resolvedFavoriteSync.lastReconcileSummary?.healed == 1)
        #expect(decoded.resolvedFavoriteSync.lastReconcileSummary?.prunedUnregistered == 3)
        #expect(decoded.excludedItems?.first?.autoCleanPreviewAt == "2026-12-31T00:00:00.000Z")

        let itemsById = Dictionary(uniqueKeysWithValues: (decoded.items ?? []).map { ($0.id, $0) })
        #expect(itemsById["st_111111111111"]?.resolvedFavoriteStatus == .synced)
        #expect(itemsById["st_111111111111"]?.favoriteOptimizedMd5 == "0123456789abcdef0123456789abcdef")
        #expect(itemsById["st_111111111111"]?.favoriteAutoHealCount == 2)
        #expect(itemsById["st_222222222222"]?.resolvedFavoriteStatus == .synced)
        #expect(itemsById["st_333333333333"]?.resolvedFavoriteStatus == .pending)
        #expect(itemsById["st_444444444444"]?.resolvedFavoriteStatus == .syncing)
        #expect(itemsById["st_555555555555"]?.resolvedFavoriteStatus == .retryWait)
        #expect(itemsById["st_555555555555"]?.resolvedFavoriteStatus.canManualRetry == true)
        #expect(itemsById["st_666666666666"]?.resolvedFavoriteStatus == .failed)
        #expect(itemsById["st_666666666666"]?.resolvedFavoriteStatus.canManualRetry == true)
        #expect(itemsById["st_777777777777"]?.resolvedFavoriteStatus == .skippedUnsupported)
        #expect(itemsById["st_777777777777"]?.resolvedFavoriteStatus.canManualRetry == true)
        #expect(itemsById["st_888888888888"]?.resolvedFavoriteStatus == .marketNative)
        #expect(itemsById["st_888888888888"]?.resolvedFavoriteStatus.canManualRetry == false)
    }

    @Test("StickerCollectionState stays backward compatible with legacy v4 payloads and alias fields")
    func stickerCollectionLegacyCompatibility() throws {
        let legacyJSON = """
        {
          "total": 2,
          "collectionLimit": 110,
          "ready": 2,
          "excludedCount": 1,
          "items": [
            { "id": "st_legacy000001", "usage": "旧已同步", "favoriteStatus": "added" },
            { "id": "st_legacy000002", "usage": "旧待同步", "favoriteStatus": "not_added" }
          ],
          "excludedItems": [
            { "id": "st_legacyexcl01", "reason": "manual", "hasPreview": false, "canRestore": false }
          ]
        }
        """
        let legacy = try JSONDecoder().decode(StickerCollectionState.self, from: Data(legacyJSON.utf8))
        #expect(legacy.resolvedTrashItems.isEmpty)
        #expect(legacy.resolvedTrashCount == 0)
        #expect(legacy.resolvedTrashRetentionDays == 7)
        #expect(legacy.resolvedFavoriteSync.resolvedSyncedCount == 1)
        #expect(legacy.resolvedFavoriteSync.pending == 1)
        #expect(legacy.resolvedFavoriteSync.blacklisted == 1)

        let aliasJSON = """
        {
          "mirror": { "synced": 4, "failed": 1, "circuitBroken": true, "circuitBreakerReason": "空库熔断" },
          "trashItems": [
            { "id": "st_aliastrash01", "remainingMs": 172800001 }
          ]
        }
        """
        let aliased = try JSONDecoder().decode(StickerCollectionState.self, from: Data(aliasJSON.utf8))
        #expect(aliased.resolvedTrashCount == 1)
        #expect(aliased.resolvedTrashItems.first?.resolvedRemainingDays == 3)
        #expect(aliased.resolvedFavoriteSync.resolvedSyncedCount == 4)
        #expect(aliased.resolvedFavoriteSync.circuitBroken == true)
        #expect(aliased.resolvedFavoriteSync.circuitBreakerReason == "空库熔断")
    }

    @Test("OnboardingOrchestrator pins CodeBuddy CLI installation to 2.189.0")
    @MainActor
    func onboardingPinsCodeBuddyCLIVersion() async {
        #expect(OnboardingOrchestrator.pinnedCodeBuddyCLIVersion == "2.189.0")

        actor MockCodeBuddyInstallRunner: CommandRunning {
            var recordedCalls: [(executable: String, arguments: [String])] = []

            func run(
                executable: String,
                arguments: [String],
                currentDirectory: URL?,
                extraEnv: [String: String],
                timeoutSeconds: TimeInterval?
            ) async throws -> CommandResult {
                recordedCalls.append((executable, arguments))
                if recordedCalls.count == 1 {
                    return CommandResult(exitCode: 1, stdout: "", stderr: "primary mirror unavailable")
                }
                return CommandResult(exitCode: 0, stdout: "installed 2.189.0", stderr: "")
            }
        }

        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-codebuddy-pin-\(UUID().uuidString)", isDirectory: true)
        defer { try? fm.removeItem(at: tempRoot) }

        let detector = DeploymentDetector(
            homeDirectory: tempRoot,
            launchAgentsDirectory: tempRoot.appendingPathComponent("LaunchAgents"),
            keychain: KeychainStore(serviceName: "TestCodeBuddyPin-\(UUID().uuidString)"),
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let runner = MockCodeBuddyInstallRunner()
        let orchestrator = OnboardingOrchestrator(dryRun: false, detector: detector, runner: runner)

        await orchestrator.installMissingDependency("codebuddy")

        let calls = await runner.recordedCalls
        #expect(calls.count == 2)
        #expect(calls[0].executable == "/bin/zsh")
        #expect(calls[0].arguments == ["-lc", "curl -fsSL https://www.codebuddy.cn/cli/install.sh | bash -s -- 2.189.0"])
        #expect(calls[1].executable == "/bin/zsh")
        #expect(calls[1].arguments == ["-lc", "curl -fsSL https://copilot.tencent.com/cli/install.sh | bash -s -- 2.189.0"])
        #expect(orchestrator.lastError == nil)
        #expect(orchestrator.commandLogs.contains { $0.contains("v2.189.0") })
    }

    @Test("AppState manual refresh cancels pending wait and updates QQ login prompt & banners")
    @MainActor
    func appStateManualRefreshProbesQQAndUpdatesBanners() async throws {
        let port = 49101
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-qq-refresh-\(UUID().uuidString)", isDirectory: true)
        let binDir = tempRoot.appendingPathComponent(".local/bin", isDirectory: true)
        let launchDir = tempRoot.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        try fm.createDirectory(at: binDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: launchDir, withIntermediateDirectories: true)
        defer {
            MockGatewayURLProtocol.unregister(port: port)
            try? fm.removeItem(at: tempRoot)
        }

        for tool in ["colima", "docker"] {
            let binURL = binDir.appendingPathComponent(tool)
            try Data("#!/bin/sh\nexit 0\n".utf8).write(to: binURL)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binURL.path)
        }

        let onlineFlag = OSAllocatedUnfairLock<Bool>(initialState: false)
        MockGatewayURLProtocol.register(port: port) { url in
            let abs = url.absoluteString
            let payload: String
            if abs.contains("/api/state") {
                payload = #"{"version":5}"#
            } else if abs.contains("/api/maintenance") {
                payload = #"{"ok":true}"#
            } else if abs.contains("/api/qq/login-status") {
                if onlineFlag.withLock({ $0 }) {
                    payload = #"{"ok":true,"login":{"user_id":100000002,"nickname":"测试小号"},"status":{"online":true,"good":true}}"#
                } else {
                    payload = #"{"ok":false,"error":"offline"}"#
                }
            } else {
                payload = #"{}"#
            }
            return (200, Data(payload.utf8))
        }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockGatewayURLProtocol.self]
        let apiClient = GatewayAPIClient(
            baseURL: URL(string: "http://127.0.0.1:\(port)")!,
            token: "test-token",
            session: URLSession(configuration: config)
        )

        let keychain = KeychainStore(serviceName: "TestQQRefresh-\(UUID().uuidString)")
        let detector = DeploymentDetector(
            fileManager: fm,
            homeDirectory: tempRoot,
            launchAgentsDirectory: launchDir,
            keychain: keychain,
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let launchAgents = LaunchAgentManager(fileManager: fm, homeDirectory: tempRoot, launchAgentsDirectory: launchDir)
        let supervisor = RuntimeSupervisor(
            fileManager: FileManager(),
            runner: MockQQDetectRunner(containerRunning: true, hasSavedLoginProfile: true),
            detector: detector,
            launchAgents: launchAgents,
            keychain: keychain
        )

        let suiteName = "WorkBuddyQQGatewayTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let appState = AppState(userDefaults: defaults, supervisor: supervisor, apiClient: apiClient)
        appState.scheduleQQLoginCheckAfterStartup(graceSeconds: 10, autoOpenNoVNC: false)
        appState.qqLoginPromptDismissed = true
        #expect(appState.isWaitingForQQAutoLogin == true)

        await appState.refreshNow(forceMetadata: true)

        #expect(appState.isRefreshingWorkspace == false)
        #expect(appState.isWaitingForQQAutoLogin == false)
        #expect(appState.qqLoginPromptDismissed == false)
        #expect(appState.qqLoginPromptMode == .needsAutoLoginCheck)
        #expect(appState.statusBanner?.contains("已刷新状态") == true)
        #expect(appState.statusBanner?.contains("尚未登录") == true)

        onlineFlag.withLock { $0 = true }
        await appState.refreshNow(forceMetadata: true)

        #expect(appState.isQQOneBotOnline == true)
        #expect(appState.qqLoginPromptMode == nil)
        #expect(appState.statusBanner?.contains("已刷新状态") == true)
        #expect(appState.statusBanner?.contains("测试小号") == true)
    }

    @Test("AppState detects consecutive runtime QQ drops and exits startup wait early on login")
    @MainActor
    func appStateConsecutiveOfflineDetectionAndEarlyExit() async throws {
        let port = 49102
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory.appendingPathComponent("swift-qq-offline-\(UUID().uuidString)", isDirectory: true)
        let binDir = tempRoot.appendingPathComponent(".local/bin", isDirectory: true)
        let launchDir = tempRoot.appendingPathComponent("Library/LaunchAgents", isDirectory: true)
        try fm.createDirectory(at: binDir, withIntermediateDirectories: true)
        try fm.createDirectory(at: launchDir, withIntermediateDirectories: true)
        defer {
            MockGatewayURLProtocol.unregister(port: port)
            try? fm.removeItem(at: tempRoot)
        }

        for tool in ["colima", "docker"] {
            let binURL = binDir.appendingPathComponent(tool)
            try Data("#!/bin/sh\nexit 0\n".utf8).write(to: binURL)
            try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: binURL.path)
        }

        let probeCount = OSAllocatedUnfairLock<Int>(initialState: 0)
        let modeLock = OSAllocatedUnfairLock<String>(initialState: "online")
        MockGatewayURLProtocol.register(port: port) { _ in
            let currentMode = modeLock.withLock { $0 }
            let count = probeCount.withLock { val -> Int in
                val += 1
                return val
            }
            let online: Bool
            switch currentMode {
            case "online":
                online = true
            case "offline":
                online = false
            case "onlineAfterFirstPoll":
                online = count >= 2
            default:
                online = false
            }
            let payload = online
                ? #"{"ok":true,"login":{"user_id":100000002,"nickname":"秒连"},"status":{"online":true,"good":true}}"#
                : #"{"ok":false,"error":"offline"}"#
            return (200, Data(payload.utf8))
        }

        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [MockGatewayURLProtocol.self]
        let apiClient = GatewayAPIClient(
            baseURL: URL(string: "http://127.0.0.1:\(port)")!,
            token: "test-token",
            session: URLSession(configuration: config)
        )

        let keychain = KeychainStore(serviceName: "TestQQOffline-\(UUID().uuidString)")
        let detector = DeploymentDetector(
            fileManager: fm,
            homeDirectory: tempRoot,
            launchAgentsDirectory: launchDir,
            keychain: keychain,
            bundleResourceURL: nil,
            candidateProjectDirectories: []
        )
        let launchAgents = LaunchAgentManager(fileManager: fm, homeDirectory: tempRoot, launchAgentsDirectory: launchDir)
        let supervisor = RuntimeSupervisor(
            fileManager: FileManager(),
            runner: MockQQDetectRunner(containerRunning: true, hasSavedLoginProfile: false),
            detector: detector,
            launchAgents: launchAgents,
            keychain: keychain
        )

        let suiteName = "WorkBuddyQQGatewayTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suiteName)!
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let appState = AppState(userDefaults: defaults, supervisor: supervisor, apiClient: apiClient)
        appState.colimaSnapshot = ColimaDockerSnapshot(
            colimaInstalled: true,
            dockerInstalled: true,
            colimaRunning: true,
            containerExists: true,
            containerRunning: true,
            statusMessage: "SnowLuma 容器运行正常"
        )

        // Online baseline
        await appState.refreshQQLoginStatus()
        #expect(appState.isQQOneBotOnline == true)
        #expect(appState.qqLoginPromptMode == nil)

        // Consecutive offline checks #1 and #2 should not immediately pop warning banner
        modeLock.withLock { $0 = "offline" }
        await appState.refreshQQLoginStatus()
        #expect(appState.isQQOneBotOnline == false)
        #expect(appState.qqLoginPromptMode == nil)

        await appState.refreshQQLoginStatus()
        #expect(appState.isQQOneBotOnline == false)
        #expect(appState.qqLoginPromptMode == nil)

        // Consecutive offline check #3 should probe container and raise QR prompt
        await appState.refreshQQLoginStatus()
        #expect(appState.qqLoginPromptMode == .needsQRLogin)

        // Recovering online clears prompt
        modeLock.withLock { $0 = "online" }
        await appState.refreshQQLoginStatus()
        #expect(appState.isQQOneBotOnline == true)
        #expect(appState.qqLoginPromptMode == nil)
        #expect(appState.qqLoginPromptDismissed == false)

        // Reset offline before testing early-exit startup polling
        modeLock.withLock { $0 = "offline" }
        await appState.refreshQQLoginStatus()
        #expect(appState.isQQOneBotOnline == false)

        probeCount.withLock { $0 = 0 }
        modeLock.withLock { $0 = "onlineAfterFirstPoll" }
        appState.scheduleQQLoginCheckAfterStartup(graceSeconds: 10, autoOpenNoVNC: true)
        #expect(appState.isWaitingForQQAutoLogin == true)

        for _ in 0..<120 {
            if !appState.isWaitingForQQAutoLogin && appState.isQQOneBotOnline {
                break
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(appState.isQQOneBotOnline == true)
        #expect(appState.isWaitingForQQAutoLogin == false)
        #expect(appState.qqLoginPromptMode == nil)
        #expect(appState.embeddedWebSheet == nil)

        // Timeout path opens noVNC when still offline after grace window
        modeLock.withLock { $0 = "offline" }
        await appState.refreshQQLoginStatus()
        appState.scheduleQQLoginCheckAfterStartup(graceSeconds: 0, autoOpenNoVNC: true)
        for _ in 0..<60 {
            if !appState.isWaitingForQQAutoLogin && appState.qqLoginPromptMode != nil {
                break
            }
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(appState.isWaitingForQQAutoLogin == false)
        #expect(appState.qqLoginPromptMode == .needsQRLogin)
        #expect(appState.embeddedWebSheet == .noVNC)
    }
}

private actor MockQQDetectRunner: CommandRunning {
    let containerRunning: Bool
    let hasSavedLoginProfile: Bool

    init(containerRunning: Bool, hasSavedLoginProfile: Bool) {
        self.containerRunning = containerRunning
        self.hasSavedLoginProfile = hasSavedLoginProfile
    }

    func run(
        executable: String,
        arguments: [String],
        currentDirectory: URL?,
        extraEnv: [String: String],
        timeoutSeconds: TimeInterval?
    ) async throws -> CommandResult {
        if arguments.contains("inspect") {
            return CommandResult(
                exitCode: containerRunning ? 0 : 1,
                stdout: (containerRunning ? "1:true" : "1:false") + testVolumeMounts + "\n",
                stderr: ""
            )
        }
        if arguments.contains("exec") {
            guard containerRunning else {
                return CommandResult(exitCode: 1, stdout: "", stderr: "container not running")
            }
            return CommandResult(
                exitCode: 0,
                stdout: hasSavedLoginProfile ? "saved\n" : "fresh\n",
                stderr: ""
            )
        }
        return CommandResult(exitCode: 0, stdout: "", stderr: "")
    }
}

private final class MockGatewayURLProtocol: URLProtocol, @unchecked Sendable {
    typealias Handler = @Sendable (URL) throws -> (Int, Data)
    private static let handlers = OSAllocatedUnfairLock<[Int: Handler]>(initialState: [:])

    static func register(port: Int, handler: @escaping Handler) {
        handlers.withLock { $0[port] = handler }
    }

    static func unregister(port: Int) {
        handlers.withLock { _ = $0.removeValue(forKey: port) }
    }

    override class func canInit(with request: URLRequest) -> Bool {
        true
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let url = request.url, let port = url.port else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL))
            return
        }
        let handler = Self.handlers.withLock { $0[port] }
        guard let handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
            return
        }
        do {
            let (statusCode, data) = try handler(url)
            let response = HTTPURLResponse(
                url: url,
                statusCode: statusCode,
                httpVersion: nil,
                headerFields: ["Content-Type": "application/json"]
            )!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}
