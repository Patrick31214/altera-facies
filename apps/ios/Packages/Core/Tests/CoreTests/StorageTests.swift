import XCTest
@testable import Core

final class HashingTests: XCTestCase {
    func testPortableSHA256Vectors() {
        func hex(_ s: String) -> String {
            var p = PortableSHA256()
            p.update(Data(s.utf8))
            return p.finalize().map { String(format: "%02x", $0) }.joined()
        }
        XCTAssertEqual(hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
        XCTAssertEqual(hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertEqual(hex("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
                       "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1")
        XCTAssertEqual(hex(String(repeating: "a", count: 1_000)), SHA256Hasher.hex(Data(String(repeating: "a", count: 1_000).utf8)))
    }

    func testIncrementalEqualsOneShot() {
        let data = Data((0..<10_000).map { UInt8($0 % 251) })
        var p = SHA256Hasher()
        p.update(data.prefix(37)); p.update(data.dropFirst(37).prefix(4000)); p.update(data.dropFirst(4037))
        XCTAssertEqual(p.finalizeHex(), SHA256Hasher.hex(data))
    }

    func testFileRangeHash() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("hash-\(UUID().uuidString)")
        let data = Data((0..<3_000_000).map { UInt8($0 % 253) })
        try data.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        XCTAssertEqual(try SHA256Hasher.hex(fileAt: url), SHA256Hasher.hex(data))
        XCTAssertEqual(try SHA256Hasher.hex(fileAt: url, range: 1_000..<2_500_000), SHA256Hasher.hex(data.subdata(in: 1_000..<2_500_000)))
    }
}

final class DataStoreTests: XCTestCase {
    func testFileStoreRoundTripAndKeyValidation() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("store-\(UUID().uuidString)")
        let store = try FileDataStore(directory: dir)
        defer { try? FileManager.default.removeItem(at: dir) }
        try store.save(Data("x".utf8), for: "draft-1.json")
        XCTAssertEqual(try store.load("draft-1.json"), Data("x".utf8))
        XCTAssertEqual(try store.keys(), ["draft-1.json"])
        XCTAssertThrowsError(try store.save(Data(), for: "../escape"))
        XCTAssertThrowsError(try store.load(".hidden"))
        try store.remove("draft-1.json")
        XCTAssertNil(try store.load("draft-1.json"))
    }

    func testJSONHelpers() throws {
        struct T: Codable, Equatable { let a: Int; let at: Date }
        let store = MemoryDataStore()
        let value = T(a: 1, at: Date(timeIntervalSince1970: 1_795_975_331))
        try store.saveJSON(value, "t")
        XCTAssertEqual(try store.loadJSON(T.self, "t"), value)
        XCTAssertNil(try store.loadJSON(T.self, "missing"))
    }
}
