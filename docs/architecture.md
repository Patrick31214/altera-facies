# Architecture

This document describes how the foundation (Build 1) is put together. The product brief is in
`docs/brief/README.md`; decisions and their reasons are in `docs/adr/`.

## Repository

| Path | What it is |
|---|---|
| `packages/config` | Shared TypeScript/ESLint/Vitest configuration, the build script for Node apps, and **`BRAND_NAME`** (the only place the product name lives). |
| `packages/db` | PostgreSQL 17 schema: SQL migrations (the source of truth), the Drizzle schema mirroring them, the migration runner, keyset pagination, soft-delete helpers, `LISTEN` helper. |
| `packages/core` | The domain: permission engine, action registry and executor, authentication, Founder console domain, field encryption, audit writer, spend guard, entitlements, validators, money, i18n. |
| `packages/jobs` | Background job definitions and the enqueue conventions (shared by the API and the worker). |
| `packages/sdk` | Typed API client generated from `/v1/openapi.json`. |
| `packages/ui` | The Nacre design system (React components, tokens, fonts, themes, UI message catalog). |
| `packages/testing` | Test infrastructure: a real PostgreSQL 17 and Valkey for integration tests. |
| `apps/api` | Fastify 5 HTTP API: every action of the registry becomes a `/v1` route. |
| `apps/worker` | BullMQ worker on Valkey running the jobs. |
| `apps/web` | Next.js 16 (App Router, React 19, server components): clinic app, Founder console, sign-in. |
| `infra/` | Dockerfiles, the compose stack for one server, Caddy, ops scripts. |
| `services/face-engine`, `apps/ios` | Built by other builds; outside the JS workspace. |

## Request path

```
browser ──HTTPS──▶ Caddy ──/v1/*──▶ api (Fastify) ──▶ action executor ──▶ PostgreSQL (RLS context per transaction)
                     │                       │                        └──▶ Valkey (rate limits, challenges, queues)
                     └──── everything else ─▶ web (Next.js) ── server components call the api with the browser's cookies
mobile app ──Bearer + X-Device-Id──▶ api
worker ◀── BullMQ (Valkey) ── jobs enqueued by the api (e-mail, maintenance, spend)
```

The web app and the API share one origin, so session cookies are `httpOnly`, `Secure`,
`SameSite=Strict` and no CORS is needed. In development, Next.js rewrites `/v1/*` to the API.

## The action registry (law 9)

Every capability is one `defineAction({...})` in `packages/core/src/domain/*`:
id, HTTP method and path, Zod input and output, required permission, scope resolver,
tenant requirement, step-up flag, audit policy, spend meter and AI policy. From the registry:

- `apps/api` registers one route per action (`/v1…`), validates, authenticates, authorizes and executes;
- `/v1/openapi.json` (OpenAPI 3.1) is generated, and `packages/sdk` is generated from it;
- AI tool schemas are generated (`GET /v1/ai/tools`), filtered to what the signed-in person may use;
- `docs/actions.md` and `docs/permissions.md` are generated.

The **executor** (`packages/core/src/actions/executor.ts`) is the only path to run an action:
input validation → authentication state → tenant presence → permission check (default deny) →
step-up window → spend guard → handler inside a transaction with the row-level-security context →
output validation (strips anything not declared) → audit event in the same transaction →
after-commit hooks (e-mail). Denied attempts and failed mutations are audited in a separate
transaction so the record survives the rollback.

## Tenancy and row-level security

Organizations (clinic groups) contain clinics (units). A person can belong to several
organizations (memberships) and work in several units. Every tenant table has
`organization_id` and an RLS policy `af_rls_allows(organization_id)`. Each transaction sets
`app.scope` (`tenant` | `platform` | `system`), `app.user_id` and `app.org_id` with
`set_config(..., true)` (transaction-local). With no context, nothing is visible. The runtime role
(`af_app`) never owns tables, so RLS always applies; it has no `DELETE` on business tables
and no `UPDATE` on append-only tables. `X-Org-Id`/`X-Clinic-Id` are validated against memberships
(`resolveTenant`) before any action runs.

## Permissions (laws 4, 5, 6)

