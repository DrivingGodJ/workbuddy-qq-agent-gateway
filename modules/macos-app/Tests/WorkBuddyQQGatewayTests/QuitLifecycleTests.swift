import Foundation
import os
import Testing
@testable import WorkBuddyQQGateway

private struct RecordedCommand: Equatable, Sendable {
    let executable: String
    let arguments: [String]
}

private final class RecordingCommandRunner: CommandRunning, @unchecked Sendable {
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
