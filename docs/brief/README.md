# Altera Facies — product and engineering brief

## 1. Product
A premium SaaS for facial-aesthetics (HOF) clinics, launching in Brazil and built for the whole world from day one: every country is fully built and the Founder switches it on when he launches there. The entry price in Brazil is R$ 299/month, but every plan, promotion and usage price is configured by the Founder in the Founder console, per country; nothing commercial is hard-coded.

### Users
- **Founder** (Patrick): above everything, by code.
- **Platform team**: support, sales agents and workers, with granular permissions.
- **Partners and affiliates**: referral links, commissions and payouts.
- **Clinic organizations**: one or more units (clinics). Their members are owners, professionals (dentists, doctors, biomedical scientists and others), reception and secretaries, and finance. A professional can work in several clinics.
- **Patients**: they use the patient portal.

### Modules (all in scope)
- **Clinic**
  - Daily Briefing (the home page)
  - Agenda
  - Patients and anamnesis
  - Sessions and records (prontuário), with the Clinical Checklist
  - Consents and e-signature (ICP-Brasil) and documents
  - Standardized photos
  - Smart Stock & Purchase: lots, expiry, hyaluronidase always tracked
  - Finance AI and Smart Pricing
  - Business AI and Marketing AI
  - Copilot (natural-language access to the whole system)
- **3D and AI**
  - Patient 3D from 1–3 photos ("estimated") or an iPhone/iPad TrueDepth scan ("precise").
  - 3D Face Studio with the layered anatomy atlas: skin, fat, SMAS and ligaments, muscles, arteries, veins, nerves, bone, risk zones and planned points. It is always labelled as an educational, estimated projection.
  - Smart Face Map: planned points with product, units or ml, depth, technique and lot.
  - Face AI: proportions, asymmetries and the dynamic-wrinkle scale, with illustrative simulations.
  - Photo AI.
  - Beauty Evolution: 3D volume comparison between sessions.
  - Built-in 3D models, one woman and one man, so professionals can explain treatments without any patient photo.
  - AR Live Muscle Mirror (iPad and iPhone).
- **Patient**
  - Beauty Plan: a clinic-branded plan with goals, steps, dates and investment, plus payment and e-signature.
  - Patient portal.
  - Beauty Passport: the patient's shareable history, with lots.
  - Care AI follow-up from day 0 to day 5, with escalation to a named human.
- **Messages**
  - WhatsApp, two ways:
    - the platform provides the number, billed per message at prices the Founder sets;
    - the clinic connects its own number and pays Meta directly.
  - Secretary AI inbox. The first contact is always human, from AI suggestions a person approves. Nobody is left unanswered.
- **Mobile: a very efficient PWA on every phone (Android and iPhone)**
  - The whole platform, installable, with push notifications, offline-ready critical screens and app-like navigation. This includes the clinic, the Founder and network areas, and the patient portal.
  - 3D from 1–3 photos taken in the PWA.
  - AR Live Muscle Mirror through the browser camera (MediaPipe face landmarks, WebGL).
  - Voice Clinic: dictation becomes a structured record after confirmation.
  - Emergency Assist (works offline): protocols, elapsed time, hyaluronidase stock, referral contact.
  - Copilot.
- **Native iPhone and iPad app, only for what a browser cannot do**
  - The precise TrueDepth 3D scan.
  - The ARKit AR mirror, with the same Voice Clinic, Emergency Assist and Copilot.
- **Founder and network**
  - Founder console:
    - plans: create, edit, archive and restore, duplicate
    - promo codes and promo links, promotional plans
    - usage prices for WhatsApp and AI
    - spend limits and the kill switch
    - countries (Países): every country fully configured (currency, language, time zone, tax-ID, phone and address formats, payment providers, plan and usage prices) and switched on by the Founder at launch; Brazil first
    - overview
  - Partners, affiliates, sales agents and workers.
  - Support center.
  - Pre-marketing page with a waitlist.
- **Payments, worldwide**
  - One provider-agnostic payments layer: Stripe wherever it operates, plus Asaas, Pagar.me and Mercado Pago in Brazil. The Founder chooses the providers per country.
  - Each clinic connects its own receiving account, so patients pay the clinic directly (Pix, boleto and cards in installments where the provider offers them).
  - The platform charges the clinics' subscriptions and pays partners, affiliates and agents through the same layer. Card data never touches our servers.

