import Foundation

/// The JSON coders shared by every API call and every file the app writes.
/// Times are ISO 8601 in UTC (contracts.md §2). Decoding accepts fractional
/// seconds; encoding writes whole seconds with a `Z` suffix, which is what the
/// scan manifest example shows.
public enum JSONCoding {
    public static func makeEncoder(sortedKeys: Bool = true) -> JSONEncoder {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var c = encoder.singleValueContainer()
            try c.encode(ISO8601.string(from: date))
        }
        var formatting: JSONEncoder.OutputFormatting = [.withoutEscapingSlashes]
        if sortedKeys { formatting.insert(.sortedKeys) }
        encoder.outputFormatting = formatting
        encoder.nonConformingFloatEncodingStrategy = .throw
        return encoder
    }

    public static func makeDecoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let c = try decoder.singleValueContainer()
            let raw = try c.decode(String.self)
            guard let date = ISO8601.date(from: raw) else {
                throw DecodingError.dataCorruptedError(in: c, debugDescription: "Invalid ISO 8601 date: \(raw)")
            }
            return date
        }
        return decoder
    }
}

/// ISO 8601 parsing and formatting in UTC without the thread-safety pitfalls of
/// shared `DateFormatter`s.
public enum ISO8601 {
    public static func string(from date: Date, fractionalSeconds: Bool = false) -> String {
        var style = Date.ISO8601FormatStyle(timeZone: TimeZone(identifier: "UTC")!)
        if fractionalSeconds {
            style = style.time(includingFractionalSeconds: true)
        }
        return date.formatted(style)
    }

    public static func date(from string: String) -> Date? {
        let utc = TimeZone(identifier: "UTC")!
        if let d = try? Date.ISO8601FormatStyle(timeZone: utc).parse(string) {
            return d
        }
        if let d = try? Date.ISO8601FormatStyle(timeZone: utc).time(includingFractionalSeconds: true).parse(string) {
            return d
        }
        return nil
    }
}

/// A JSON value for free-form payloads (error details, AI action inputs).
public enum JSONValue: Codable, Hashable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: any Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let b = try? c.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? c.decode(Double.self) {
            self = .number(n)
        } else if let s = try? c.decode(String.self) {
            self = .string(s)
        } else if let a = try? c.decode([JSONValue].self) {
            self = .array(a)
        } else if let o = try? c.decode([String: JSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.dataCorruptedError(in: c, debugDescription: "Unsupported JSON value")
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var numberValue: Double? {
        if case .number(let n) = self { return n }
        return nil
    }

    /// Encodes any Encodable into a JSONValue tree.
    public static func from<T: Encodable>(_ value: T) throws -> JSONValue {
        let data = try JSONCoding.makeEncoder().encode(value)
        return try JSONCoding.makeDecoder().decode(JSONValue.self, from: data)
    }

    /// Decodes a typed value out of this JSON tree.
    public func decode<T: Decodable>(_ type: T.Type) throws -> T {
        let data = try JSONCoding.makeEncoder().encode(self)
        return try JSONCoding.makeDecoder().decode(type, from: data)
    }
}
