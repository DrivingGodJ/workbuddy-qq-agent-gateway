import Foundation
import Testing
@testable import WorkBuddyQQGateway

@Suite("Uninstall Options & Script Arguments Tests")
struct UninstallOptionsTests {
    @Test("Default UninstallOptions values match safe SnowLuma-only cleanup")
    func defaultValues() {
        let options = UninstallOptions()
        #expect(options.removeColima == false)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == true)
        #expect(options.removeVolumes == true)
        #expect(options.removeAppData == true)
        #expect(options.removeAppAndPreferences == true)
        #expect(options.removeKeychain == true)
        #expect(options.removeCodeBuddyCLI == false)
        #expect(options.hasAnyDockerOrColimaSelection == true)
        #expect(options.hasAnySelection == true)
        #expect(options.normalized() == options)
    }

    @Test("All 6 physically valid Docker/Colima combinations remain unchanged under normalized()")
    func sixValidStatesRemainUnchanged() {
        let validStates: [(colima: Bool, container: Bool, images: Bool, volumes: Bool)] = [
            (false, false, false, false),
            (false, true, false, false),
            (false, true, true, false),
            (false, true, false, true),
            (false, true, true, true),
            (true, true, true, true),
        ]

        for state in validStates {
            let options = UninstallOptions(
                removeColima: state.colima,
                removeContainer: state.container,
                removeImages: state.images,
                removeVolumes: state.volumes
            )
            let normalized = options.normalized()
            #expect(normalized == options)
        }
    }

    @Test("All 10 physically invalid Docker/Colima combinations normalize cleanly")
    func allInvalidStatesNormalizeToValidStates() {
        // 1. VM Containment: removeColima == true forces all 3 sub-flags ON
        let colimaInvalidCases: [(Bool, Bool, Bool)] = [
            (false, false, false),
            (false, false, true),
            (false, true, false),
            (false, true, true),
            (true, false, false),
            (true, false, true),
            (true, true, false),
        ]

        for (container, images, volumes) in colimaInvalidCases {
            let raw = UninstallOptions(
                removeColima: true,
                removeContainer: container,
                removeImages: images,
                removeVolumes: volumes
            )
            let normalized = raw.normalized()
            #expect(normalized.removeColima == true)
            #expect(normalized.removeContainer == true)
            #expect(normalized.removeImages == true)
            #expect(normalized.removeVolumes == true)
        }

        // 2. Container Reference Dependency: removeImages || removeVolumes forces removeContainer == true
        let refDepInvalidCases: [(images: Bool, volumes: Bool)] = [
            (true, false),
            (false, true),
            (true, true),
        ]

        for (images, volumes) in refDepInvalidCases {
            let raw = UninstallOptions(
                removeColima: false,
                removeContainer: false,
                removeImages: images,
                removeVolumes: volumes
            )
            let normalized = raw.normalized()
            #expect(normalized.removeColima == false)
            #expect(normalized.removeContainer == true)
            #expect(normalized.removeImages == images)
            #expect(normalized.removeVolumes == volumes)
        }
    }

    @Test("setRemoveColima ON forces sub-flags ON and OFF restores prior sub-selection")
    func setRemoveColimaSavesAndRestoresSubSelection() {
        var options = UninstallOptions(
            removeColima: false,
            removeContainer: true,
            removeImages: false,
            removeVolumes: true
        )
        var stash: (container: Bool, images: Bool, volumes: Bool)?

        options.setRemoveColima(true, savedSubOptions: &stash)
        #expect(options.removeColima == true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == true)
        #expect(options.removeVolumes == true)
        #expect(stash?.container == true)
        #expect(stash?.images == false)
        #expect(stash?.volumes == true)

        // Repeated ON should not clobber stash; sub-mutators should be ignored while Colima is ON
        options.setRemoveColima(true, savedSubOptions: &stash)
        options.setRemoveContainer(false)
        options.setRemoveImages(false)
        options.setRemoveVolumes(false)
        #expect(options.removeColima == true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == true)
        #expect(options.removeVolumes == true)
        #expect(stash?.images == false)

        // Turning OFF restores exact prior sub-selection and clears stash
        options.setRemoveColima(false, savedSubOptions: &stash)
        #expect(options.removeColima == false)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == true)
        #expect(stash == nil)
    }

