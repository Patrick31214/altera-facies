-- 0005 · Usage prices, the spend ledger, spend limits and the kill switch (law 15);
-- AI proposals (law 8); settings and feature flags; data-encryption keys; idempotency.

-- Usage prices are versioned: a new price closes the previous one (effective_until), so
-- past ledger entries always point at the price that applied.
create table usage_prices (
  id uuid primary key default af_uuidv7(),
  meter_key text not null check (meter_key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  currency char(3) not null default 'BRL',
  unit_price_cents bigint not null check (unit_price_cents >= 0),
  unit_cost_cents bigint not null default 0 check (unit_cost_cents >= 0),
  per_quantity int not null default 1 check (per_quantity > 0),
  effective_from timestamptz not null default now(),
  effective_until timestamptz,
  note text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint usage_prices_window check (effective_until is null or effective_until > effective_from)
);
select af_standard_table('usage_prices');
create index usage_prices_meter_idx on usage_prices (meter_key, effective_from desc);
create unique index usage_prices_one_current on usage_prices (meter_key) where effective_until is null and deleted_at is null;

-- The spend ledger: append-only, monthly partitioned. Corrections are reversing entries.
create table spend_ledger (
  id uuid not null default af_uuidv7(),
  occurred_at timestamptz not null default now(),
  organization_id uuid,
  clinic_id uuid,
  meter_key text not null,
  quantity bigint not null,
  amount_cents bigint not null,
  cost_cents bigint not null default 0,
  currency char(3) not null default 'BRL',
  usage_price_id uuid,
  source_type text not null check (source_type in ('job', 'action', 'adjustment')),
  source_id text,
  idempotency_key text not null,
  actor_user_id uuid,
  note text,
  primary key (id, occurred_at)
) partition by range (occurred_at);
create table spend_ledger_default partition of spend_ledger default;
create index spend_ledger_org_idx on spend_ledger (organization_id, occurred_at desc, id desc);
create index spend_ledger_meter_idx on spend_ledger (meter_key, occurred_at desc);
create index spend_ledger_recent_idx on spend_ledger (occurred_at desc, id desc);
create index spend_ledger_clinic_idx on spend_ledger (clinic_id) where clinic_id is not null;
create index spend_ledger_price_idx on spend_ledger (usage_price_id) where usage_price_id is not null;
create index spend_ledger_actor_idx on spend_ledger (actor_user_id) where actor_user_id is not null;
create trigger af_append_only before update or delete on spend_ledger
  for each row execute function af_forbid_mutation();
alter table spend_ledger enable row level security;
create policy tenant_isolation on spend_ledger using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));
select af_ensure_monthly_partitions('spend_ledger', 1, 3);

-- Idempotency for the ledger (a partitioned table cannot carry a global unique key).
create table spend_ledger_keys (
  idempotency_key text primary key,
  ledger_id uuid not null,
  occurred_at timestamptz not null
);
create trigger af_append_only before update or delete on spend_ledger_keys
  for each row execute function af_forbid_mutation();

-- Running totals used for limit checks (O(1) per check instead of summing the ledger).
create table spend_counters (
  scope_key text not null,            -- 'platform' or the organization id
  organization_id uuid,
  meter_key text not null,            -- a meter or '*' for all meters
  period text not null check (period in ('day', 'month')),
  period_start date not null,
  amount_cents bigint not null default 0,
  cost_cents bigint not null default 0,
  quantity bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (scope_key, meter_key, period, period_start)
);
create index spend_counters_org_idx on spend_counters (organization_id) where organization_id is not null;
alter table spend_counters enable row level security;
create policy tenant_isolation on spend_counters using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

create table spend_limits (
  id uuid primary key default af_uuidv7(),
  scope_type text not null check (scope_type in ('platform', 'organization')),
  organization_id uuid references organizations (id),
  meter_key text not null default '*',
  period text not null check (period in ('day', 'month')),
  measure text not null default 'cost' check (measure in ('cost', 'amount')),
  limit_cents bigint not null check (limit_cents >= 0),
  currency char(3) not null default 'BRL',
  alert_at_pct int not null default 80 check (alert_at_pct between 1 and 100),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint spend_limits_scope_shape check (
    (scope_type = 'platform' and organization_id is null) or (scope_type = 'organization' and organization_id is not null))
);
select af_standard_table('spend_limits');
create unique index spend_limits_key on spend_limits (scope_type, organization_id, meter_key, period, measure)
  nulls not distinct where deleted_at is null;
create index spend_limits_org_idx on spend_limits (organization_id) where organization_id is not null;
alter table spend_limits enable row level security;
create policy tenant_isolation on spend_limits using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

-- Kill switches. One active switch per scope; releasing keeps the row (history).
create table spend_kill_switches (
  id uuid primary key default af_uuidv7(),
  scope_type text not null check (scope_type in ('platform', 'organization')),
  organization_id uuid references organizations (id),
  reason text not null,
  activated_by uuid references users (id),
  activated_at timestamptz not null default now(),
  released_by uuid references users (id),
  released_at timestamptz,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint spend_kill_switches_scope_shape check (
    (scope_type = 'platform' and organization_id is null) or (scope_type = 'organization' and organization_id is not null))
);
select af_standard_table('spend_kill_switches');
create unique index spend_kill_switches_one_active on spend_kill_switches (scope_type, organization_id)
  nulls not distinct where released_at is null and deleted_at is null;
