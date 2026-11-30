# 0004 — Grants as the source of truth; roles as templates; the Founder by code

- Status: accepted
- Date: 2026-11-29

## Context
Permissions must be extremely granular, default deny, scoped (platform, organization, unit, own),
and nobody may grant more than they hold (law 6). Clinics want quick setup with familiar roles.

## Decision
- A permission key is `module.resource.action`; the catalog lives in code with allowed scopes and a
  sensitive (step-up) flag, and is synchronised to the database on start.
- Grants (user × permission × scope × optional expiry) are the only thing checked.
- Roles are editable templates that pre-fill grants (`source_role_id` records the origin). Editing a
  template does not silently change existing grants: that would let one edit grant power across
  many people without the per-grant law-6 check.
- `canGrant` requires `team.grant.manage` over the target and the permission held over a covering
  scope; an own-scope grant for someone else requires organization/unit power; expiring grants can
  only be passed on with an earlier expiry. Revoking follows the same rule.
- The Founder is the `founder` singleton row, checked by code before any grant, protected by
  database triggers.
- Effective permissions are cached per user and invalidated instantly through PostgreSQL
  `LISTEN/NOTIFY` triggered by the database itself (so even manual SQL changes invalidate caches).

## Consequences
Explicit, auditable access; a member's access is visible as a list of grants. Re-applying an edited
role to its members is an explicit action of a person who may grant it.
