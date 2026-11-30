import Foundation

/// Money as an integer number of cents plus an ISO 4217 currency (contracts.md §2).
/// Never a floating-point amount.
public struct Money: Codable, Hashable, Sendable, Comparable {
    public let amountCents: Int64
    public let currency: String

    public init(amountCents: Int64, currency: String = "BRL") {
        self.amountCents = amountCents
        self.currency = currency
    }

    public static func < (lhs: Money, rhs: Money) -> Bool {
        precondition(lhs.currency == rhs.currency, "Comparing different currencies")
        return lhs.amountCents < rhs.amountCents
    }

    public static func + (lhs: Money, rhs: Money) -> Money {
        precondition(lhs.currency == rhs.currency, "Adding different currencies")
        return Money(amountCents: lhs.amountCents + rhs.amountCents, currency: lhs.currency)
    }
}
