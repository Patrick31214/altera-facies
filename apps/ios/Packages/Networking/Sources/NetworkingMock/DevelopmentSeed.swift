import Foundation
import Core
import Networking

/// DEVELOPMENT SEED for the mock API only. These records exist so the app can be
/// exercised end-to-end before the real API is connected (build 5B). They are
/// never shipped as product data: the mock is selected explicitly and the app
/// shows a "demonstration environment" badge while it is active.
public enum DevelopmentSeed {
    public struct Account: Sendable {
        public var user: UserProfile
        public var password: String
        public var totpSecret: String?
        public var passkeyCredentialIds: [String]
        public var recoveryCodes: [String]
        public var memberships: [ClinicMembership]
    }

    public static let organizationId = OrganizationID(rawValue: "0193a5f2-0000-7000-8000-00000000a001")
    public static let clinicId = ClinicID(rawValue: "0193a5f2-0000-7000-8000-00000000c001")

    public static let allMobilePermissions: PermissionSet = PermissionSet([
        .scanCapture, .scanUpload, .consentRecord, .mirrorUse, .mirrorRecord, .mediaSendToPatient, .plannedPointsRead,
        .recordsDictate, .recordsCreate, .emergencyUse, .stockRead, .copilotUse, .proposalsConfirm, .agendaRead, .patientsRead, .photosRead, .reconstructionCreate, .reconstructionRead, .explanationVideoUpload,
        "purchasing.orders.create",
    ])

    public static func accounts() -> [Account] {
        let clinic = { (perms: PermissionSet) in
            ClinicMembership(organizationId: organizationId, organizationName: "Aurora Estética", clinicId: clinicId,
                             clinicName: "Clínica Aurora", timeZone: "America/Sao_Paulo", permissions: perms)
        }
        return [
            Account(user: UserProfile(id: UserID(rawValue: "0193a5f2-0000-7000-8000-0000000000d1"), displayName: "Marina Albuquerque",
                                      salutation: "Dra. Marina", email: "marina@aurora.dev"),
                    password: "Aurora#2026", totpSecret: "JBSWY3DPEHPK3PXP", passkeyCredentialIds: ["ZGV2LXBhc3NrZXktbWFyaW5h"],
                    recoveryCodes: ["7KQ2-M9XD-4HCW", "P4TV-8NRA-6ZJE", "C6HE-2WJZ-9QLT", "Y3LB-5FSQ-1MVD", "R8GN-1KUC-7XPA", "D2ZP-6MVT-3RHG", "H5XW-9QAE-8BNK", "N7JC-3TBL-2WUF", "F9RS-4DYH-5CQM", "U1MK-7GPX-6ELS"],
                    memberships: [clinic(allMobilePermissions)]),
            Account(user: UserProfile(id: UserID(rawValue: "0193a5f2-0000-7000-8000-0000000000d2"), displayName: "Joana Prado",
                                      salutation: nil, email: "recepcao@aurora.dev"),
                    password: "Recepcao#2026", totpSecret: nil, passkeyCredentialIds: [], recoveryCodes: [],
                    memberships: [clinic(PermissionSet([.agendaRead, .patientsRead]))]),
        ]
    }

    static func patient(_ n: Int, _ name: String, consents: [ConsentPurpose], now: Date) -> PatientSummary {
        PatientSummary(id: PatientID(rawValue: String(format: "0193a5f2-0000-7000-8000-0000000001%02d", n)), displayName: name,
                       subjectRef: String(format: "subj_%08x", n * 2_654_435_761 & 0xFFFF_FFFF),
                       consents: consents.map { ConsentRecord(purpose: $0, grantedAt: now.addingTimeInterval(-86_400 * 30)) })
    }

