import Foundation

/// Streams a ZIP archive to disk. Each entry is either STORED (method 0) or
/// DEFLATED (method 8); names are UTF-8. Entries are written in the order
/// given, followed by the central directory.
public final class ZipWriter {
    public enum Method: UInt16, Sendable { case stored = 0, deflated = 8 }

    public struct EntryInfo: Sendable, Equatable {
        public var name: String
        public var method: Method
        public var crc32: UInt32
        public var compressedSize: UInt32
        public var uncompressedSize: UInt32
        public var localHeaderOffset: UInt32
    }

    public enum Failure: Error, Equatable {
        case tooLarge
        case invalidName(String)
        case duplicateName(String)
        case finished
    }

    private let handle: FileHandle
    private var offset: UInt64 = 0
    private var entries: [EntryInfo] = []
    private var finished = false
    private let dosTime: UInt16
    private let dosDate: UInt16

    public init(url: URL, modificationDate: Date = Date()) throws {
        _ = FileManager.default.createFile(atPath: url.path, contents: nil)
        handle = try FileHandle(forWritingTo: url)
        (dosTime, dosDate) = Self.dosDateTime(modificationDate)
    }

    deinit {
        try? handle.close()
    }

    public var bytesWritten: UInt64 { offset }
    public var writtenEntries: [EntryInfo] { entries }

    public func add(name: String, data: Data, method: Method) throws {
        guard !finished else { throw Failure.finished }
        guard !name.isEmpty, !name.hasPrefix("/"), !name.contains(".."), !name.contains("\\") else { throw Failure.invalidName(name) }
        guard !entries.contains(where: { $0.name == name }) else { throw Failure.duplicateName(name) }
        let payload = method == .deflated ? Deflate.compress(data) : data
        guard data.count < Int(UInt32.max), payload.count < Int(UInt32.max), offset + UInt64(payload.count) + 1024 < UInt64(UInt32.max) else {
            throw Failure.tooLarge
        }
        let nameBytes = Data(name.utf8)
        let info = EntryInfo(name: name, method: method, crc32: CRC32.checksum(data), compressedSize: UInt32(payload.count),
                             uncompressedSize: UInt32(data.count), localHeaderOffset: UInt32(offset))
        var header = Data()
        header.appendLE(UInt32(0x0403_4B50))
        header.appendLE(UInt16(20))            // version needed
        header.appendLE(UInt16(0x0800))        // UTF-8 names
        header.appendLE(method.rawValue)
        header.appendLE(dosTime)
        header.appendLE(dosDate)
        header.appendLE(info.crc32)
        header.appendLE(info.compressedSize)
        header.appendLE(info.uncompressedSize)
        header.appendLE(UInt16(nameBytes.count))
        header.appendLE(UInt16(0))             // extra length
        header.append(nameBytes)
        try write(header)
        try write(payload)
        entries.append(info)
    }

    /// Writes the central directory and closes the file.
    public func finish() throws {
        guard !finished else { return }
        let cdStart = offset
        for e in entries {
            let nameBytes = Data(e.name.utf8)
            var h = Data()
            h.appendLE(UInt32(0x0201_4B50))
            h.appendLE(UInt16(0x0314))         // made by: Unix, spec 2.0
            h.appendLE(UInt16(20))
            h.appendLE(UInt16(0x0800))
            h.appendLE(e.method.rawValue)
            h.appendLE(dosTime)
            h.appendLE(dosDate)
            h.appendLE(e.crc32)
            h.appendLE(e.compressedSize)
            h.appendLE(e.uncompressedSize)
            h.appendLE(UInt16(nameBytes.count))
            h.appendLE(UInt16(0))
            h.appendLE(UInt16(0))
            h.appendLE(UInt16(0))
            h.appendLE(UInt16(0))
            h.appendLE(UInt32(0o100644) << 16)  // -rw-r--r--
            h.appendLE(e.localHeaderOffset)
            h.append(nameBytes)
            try write(h)
        }
        let cdSize = offset - cdStart
        var end = Data()
        end.appendLE(UInt32(0x0605_4B50))
        end.appendLE(UInt16(0))
        end.appendLE(UInt16(0))
        end.appendLE(UInt16(entries.count))
        end.appendLE(UInt16(entries.count))
        end.appendLE(UInt32(cdSize))
        end.appendLE(UInt32(cdStart))
        end.appendLE(UInt16(0))
        try write(end)
        try handle.synchronize()
        try handle.close()
        finished = true
    }

    private func write(_ data: Data) throws {
        try handle.write(contentsOf: data)
        offset += UInt64(data.count)
    }

