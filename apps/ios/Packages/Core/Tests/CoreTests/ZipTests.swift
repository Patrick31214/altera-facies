import XCTest
@testable import Core

final class ZipTests: XCTestCase {
    func testCRC32KnownValue() {
        XCTAssertEqual(CRC32.checksum(Data("The quick brown fox jumps over the lazy dog".utf8)), 0x414FA339)
        XCTAssertEqual(CRC32.checksum(Data()), 0)
    }

    func testDeflateRoundTripsThroughIndependentInflate() throws {
        let samples: [Data] = [
            Data(),
            Data("a".utf8),
            Data(String(repeating: "manifest frames depth ", count: 3000).utf8),
            Data((0..<200_000).map { UInt8(truncatingIfNeeded: $0 * 31 ^ ($0 >> 7)) }),
            Data((0..<3072).flatMap { i -> [UInt8] in withUnsafeBytes(of: (i % 13 == 0 ? Float.nan : Float(i) / 3000).bitPattern.littleEndian) { Array($0) } }),
        ]
        for s in samples {
            let compressed = Deflate.compress(s)
            XCTAssertEqual(try Inflate.decompress(compressed), s)
            XCTAssertEqual(try Inflate.decompress(PortableDeflate.compress(s)), s)
        }
        let repetitive = samples[2]
        XCTAssertLessThan(Deflate.compress(repetitive).count, repetitive.count / 10)
    }

    func testInflateRejectsGarbage() {
        XCTAssertThrowsError(try Inflate.decompress(Data([0x07, 0xFF, 0xFF])))
        XCTAssertThrowsError(try Inflate.decompress(Data()))
    }

    func testZipWriterReaderRoundTrip() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("zip-\(UUID().uuidString).zip")
        defer { try? FileManager.default.removeItem(at: url) }
        let zip = try ZipWriter(url: url)
        try zip.add(name: "a.json", data: Data(#"{"x":1}"#.utf8), method: .deflated)
        try zip.add(name: "frames/0000_color.jpg", data: Data([0xFF, 0xD8, 0xFF, 0xD9, 1, 2, 3]), method: .stored)
        XCTAssertThrowsError(try zip.add(name: "../evil", data: Data(), method: .stored))
        XCTAssertThrowsError(try zip.add(name: "a.json", data: Data(), method: .stored))
        try zip.finish()
        let reader = try ZipReader(url: url)
        XCTAssertEqual(reader.entries.map(\.name), ["a.json", "frames/0000_color.jpg"])
        XCTAssertEqual(reader.entries.map(\.method), [8, 0])
        XCTAssertEqual(reader.entries.map(\.flags), [0x0800, 0x0800])
        XCTAssertEqual(try reader.read("a.json"), Data(#"{"x":1}"#.utf8))
        XCTAssertEqual(try reader.read("frames/0000_color.jpg"), Data([0xFF, 0xD8, 0xFF, 0xD9, 1, 2, 3]))
    }

    func testCorruptionIsDetected() throws {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("zip-\(UUID().uuidString).zip")
        defer { try? FileManager.default.removeItem(at: url) }
        let zip = try ZipWriter(url: url)
        try zip.add(name: "x.bin", data: Data(repeating: 7, count: 100), method: .stored)
        try zip.finish()
        var bytes = try Data(contentsOf: url)
        bytes[40] ^= 0xFF
        XCTAssertThrowsError(try ZipReader(data: bytes).read("x.bin")) {
            XCTAssertEqual($0 as? ZipReader.Failure, .crcMismatch("x.bin"))
        }
    }
}

