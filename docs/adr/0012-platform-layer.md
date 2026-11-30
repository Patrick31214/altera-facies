# 0012 — The platform layer (Build 2)

- Status: accepted
- Date: 2026-11-30

## Context
Wave 2 builds need shared infrastructure: files (with clinical files under LGPD), realtime, push
notifications, an installable offline PWA and an AI engine that never decides (laws 8, 15, 17, 20).

## Decisions
- **Files.** Uploads follow the iPhone app's resumable protocol (per-part and whole-file SHA-256).
  Parts land in a transient staging prefix; the worker scans (ClamAV, fail closed), sniffs the real
  type, strips EXIF/GPS, builds AVIF/WebP derivatives and stores the result. Clinical files are
  envelope-encrypted per object (AES-256-GCM data key wrapped by the field-encryption keys) on top
  of the bucket's server-side encryption. Files are served only through short-lived HMAC-signed
  URLs to `/v1/files/{id}/content` (decrypting on the fly) and every clinical access is audited.
  HEIC is not accepted for photos: the bundled codecs are patent-free and cannot decode HEVC.
- **Realtime.** One authenticated WebSocket per tab (`/v1/realtime`). Channel names encode their
  tenant (`clinic:<org>:<clinic>:<topic>`), topics declare the permission a subscriber needs, and
  subscriptions are re-checked every 30 s. Fan-out across API processes uses Valkey pub/sub.
- **Notifications.** A category registry (other builds add categories), one inbox row per
  recipient, delivery by the worker on Web Push (VAPID) and e-mail with per-category preferences and
  quiet hours (urgent categories bypass them). Sensitive categories show a generic lock-screen text.
  One push subscription per device, removable by its owner.
- **PWA.** `@af/pwa` is shared by `apps/web` and `apps/portal`: the manifest from the brand config,
  icons generated from the logo, a service worker (offline shell, cache strategies, an IndexedDB
  outbox replayed with Background Sync or on reconnect, push, share target, update only when the
  person chooses), the iOS install guide before push in Safari and a first-load JS budget check.
- **AI engine.** Claude through the Anthropic API with a manual tool loop over the action registry,
  under the caller's permissions: `read` actions run as the person, `propose` actions only create
  proposals. Prompt caching on the system prompt and the (sorted) tool list. Before every model call
  the spend guard checks the Founder's kill switch and limits; usage is recorded per token class in
  the spend ledger. Tool outputs are minimised (identifiers dropped, patient names pseudonymised and
  re-identified only for the person). Conversations are private and encrypted at rest.

## Consequences
Other builds reuse these services instead of building their own; `Services` gained `storage`,
`jobs`, `realtime` and `ai`. CI runs MinIO and ClamAV as service containers.
