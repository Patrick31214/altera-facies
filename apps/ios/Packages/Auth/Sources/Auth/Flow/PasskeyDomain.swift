import Foundation

/// Passkeys work only for the website the app is associated with (`webcredentials:` in the
/// entitlements, from ASSOCIATED_DOMAIN in Config/Base.xcconfig): the server's relying party id
/// must be that domain or a parent of it. Anything else is refused before the system sheet opens.
public enum PasskeyDomain {
    public static func allows(relyingPartyId: String, associatedDomain: String?) -> Bool {
        guard let domain = associatedDomain?.lowercased(), !domain.isEmpty else { return false }
        let rp = relyingPartyId.lowercased()
        guard !rp.isEmpty else { return false }
        return domain == rp || domain.hasSuffix("." + rp)
    }
}
