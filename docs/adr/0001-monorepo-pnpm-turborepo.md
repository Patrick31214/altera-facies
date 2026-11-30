# 0001 — Monorepo with pnpm workspaces and Turborepo

- Status: accepted
- Date: 2026-11-29

## Context
The platform has a web app, an API, a worker, shared domain code and a design system, built by
several parallel builds. They must share types (API inputs/outputs, permissions) without publishing
packages.

## Decision
One repository with pnpm workspaces (`apps/*`, `packages/*`) and Turborepo for task orchestration.
Internal packages are consumed as TypeScript source (`exports` point to `src`); Node apps are bundled
with esbuild (workspace code compiled in, third-party dependencies external and installed with
`pnpm deploy --prod`); the web app transpiles the packages it uses. `services/*` (Python) and
`apps/ios` stay outside the JS workspace.

## Consequences
No build step or version skew between internal packages; one lockfile; images contain only runtime
dependencies. Every package must keep strict TypeScript and its own lint/test scripts.
