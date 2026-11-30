# 0005 — Sessions, forced 2FA, step-up and device-bound mobile tokens

- Status: accepted
- Date: 2026-11-29

## Decision
- Opaque random tokens stored as SHA-256 hashes (no JWT): instant revocation and remote sign-out.
- Web: `httpOnly; Secure; SameSite=Strict` cookie (`__Host-` prefix in production), CSRF double
  submit with an HMAC of the session id, Origin check on every non-GET.
- Mobile: 15-minute bearer access tokens bound to `X-Device-Id`; refresh tokens rotate on every use
  and reusing one revokes the whole session.
- Password step creates a short pending session; only TOTP, a passkey or a recovery code activates it
  (with a new token). Accounts without a factor must enroll before anything else.
- Passkeys may also sign in alone (user verification is required, so it is phishing-resistant MFA).
- Step-up: sensitive permissions and every change to sign-in factors need a confirmation in the last
  10 minutes. Removing the last strong factor is refused: 2FA can never be turned off.
- Lockout after 10 failures for 15 minutes, never for the Founder (IP rate limits still apply), so
  nobody can lock the Founder out by guessing.

## Consequences
One database lookup per request (indexed, ~0.5 ms). Session lists and remote sign-out are exact.
