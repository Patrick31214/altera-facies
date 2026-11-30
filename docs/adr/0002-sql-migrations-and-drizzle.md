# 0002 — Hand-written SQL migrations, Drizzle as the query layer

- Status: accepted
- Date: 2026-11-29

## Context
The schema relies on PostgreSQL features that ORMs do not model well: row-level security policies,
triggers (stamping, soft-delete enforcement, Founder protection, NOTIFY), partitioned append-only
tables, partial unique indexes with `NULLS NOT DISTINCT`, security-definer functions.

## Decision
SQL migration files in `packages/db/migrations` are the source of truth, applied by our runner
(advisory lock, one transaction per file, checksum verification so an applied migration can never be
edited). The Drizzle schema mirrors the tables for typed queries; a test fails if the two differ in
tables or columns. Another test fails if any foreign key lacks an index, any mutable table lacks the
soft-delete columns or the hard-delete guard, or any tenant table lacks RLS.

## Consequences
Full control of the database, reviewable SQL, typed queries. Adding a column means editing both the
SQL migration and the Drizzle schema (the parity test enforces it).
