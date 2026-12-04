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
    /// Debug builds only: the in-app development API (mock server and seed) instead of the real API.
    let usesDevelopmentAPI: Bool
    /// Debug builds, live UI tests only: the scan screen uses a simulated TrueDepth camera.
    let simulatesCamera: Bool
    let appVersion: String
    let locale: String
    let clock: any AppClock = SystemClock()
    let secrets: any SecretStore
    let session: SessionManager
    /// The API: the real client (with step-up re-authentication), or the development API in Debug.
    let api: any APIClient
    /// The client under the step-up layer (the URLSession client, or the development API).
    let baseAPI: any APIClient
    let stepUp: StepUpRetryingClient
    /// The API server of this build (nil with the development API).
    let server: APIServer?
    /// Live updates over `/v1/realtime` (nil with the development API).
    let realtime: RealtimeClient?
    /// Scan package parts travel on a background URLSession (nil in UI tests and with the development API).
    let backgroundParts: BackgroundPartUploader?
    let uploads: UploadService
    let outbox: Outbox
    /// Encrypted local store for clinical drafts and incident timelines.
    let clinicalStore: any DataStore
    let packs: AnatomyPackStore
    let connectivity: any ConnectivityMonitoring
    let workingDirectory: URL
    /// The website's domain (universal links, passkeys and links the app has no screen for).
    let associatedDomain: String?
    /// APNs environment of this build ("development" → sandbox).
    let apnsSandbox: Bool

    enum SetupError: Error, CustomStringConvertible {
        case brand(BrandConfig.LoadError)
        case server(APIServer.ConfigurationError)
        case storage(any Error)

        var description: String {
            switch self {
            case .brand(let e): return "\(e)"
            case .server(let e): return e.description
            case .storage(let e): return "\(e)"
            }
        }
    }

    private static var cached: Result<AppEnvironment, SetupError>?

    /// The process-wide environment (created on first use, also by the app delegate).
    static var shared: Result<AppEnvironment, SetupError> {
        if let cached { return cached }
        let result: Result<AppEnvironment, SetupError>
        do {
            result = .success(try AppEnvironment(arguments: ProcessInfo.processInfo.arguments,
                                                 environment: ProcessInfo.processInfo.environment))
        } catch let error as SetupError {
            result = .failure(error)
        } catch {
            result = .failure(.storage(error))
        }
        cached = result
        return result
    }

    /// `secretStore` replaces the Keychain only in unit tests (an unsigned test host has no Keychain access).
    init(arguments: [String], environment: [String: String] = [:], secretStore: (any SecretStore)? = nil) throws {
        do {
            brand = try BrandConfig.load(infoDictionary: Bundle.main.infoDictionary)
        } catch let error as BrandConfig.LoadError {
            throw SetupError.brand(error)
        }
        let info = Bundle.main.infoDictionary ?? [:]
        let liveUITests = arguments.contains(LaunchArgument.liveAPI)
        isUITesting = arguments.contains(LaunchArgument.uiTesting) || liveUITests
        #if DEBUG
        let previews = environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
        usesDevelopmentAPI = (arguments.contains(LaunchArgument.uiTesting) && !liveUITests) || previews
        startsSignedIn = usesDevelopmentAPI && arguments.contains(LaunchArgument.signedIn)
        showsTypeSpecimen = isUITesting && arguments.contains(LaunchArgument.typeSpecimen)
        simulatesCamera = liveUITests && arguments.contains(LaunchArgument.simulatedCamera)
        #else
        usesDevelopmentAPI = false
        startsSignedIn = false
        showsTypeSpecimen = false
        simulatesCamera = false
        #endif
        let short = info["CFBundleShortVersionString"] as? String ?? "0"
        let build = info["CFBundleVersion"] as? String ?? "0"
        appVersion = "\(short) (\(build))"
        locale = MessageCatalog.current.locale
        let domain = (info["AFAssociatedDomain"] as? String ?? "").trimmingCharacters(in: .whitespaces)
        associatedDomain = domain.isEmpty ? nil : domain
        apnsSandbox = (info["AFAPNsEnvironment"] as? String) != "production"

        // The API server: one value per build configuration (Config/*.xcconfig). Debug UI tests
        // against the real API may point elsewhere on this machine.
        var serverValue = info["AFAPIBaseURL"] as? String
        #if DEBUG
        if liveUITests, let override = environment["LIVE_API_BASE_URL"], !override.isEmpty { serverValue = override }
        #endif
        let allowsLoopback = (info["AFAllowsLoopbackHTTP"] as? String) == "YES"

        do {
            let fm = FileManager.default
            let base: URL
            if isUITesting {
                base = fm.temporaryDirectory.appendingPathComponent("ui-tests-\(UUID().uuidString)", isDirectory: true)
                secrets = InMemorySecretStore()
            } else {
                base = try fm.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
                secrets = secretStore ?? KeychainStore(service: (Bundle.main.bundleIdentifier ?? "app") + ".secrets")
            }
            workingDirectory = base.appendingPathComponent("Work", isDirectory: true)
            try fm.createDirectory(at: workingDirectory, withIntermediateDirectories: true)
            let keyProvider = KeychainDataKeyProvider(store: secrets)
            clinicalStore = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("Clinical", isDirectory: true)), keyProvider: keyProvider)
            let journal = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("UploadJournal", isDirectory: true)), keyProvider: keyProvider)
            let outboxStore = EncryptedDataStore(base: try FileDataStore(directory: base.appendingPathComponent("Outbox", isDirectory: true)), keyProvider: keyProvider)
            let uploadFiles = try FileDataStore(directory: base.appendingPathComponent("Uploads", isDirectory: true)).directory

            let sessionManager = try SessionManager(secrets: secrets, clock: clock, locale: locale, appVersion: appVersion)
            session = sessionManager
            let partsDirectory = base.appendingPathComponent("UploadParts", isDirectory: true)
            let built: Built
            #if DEBUG
            if usesDevelopmentAPI {
                built = Built(api: DevelopmentAPI.makeClient(uiTesting: isUITesting, clock: clock, context: sessionManager),
                              server: nil, realtime: nil, backgroundParts: nil)
            } else {
                built = try Self.live(serverValue, allowsLoopback: allowsLoopback, uiTesting: isUITesting,
                                      session: sessionManager, partsDirectory: partsDirectory)
            }
            #else
            built = try Self.live(serverValue, allowsLoopback: allowsLoopback, uiTesting: isUITesting,
                                  session: sessionManager, partsDirectory: partsDirectory)
            #endif
            server = built.server
            realtime = built.realtime
            backgroundParts = built.backgroundParts
            let core = built.api
            baseAPI = core
            let retrying = StepUpRetryingClient(base: core)
            stepUp = retrying
            api = retrying
            uploads = try UploadService(api: retrying, journal: journal, filesDirectory: uploadFiles, clock: clock)
            outbox = Outbox(api: retrying, store: outboxStore, clock: clock)
            packs = AnatomyPackStore(directory: isUITesting ? base.appendingPathComponent("AnatomyPacks") : try AnatomyPackStore.defaultDirectory(), api: retrying)
        } catch let error as APIServer.ConfigurationError {
            throw SetupError.server(error)
        } catch {
            throw SetupError.storage(error)
        }
        if arguments.contains(LaunchArgument.uiTesting) || liveUITests {
            connectivity = StaticConnectivity(online: !arguments.contains(LaunchArgument.offline))
        } else {
            connectivity = NetworkConnectivityMonitor()
        }
        let session = self.session, api = self.api
        Task { await session.attach(api: api) }
    }

    private struct Built {
        let api: any APIClient
        let server: APIServer?
        let realtime: RealtimeClient?
        let backgroundParts: BackgroundPartUploader?
    }

    /// The real API: TLS only (plain http only to this machine, Debug only), parts on a background session.
    private static func live(_ value: String?, allowsLoopback: Bool, uiTesting: Bool, session: SessionManager,
                             partsDirectory: URL) throws -> Built {
        #if DEBUG
        let loopback = allowsLoopback
        #else
        let loopback = false
        #endif
        let server = try APIServer(baseURL: value, allowsLoopbackHTTP: loopback)
        let http = URLSessionTransport()
        var background: BackgroundPartUploader?
        if !uiTesting {
            background = try BackgroundPartUploader(identifier: (Bundle.main.bundleIdentifier ?? "app") + ".parts", partsDirectory: partsDirectory)
        }
        let client = URLSessionAPIClient(server: server, context: session, http: http, parts: background ?? http, downloads: http)
        return Built(api: client, server: server, realtime: RealtimeClient(server: server, context: session), backgroundParts: background)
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

    /// The website URL of a path (a notification's link the app has no screen for).
    func websiteURL(for link: String) -> URL? {
        guard let domain = associatedDomain, link.hasPrefix("/"), !link.hasPrefix("//") else { return nil }
        return URL(string: "https://\(domain)\(link)")
    }
}

/// Launch arguments used by UI tests.
enum LaunchArgument {
    /// Mock-based UI tests (Debug): the development API and an in-memory Keychain.
    static let uiTesting = "-ui-testing"
    /// UI tests against the real API started on the Mac (Debug): in-memory Keychain, real client.
    static let liveAPI = "-ui-live-api"
    /// Signs in with the development account before showing the app (development API only).
    static let signedIn = "-ui-signed-in"
    static let offline = "-ui-offline"
    /// Debug builds: shows every text style (for the accessibility audit).
    static let typeSpecimen = "-ui-type-specimen"
    /// Debug builds, live UI tests: a simulated TrueDepth camera (the Simulator has none).
    static let simulatedCamera = "-ui-simulated-camera"
}
