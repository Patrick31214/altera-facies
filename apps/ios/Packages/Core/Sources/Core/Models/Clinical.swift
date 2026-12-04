import Foundation

/// Product families the clinic records. Colours follow the "Clinical" tokens.
public enum ProductKind: String, Codable, Sendable, CaseIterable {
    case toxin
    case filler
    case biostimulator
    case hyaluronidase
    case other

    public var labelKey: String { "product.kind.\(rawValue)" }

    /// Products whose lot must be recorded for traceability (the server refuses a record without it).
    public var requiresLot: Bool { self != .other }
}

public enum QuantityUnit: String, Codable, Sendable, CaseIterable {
    /// Toxin units ("U").
    case units = "U"
    /// Millilitres of product.
    case milliliters = "ml"
    /// Whole vials or syringes (stock counts).
    case vials = "vial"
}

public struct Quantity: Codable, Hashable, Sendable {
    public var value: Double
    public var unit: QuantityUnit

    public init(_ value: Double, _ unit: QuantityUnit) {
        self.value = value
        self.unit = unit
    }
}

/// A facial treatment region. The id is stable across apps; labels come from the
/// catalog (`region.<id>`); the synonyms are what professionals actually say,
/// used by dictation parsing.
public struct FacialRegion: Hashable, Codable, Sendable, Identifiable {
    public enum Side: String, Codable, Sendable {
        case left, right, bilateral, midline
    }

    public let id: String
    public var side: Side

    public init(id: String, side: Side) {
        self.id = id
        self.side = side
    }

    /// Catalog key of the short label shown in chips ("corrugador E").
    public var labelKey: String { "region.\(id)" }
}

/// The region vocabulary. Base ids are anatomical areas; `side` qualifies them.
public enum RegionVocabulary {
    public struct Entry: Sendable {
        public let id: String
        public let defaultSide: FacialRegion.Side
        public let lateralised: Bool
        /// Spoken forms, already folded (lower case, no accents).
        public let synonyms: [String]
    }

    public static let entries: [Entry] = [
        Entry(id: "glabella", defaultSide: .midline, lateralised: false, synonyms: ["glabela", "glabelar", "entre as sobrancelhas"]),
        Entry(id: "corrugator", defaultSide: .bilateral, lateralised: true, synonyms: ["corrugador", "corrugadores", "corrugadora"]),
        Entry(id: "procerus", defaultSide: .midline, lateralised: false, synonyms: ["procero", "proceros"]),
        Entry(id: "forehead", defaultSide: .midline, lateralised: false, synonyms: ["testa", "frontal", "fronte", "regiao frontal"]),
        Entry(id: "crows_feet", defaultSide: .bilateral, lateralised: true, synonyms: ["pes de galinha", "pe de galinha", "orbicular dos olhos", "periorbital lateral", "canto dos olhos"]),
        Entry(id: "brow_lift", defaultSide: .bilateral, lateralised: true, synonyms: ["cauda da sobrancelha", "sobrancelha"]),
        Entry(id: "bunny_lines", defaultSide: .bilateral, lateralised: true, synonyms: ["bunny lines", "nasal", "dorso nasal"]),
        Entry(id: "upper_lip", defaultSide: .midline, lateralised: false, synonyms: ["labio superior", "labios superior"]),
        Entry(id: "lower_lip", defaultSide: .midline, lateralised: false, synonyms: ["labio inferior"]),
        Entry(id: "lips", defaultSide: .midline, lateralised: false, synonyms: ["labios", "labio", "boca"]),
        Entry(id: "philtrum", defaultSide: .midline, lateralised: false, synonyms: ["filtro", "filtrum", "arco do cupido"]),
        Entry(id: "nasolabial", defaultSide: .bilateral, lateralised: true, synonyms: ["sulco nasogeniano", "nasogeniano", "bigode chines", "sulco nasolabial"]),
        Entry(id: "marionette", defaultSide: .bilateral, lateralised: true, synonyms: ["linhas de marionete", "marionete", "sulco labiomentual"]),
        Entry(id: "malar", defaultSide: .bilateral, lateralised: true, synonyms: ["malar", "maca do rosto", "zigomatico", "zigoma"]),
        Entry(id: "tear_trough", defaultSide: .bilateral, lateralised: true, synonyms: ["olheira", "olheiras", "sulco lacrimal", "goteira lacrimal"]),
        Entry(id: "temple", defaultSide: .bilateral, lateralised: true, synonyms: ["tempora", "temporas", "temporal"]),
        Entry(id: "chin", defaultSide: .midline, lateralised: false, synonyms: ["mento", "queixo"]),
        Entry(id: "mentalis", defaultSide: .midline, lateralised: false, synonyms: ["mentual", "musculo mentual"]),
        Entry(id: "jawline", defaultSide: .bilateral, lateralised: true, synonyms: ["mandibula", "contorno mandibular", "linha da mandibula", "angulo da mandibula"]),
        Entry(id: "masseter", defaultSide: .bilateral, lateralised: true, synonyms: ["masseter", "masseteres"]),
        Entry(id: "nose", defaultSide: .midline, lateralised: false, synonyms: ["nariz", "rinomodelacao", "ponta nasal"]),
        Entry(id: "dao", defaultSide: .bilateral, lateralised: true, synonyms: ["depressor do angulo da boca", "depressor do angulo"]),
        Entry(id: "neck", defaultSide: .midline, lateralised: false, synonyms: ["pescoco", "platisma", "bandas platismais"]),
        Entry(id: "gummy_smile", defaultSide: .midline, lateralised: false, synonyms: ["sorriso gengival"]),
    ]

