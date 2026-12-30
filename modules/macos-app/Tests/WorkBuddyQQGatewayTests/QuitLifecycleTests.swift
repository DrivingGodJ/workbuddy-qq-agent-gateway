import Foundation
import os
import Testing
@testable import WorkBuddyQQGateway

private struct RecordedCommand: Equatable, Sendable {
    let executable: String
    let arguments: [String]
}

private final class RecordingCommandRunner: CommandRunning, @unchecked Sendable {
    let otherContainers: String
    let probeExit: Int32
    init(otherContainers: String = "", probeExit: Int32 = 0) {
        self.otherContainers = otherContainers
        self.probeExit = probeExit
    }
    private let lock = OSAllocatedUnfairLock(initialState: [RecordedCommand]())

    var commands: [RecordedCommand] {
        lock.withLock { $0 }
    }

    func run(
        executable: String,
        arguments: [String],
        currentDirectory: URL?,
        extraEnv: [String: String],
        timeoutSeconds: Double?
    ) async throws -> CommandResult {
        lock.withLock {
            $0.append(RecordedCommand(executable: executable, arguments: arguments))
        }
        if arguments.contains(DeploymentDetector.containerProbe) {
            return CommandResult(exitCode: 0, stdout: "1:true" + testVolumeMounts, stderr: "")
        }
        if arguments.contains("ps") {
            return CommandResult(exitCode: probeExit, stdout: otherContainers, stderr: "")
        }
        // Return non-zero for lsof/launchctl print probes so stopHub does not touch real host processes.
        if executable == "/usr/sbin/lsof" || (executable == "/bin/launchctl" && arguments.first == "print") {
            return CommandResult(exitCode: 1, stdout: "", stderr: "")
        }
        return CommandResult(exitCode: 0, stdout: "", stderr: "")
    }
}

@Suite("Quit Lifecycle & Keep Colima Preference Tests")
struct QuitLifecycleTests {
    private func makeIsolatedUserDefaults() throws -> (defaults: UserDefaults, suiteName: String) {
        let suiteName = "local.workbuddy.qq-agent-gateway.tests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defaults.removePersistentDomain(forName: suiteName)
        return (defaults, suiteName)
    }

