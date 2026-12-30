import Foundation
import Testing
@testable import WorkBuddyQQGateway

@Suite("WorkBuddy uninstall scope")
struct UninstallOptionsTests {
    @Test func everySelectionPreservesUnrelatedChoices() {
        for mask in 0..<512 {
            var options = UninstallOptions()
            options.removeContainer = mask & 1 != 0
            options.removeVolumes = mask & 2 != 0
            options.removeImages = mask & 4 != 0
            options.removeColima = mask & 8 != 0
            options.removeAppData = mask & 16 != 0
            options.removeApp = mask & 32 != 0
            options.removePreferences = mask & 64 != 0
            options.removeKeychain = mask & 128 != 0
            options.removeCodeBuddyCLI = mask & 256 != 0
            let args = UninstallService.buildScriptArguments(for: options)
            #expect(args.contains("--remove-container") == (mask & 15 != 0))
            #expect(args.contains("--remove-volumes") == (mask & 10 != 0))
            #expect(args.contains("--remove-images") == (mask & 12 != 0))
            #expect(args.contains("--remove-colima") == (mask & 8 != 0))
            #expect(args.contains("--remove-app-data") == (mask & 16 != 0))
            #expect(args.contains("--remove-app") == (mask & 32 != 0))
            #expect(args.contains("--remove-preferences") == (mask & 64 != 0))
            #expect(args.contains("--remove-keychain") == (mask & 128 != 0))
            #expect(args.contains("--remove-codebuddy") == (mask & 256 != 0))
            #expect(args.contains("--acknowledge-shared-vm") == options.removeColima)
            #expect(options.hasAnySelection == (mask != 0))
        }
    }

    @Test func appOnlyPreservesAccountAndData() {
        let options = UninstallOptions()
        #expect(UninstallService.buildScriptArguments(for: options) == ["--yes", "--remove-app"])
        let unknown = UninstallScanReport(items: [], totalBytes: 0, hasVM: true)
        #expect(unknown.recommendations == options)
    }

    @Test func sharedImageAndPeerChangeTheRecommendations() throws {
        let json = """
        {"hasContainer":true,"volumeCount":3,"image":"snowluma-local:v1","imageEligible":false,
         "imageShared":true,"others":["snowluma-doubao"],"otherVolumes":3,"otherImages":0,"conflict":"","sharedVolumes":false}
        """
        let docker = try JSONDecoder().decode(UninstallDockerScan.self, from: Data(json.utf8))
        let report = UninstallScanReport(items: [], totalBytes: 0, docker: docker, hasPeer: true, hasVM: true)
        #expect(report.impact.contains("snowluma"))
        #expect(report.impact.contains("Doubao"))
        #expect(report.recommendations.removeContainer)
        #expect(!report.recommendations.removeImages)
        #expect(!report.recommendations.removeVolumes)
        #expect(!report.recommendations.removeColima)
    }

    @Test func exclusiveUnusedImageAndContainerMayBeSuggested() {
        let scan = UninstallDockerScan(hasContainer: true, volumeCount: 3, image: "snowluma:v1", imageEligible: true,
            imageShared: false, others: [], otherVolumes: 0, otherImages: 0, conflict: "", sharedVolumes: false)
        var report = UninstallScanReport(items: [], totalBytes: 0, docker: scan, hasVM: true)
        #expect(report.recommendations.removeImages)
        report.hasPeer = true
        #expect(!report.recommendations.removeImages)
    }

    @Test func linkedChoicesDoNotClearPreviousChoices() {
        var options = UninstallOptions()
        options.removeApp = false
        #expect(!options.hasAnySelection)
        options.removeVolumes = true
        #expect(options.normalized().removeContainer)
        #expect(!options.normalized().removeImages)
        options.removeVolumes = false
        options.removeImages = true
        #expect(UninstallService.buildScriptArguments(for: options) == ["--yes", "--remove-container", "--remove-images"])
        options.removeColima = true
        let args = UninstallService.buildScriptArguments(for: options)
        #expect(args.contains("--remove-colima") && args.contains("--acknowledge-shared-vm"))
        #expect(args.contains("--remove-volumes") && args.contains("--remove-images"))
        options.removeColima = false
        #expect(!options.normalized().removeVolumes)
        #expect(options.normalized().removeImages)
        #expect(!UninstallService.buildScriptArguments(for: options).contains("--acknowledge-shared-vm"))
    }

    @Test func vmBytesAreCountedOnceOnlyWhenRemovingVM() {
        let items = ["vm", "app", "data", "prefs"].map { UninstallScannedItem(id: $0, title: $0, detail: "", bytes: 100, paths: []) }
        let report = UninstallScanReport(items: items, totalBytes: 400)
        var options = UninstallOptions()
        #expect(report.selectedReclaimBytes(for: options) == 100)
        options.removeImages = true
        options.removeVolumes = true
        #expect(report.selectedReclaimBytes(for: options) == 100)
        options.removeColima = true
        #expect(report.selectedReclaimBytes(for: options) == 200)
        options.removePreferences = true
        options.removeAppData = true
        #expect(report.selectedReclaimBytes(for: options) == 400)
    }
}
