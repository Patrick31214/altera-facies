import Foundation

/// A complete raw-DEFLATE decoder (stored, fixed and dynamic blocks). Used to
/// read packages back for validation, independently of the encoder.
public enum Inflate {
    public enum Failure: Error, Equatable {
        case truncated
        case invalidBlockType
        case invalidStoredLength
        case invalidCode
        case invalidDistance
        case outputTooLarge
    }

    struct BitReader {
        let bytes: [UInt8]
        var pos = 0
        var bit: UInt32 = 0
        var bitCount: UInt32 = 0

        mutating func need(_ n: UInt32) throws {
            while bitCount < n {
                guard pos < bytes.count else { throw Failure.truncated }
                bit |= UInt32(bytes[pos]) << bitCount
                pos += 1
                bitCount += 8
            }
        }

        mutating func bits(_ n: UInt32) throws -> Int {
            if n == 0 { return 0 }
            try need(n)
            let v = bit & ((1 << n) - 1)
            bit >>= n
            bitCount -= n
            return Int(v)
        }

        mutating func alignToByte() {
            bit = 0
            bitCount = 0
        }
    }

    /// Canonical Huffman decoding table (counts per length + sorted symbols).
    struct Huffman {
        var counts = [Int](repeating: 0, count: 16)
        var symbols: [Int]

        init(lengths: [Int]) throws {
            symbols = [Int](repeating: 0, count: lengths.count)
            for l in lengths { counts[l] += 1 }
            counts[0] = 0
            var offsets = [Int](repeating: 0, count: 16)
            for i in 1..<16 { offsets[i] = offsets[i - 1] + counts[i - 1] }
            for (sym, l) in lengths.enumerated() where l != 0 {
                symbols[offsets[l]] = sym
                offsets[l] += 1
            }
        }

        func decode(_ r: inout BitReader) throws -> Int {
            var code = 0, first = 0, index = 0
            for len in 1..<16 {
                code |= try r.bits(1)
                let count = counts[len]
                if code - count < first { return symbols[index + (code - first)] }
                index += count
                first += count
                first <<= 1
                code <<= 1
            }
            throw Failure.invalidCode
        }
    }

    static let fixedLiteral: Huffman = {
        var lengths = [Int](repeating: 8, count: 288)
        for i in 144..<256 { lengths[i] = 9 }
        for i in 256..<280 { lengths[i] = 7 }
        return try! Huffman(lengths: lengths)
    }()

    static let fixedDistance: Huffman = try! Huffman(lengths: [Int](repeating: 5, count: 30))

    public static func decompress(_ data: Data, maxOutput: Int = 512 * 1024 * 1024) throws -> Data {
        var r = BitReader(bytes: [UInt8](data))
        var out: [UInt8] = []
        out.reserveCapacity(data.count * 3)
        var final = 0
        repeat {
            final = try r.bits(1)
            switch try r.bits(2) {
            case 0:
                r.alignToByte()
                guard r.pos + 4 <= r.bytes.count else { throw Failure.truncated }
                let len = Int(r.bytes[r.pos]) | Int(r.bytes[r.pos + 1]) << 8
                let nlen = Int(r.bytes[r.pos + 2]) | Int(r.bytes[r.pos + 3]) << 8
                guard len == (~nlen & 0xFFFF) else { throw Failure.invalidStoredLength }
                r.pos += 4
                guard r.pos + len <= r.bytes.count else { throw Failure.truncated }
                out.append(contentsOf: r.bytes[r.pos..<(r.pos + len)])
                r.pos += len
            case 1:
                try inflateBlock(&r, &out, fixedLiteral, fixedDistance, maxOutput)
            case 2:
                let hlit = try r.bits(5) + 257, hdist = try r.bits(5) + 1, hclen = try r.bits(4) + 4
                let order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]
                var codeLengths = [Int](repeating: 0, count: 19)
                for i in 0..<hclen { codeLengths[order[i]] = try r.bits(3) }
                let lengthCode = try Huffman(lengths: codeLengths)
                var lengths: [Int] = []
                while lengths.count < hlit + hdist {
                    let sym = try lengthCode.decode(&r)
                    switch sym {
                    case 0...15: lengths.append(sym)
                    case 16:
                        guard let last = lengths.last else { throw Failure.invalidCode }
                        lengths.append(contentsOf: repeatElement(last, count: 3 + (try r.bits(2))))
                    case 17: lengths.append(contentsOf: repeatElement(0, count: 3 + (try r.bits(3))))
                    default: lengths.append(contentsOf: repeatElement(0, count: 11 + (try r.bits(7))))
                    }
                }
                guard lengths.count == hlit + hdist else { throw Failure.invalidCode }
                try inflateBlock(&r, &out, try Huffman(lengths: Array(lengths[0..<hlit])), try Huffman(lengths: Array(lengths[hlit...])), maxOutput)
            default:
                throw Failure.invalidBlockType
            }
        } while final == 0
        return Data(out)
    }

    static func inflateBlock(_ r: inout BitReader, _ out: inout [UInt8], _ lit: Huffman, _ dist: Huffman, _ maxOutput: Int) throws {
        while true {
            let sym = try lit.decode(&r)
            if sym < 256 {
                out.append(UInt8(sym))
            } else if sym == 256 {
                return
            } else {
                let li = sym - 257
                guard li < PortableDeflate.lengthBase.count else { throw Failure.invalidCode }
                let length = PortableDeflate.lengthBase[li] + (try r.bits(PortableDeflate.lengthExtra[li]))
                let di = try dist.decode(&r)
                guard di < PortableDeflate.distBase.count else { throw Failure.invalidDistance }
                let distance = PortableDeflate.distBase[di] + (try r.bits(PortableDeflate.distExtra[di]))
                guard distance <= out.count else { throw Failure.invalidDistance }
                let start = out.count - distance
                for k in 0..<length { out.append(out[start + k]) }
            }
            if out.count > maxOutput { throw Failure.outputTooLarge }
        }
    }
}
