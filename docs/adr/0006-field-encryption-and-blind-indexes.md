# 0006 — Field-level envelope encryption with blind indexes

- Status: accepted
- Date: 2026-11-29

## Decision
AES-256-GCM per value with a random IV, under a data key (DEK) stored wrapped by a key-encryption key
(KEK) from the environment (a KMS adapter can replace it). Ciphertext `v1.<dekId>.<iv>.<ct‖tag>` is
bound to `table.column:rowId` as additional authenticated data. Exact search uses HMAC-SHA256 blind
indexes with per-kind keys derived by HKDF. Rotation: new KEK → re-wrap DEKs (cheap); new DEK →
`maintenance.reencrypt` rewrites values in batches and retires the old key.

## Consequences
A database dump alone reveals no identifiers. Searches are exact-match only (no `LIKE` on encrypted
columns); display names stay in clear for listing and search. Rotating the blind-index key requires
recomputing the indexes (a dedicated job in a later build if ever needed).