    /// Today's agenda in the clinic's time zone.
    public static func sessions(day: Date, now: Date) -> [SessionContext] {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Formatting.defaultTimeZone
        let start = cal.startOfDay(for: day)
        func at(_ h: Int, _ m: Int) -> Date { cal.date(byAdding: .minute, value: h * 60 + m, to: start)! }
        let dayIndex = (cal.ordinality(of: .day, in: .era, for: day) ?? 0) % 997
        func sid(_ k: Int) -> SessionID { SessionID(rawValue: String(format: "0193a5f2-%04x-7000-8000-0000000002%02d", dayIndex, k)) }
        return [
            SessionContext(id: sid(1), number: 3, patient: patient(1, "Helena Duarte", consents: [.faceCapture, .explanationVideo, .mediaSharing], now: now),
                           clinicId: clinicId, professionalName: "Dra. Marina", startsAt: at(9, 0), procedureSummary: "Toxina · glabela e frontal; AH lábios"),
            SessionContext(id: sid(2), number: 1, patient: patient(2, "Bianca Moura", consents: [], now: now),
                           clinicId: clinicId, professionalName: "Dra. Marina", startsAt: at(11, 30), procedureSummary: "Primeira consulta · avaliação 3D"),
            SessionContext(id: sid(3), number: 2, patient: patient(3, "Camila Rocha", consents: [.faceCapture], now: now),
                           clinicId: clinicId, professionalName: "Dra. Marina", startsAt: at(14, 0), procedureSummary: "Bioestimulador · malar"),
            SessionContext(id: sid(4), number: 4, patient: patient(4, "Paula Siqueira", consents: [.faceCapture, .explanationVideo], now: now),
                           clinicId: clinicId, professionalName: "Dra. Marina", startsAt: at(15, 30), procedureSummary: "Revisão · toxina pés de galinha"),
            SessionContext(id: sid(5), number: 2, patient: patient(5, "Renata Lins", consents: [.faceCapture, .explanationVideo, .mediaSharing], now: now),
                           clinicId: clinicId, professionalName: "Dra. Marina", startsAt: at(17, 0), procedureSummary: "AH · sulco nasogeniano"),
        ]
    }

    /// Planned points drawn in the 3D Studio for Helena's session (face-anchor
    /// space, metres, canonical neutral face).
    public static func plannedPoints() -> [PlannedPoint] {
        func id(_ n: Int) -> PlannedPointID { PlannedPointID(rawValue: String(format: "0193a5f2-0000-7000-8000-0000000003%02d", n)) }
        return [
            PlannedPoint(id: id(1), label: "T1", regionId: "glabella", productKind: .toxin, productName: "Toxina A", quantity: Quantity(4, .units),
                         depth: "intramuscular", technique: "puntura", sites: [[0, 0.046, 0.058]], targetMuscleId: "procerus", plannedBy: "Dra. Marina"),
            PlannedPoint(id: id(2), label: "T2", regionId: "corrugator", productKind: .toxin, productName: "Toxina A", quantity: Quantity(8, .units),
                         depth: "intramuscular", technique: "puntura", sites: [[-0.017, 0.052, 0.054], [0.017, 0.052, 0.054]], targetMuscleId: "corrugator", plannedBy: "Dra. Marina"),
            PlannedPoint(id: id(3), label: "T3", regionId: "forehead", productKind: .toxin, productName: "Toxina A", quantity: Quantity(6, .units),
                         depth: "intramuscular superficial", technique: "puntura", sites: [[-0.028, 0.078, 0.046], [0, 0.082, 0.05], [0.028, 0.078, 0.046]], targetMuscleId: "frontalis", plannedBy: "Dra. Marina"),
            PlannedPoint(id: id(4), label: "T4", regionId: "crows_feet", productKind: .toxin, productName: "Toxina A", quantity: Quantity(10, .units),
                         depth: "subdérmica", technique: "puntura", sites: [[-0.061, 0.028, 0.018], [0.061, 0.028, 0.018]], targetMuscleId: "orbicularis_oculi", plannedBy: "Dra. Marina"),
        ]
    }