    private func makeIsolatedHomeWithRuntimeBinaries() throws -> URL {
        let root = FileManager.default.temporaryDirectory
            .appendingPathComponent("quit-lifecycle-test-\(UUID().uuidString)", isDirectory: true)
        let binDir = root.appendingPathComponent(".local/bin", isDirectory: true)
        try FileManager.default.createDirectory(at: binDir, withIntermediateDirectories: true)
        for name in ["docker", "colima"] {
            let fakeBin = binDir.appendingPathComponent(name)
            try Data("#!/bin/sh\nexit 0\n".utf8).write(to: fakeBin)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: fakeBin.path)
        }
        return root
    }

    @Test @MainActor func automaticProtectionIsTemporary() throws {
        let (defaults, name) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: name) }
        let state = AppState(userDefaults: defaults)
        state.updateSharedServices(["peer"])
        #expect(!state.shouldStopColimaOnQuit)
        #expect(!defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey))
        state.setKeepEngine(false)
        #expect(state.shouldStopColimaOnQuit)
        state.updateSharedServices([])
        #expect(state.shouldStopColimaOnQuit)
        state.updateSharedServices(["peer"])
        #expect(!state.shouldStopColimaOnQuit)
    }

    @Test @MainActor func livePeerCanOnlyBeStoppedWithConfirmation() async throws {
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }
        for (override, allowed) in [(false, false), (true, false), (true, true)] {
            let (defaults, name) = try makeIsolatedUserDefaults()
            defer { defaults.removePersistentDomain(forName: name) }
            let runner = RecordingCommandRunner()
            let supervisor = RuntimeSupervisor(runner: runner, detector: DeploymentDetector(homeDirectory: home),
                launchAgents: LaunchAgentManager(runner: runner, homeDirectory: home))
            let state = AppState(userDefaults: defaults, supervisor: supervisor)
            state.peerIsRunning = { true }
            var prompts = 0
            state.askToStopSharedServices = { services in
                prompts += 1
                return allowed && services.count == 1
            }
            if override {
                await state.refreshSharedServices()
                #expect(!state.shouldStopColimaOnQuit)
                state.setKeepEngine(false)
            }
            await state.performFullShutdown()
            #expect(prompts == (override ? 1 : 0))
            #expect(runner.commands.contains { $0.arguments == ["stop", "--profile", "snowluma"] } == allowed)
            #expect(!defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey))
        }
    }

    @Test func protectsSharedColimaUntilConfirmed() async throws {
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }
        for (exit, confirmed) in [(Int32(0), false), (0, true), (1, true)] {
            let runner = RecordingCommandRunner(otherContainers: "snowluma-doubao\nother\n", probeExit: exit)
            let supervisor = RuntimeSupervisor(runner: runner, detector: DeploymentDetector(homeDirectory: home),
                launchAgents: LaunchAgentManager(runner: runner, homeDirectory: home))
            await supervisor.stopQQRuntime { names in
                confirmed && names.contains("snowluma-doubao") && names.contains("other")
            }
            let stopped = runner.commands.contains { $0.arguments == ["stop", "--profile", "snowluma"] }
            #expect(stopped == (confirmed && exit == 0))
        }
    }

    @Test("keepColimaRunningOnQuit defaults to false and shouldStopColimaOnQuit defaults to true")
    @MainActor
    func defaultsToFalse() throws {
        let (defaults, suiteName) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let state = AppState(userDefaults: defaults)
        #expect(state.keepColimaRunningOnQuit == false)
        #expect(state.shouldStopColimaOnQuit == true)
        #expect(defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey) == false)
    }

    @Test("keepColimaRunningOnQuit persists true across AppState reloads and flips shouldStopColimaOnQuit")
    @MainActor
    func persistsTrueAndReloads() throws {
        let (defaults, suiteName) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let state = AppState(userDefaults: defaults)
        state.keepColimaRunningOnQuit = true

        #expect(state.shouldStopColimaOnQuit == false)
        #expect(defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey) == true)

        let reloaded = AppState(userDefaults: defaults)
        #expect(reloaded.keepColimaRunningOnQuit == true)
        #expect(reloaded.shouldStopColimaOnQuit == false)
    }

    @Test("keepColimaRunningOnQuit persists cleanly when toggled back to false")
    @MainActor
    func persistsFalseWhenReset() throws {
        let (defaults, suiteName) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let state = AppState(userDefaults: defaults)
        state.keepColimaRunningOnQuit = true
        #expect(defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey) == true)

        state.keepColimaRunningOnQuit = false
        #expect(state.shouldStopColimaOnQuit == true)
        #expect(defaults.bool(forKey: AppState.keepColimaRunningOnQuitKey) == false)

        let reloaded = AppState(userDefaults: defaults)
        #expect(reloaded.keepColimaRunningOnQuit == false)
        #expect(reloaded.shouldStopColimaOnQuit == true)
    }

    @Test("RuntimeSupervisor.stopQQRuntime(stopColima: true) stops launchd, snowluma container, and Colima")
    func stopQQRuntimeStopsContainerAndColimaByDefault() async throws {
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }

        let runner = RecordingCommandRunner()
        let detector = DeploymentDetector(homeDirectory: home)
        let launchAgents = LaunchAgentManager(runner: runner, homeDirectory: home)
        let supervisor = RuntimeSupervisor(runner: runner, detector: detector, launchAgents: launchAgents)

        await supervisor.stopQQRuntime()

        let commands = runner.commands
        #expect(commands.contains {
            $0.executable == "/bin/launchctl"
                && $0.arguments.first == "bootout"
                && ($0.arguments.last?.contains(DeploymentDetector.qqRuntimePlistLabel) == true)
        })
        #expect(commands.contains {
            $0.executable.hasSuffix("/docker")
                && $0.arguments == ["--context", "colima-snowluma", "stop", "-t", "6", "snowluma"]
        })
        #expect(commands.contains {
            $0.executable.hasSuffix("/colima")
                && $0.arguments == ["stop", "--profile", "snowluma"]
        })
    }

    @Test("RuntimeSupervisor.stopQQRuntime(stopColima: false) stops snowluma container but keeps Colima running")
    func stopQQRuntimeKeepsColimaWhenRequested() async throws {
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }

        let runner = RecordingCommandRunner()
        let detector = DeploymentDetector(homeDirectory: home)
        let launchAgents = LaunchAgentManager(runner: runner, homeDirectory: home)
        let supervisor = RuntimeSupervisor(runner: runner, detector: detector, launchAgents: launchAgents)

        await supervisor.stopQQRuntime(stopColima: false)

        let commands = runner.commands
        #expect(commands.contains {
            $0.executable == "/bin/launchctl"
                && $0.arguments.first == "bootout"
                && ($0.arguments.last?.contains(DeploymentDetector.qqRuntimePlistLabel) == true)
        })
        #expect(commands.contains {
            $0.executable.hasSuffix("/docker")
                && $0.arguments == ["--context", "colima-snowluma", "stop", "-t", "6", "snowluma"]
        })
        #expect(!commands.contains {
            $0.executable.hasSuffix("/colima")
                && $0.arguments.first == "stop"
        })
    }

    @Test("AppState.performFullShutdown respects keepColimaRunningOnQuit while always stopping snowluma container")
    @MainActor
    func performFullShutdownHonorsKeepColimaPreference() async throws {
        let (defaults, suiteName) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }

        let runner = RecordingCommandRunner()
        let detector = DeploymentDetector(homeDirectory: home)
        let launchAgents = LaunchAgentManager(runner: runner, homeDirectory: home)
        let supervisor = RuntimeSupervisor(runner: runner, detector: detector, launchAgents: launchAgents)

        let state = AppState(userDefaults: defaults, supervisor: supervisor)
        state.peerIsRunning = { false }
        state.keepColimaRunningOnQuit = true

        await state.performFullShutdown(stopQQRuntime: true)

        let commands = runner.commands
        #expect(commands.contains {
            $0.executable.hasSuffix("/docker")
                && $0.arguments == ["--context", "colima-snowluma", "stop", "-t", "6", "snowluma"]
        })
        #expect(!commands.contains {
            $0.executable.hasSuffix("/colima")
                && $0.arguments.first == "stop"
        })
    }

    @Test("AppState.performFullShutdown explicit stopColima override takes precedence over preference")
    @MainActor
    func performFullShutdownExplicitOverrideWins() async throws {
        let (defaults, suiteName) = try makeIsolatedUserDefaults()
        defer { defaults.removePersistentDomain(forName: suiteName) }
        let home = try makeIsolatedHomeWithRuntimeBinaries()
        defer { try? FileManager.default.removeItem(at: home) }

        let runner = RecordingCommandRunner()
        let detector = DeploymentDetector(homeDirectory: home)
        let launchAgents = LaunchAgentManager(runner: runner, homeDirectory: home)
        let supervisor = RuntimeSupervisor(runner: runner, detector: detector, launchAgents: launchAgents)

        let state = AppState(userDefaults: defaults, supervisor: supervisor)
        state.peerIsRunning = { false }
        state.keepColimaRunningOnQuit = true

        await state.performFullShutdown(stopQQRuntime: true, stopColima: true)

        let commands = runner.commands
        #expect(commands.contains {
            $0.executable.hasSuffix("/docker")
                && $0.arguments == ["--context", "colima-snowluma", "stop", "-t", "6", "snowluma"]
        })
        #expect(commands.contains {
            $0.executable.hasSuffix("/colima")
                && $0.arguments == ["stop", "--profile", "snowluma"]
        })
    }
}