## 2. Architecture (decided)
- **Monorepo:** pnpm workspaces and Turborepo, Node.js 22 LTS, strict TypeScript.
- **`apps/web`:** Next.js (App Router, React 19, server components). It holds the clinic app, the Founder console and the network areas. Later builds add `apps/portal` (patients) and `apps/site` (public site, pre-marketing).
- **PWA:** `apps/web` and `apps/portal` are installable PWAs:
  - web app manifest (from the brand config), a service worker (offline app shell, cache strategies, background sync for queued actions, safe update flow), and Web Push with VAPID;
  - push subscriptions stored per device, notification preferences per category with quiet hours, and every notification deep-linking to the exact place;
  - the iOS 16.4+ install guide, because iOS sends push only to installed web apps;
  - app badges, share target and camera capture.
  - Build 2 delivers the PWA layer. Every later build keeps it working.
- **`apps/api`:** Fastify 5 serving REST under `/v1`, generated from the action registry. OpenAPI 3.1 is at `/v1/openapi.json`, plus WebSockets for realtime.
- **`apps/worker`:** BullMQ on Valkey, with idempotent jobs, retries, a dead-letter queue and audit.
- **`packages/db`:** PostgreSQL 17 with Drizzle ORM and SQL migrations.
  - UUIDv7 ids, `timestamptz`, soft delete everywhere.
  - Row-level security isolates each organization.
  - A monthly-partitioned, append-only audit log.
  - Keyset pagination only.
- **`packages/core`:**
  - the permission engine and the action registry (every capability defined once: schemas, permissions, audit, cost flag, AI confirmation policy)
  - field-level encryption with blind indexes
  - money as integer cents
  - Brazilian validators
  - pt-BR message catalogs
- **`packages/ui`:** the Nacre design system. **`packages/sdk`:** a typed API client generated from OpenAPI. **`packages/config`:** shared configs.
- **`services/face-engine`:** Python 3.12, FastAPI, CPU-first.
  - Uses the FLAME 2023 Open head model (CC-BY-4.0, the only FLAME version allowed for commercial use) and MediaPipe landmarks (Apache-2.0).
  - Outputs glTF 2.0 (`.glb`) with meshopt compression.
- **`apps/ios`:** native Swift 6 / SwiftUI for iOS 17+ on iPhone and iPad.
  - ARKit (TrueDepth face tracking and depth), RealityKit and Metal.
  - The project is generated with XcodeGen, then built and tested on GitHub's macOS runners.
- **Storage:** S3-compatible object storage (MinIO on the test server, managed in production) with private buckets, encryption and short-lived signed URLs.
- **AI:** Claude through the Anthropic API, calling the action registry as tools. The AI proposes and a permitted human confirms. Every call is metered in the spend ledger.
- **Speech-to-text:** open-source Whisper (faster-whisper) in `services/speech` on our own servers; audio never leaves our infrastructure.
- **WhatsApp:** Meta's WhatsApp Business Cloud API directly; clinics connect their own numbers with Meta's Embedded Signup.
- **E-signature:** professionals sign with ICP-Brasil certificates through the ITI standard cloud-signature API (any PSC: BirdID, VIDaaS, SafeID and others); patients sign with an advanced electronic signature (one-time code by WhatsApp or e-mail, with evidence: identity, time, IP, device, document hash). Documents are PAdES-signed PDF/A.
- **Locale and countries:** pt-BR first (en and es ready, more languages addable). Every money value carries its ISO 4217 currency; each organization and clinic has its country and IANA time zone (default Brazil, America/Sao_Paulo).
- **Hosting:** a single test server first (Docker Compose with Caddy and automatic HTTPS): Hetzner Cloud in the EU, synthetic data only, host names under a free DuckDNS name until the product domain exists. Production goes on servers in Brazil, decided before launch (Build 6B).

## 3. Repository ownership (prevents conflicts between parallel builds)