    public static func entry(id: String) -> Entry? {
        entries.first { $0.id == id }
    }
}

/// A product lot as recorded on an application. `code` is the printed lot number.
public struct LotReference: Codable, Hashable, Sendable {
    public var code: String
    public var productId: ProductID?
    public var productName: String?
    public var productKind: ProductKind?

    public init(code: String, productId: ProductID? = nil, productName: String? = nil, productKind: ProductKind? = nil) {
        self.code = code
        self.productId = productId
        self.productName = productName
        self.productKind = productKind
    }
}

/// One application within a record: product, region, quantity and lot.
public struct ClinicalApplication: Codable, Hashable, Sendable, Identifiable {
    public var id: UUID
    public var productKind: ProductKind
    public var productName: String?
    public var region: FacialRegion
    public var quantity: Quantity
    public var lot: LotReference?
    public var depth: String?
    public var technique: String?

    public init(id: UUID = UUID(), productKind: ProductKind, productName: String? = nil, region: FacialRegion,
                quantity: Quantity, lot: LotReference? = nil, depth: String? = nil, technique: String? = nil) {
        self.id = id
        self.productKind = productKind
        self.productName = productName
        self.region = region
        self.quantity = quantity
        self.lot = lot
        self.depth = depth
        self.technique = technique
    }
}

/// The structured record built from dictation. It is a DRAFT: nothing is saved
/// until a permitted professional reviews and confirms it.
public struct ClinicalRecordDraft: Codable, Hashable, Sendable {
    public var patientId: PatientID?
    public var sessionId: SessionID?
    public var transcript: String
    public var applications: [ClinicalApplication]
    /// Nil when nothing was said; an empty array means "no intercurrences" was stated.
    public var intercurrences: [String]?
    public var returnDate: Date?
    public var returnInDays: Int?
    public var notes: String?
    /// Parts of the dictation the structuring could not place, shown to the user.
    public var unparsedFragments: [String]
    /// Fields the professional must review before confirming (e.g. lot unknown).
    public var warnings: [DraftWarning]

    public init(patientId: PatientID? = nil, sessionId: SessionID? = nil, transcript: String,
                applications: [ClinicalApplication] = [], intercurrences: [String]? = nil,
                returnDate: Date? = nil, returnInDays: Int? = nil, notes: String? = nil,
                unparsedFragments: [String] = [], warnings: [DraftWarning] = []) {
        self.patientId = patientId
        self.sessionId = sessionId
        self.transcript = transcript
        self.applications = applications
        self.intercurrences = intercurrences
        self.returnDate = returnDate
        self.returnInDays = returnInDays
        self.notes = notes
        self.unparsedFragments = unparsedFragments
        self.warnings = warnings
    }

    /// Distinct regions in order of first mention.
    public var regions: [FacialRegion] {
        var seen = Set<FacialRegion>()
        return applications.compactMap { seen.insert($0.region).inserted ? $0.region : nil }
    }

    /// Distinct lot codes in order of first mention.
    /// Applications of traceable products that still have no lot.
    public var applicationsMissingLot: [ClinicalApplication] {
        applications.filter { $0.productKind.requiresLot && $0.lot == nil }
    }

    public var lotCodes: [String] {
        var seen = Set<String>()
        return applications.compactMap { $0.lot?.code }.filter { seen.insert($0).inserted }
    }

    /// Totals per unit ("8 U", "0,4 ml").
    public var totals: [Quantity] {
        var order: [QuantityUnit] = []
        var sums: [QuantityUnit: Double] = [:]
        for app in applications {
            if sums[app.quantity.unit] == nil { order.append(app.quantity.unit) }
            sums[app.quantity.unit, default: 0] += app.quantity.value
        }
        return order.map { Quantity(($0 == .milliliters ? (sums[$0]! * 100).rounded() / 100 : sums[$0]!), $0) }
    }
}

public struct DraftWarning: Codable, Hashable, Sendable {
    public enum Code: String, Codable, Sendable {
        case lotMissing = "lot_missing"
        case lotNotInStock = "lot_not_in_stock"
        case lotExpired = "lot_expired"
        case quantityMissing = "quantity_missing"
        case regionUnknown = "region_unknown"
        case productUnknown = "product_unknown"
        case returnDateMissing = "return_date_missing"
    }

    public var code: Code
    public var applicationId: UUID?
    public var detail: String?

    public init(code: Code, applicationId: UUID? = nil, detail: String? = nil) {
        self.code = code
        self.applicationId = applicationId
        self.detail = detail
    }
}