    @Test("setRemoveColima restores keep-all sub-selection accurately")
    func setRemoveColimaRestoresKeepAll() {
        var options = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: false,
            removeVolumes: false
        )
        var stash: (container: Bool, images: Bool, volumes: Bool)?

        options.setRemoveColima(true, savedSubOptions: &stash)
        #expect(options.removeColima == true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == true)
        #expect(options.removeVolumes == true)

        options.setRemoveColima(false, savedSubOptions: &stash)
        #expect(options.removeColima == false)
        #expect(options.removeContainer == false)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == false)
        #expect(stash == nil)
    }

    @Test("setRemoveImages and setRemoveVolumes auto-enable removeContainer independently")
    func imagesAndVolumesAutoEnableContainer() {
        var options = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: false,
            removeVolumes: false
        )

        options.setRemoveImages(true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == true)
        #expect(options.removeVolumes == false)

        options.setRemoveImages(false)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == false)

        options.setRemoveContainer(false)
        options.setRemoveVolumes(true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == true)

        options.setRemoveVolumes(false)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == false)
    }

    @Test("setRemoveContainer(false) auto-disables removeImages and removeVolumes")
    func uncheckingContainerDisablesImagesAndVolumes() {
        var options = UninstallOptions(
            removeColima: false,
            removeContainer: true,
            removeImages: true,
            removeVolumes: true
        )

        options.setRemoveContainer(false)
        #expect(options.removeColima == false)
        #expect(options.removeContainer == false)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == false)

        options.setRemoveContainer(true)
        #expect(options.removeContainer == true)
        #expect(options.removeImages == false)
        #expect(options.removeVolumes == false)
    }

    @Test("hasAnySelection is false only when all 8 flags are false")
    func hasAnySelectionChecksAllEightFlags() {
        let none = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: false,
            removeVolumes: false,
            removeAppData: false,
            removeAppAndPreferences: false,
            removeKeychain: false,
            removeCodeBuddyCLI: false
        )
        #expect(none.hasAnyDockerOrColimaSelection == false)
        #expect(none.hasAnySelection == false)

        let singleFlags: [UninstallOptions] = [
            UninstallOptions(removeColima: true, removeContainer: false, removeImages: false, removeVolumes: false, removeAppData: false, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: true, removeImages: false, removeVolumes: false, removeAppData: false, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: true, removeVolumes: false, removeAppData: false, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: false, removeVolumes: true, removeAppData: false, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: false, removeVolumes: false, removeAppData: true, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: false, removeVolumes: false, removeAppData: false, removeAppAndPreferences: true, removeKeychain: false, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: false, removeVolumes: false, removeAppData: false, removeAppAndPreferences: false, removeKeychain: true, removeCodeBuddyCLI: false),
            UninstallOptions(removeColima: false, removeContainer: false, removeImages: false, removeVolumes: false, removeAppData: false, removeAppAndPreferences: false, removeKeychain: false, removeCodeBuddyCLI: true),
        ]

        for option in singleFlags {
            #expect(option.hasAnySelection == true)
        }
    }

    @Test("selectedReclaimBytes counts VM bytes only when removeColima is true")
    func selectedReclaimBytesCountsVMOnlyWhenDeletingColima() {
        let report = UninstallScanReport(
            items: [
                UninstallScannedItem(id: "vm", title: "VM", detail: "", bytes: 10_000, paths: []),
                UninstallScannedItem(id: "data", title: "Data", detail: "", bytes: 2_000, paths: []),
                UninstallScannedItem(id: "app", title: "App", detail: "", bytes: 500, paths: []),
                UninstallScannedItem(id: "codebuddy", title: "CB", detail: "", bytes: 300, paths: []),
            ],
            totalBytes: 12_800
        )

        let dockerOnly = UninstallOptions(
            removeColima: false,
            removeContainer: true,
            removeImages: true,
            removeVolumes: true,
            removeAppData: true,
            removeAppAndPreferences: true,
            removeKeychain: true,
            removeCodeBuddyCLI: false
        )
        #expect(report.selectedReclaimBytes(for: dockerOnly) == 2_500)

        let fullColima = UninstallOptions(
            removeColima: true,
            removeContainer: true,
            removeImages: true,
            removeVolumes: true,
            removeAppData: true,
            removeAppAndPreferences: true,
            removeKeychain: true,
            removeCodeBuddyCLI: true
        )
        #expect(report.selectedReclaimBytes(for: fullColima) == 12_800)
    }

    @Test("buildScriptArguments emits exact normalized flags for all key combinations")
    func buildScriptArgumentsForAllKeyCombinations() {
        // 1. Colima full delete (even if sub-flags passed as false, normalized first)
        let colimaFull = UninstallOptions(
            removeColima: true,
            removeContainer: false,
            removeImages: false,
            removeVolumes: false,
            removeAppData: true,
            removeAppAndPreferences: true,
            removeKeychain: true,
            removeCodeBuddyCLI: true
        )
        #expect(
            UninstallService.buildScriptArguments(for: colimaFull) == [
                "--yes", "--delay", "2",
                "--remove-colima",
                "--remove-container",
                "--remove-images",
                "--remove-volumes",
                "--remove-app-data",
                "--remove-app",
                "--remove-keychain",
                "--remove-codebuddy",
            ]
        )

        // 2. Container-only
        let containerOnly = UninstallOptions(
            removeColima: false,
            removeContainer: true,
            removeImages: false,
            removeVolumes: false,
            removeAppData: false,
            removeAppAndPreferences: false,
            removeKeychain: false,
            removeCodeBuddyCLI: false
        )
        #expect(
            UninstallService.buildScriptArguments(for: containerOnly) == [
                "--yes", "--delay", "2",
                "--keep-colima",
                "--remove-container",
                "--keep-images",
                "--keep-volumes",
                "--keep-app-data",
                "--keep-app",
                "--keep-keychain",
                "--keep-codebuddy",
            ]
        )

        // 3. Container + images (also verifies normalization from removeContainer: false)
        let containerAndImages = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: true,
            removeVolumes: false
        )
        #expect(
            UninstallService.buildScriptArguments(for: containerAndImages) == [
                "--yes", "--delay", "2",
                "--keep-colima",
                "--remove-container",
                "--remove-images",
                "--keep-volumes",
                "--remove-app-data",
                "--remove-app",
                "--remove-keychain",
                "--keep-codebuddy",
            ]
        )

        // 4. Container + volumes (also verifies normalization from removeContainer: false)
        let containerAndVolumes = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: false,
            removeVolumes: true
        )
        #expect(
            UninstallService.buildScriptArguments(for: containerAndVolumes) == [
                "--yes", "--delay", "2",
                "--keep-colima",
                "--remove-container",
                "--keep-images",
                "--remove-volumes",
                "--remove-app-data",
                "--remove-app",
                "--remove-keychain",
                "--keep-codebuddy",
            ]
        )

        // 5. Keep-all
        let keepAll = UninstallOptions(
            removeColima: false,
            removeContainer: false,
            removeImages: false,
            removeVolumes: false,
            removeAppData: false,
            removeAppAndPreferences: false,
            removeKeychain: false,
            removeCodeBuddyCLI: false
        )
        #expect(
            UninstallService.buildScriptArguments(for: keepAll) == [
                "--yes", "--delay", "2",
                "--keep-colima",
                "--keep-container",
                "--keep-images",
                "--keep-volumes",
                "--keep-app-data",
                "--keep-app",
                "--keep-keychain",
                "--keep-codebuddy",
            ]
        )
    }
}
