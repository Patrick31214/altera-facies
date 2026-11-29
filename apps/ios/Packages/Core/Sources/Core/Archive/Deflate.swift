import Foundation
#if canImport(Compression)
import Compression
#endif

/// Raw DEFLATE (RFC 1951), as stored in ZIP entries with method 8.
///
/// On Apple platforms the system encoder (`COMPRESSION_ZLIB`, which emits raw
/// DEFLATE with dynamic Huffman codes) is used. The portable encoder below
/// (LZ77 with hash chains + fixed Huffman codes) keeps the package writer
/// testable on Linux and is the fallback if the system encoder fails.
public enum Deflate {
    public static func compress(_ input: Data) -> Data {
        #if canImport(Compression)
        if let system = systemCompress(input) { return system }
        #endif
        return PortableDeflate.compress(input)
    }

    #if canImport(Compression)
    static func systemCompress(_ input: Data) -> Data? {
        if input.isEmpty { return PortableDeflate.compress(input) }
        let capacity = input.count + input.count / 8 + 4096
        var output = Data(count: capacity)
        let written = output.withUnsafeMutableBytes { dst -> Int in
            input.withUnsafeBytes { src -> Int in
                compression_encode_buffer(dst.bindMemory(to: UInt8.self).baseAddress!, capacity,
                                          src.bindMemory(to: UInt8.self).baseAddress!, input.count,
                                          nil, COMPRESSION_ZLIB)
            }
        }
        guard written > 0 else { return nil }
        output.count = written
        return output
    }
    #endif
}

struct BitWriter {
    private(set) var bytes: [UInt8] = []
    private var buffer: UInt32 = 0
    private var count: UInt32 = 0

    init(capacity: Int) { bytes.reserveCapacity(capacity) }

    /// Writes `n` bits of `value`, least significant first.
    mutating func write(_ value: UInt32, _ n: UInt32) {
        buffer |= value << count
        count += n
        while count >= 8 {
            bytes.append(UInt8(truncatingIfNeeded: buffer))
            buffer >>= 8
            count -= 8
        }
    }

    /// Writes a Huffman code (stored MSB-first) of `n` bits.
    mutating func writeCode(_ code: UInt32, _ n: UInt32) {
        var reversed: UInt32 = 0
        var c = code
        for _ in 0..<n {
            reversed = (reversed << 1) | (c & 1)
            c >>= 1
        }
        write(reversed, n)
    }

    mutating func flush() -> [UInt8] {
        if count > 0 {
            bytes.append(UInt8(truncatingIfNeeded: buffer))
            buffer = 0
            count = 0
        }
        return bytes
    }
}

public enum PortableDeflate {
    static let lengthBase: [Int] = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
    static let lengthExtra: [UInt32] = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
    static let distBase: [Int] = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
    static let distExtra: [UInt32] = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13]

    static let windowSize = 32_768
    static let maxChain = 64
    static let hashBits = 15

    static func writeLiteral(_ w: inout BitWriter, _ symbol: Int) {
        switch symbol {
        case 0...143: w.writeCode(UInt32(0x30 + symbol), 8)
        case 144...255: w.writeCode(UInt32(0x190 + symbol - 144), 9)
        case 256...279: w.writeCode(UInt32(symbol - 256), 7)
        default: w.writeCode(UInt32(0xC0 + symbol - 280), 8)
        }
    }

    static func writeMatch(_ w: inout BitWriter, length: Int, distance: Int) {
        var li = lengthBase.count - 1
        while lengthBase[li] > length { li -= 1 }
        writeLiteral(&w, 257 + li)
        if lengthExtra[li] > 0 { w.write(UInt32(length - lengthBase[li]), lengthExtra[li]) }
        var di = distBase.count - 1
        while distBase[di] > distance { di -= 1 }
        w.writeCode(UInt32(di), 5)
        if distExtra[di] > 0 { w.write(UInt32(distance - distBase[di]), distExtra[di]) }
    }

    public static func compress(_ data: Data) -> Data {
        let input = [UInt8](data)
        let n = input.count
        var w = BitWriter(capacity: n / 2 + 16)
        // One final block with fixed Huffman codes.
        w.write(1, 1)
        w.write(1, 2)
        if n > 0 {
            let hashSize = 1 << hashBits
            var head = [Int32](repeating: -1, count: hashSize)
            var prev = [Int32](repeating: -1, count: windowSize)
            func hash(_ i: Int) -> Int {
                (Int(input[i]) << 10 ^ Int(input[i + 1]) << 5 ^ Int(input[i + 2])) & (hashSize - 1)
            }
            func insert(_ i: Int) {
                guard i + 2 < n else { return }
                let h = hash(i)
                prev[i & (windowSize - 1)] = head[h]
                head[h] = Int32(i)
            }
            var i = 0
            while i < n {
                var bestLen = 0, bestDist = 0
                if i + 2 < n {
                    var candidate = Int(head[hash(i)])
                    var chain = 0
                    let maxLen = min(258, n - i)
                    while candidate >= 0, i - candidate <= windowSize, chain < maxChain {
                        if input[candidate + bestLen] == input[i + bestLen] || bestLen == 0 {
                            var len = 0
                            while len < maxLen, input[candidate + len] == input[i + len] { len += 1 }
                            if len > bestLen {
                                bestLen = len
                                bestDist = i - candidate
                                if len == maxLen { break }
                            }
                        }
                        let next = Int(prev[candidate & (windowSize - 1)])
                        if next >= candidate { break }
                        candidate = next
                        chain += 1
                    }
                }
                if bestLen >= 3 {
                    writeMatch(&w, length: bestLen, distance: bestDist)
                    for k in 0..<bestLen { insert(i + k) }
                    i += bestLen
                } else {
                    writeLiteral(&w, Int(input[i]))
                    insert(i)
                    i += 1
                }
            }
        }
        writeLiteral(&w, 256)
        return Data(w.flush())
    }
}