create index spend_kill_switches_org_idx on spend_kill_switches (organization_id) where organization_id is not null;
create index spend_kill_switches_recent_idx on spend_kill_switches (activated_at desc);
create index spend_kill_switches_activated_by_idx on spend_kill_switches (activated_by);
create index spend_kill_switches_released_by_idx on spend_kill_switches (released_by) where released_by is not null;
alter table spend_kill_switches enable row level security;
create policy tenant_isolation on spend_kill_switches using (af_rls_allows(organization_id)) with check (af_rls_allows(organization_id));

-- AI proposals: the AI never executes. A permitted human confirms; the backend then runs
-- the action as that human. Both steps are audited.
create table ai_proposals (
  id uuid primary key default af_uuidv7(),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  action_id text not null,
  input jsonb not null,
  input_hash bytea not null,
  rationale text not null,
  requested_by uuid not null references users (id),
  model text,
  conversation_ref text,
  status text not null default 'pending' check (status in ('pending', 'rejected', 'expired', 'executed', 'failed')),
  decided_by uuid references users (id),
  decided_at timestamptz,
  decision_note text,
  executed_at timestamptz,
  result jsonb,
  error_code text,
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('ai_proposals');
create index ai_proposals_org_status_idx on ai_proposals (organization_id, status, created_at desc, id desc);
create index ai_proposals_requested_by_idx on ai_proposals (requested_by, created_at desc);
create index ai_proposals_decided_by_idx on ai_proposals (decided_by) where decided_by is not null;
create index ai_proposals_clinic_idx on ai_proposals (clinic_id) where clinic_id is not null;
create index ai_proposals_expiry_idx on ai_proposals (expires_at) where status = 'pending';
alter table ai_proposals enable row level security;
create policy tenant_isolation on ai_proposals
  using (af_rls_allows(organization_id) or requested_by = af_current_user_id())
  with check (af_rls_allows(organization_id) or (organization_id is null and requested_by = af_current_user_id()));

create table settings (
  id uuid primary key default af_uuidv7(),
  scope_type text not null check (scope_type in ('platform', 'organization', 'clinic', 'user')),
  organization_id uuid references organizations (id),
  clinic_id uuid references clinics (id),
  user_id uuid references users (id),
  key text not null check (key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$'),
  value jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('settings');
create unique index settings_key on settings (scope_type, organization_id, clinic_id, user_id, key)
  nulls not distinct where deleted_at is null;
create index settings_org_idx on settings (organization_id) where organization_id is not null;
create index settings_clinic_idx on settings (clinic_id) where clinic_id is not null;
create index settings_user_idx on settings (user_id) where user_id is not null;
alter table settings enable row level security;
create policy tenant_isolation on settings
  using (af_rls_allows(organization_id) or (scope_type = 'user' and user_id = af_current_user_id()))
  with check (af_rls_allows(organization_id) or (scope_type = 'user' and user_id = af_current_user_id()));

create table feature_flags (
  id uuid primary key default af_uuidv7(),
  key text not null check (key ~ '^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$'),
  description text not null,
  default_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('feature_flags');
create unique index feature_flags_key on feature_flags (key) where deleted_at is null;

create table feature_flag_overrides (
  id uuid primary key default af_uuidv7(),
  flag_id uuid not null references feature_flags (id),
  organization_id uuid references organizations (id),
  user_id uuid references users (id),
  enabled boolean not null,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint feature_flag_overrides_target check (organization_id is not null or user_id is not null)
);
select af_standard_table('feature_flag_overrides');
create unique index feature_flag_overrides_key on feature_flag_overrides (flag_id, organization_id, user_id)
  nulls not distinct where deleted_at is null;
create index feature_flag_overrides_org_idx on feature_flag_overrides (organization_id) where organization_id is not null;
create index feature_flag_overrides_user_idx on feature_flag_overrides (user_id) where user_id is not null;
alter table feature_flag_overrides enable row level security;
create policy tenant_isolation on feature_flag_overrides
  using (af_rls_allows(organization_id) or user_id = af_current_user_id())
  with check (af_rls_allows(organization_id));

-- Data-encryption keys (envelope encryption). Each DEK is wrapped by a key-encryption key
-- identified by kek_id (from the environment or a KMS). Rotating the KEK re-wraps DEKs.
-- Retired keys are destroyed only after every value was re-encrypted (security secrets).
create table encryption_keys (
  id uuid primary key default af_uuidv7(),
  purpose text not null check (purpose in ('field')),
  kek_id text not null,
  wrapped_key bytea not null,
  status text not null default 'active' check (status in ('active', 'decrypt_only', 'retired')),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('encryption_keys', allow_hard_delete => true);
create unique index encryption_keys_one_active on encryption_keys (purpose) where status = 'active' and deleted_at is null;
create index encryption_keys_kek_idx on encryption_keys (kek_id);

-- Idempotency records for mutations (Idempotency-Key header). Ephemeral technical cache
-- with a 24 h TTL, purged by the worker: they are not business records.
create table idempotency_keys (
  principal text not null,
  key text not null check (length(key) between 1 and 255),
  method text not null,
  path text not null,
  request_hash bytea not null,
  state text not null check (state in ('in_progress', 'completed')),
  response_status int,
  response_body jsonb,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  primary key (principal, key)
);
create index idempotency_keys_expiry_idx on idempotency_keys (expires_at);