| Area | Owner build |
|---|---|
| Root config, `apps/web`, `apps/api`, `apps/worker`, `packages/*`, `infra/`, `.github/workflows/ci.yml`, `docs/` (except `brief` and `design`) | Build 1, then shared by the wave 2 builds (below) |
| The PWA layer, realtime, notifications, object storage and uploads, the AI engine and Copilot; `apps/portal`; `services/speech`; the clinic modules (Daily Briefing, agenda, patients, sessions and records, consents and documents, photos, stock, finance, business and marketing AI, messages, care, Beauty Plan, Passport, Voice Clinic, Emergency Assist) | Build 2 |
| 3D Studio, Face AI, Photo AI, Smart Face Map, Beauty Evolution, built-in models, anatomy packs, web AR mirror, 3D from photos, scan processing; `services/face-engine/**`, `.github/workflows/face-engine.yml` | Build 3B (takes over from 3A) |
| `apps/site`; countries, money, payments, subscription charging, partners, affiliates, sales agents, workers, support center and help | Build 4 |
| `apps/ios/**`, `.github/workflows/ios.yml` | Build 5A, then 5B |
| `infra/**`, `docs/deploy.md`, `.github/workflows/ci.yml`, the end-to-end suites (`apps/*/e2e`), the development seed and test tooling | Build 6A (wave 3) |
| `CLAUDE.md`, `docs/brief/**`, `docs/design/**` | Patrick's review chat only |

Wave 2 builds share `apps/web`, `apps/api`, `apps/worker` and `packages/*`. Each build puts its modules in its own files. In shared files (the registry, the permission catalog, message catalogs, navigation and module flags, the schema index, API and worker wiring, `ci.yml`) it only adds its own entries, in its own block, and never reorders, reformats or removes another build's lines. Wave 3 builds (5B and 6A) follow the same rules in the shared app code.

## 4. Build plan
- **Wave 1 (in parallel):**
  - Build 1: Foundation and Founder console.
  - Build 3A: 3D face engine.
  - Build 5A: iPhone and iPad app core.
- **Wave 2 (in parallel, after wave 1 is merged; hand-offs in contracts.md §8):**
  - Build 2: Clinic and patients (including the PWA layer with push notifications, realtime, object storage, the AI engine and Copilot, WhatsApp, the Secretary AI inbox, Care AI, Beauty Plan, the portal, the Passport, Voice Clinic and Emergency Assist on the web, e-signature).
  - Build 3B: 3D Studio and Face AI on the web (with Photo AI, the Smart Face Map, Beauty Evolution, built-in models, anatomy packs, the web AR mirror, 3D from photos and scan processing). It also moves the face engine to the newest MediaPipe, which
    removes the temporary PYSEC-2026-1805 audit exception Patrick approved on 30 Nov 2026.
  - Build 4: Growth and network (countries, money in every currency, the payments layer with Stripe, Asaas, Pagar.me and Mercado Pago, subscription charging and payouts, pre-marketing, partners, affiliates, agents, workers, support).
- **Wave 3 (in parallel):**
  - Build 5B: the iPhone and iPad app connected to the real API (contract and UI tests against the real stack, native push, universal links).
  - Build 6A: the test server (the whole system deployed with one setup command, demo data, the test mailbox, the full stack booted in CI) and zero skipped end-to-end tests.
- **Wave 4:** Build 6B: Launch (security review, load tests, backups and restore drills, monitoring, production servers in Brazil, production deploy, App Store), when the company is ready.

## 5. Quality bar
- **Performance:** API p95 under 150 ms for typical reads with 10M patients and 100M audit events. No N+1 queries, every filter column indexed. App shell LCP under 1.5 s on 4G. The 3D Studio at 60 fps on an iPad Pro and a mid-range laptop.
- **Tests:**
  - unit tests;
  - integration tests against a real PostgreSQL 17;
  - end-to-end tests for every critical flow;
  - at least 95% branch coverage for auth and permissions.
- **Security:** OWASP ASVS level 2 as the baseline. Also rate limiting, CSP and secure headers, a dependency audit in CI, secrets only in the environment, and step-up re-authentication for sensitive actions.
- **Accessibility:** WCAG 2.2 AA on the web; Dynamic Type and VoiceOver on iOS.
- **Observability:** structured logs, OpenTelemetry traces, health and readiness endpoints, and metrics.
- **Regulatory context:** Patrick's partner handles the legal side (LGPD, ANVISA software classification, professional councils, ICP-Brasil). Builds keep consent, audit, data export and the labelling of estimated content correct from day one.
