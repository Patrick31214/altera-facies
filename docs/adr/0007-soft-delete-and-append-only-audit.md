# 0007 — Soft delete everywhere; append-only, partitioned audit log

- Status: accepted
- Date: 2026-11-29

## Decision
Every mutable table has `deleted_at`, `deleted_by`, `deletion_reason` and a trigger that refuses
`DELETE`; the runtime role has no `DELETE` privilege on them. Restoring clears the deletion fields;
the audit log keeps the history. Hard deletes are allowed only for security secrets (password hashes
being replaced, TOTP seeds, recovery codes, refresh and reset tokens, retired keys) and ephemeral
caches (idempotency records). The audit log and the spend ledger are append-only (trigger + no
`UPDATE` privilege) and partitioned by month; unique constraints are partial (`WHERE deleted_at IS
NULL`) so a deleted name can be reused while the old row stays restorable.

## Consequences
Nothing is ever lost; restore is always possible (with a conflict check when a live row took the
unique value). Old audit partitions are detached and archived, never dropped.