    public static func stock(now: Date) -> [StockLot] {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = Formatting.defaultTimeZone
        func expiry(monthsAhead: Int) -> Date {
            let base = cal.date(byAdding: .month, value: monthsAhead, to: now)!
            let comps = cal.dateComponents([.year, .month], from: base)
            let firstOfNext = cal.date(byAdding: .month, value: 1, to: cal.date(from: comps)!)!
            return firstOfNext.addingTimeInterval(-1)
        }
        func lot(_ n: Int) -> LotID { LotID(rawValue: String(format: "0193a5f2-0000-7000-8000-0000000004%02d", n)) }
        func product(_ n: Int) -> ProductID { ProductID(rawValue: String(format: "0193a5f2-0000-7000-8000-0000000005%02d", n)) }
        return [
            StockLot(id: lot(1), code: "TX-88A1", productId: product(1), productName: "Toxina A 100U", productKind: .toxin,
                     remaining: Quantity(400, .units), packages: 4, location: "Sala 1", expiresAt: expiry(monthsAhead: 9)),
            StockLot(id: lot(2), code: "AH-23F9", productId: product(2), productName: "AH Lábios 1 ml", productKind: .filler,
                     remaining: Quantity(3, .milliliters), packages: 3, location: "Sala 1", expiresAt: expiry(monthsAhead: 6)),
            StockLot(id: lot(3), code: "BS-1180", productId: product(3), productName: "Bioestimulador", productKind: .biostimulator,
                     remaining: Quantity(1, .vials), packages: 1, location: "Sala 2", expiresAt: expiry(monthsAhead: 3)),
            StockLot(id: lot(4), code: "HY-2207", productId: product(4), productName: "Hialuronidase 1500 UTR", productKind: .hyaluronidase,
                     remaining: Quantity(2, .vials), packages: 2, location: "Sala 1", expiresAt: expiry(monthsAhead: 16)),
        ]
    }

    public static func emergencyProtocol(now: Date) -> EmergencyProtocol {
        EmergencyProtocol(
            id: ProtocolID(rawValue: "0193a5f2-0000-7000-8000-000000000601"),
            title: "Suspeita de oclusão vascular",
            version: "2026.2",
            approvedBy: "Dra. Marina Albuquerque",
            updatedAt: now.addingTimeInterval(-86_400 * 40),
            steps: [
                .init(id: "stop", kind: .action, title: "Interromper a aplicação", detail: nil),
                .init(id: "signs", kind: .assessment, title: "Sinais de alerta avaliados", detail: "palidez · livedo · dor"),
                .init(id: "protocol", kind: .protocolReview, title: "Protocolo revisado da clínica", detail: "abrir passo a passo",
                      instructions: [
                        "Conduta conforme o protocolo escrito e aprovado pela clínica.",
                        "Registre horários e sinais observados neste fluxo.",
                        "Acione o contato de referência em caso de dúvida.",
                      ]),
                .init(id: "hyaluronidase", kind: .stockCheck, title: "Hialuronidase em estoque", detail: nil),
                .init(id: "referral", kind: .referralCall, title: "Contato de referência", detail: nil),
            ])
    }

    public static func referralContacts() -> [ReferralContact] {
        [ReferralContact(id: ContactID(rawValue: "0193a5f2-0000-7000-8000-000000000701"), name: "Dr. Paulo Reis", role: "cirurgião",
                         phone: "+5511900000000", isPrimary: true)]
    }

    /// Tomorrow's needs, as the agenda would compute them (5 sessions).
    public struct ProductNeed: Sendable {
        public var label: String
        public var productId: ProductID
        public var packages: Int
        public var unitLabel: String
    }

    public static func tomorrowNeeds() -> [ProductNeed] {
        [
            ProductNeed(label: "Toxina A", productId: ProductID(rawValue: "0193a5f2-0000-7000-8000-000000000501"), packages: 3, unitLabel: "frascos"),
            ProductNeed(label: "AH lábios", productId: ProductID(rawValue: "0193a5f2-0000-7000-8000-000000000502"), packages: 2, unitLabel: "seringas"),
            ProductNeed(label: "Bioestimulador", productId: ProductID(rawValue: "0193a5f2-0000-7000-8000-000000000503"), packages: 2, unitLabel: "frascos"),
        ]
    }

    public static let monthRevenue = Money(amountCents: 8_640_000)
    public static let monthProfit = Money(amountCents: 4_120_000)
}
