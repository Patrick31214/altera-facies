import Foundation

/// Locale-aware formatting for the values the clinic screens show. All functions
/// are pure and take the locale and time zone explicitly so they are testable.
public enum Formatting {
    public static let defaultTimeZone = TimeZone(identifier: "America/Sao_Paulo")!

    public static func locale(for catalogLocale: String) -> Locale {
        Locale(identifier: catalogLocale == "pt-BR" ? "pt_BR" : catalogLocale)
    }

    /// "03:12" for 192 s; "1:03:12" past one hour. Negative values clamp to zero.
    public static func elapsed(_ seconds: TimeInterval) -> String {
        let total = max(0, Int(seconds.rounded(.down)))
        let h = total / 3600, m = (total % 3600) / 60, s = total % 60
        if h > 0 {
            return String(format: "%d:%02d:%02d", h, m, s)
        }
        return String(format: "%02d:%02d", m, s)
    }

    /// A decimal with the locale's separator and at most `maxFractionDigits`
    /// ("0,4" in pt-BR).
    public static func decimal(_ value: Double, maxFractionDigits: Int = 2, locale: Locale) -> String {
        value.formatted(.number.precision(.fractionLength(0...maxFractionDigits)).locale(locale).grouping(.automatic))
    }

    /// "8 U", "0,4 ml".
    public static func quantity(_ q: Quantity, locale: Locale) -> String {
        switch q.unit {
        case .units: return "\(decimal(q.value, maxFractionDigits: 1, locale: locale)) U"
        case .milliliters: return "\(decimal(q.value, maxFractionDigits: 2, locale: locale)) ml"
        case .vials: return "\(decimal(q.value, maxFractionDigits: 0, locale: locale))"
        }
    }

    /// Money in the compact style of the mockups: "R$ 86,4 mil", "R$ 890".
    public static func moneyCompact(_ money: Money, locale: Locale) -> String {
        let value = Double(money.amountCents) / 100
        if #available(iOS 18, macOS 15, *) {
            return value.formatted(.currency(code: money.currency).notation(.compactName).precision(.fractionLength(0...1)).locale(locale))
        }
        return compactMoneyFallback(value, currencyCode: money.currency, locale: locale)
    }

    /// iOS 17 has no compact notation for the currency style, so the compact number goes where the
    /// locale's currency format puts its digits: "R$ 86,4 mil", "$86.4K", "86,4 mil €".
    static func compactMoneyFallback(_ value: Double, currencyCode: String, locale: Locale) -> String {
        let template = Double(1).formatted(.currency(code: currencyCode).precision(.fractionLength(0)).locale(locale))
        let number = abs(value).formatted(.number.notation(.compactName).precision(.fractionLength(0...1)).locale(locale))
        let formatted = template.replacingOccurrences(of: "1", with: number)
        return value < 0 ? "-" + formatted : formatted
    }

    /// Full money: "R$ 890,00".
    public static func money(_ money: Money, locale: Locale) -> String {
        let value = Decimal(money.amountCents) / 100
        return value.formatted(.currency(code: money.currency).locale(locale))
    }

    /// "10 dez" (day and short month, clinic time zone).
    public static func dayMonth(_ date: Date, locale: Locale, timeZone: TimeZone = defaultTimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let day = calendar.component(.day, from: date)
        let month = calendar.component(.month, from: date)
        let symbols = shortMonthSymbols(locale: locale)
        return "\(day) \(symbols[month - 1])"
    }

    /// "14:29" in the clinic time zone.
    public static func time(_ date: Date, timeZone: TimeZone = defaultTimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", c.hour ?? 0, c.minute ?? 0)
    }

    /// "14:29" today, "10 dez · 14:29" on another day (lists of notifications, clinic time zone).
    public static func stamp(_ date: Date, now: Date, locale: Locale, timeZone: TimeZone = defaultTimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        if calendar.isDate(date, inSameDayAs: now) { return time(date, timeZone: timeZone) }
        return "\(dayMonth(date, locale: locale, timeZone: timeZone)) · \(time(date, timeZone: timeZone))"
    }

    /// "03/2027" for an expiry date.
    public static func monthYear(_ date: Date, timeZone: TimeZone = defaultTimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.month, .year], from: date)
        return String(format: "%02d/%04d", c.month ?? 1, c.year ?? 1970)
    }

    /// Lower-case short month names without trailing dots ("jan" … "dez").
    static func shortMonthSymbols(locale: Locale) -> [String] {
        let code = locale.language.languageCode?.identifier ?? "pt"
        switch code {
        case "en": return ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        case "es": return ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sept", "oct", "nov", "dic"]
        default: return ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"]
        }
    }

    /// Initials for avatars ("Helena Duarte" → "HD").
    public static func initials(_ name: String) -> String {
        let parts = name.split(whereSeparator: { $0.isWhitespace }).filter { !$0.isEmpty }
        guard let first = parts.first?.first else { return "" }
        if parts.count > 1, let last = parts.last?.first {
            return String([first, last]).uppercased()
        }
        return String(first).uppercased()
    }
}
