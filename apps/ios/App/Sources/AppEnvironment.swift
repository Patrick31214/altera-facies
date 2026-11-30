import Foundation
import UIKit
import Core
import Networking
import Auth
import ARMirror

/// Builds and owns the app's services. One instance per process.
@MainActor
final class AppEnvironment {
    let brand: BrandConfig
    let isUITesting: Bool
    /// UI and app tests only: sign in with the development account at launch (from the given arguments,
    /// not the process arguments, so unit tests can build a signed-in environment).
    let startsSignedIn: Bool
    /// Debug builds, UI tests only: every text style on one screen instead of the app.
    let showsTypeSpecimen: Bool
    let appVersion: String
    let locale: String
    let clock: any AppClock = SystemClock()
    let secrets: any SecretStore
    let session: SessionManager
    /// The API. Today the development mock (the real client arrives in build 5B).
    let api: MockAPIClient
    let usesDemoAPI = true
    let uploads: UploadService
    let outbox: Outbox
    /// Encrypted local store for clinical drafts and incident timelines.
    let clinicalStore: any DataStore
    let packs: AnatomyPackStore
    let connectivity: any ConnectivityMonitoring
    let workingDirectory: URL

    enum SetupError: Error {
        case brand(BrandConfig.LoadError)
        case storage(any Error)
    }

    private static var cached: Result<AppEnvironment, SetupError>?

    /// The process-wide environment (created on first use, also by the app delegate).
    static var shared: Result<AppEnvironment, SetupError> {
        if let cached { return cached }
        let result: Result<AppEnvironment, SetupError>
        do {
            result = .success(try AppEnvironment(arguments: ProcessInfo.processInfo.arguments))
        } catch let error as SetupError {
            result = .failure(error)
        } catch {
            result = .failure(.storage(error))
        }
        cached = result
        return result
    }

    init(arguments: [String]) throws {
        do {
            brand = try BrandConfig.load(infoDictionary: Bundle.main.infoDictionary)
        } catch let error as BrandConfig.LoadError {
            throw SetupError.brand(error)
        }
        isUITesting = arguments.contains(LaunchArgument.uiTesting)
        startsSignedIn = isUITesting && arguments.contains(LaunchArgument.signedIn)
        #if DEBUG
        showsTypeSpecimen = isUITesting && arguments.contains(LaunchArgument.typeSpecimen)
        #else
        showsTypeSpecimen = false
        #endif
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "0"
        appVersion = "\(short) (\(build))"
        locale = MessageCatalog.current.locale

        do {
            let fm = FileManager.default
            let base: URL
            if isUITesting {
                base = fm.temporaryDirectory.appendingPathComponent("ui-tests-\(UUID().uuidString)", isDirectory: true)
                secrets = InMemorySecretStore()
            } else {
                base = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                secrets = KeychainStore(service: (Bundle.main.bundleIdentifier ?? "app") + ".secrets")
            }
            workingDirectory = base.appendingPathComponent("Work", isDirectory: true)
            try fm.createDirectory(at: workingDirectory, withIntermediateDirectories: true)
            let keyProvider = KeychainDataKeyProvider(store: secrets)
            clinicalStore = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("Clinical", isDirectory: true)), keyProvider: keyProvider)
            let journal = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("UploadJournal", isDirectory: true)), keyProvider: keyProvider)
            let outboxStore = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("Outbox", isDirectory: true)), keyProvider: keyProvider)
            let uploadFiles = try FileDataStore(directory: base.appendingPathComponent("Uploads", isDirectory: true)).directory

            session = try SessionManager(secrets: secrets, clock: clock, locale: locale, appVersion: appVersion)
            api = MockAPIClient(configuration: isUITesting ? .init(latency: 0.05, uploadSecondsPerMiB: 0.02) : .init(), clock: clock)
            uploads = try UploadService(api: api, journal: journal, filesDirectory: uploadFiles, clock: clock)
            outbox = Outbox(api: api, store: outboxStore, clock: clock)
            packs = AnatomyPackStore(directory: isUITesting ? base.appendingPathComponent("AnatomyPacks") : try AnatomyPackStore.defaultDirectory(), api: api)
        } catch {
            throw SetupError.storage(error)
        }
        if isUITesting {
            connectivity = StaticConnectivity(online: !arguments.contains(LaunchArgument.offline))
        } else {
            connectivity = NetworkConnectivityMonitor()
        }
        api.attach(contextProvider: session)
        let session = self.session, api = self.api
        Task { await session.attach(api: api) }
    }

    var uploadTaskIdentifier: String { (Bundle.main.bundleIdentifier ?? "app") + ".uploads" }

    /// Developer-only switches (DEBUG builds).
    var diagnosticsAllowed: Bool {
        #if DEBUG
        return UserDefaults.standard.bool(forKey: "developer.uvDiagnostics")
        #else
        return false
        #endif
    }

    var deviceName: String { UIDevice.current.name }
}

/// Launch arguments used by UI tests.
enum LaunchArgument {
    static let uiTesting = "-ui-testing"
    /// Signs in with the development account before showing the app.
    static let signedIn = "-ui-signed-in"
    static let offline = "-ui-offline"
    /// Debug builds: shows every text style (for the accessibility audit).
    static let typeSpecimen = "-ui-type-specimen"
}
