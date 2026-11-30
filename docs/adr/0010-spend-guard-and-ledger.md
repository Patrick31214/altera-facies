# 0010 — Spend guard, versioned usage prices and an append-only ledger

- Status: accepted
- Date: 2026-11-29

## Decision
Every costly operation (AI calls, platform WhatsApp messages, 3D reconstruction) is metered under a
meter key. Before starting, `SpendGuard.assertAllowed` checks the platform and organization kill
switches, then limits (per day/month, cost or charged amount, per meter or all) using running
counters updated in the same transaction as the ledger entry. Usage prices are versioned (a new price
closes the previous one), so each ledger entry keeps the price that applied. Recording is idempotent.

## Consequences
O(1) limit checks; the Founder can stop all spending instantly; jobs blocked by the guard are never
retried automatically.
