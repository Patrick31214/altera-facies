-- 0006 · The audit log: append-only, monthly partitioned. Who did what, when, from where,
-- with before/after values (law 16). Old partitions are detached and archived, never deleted.

create table audit_events (
  id uuid not null default af_uuidv7(),
  occurred_at timestamptz not null default now(),
  organization_id uuid,
  clinic_id uuid,
  actor_type text not null check (actor_type in ('user', 'founder', 'system', 'ai')),
  actor_user_id uuid,
  -- For AI-proposed actions: the proposal and the human who confirmed it.
  ai_proposal_id uuid,
  action text not null,
  target_type text,
  target_id text,
  outcome text not null check (outcome in ('success', 'denied', 'failure')),
  reason text,
  before jsonb,
  after jsonb,
  metadata jsonb,
  ip inet,
  user_agent text,
  request_id text,
  session_id uuid,
  primary key (id, occurred_at)
) partition by range (occurred_at);

create table audit_events_default partition of audit_events default;

create index audit_events_org_time_idx on audit_events (organization_id, occurred_at desc, id desc);
create index audit_events_actor_idx on audit_events (actor_user_id, occurred_at desc, id desc);
create index audit_events_target_idx on audit_events (target_type, target_id, occurred_at desc);
create index audit_events_action_idx on audit_events (action, occurred_at desc);
create index audit_events_time_idx on audit_events (occurred_at desc, id desc);
create index audit_events_request_idx on audit_events (request_id) where request_id is not null;
create index audit_events_clinic_idx on audit_events (clinic_id, occurred_at desc) where clinic_id is not null;
create index audit_events_proposal_idx on audit_events (ai_proposal_id) where ai_proposal_id is not null;

create trigger af_append_only before update or delete on audit_events
  for each row execute function af_forbid_mutation();

alter table audit_events enable row level security;
-- Platform-level events (organization_id null) are visible only in platform scope.
create policy tenant_isolation on audit_events
  using (af_rls_allows(organization_id))
  with check (true);

select af_ensure_monthly_partitions('audit_events', 1, 3);

-- ── Privileges for the runtime role ───────────────────────────────────────────────
grant select, insert, update on all tables in schema public to af_app;
revoke update on audit_events, spend_ledger, spend_ledger_keys, promo_link_clicks from af_app;
-- Hard deletes only where law 3 allows them: security secrets and ephemeral caches.
grant delete on credentials, mfa_totp_factors, recovery_codes, refresh_tokens, auth_tokens,
  idempotency_keys, encryption_keys to af_app;
revoke truncate on all tables in schema public from af_app;
grant execute on all functions in schema public to af_app;
alter default privileges in schema public grant select, insert, update on tables to af_app;

-- Partition maintenance runs from the worker (as af_app), so the function runs with the
-- owner's rights; it only ever creates partitions of the tables it is given.
alter function af_ensure_monthly_partitions(regclass, int, int) security definer set search_path = public;
revoke execute on function af_ensure_monthly_partitions(regclass, int, int) from public;
grant execute on function af_ensure_monthly_partitions(regclass, int, int) to af_app;
