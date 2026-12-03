-- 0290 · Build 2 Business AI and Marketing AI: the organization's marketing settings, each patient's
-- marketing opt-in/opt-out per channel (with its source), snoozed insights and the AI runs a person
-- requested (narratives and campaign drafts, metered in the spend ledger).
--
-- Nothing here sends anything: campaigns (0291) are confirmed by a permitted person before a worker
-- job sends them through the messaging layer.

create table marketing_settings (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  -- {"toxin": 120, "filler": 365, ...}: days after which a patient is due for a maintenance session
  category_intervals jsonb not null default '{}'::jsonb check (jsonb_typeof(category_intervals) = 'object'),
  -- {"<procedure id>": 90}: overrides per procedure
  procedure_intervals jsonb not null default '{}'::jsonb check (jsonb_typeof(procedure_intervals) = 'object'),
  -- campaigns are sent only inside this window, in the clinic's time zone (quiet hours outside it)
  send_days smallint[] not null default '{1,2,3,4,5,6}',
  send_from time not null default '09:00',
  send_until time not null default '20:00',
  rate_per_minute int not null default 30 check (rate_per_minute between 1 and 600),
  -- a patient receives at most one campaign message per channel in this many days
  frequency_cap_days int not null default 7 check (frequency_cap_days between 0 and 90),
  -- a booking made within this many days after a campaign message is attributed to it
  attribution_days int not null default 14 check (attribution_days between 1 and 90),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text,
  constraint marketing_settings_window check (send_until > send_from)
);
select af_standard_table('marketing_settings');
select af_tenant_rls('marketing_settings');
create unique index marketing_settings_org on marketing_settings (organization_id) where deleted_at is null;

-- Marketing opt-in/opt-out per channel (LGPD: consent recorded with its source). The current state
-- is the row that is not deleted; a change soft-deletes the previous row, so the history is kept.
create table marketing_preferences (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  patient_id uuid not null references patients (id),
  channel text not null check (channel in ('whatsapp', 'email')),
  status text not null check (status in ('opted_in', 'opted_out')),
  source text not null check (source in ('in_person', 'signed_form', 'phone', 'patient_portal', 'whatsapp_keyword', 'unsubscribe_link', 'import')),
  -- the general marketing consent this opt-in rests on (patient_consents, purpose 'marketing')
  consent_id uuid references patient_consents (id),
  recorded_by uuid references users (id),
  recorded_at timestamptz not null default now(),
  note text check (length(note) <= 500),
  evidence jsonb not null default '{}'::jsonb check (jsonb_typeof(evidence) = 'object'),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('marketing_preferences');
select af_tenant_rls('marketing_preferences');
create unique index marketing_preferences_current on marketing_preferences (patient_id, channel) where deleted_at is null;
create index marketing_preferences_org_idx on marketing_preferences (organization_id, channel, status) where deleted_at is null;
create index marketing_preferences_history_idx on marketing_preferences (patient_id, recorded_at desc);
create index marketing_preferences_consent_idx on marketing_preferences (consent_id) where consent_id is not null;
create index marketing_preferences_recorded_by_idx on marketing_preferences (recorded_by) where recorded_by is not null;

-- An insight a person put aside for a while (restored by soft-deleting the snooze).
create table marketing_insight_snoozes (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  insight_key text not null check (insight_key ~ '^[a-z][a-z0-9_.:-]{0,80}$'),
  snoozed_until timestamptz not null,
  reason text check (length(reason) <= 500),
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('marketing_insight_snoozes');
select af_tenant_rls('marketing_insight_snoozes');
create unique index marketing_insight_snoozes_current on marketing_insight_snoozes (clinic_id, insight_key) where deleted_at is null;
create index marketing_insight_snoozes_org_idx on marketing_insight_snoozes (organization_id);

-- AI runs a person requested (law 8 and 15): the insight narrative and campaign drafts. The output
-- is sealed with the field key; the cost is the spend ledger's (tokens priced by the Founder).
create table marketing_ai_runs (
  id uuid primary key default af_uuidv7(),
  organization_id uuid not null references organizations (id),
  clinic_id uuid not null references clinics (id),
  kind text not null check (kind in ('narrative', 'campaign_draft')),
  status text not null check (status in ('completed', 'failed')),
  campaign_id uuid,
  requested_by uuid not null references users (id),
  accepted_max_cents bigint not null check (accepted_max_cents >= 0),
  output_ciphertext text,
  model text,
  input_tokens int not null default 0 check (input_tokens >= 0),
  output_tokens int not null default 0 check (output_tokens >= 0),
  cost_cents bigint not null default 0 check (cost_cents >= 0),
  currency char(3) not null default 'BRL',
  error_code text,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  deleted_at timestamptz,
  deleted_by uuid,
  deletion_reason text
);
select af_standard_table('marketing_ai_runs');
select af_tenant_rls('marketing_ai_runs');
create index marketing_ai_runs_clinic_idx on marketing_ai_runs (clinic_id, kind, created_at desc, id desc) where deleted_at is null;
create index marketing_ai_runs_org_idx on marketing_ai_runs (organization_id);
create index marketing_ai_runs_campaign_idx on marketing_ai_runs (campaign_id) where campaign_id is not null;
create index marketing_ai_runs_requested_by_idx on marketing_ai_runs (requested_by);
