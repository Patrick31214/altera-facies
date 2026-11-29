# 0003 — Tenant isolation with row-level security per transaction

- Status: accepted
- Date: 2026-11-29

## Decision
Every tenant table has `organization_id` and a policy `af_rls_allows(organization_id)`, which is true
only for the organization set in the transaction (`app.org_id`) or for the `platform`/`system`
scopes. The executor sets the context with transaction-local `set_config` before running any
handler; the `platform` scope is set only after the permission engine authorised a platform-scoped
action. The runtime role is not the table owner, so policies always apply. Handlers still filter by
organization explicitly: RLS is the second wall, not the first.

## Consequences
A forgotten `WHERE` cannot leak another clinic's data. Connection pooling stays transaction-safe
(no session state leaks between requests). Cross-tenant Founder queries run in `platform` scope.
