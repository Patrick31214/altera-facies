# Altera Facies

> Working name. The product name lives in one value, `BRAND_NAME` in
> [`packages/config/src/brand.ts`](packages/config/src/brand.ts).

A premium platform for facial-aesthetics (HOF) clinics in Brazil: clinic management, the patient's
face in 3D with the full anatomy, Face AI, Beauty Plans, WhatsApp with AI assistance, the patient
portal and the business network. This repository holds the web app, the API, the worker and the
shared packages; the 3D face engine (`services/face-engine`) and the iPhone/iPad app (`apps/ios`) are
built separately.

- Product and engineering brief: [`docs/brief/README.md`](docs/brief/README.md) · design system: [`docs/brief/design.md`](docs/brief/design.md) · contracts: [`docs/brief/contracts.md`](docs/brief/contracts.md)
- Architecture: [`docs/architecture.md`](docs/architecture.md) · decisions: [`docs/adr/`](docs/adr/)
- Permissions and actions (generated): [`docs/permissions.md`](docs/permissions.md), [`docs/actions.md`](docs/actions.md)
- Performance at scale: [`docs/performance.md`](docs/performance.md) · deploy: [`docs/deploy.md`](docs/deploy.md)

## Requirements

- Node.js 22 LTS and pnpm 10 (`corepack enable`)
- For local services without Docker: nothing else — `pnpm dev:services` runs PostgreSQL 17 from the
  embedded binaries and `valkey-server` (or `redis-server`) if installed. With Docker you can instead
  run the data services of `infra/docker-compose.yml`.

## Run everything locally

```bash
pnpm install
```

Start PostgreSQL 17 and Valkey, apply migrations and write development `.env` files (keep it running
in its own terminal):

```bash
pnpm dev:services
```

Load the development data (only once; refuses to run in production):

```bash
pnpm db:seed
```

Start the API (:4000), the worker and the web app (:3000):

```bash
pnpm dev
```

Open http://localhost:3000 and sign in with a seeded account (printed by the seed): e.g.
`marina@aurora.local` (clinic owner) or `founder@altera.local` (Founder), password
`altera-dev-password-2026`, TOTP secret `KVKFKRCPNZQUYMLXOVYDSQKJKZDTSRLD` (add it to any
authenticator app). In development, e-mails are written to `.tmp/mail/`. The design-system gallery
is at http://localhost:3000/dev/ui.

## Scripts

| Command | What it does |
|---|---|
| `pnpm dev` | API, worker and web in watch mode |
| `pnpm build` | Builds every package and app |
| `pnpm lint` / `pnpm typecheck` | ESLint (type-aware) and TypeScript in every package |
| `pnpm test` | Unit and integration tests (real PostgreSQL 17 and Valkey; set `TEST_DATABASE_URL`/`TEST_REDIS_URL` to use existing servers) |
| `pnpm test:e2e` | Playwright end-to-end tests against a running stack (`PLAYWRIGHT_BASE_URL`, default http://localhost:3000) |
| `pnpm db:migrate` | Applies SQL migrations (`DATABASE_ADMIN_URL`) |
| `pnpm db:seed` | Development data only |
| `pnpm founder:bootstrap` | Creates the Founder, once (`FOUNDER_EMAIL`, `FOUNDER_NAME`, `FOUNDER_PASSWORD` or interactive) |
| `pnpm docs:generate` | Regenerates `docs/permissions.md` and `docs/actions.md` |
| `pnpm sdk:generate` | Regenerates the OpenAPI document and the typed SDK |
| `pnpm scale` | Loads 200k users and 1M audit events in a separate database and writes `docs/performance.md` |
| `pnpm third-party` | Regenerates `THIRD_PARTY.md` |

## Layout

```
apps/api        Fastify 5 API (/v1, generated from the action registry)
apps/worker     BullMQ worker (e-mail, maintenance, spend alerts)
apps/web        Next.js 16 app: clinic app, Founder console, sign-in
packages/core   Permissions, actions, auth, Founder console domain, encryption, i18n
packages/db     PostgreSQL schema, migrations, RLS, keyset pagination
packages/ui     The Nacre design system
packages/sdk    Typed API client
packages/jobs   Job definitions and conventions
packages/config Shared configs and BRAND_NAME
infra/          Dockerfiles, compose stack, Caddy, ops scripts
```

Third-party software and licences: [`THIRD_PARTY.md`](THIRD_PARTY.md).