Keys `module.resource.action`; scopes `platform ⊃ organization ⊃ clinic ⊃ own`. Grants
(user × permission × scope, optional expiry) are the source of truth; roles are editable templates
that pre-fill grants. The engine loads a person's effective grants in one query (only grants inside
active memberships of active organizations and units) and caches them; database triggers `NOTIFY
af_perm_invalidate` on every change to grants, memberships, units, organizations, users and the
catalog, and every process drops the cached entry instantly.

- **The Founder** is the singleton `founder` row and passes every check by code. Database triggers
  forbid changing or deleting the row, disabling/locking/deleting the Founder's user, removing the
  Founder's factors or memberships, or ending the Founder's sessions by anyone else; the domain
  refuses first (`founder_protected`) and audits the attempt.
- **Grant only what you hold:** `UserPermissions.canGrant` requires `team.grant.manage` over the target
  scope and the permission itself held over a scope that covers it (and no later expiry than your own).
  Revoking requires the same.

## Authentication (law 7)

Argon2id passwords (OWASP parameters), forced 2FA for every account: TOTP (replay-protected),
passkeys (WebAuthn, user verification required, counter checks) and single-use recovery codes
(HMAC-hashed). Sign-in creates a short pending session; only the second factor activates it (with
a new token). Step-up re-authentication (10 minutes) is required by sensitive permissions and by
every change to sign-in factors. Web sessions use cookies + double-submit CSRF (HMAC of the session
id) + Origin check; mobile sessions use 15-minute bearer tokens bound to `X-Device-Id` and rotating
refresh tokens with reuse detection. Lockout after repeated failures (never for the Founder, whose
account cannot be locked out; IP rate limits still apply). Password reset requires the e-mailed link
and the second factor and ends every session.

## Data protection (law 17)

Identifiers (e-mails, phones, CNPJ) and secrets (TOTP seeds) are encrypted per field with AES-256-GCM
under rotating data keys, wrapped by key-encryption keys from the environment (envelope encryption);
each ciphertext is bound to `table.column:rowId`. Exact-match search uses HMAC blind indexes.
`maintenance.reencrypt` rewrites values after a data-key rotation. The audit log stores redacted
before/after snapshots (secrets and ciphertexts never appear in clear).

## Soft delete and audit (laws 3, 16)

Every mutable table carries `created_*`, `updated_*` and `deleted_at/by/deletion_reason`; a trigger
stamps them from the request context and refuses hard deletes. Only security secrets and ephemeral
caches are hard-deletable. `audit_events` and `spend_ledger` are append-only and partitioned by month
(partitions created ahead by the worker; old partitions are detached and archived, never deleted).

## Money and spending (law 15)

Money is integer cents + ISO currency. Usage prices are versioned per meter. Every costly operation
calls `SpendGuard.assertAllowed` first (kill switches, then limits via O(1) running counters) and
records consumption idempotently in the ledger. The worker never retries a job blocked by the guard;
it waits in the dead-letter queue. Limit alerts are e-mailed to the Founder once per period.

## AI (law 8)

`POST /v1/ai/proposals` stores a proposal (validated against the action's input schema) and executes
nothing. A permitted human confirms it; the backend then runs the action through the normal executor
**as that human** (their permissions, step-up and spend guard apply), linking the audit event to the
proposal. Actions are marked `read`, `propose` or `never` (authentication, kill switch, account admin).

## Web app

Server components fetch with the person's cookies; mutations go through the browser client (CSRF,
tenant headers, automatic step-up dialog). Overlay navigation uses intercepting routes in an
`@modal` slot: the page underneath stays mounted, so closing returns exactly where the person was;
the same URL opened directly renders the page with the overlay over it. Saving inside an overlay
closes it with "Alterações salvas" and refreshes the page underneath. All interface text comes from
pt-BR/en/es catalogs; unbuilt modules show "Em breve".

## Background jobs

`packages/jobs` defines each job once (name, queue, Zod payload, idempotency key, attempts, backoff,
timeout, spend meter, audit policy, schedule). Job ids derive from the idempotency key, so duplicates
are no-ops. After the last attempt a job goes to the `dead-letter` queue and is audited.

## Observability

pino JSON logs with redaction and request ids (`X-Request-Id` propagated), OpenTelemetry traces when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set, Prometheus metrics at `/metrics` (bearer token), `/health` and
`/ready` (database and Valkey), worker `/health` with queue counts.
