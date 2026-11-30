# 0009 — The AI proposes; a permitted human confirms; the backend executes as that human

- Status: accepted
- Date: 2026-11-29

## Decision
Actions declare an AI policy: `read` (GET only; the AI may call it), `propose` (the AI may only create
a proposal) or `never` (authentication, account administration, the kill switch). A proposal is
validated against the action schema and stored; it executes nothing. Confirmation requires the
action's own permission; the executor runs it as the confirming person (permissions, step-up, spend
guard), and the audit event carries the proposal id. Proposals expire (72 h by default).

## Consequences
The AI can reach every capability (law 9) without ever deciding (law 8). Every AI-originated change
has a named human in the audit log.