    static func dosDateTime(_ date: Date) -> (UInt16, UInt16) {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(identifier: "UTC")!
        let c = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        let hour: Int = c.hour ?? 0, minute: Int = c.minute ?? 0, second: Int = c.second ?? 0
        let year: Int = max(0, (c.year ?? 1980) - 1980), month: Int = c.month ?? 1, day: Int = c.day ?? 1
        let time: Int = (hour << 11) | (minute << 5) | (second / 2)
        let date: Int = (year << 9) | (month << 5) | day
        return (UInt16(truncatingIfNeeded: time), UInt16(truncatingIfNeeded: date))
    }
}

/// Reads a ZIP archive written by `ZipWriter` (or any non-ZIP64 archive).
public struct ZipReader {
    public struct Entry: Sendable, Equatable {
        public var name: String
        public var method: UInt16
        public var crc32: UInt32
        public var compressedSize: Int
        public var uncompressedSize: Int
        public var localHeaderOffset: Int
        public var flags: UInt16
    }

    public enum Failure: Error, Equatable {
        case notAZip
        case corrupt(String)
        case unsupportedMethod(UInt16)
        case crcMismatch(String)
        case missing(String)
    }

    public let data: Data
    public let entries: [Entry]

    public init(url: URL) throws {
        try self.init(data: Data(contentsOf: url, options: .mappedIfSafe))
    }

    public init(data: Data) throws {
        self.data = data
        let bytes = [UInt8](data)
        guard bytes.count >= 22 else { throw Failure.notAZip }
        var eocd = -1
        var i = bytes.count - 22
        let lowest = max(0, bytes.count - 22 - 65_535)
        while i >= lowest {
            if bytes.readLE32(i) == 0x0605_4B50 { eocd = i; break }
            i -= 1
        }
        guard eocd >= 0 else { throw Failure.notAZip }
        let count = Int(bytes.readLE16(eocd + 10))
        let cdSize = Int(bytes.readLE32(eocd + 12))
        let cdOffset = Int(bytes.readLE32(eocd + 16))
        guard cdOffset + cdSize <= eocd else { throw Failure.corrupt("central directory") }
        var entries: [Entry] = []
        var p = cdOffset
        for _ in 0..<count {
            guard p + 46 <= bytes.count, bytes.readLE32(p) == 0x0201_4B50 else { throw Failure.corrupt("central header") }
            let nameLen = Int(bytes.readLE16(p + 28)), extraLen = Int(bytes.readLE16(p + 30)), commentLen = Int(bytes.readLE16(p + 32))
            guard p + 46 + nameLen <= bytes.count else { throw Failure.corrupt("name") }
            let name = String(decoding: bytes[(p + 46)..<(p + 46 + nameLen)], as: UTF8.self)
            entries.append(Entry(name: name, method: bytes.readLE16(p + 10), crc32: bytes.readLE32(p + 16),
                                 compressedSize: Int(bytes.readLE32(p + 20)), uncompressedSize: Int(bytes.readLE32(p + 24)),
                                 localHeaderOffset: Int(bytes.readLE32(p + 42)), flags: bytes.readLE16(p + 8)))
            p += 46 + nameLen + extraLen + commentLen
        }
        self.entries = entries
    }

    public func entry(_ name: String) -> Entry? { entries.first { $0.name == name } }

    /// The entry's bytes, decompressed and CRC-checked.
    public func read(_ name: String) throws -> Data {
        guard let e = entry(name) else { throw Failure.missing(name) }
        let p = e.localHeaderOffset
        guard p + 30 <= data.count else { throw Failure.corrupt(name) }
        let header = [UInt8](data[(data.startIndex + p)..<(data.startIndex + p + 30)])
        guard header.readLE32(0) == 0x0403_4B50 else { throw Failure.corrupt(name) }
        let start = p + 30 + Int(header.readLE16(26)) + Int(header.readLE16(28))
        guard start + e.compressedSize <= data.count else { throw Failure.corrupt(name) }
        let payload = data.subdata(in: (data.startIndex + start)..<(data.startIndex + start + e.compressedSize))
        let content: Data
        switch e.method {
        case 0: content = payload
        case 8: content = try Inflate.decompress(payload, maxOutput: e.uncompressedSize)
        default: throw Failure.unsupportedMethod(e.method)
        }
        guard content.count == e.uncompressedSize, CRC32.checksum(content) == e.crc32 else { throw Failure.crcMismatch(name) }
        return content
    }
}

extension Data {
    mutating func appendLE(_ v: UInt16) {
        append(UInt8(v & 0xFF)); append(UInt8(v >> 8))
    }

    mutating func appendLE(_ v: UInt32) {
        for i in 0..<4 { append(UInt8((v >> (8 * UInt32(i))) & 0xFF)) }
    }
}

extension Array where Element == UInt8 {
    func readLE16(_ i: Int) -> UInt16 { UInt16(self[i]) | UInt16(self[i + 1]) << 8 }
    func readLE32(_ i: Int) -> UInt32 { UInt32(self[i]) | UInt32(self[i + 1]) << 8 | UInt32(self[i + 2]) << 16 | UInt32(self[i + 3]) << 24 }
}
