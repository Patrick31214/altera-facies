import Foundation
import Core
import Networking

/// The one thing a contract test cannot wait for: the 10-minute step-up window. The test moves the
/// session's last strong authentication back in time in the stack's own database (psql with the
/// stack's DATABASE_ADMIN_URL), exactly as if the time had passed. Nothing else touches the database.
enum StackDatabase {
    static func ageStepUp(of device: Live.Device, minutes: Int = 11) async throws {
        let sessions = try await device.api.send(Live.Raw(operationId: "account.session.list", method: .get, path: "/account/sessions",
                                                          body: nil, requiresTenant: false))
        guard let current = sessions["sessions"]?.array?.first(where: { $0["current"] == .bool(true) })?["id"]?.string,
              UUID(uuidString: current) != nil else {
            throw APIError(code: "no_session", message: "the current session was not listed")
        }
        try psql("update sessions set step_up_at = now() - interval '\(minutes) minutes' where id = '\(current)'")
    }

    static func psql(_ statement: String) throws {
        let url = try Live.env("DATABASE_ADMIN_URL")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["psql", url, "-v", "ON_ERROR_STOP=1", "-qAtc", statement]
        let err = Pipe()
        process.standardError = err
        process.standardOutput = Pipe()
        try process.run()
        process.waitUntilExit()
        guard process.terminationStatus == 0 else {
            throw NSError(domain: "psql", code: Int(process.terminationStatus),
                          userInfo: [NSLocalizedDescriptionKey: String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)])
        }
    }
}
